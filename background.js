"use strict";

const BADGE_COLOR_RUNNING = "#1a7f37";
const BADGE_COLOR_DONE = "#0969da";
const BADGE_COLOR_ERROR = "#cf222e";
const DEFAULT_MAX_CLICKS = 50;
const MAX_PER_ROUND = 20;

// ---------------------------------------------------------------------
// Badge
//
// The badge is always derived from two storage flags, never set piecemeal,
// so it can't drift out of step with the real state:
//   running            -> "ON"
//   finished (limit)   -> "DONE"
//   otherwise          -> no badge
// Updates are serialised and always read storage fresh, so the last one
// to run reflects the latest state.
// ---------------------------------------------------------------------
let badgeChain = Promise.resolve();
let flashing = false;

async function applyBadge() {
  if (flashing) return;
  const { running, finished } = await chrome.storage.local.get(["running", "finished"]);
  const text = running ? "ON" : finished ? "DONE" : "";
  try {
    await chrome.action.setBadgeText({ text });
    if (text) {
      await chrome.action.setBadgeBackgroundColor({ color: running ? BADGE_COLOR_RUNNING : BADGE_COLOR_DONE });
    }
  } catch (_) {
    /* nothing to do */
  }
}

function syncBadge() {
  badgeChain = badgeChain.then(applyBadge).catch(() => {});
  return badgeChain;
}

// Briefly show "?" / "!" (e.g. nothing saved yet), then go back to the real state.
function flashBadge(text, color) {
  flashing = true;
  chrome.action.setBadgeText({ text }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ color }).catch(() => {});
  setTimeout(() => {
    flashing = false;
    syncBadge();
  }, 2500);
}

const setState = (patch) => chrome.storage.local.set(patch);

// ---------------------------------------------------------------------
// Messages and state changes
// ---------------------------------------------------------------------
chrome.runtime.onMessage.addListener((msg) => {
  if (!msg || typeof msg.type !== "string") return;

  if (msg.type === "CLICK_LIMIT_REACHED") {
    // running = false and finished = true in one write; the badge follows.
    setState({ running: false, finished: true, stopReason: "" }).then(syncBadge);
  } else if (msg.type === "STARTED" || msg.type === "STOPPED") {
    syncBadge();
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (changes.running || changes.finished)) syncBadge();
});

// ---------------------------------------------------------------------
// Keyboard shortcut: start / stop without opening the popup
// ---------------------------------------------------------------------
async function sendToTab(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch (_) {
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ["content.js"] });
    return await chrome.tabs.sendMessage(tabId, message);
  }
}

// Same rules as the popup: 0/blank limit -> 50, clicks per round 1..20.
function effectiveSettings(s) {
  const raw = parseInt(s.maxClicks, 10);
  // Saved values are in the popup's unit; the content script wants seconds.
  const f = s.unit === "minutes" ? 60 : 1;
  const sec = (v, d) => (Number(v) > 0 ? Number(v) * f : d);
  return {
    selectors: (Array.isArray(s.selectors) && s.selectors.length ? s.selectors : [s.selector])
      .map((x) => String(x || "").trim())
      .filter(Boolean),
    stepDelay: Number.isFinite(parseFloat(s.stepDelay)) && parseFloat(s.stepDelay) >= 0 ? parseFloat(s.stepDelay) : 1,
    mode: s.mode === "random" ? "random" : "fixed",
    interval: sec(s.interval, 5),
    minDelay: sec(s.minDelay, 3),
    maxDelay: sec(s.maxDelay, 8),
    maxClicks: Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_MAX_CLICKS,
    perRound: Math.min(MAX_PER_ROUND, Math.max(1, parseInt(s.perRound, 10) || 1)),
    onceEach: s.onceEach === true,
  };
}

async function stopRun(tabId) {
  await setState({ running: false, finished: false, stopReason: "" });
  if (tabId != null) {
    try {
      await chrome.tabs.sendMessage(tabId, { type: "STOP" });
    } catch (_) {
      /* tab gone — nothing to stop */
    }
  }
}

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== "toggle-clicker") return;

  const stored = await chrome.storage.local.get([
    "selector", "selectors", "stepDelay", "mode", "unit", "interval", "minDelay", "maxDelay", "maxClicks", "perRound", "onceEach", "running", "tabId",
  ]);

  if (stored.running) {
    await stopRun(stored.tabId);
    return;
  }

  const settings = effectiveSettings(stored);
  if (!settings.selectors.length) {
    flashBadge("?", BADGE_COLOR_ERROR); // nothing saved yet: open the popup and pick a button first
    return;
  }

  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab || tab.id == null) return;

  await setState({ running: true, finished: false, stopReason: "", lastBeatAt: Date.now(), tabId: tab.id });
  try {
    await sendToTab(tab.id, { type: "START", ...settings });
  } catch (_) {
    await setState({ running: false, finished: false });
    flashBadge("!", BADGE_COLOR_ERROR); // restricted page (chrome://, Web Store)
  }
});

// ---------------------------------------------------------------------
// Cleanup: a run lives inside one page, so it ends when that page goes away
// ---------------------------------------------------------------------
async function resetIfTrackedTab(tabId) {
  const { tabId: trackedId, running } = await chrome.storage.local.get(["tabId", "running"]);
  if (running && trackedId === tabId) {
    await setState({ running: false, finished: false, stopReason: "The tab was closed, so the run stopped." });
  }
}

chrome.tabs.onRemoved.addListener((tabId) => resetIfTrackedTab(tabId));

// A reload or navigation destroys the page's loop, but a plain reload doesn't
// change the tab's URL, so a URL check misses it. Instead, when the tab finishes
// loading, ask the page whether it is still running; if not, the run is over.
// (A sub-frame loading inside the page also triggers this, but then the page
// answers "running" and nothing changes.)
async function pageIsRunning(tabId) {
  try {
    const st = await chrome.tabs.sendMessage(tabId, { type: "GET_STATUS" });
    return !!(st && st.running);
  } catch (_) {
    return false;
  }
}

async function verifyTrackedTab(tabId) {
  const { tabId: trackedId, running } = await chrome.storage.local.get(["tabId", "running"]);
  if (!running || trackedId !== tabId) return;
  if (await pageIsRunning(tabId)) return;
  await new Promise((r) => setTimeout(r, 700)); // the new page's script may still be starting
  const again = await chrome.storage.local.get(["tabId", "running"]);
  if (!again.running || again.tabId !== tabId) return;
  if (await pageIsRunning(tabId)) return;
  await setState({
    running: false,
    finished: false,
    stopReason:
      "The page was reloaded, or Chrome put it to sleep, so the run stopped. Turn off Memory Saver and Sleeping tabs for this site, then start again.",
  });
}

chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === "complete") verifyTrackedTab(tabId);
});

// On browser start / extension (re)load, nothing is running.
async function resetAll() {
  await setState({ running: false, finished: false, stopReason: "" });
  await syncBadge();
}
chrome.runtime.onStartup.addListener(resetAll);
chrome.runtime.onInstalled.addListener(resetAll);
