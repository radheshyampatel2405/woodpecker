"use strict";

const MAX_STEPS = 6;
const DEFAULT_MAX_CLICKS = 50; // used when "Max clicks" is 0
const MAX_PER_ROUND = 20;

const els = {
  stepsBox: document.getElementById("steps"),
  addStep: document.getElementById("addStep"),
  stepsHint: document.getElementById("stepsHint"),
  stepDelayGroup: document.getElementById("stepDelayGroup"),
  stepDelay: document.getElementById("stepDelay"),
  mode: document.getElementById("mode"),
  unit: document.getElementById("unit"),
  interval: document.getElementById("interval"),
  minDelay: document.getElementById("minDelay"),
  maxDelay: document.getElementById("maxDelay"),
  maxClicks: document.getElementById("maxClicks"),
  maxLabel: document.getElementById("maxLabel"),
  perRound: document.getElementById("perRound"),
  perRoundGroup: document.getElementById("perRoundGroup"),
  onceEach: document.getElementById("onceEach"),
  onceGroup: document.getElementById("onceGroup"),
  fixedGroup: document.getElementById("fixedGroup"),
  randomGroup: document.getElementById("randomGroup"),
  startBtn: document.getElementById("startBtn"),
  stopBtn: document.getElementById("stopBtn"),
  progress: document.getElementById("progress"),
  status: document.getElementById("status"),
  shortcut: document.getElementById("shortcut"),
};

const DEFAULTS = {
  selectors: [""],
  selector: "",
  stepDelay: 1,
  mode: "fixed",
  unit: "seconds",
  interval: 5,
  minDelay: 3,
  maxDelay: 8,
  maxClicks: 0,
  perRound: 1,
  onceEach: false,
  running: false,
  stopReason: "",
  lastBeatAt: 0,
};

// The ordered list of button selectors shown in the form.
let steps = [""];

function setStatus(text, isError = false) {
  els.status.textContent = text;
  els.status.classList.toggle("error", isError);
}

function updateModeUI() {
  const random = els.mode.value === "random";
  els.fixedGroup.classList.toggle("hidden", random);
  els.randomGroup.classList.toggle("hidden", !random);
}

// Labels follow the chosen unit ("Min (minutes)", etc.).
function updateUnitUI() {
  const name = els.unit.value === "minutes" ? "minutes" : "seconds";
  document.querySelectorAll(".unitName").forEach((n) => (n.textContent = name));
}

// Single button: "clicks". Several buttons: one round = one pass through all of them.
function updateStepUI() {
  const multi = steps.length > 1;
  els.stepDelayGroup.classList.toggle("hidden", !multi);
  els.onceGroup.classList.toggle("hidden", multi);
  els.perRoundGroup.classList.toggle("hidden", multi || els.onceEach.checked);
  els.maxLabel.textContent = multi ? "Max rounds (0 = 50 rounds)" : "Max clicks (0 = 50 clicks)";
  els.stepsHint.textContent = multi
    ? "Clicked top to bottom, then it repeats. The time below is the wait between rounds."
    : "Press Pick, then click the button on the page (it also works for buttons inside frames).";
  els.addStep.disabled = steps.length >= MAX_STEPS;
}

function updateRunningUI(running) {
  els.startBtn.disabled = running;
  els.stopBtn.disabled = !running;
}

function renderSteps() {
  els.stepsBox.textContent = "";
  steps.forEach((value, i) => {
    const row = document.createElement("div");
    row.className = "step";

    const num = document.createElement("span");
    num.className = "num";
    num.textContent = String(i + 1);

    const input = document.createElement("input");
    input.type = "text";
    input.className = "stepInput";
    input.placeholder = i === 0 ? "e.g. #compose" : "e.g. #send";
    input.spellcheck = false;
    input.autocomplete = "off";
    input.value = value;
    input.addEventListener("input", () => {
      steps[i] = input.value;
    });

    const pick = document.createElement("button");
    pick.type = "button";
    pick.className = "pick";
    pick.textContent = "Pick";
    pick.title = "Click a button on the page to fill this in";
    pick.addEventListener("click", () => onPick(i));

    row.append(num, input, pick);

    if (steps.length > 1) {
      const rm = document.createElement("button");
      rm.type = "button";
      rm.className = "remove";
      rm.textContent = "×";
      rm.title = "Remove this button";
      rm.addEventListener("click", () => {
        steps.splice(i, 1);
        renderSteps();
        saveDraft();
      });
      row.append(rm);
    }
    els.stepsBox.append(row);
  });
  updateStepUI();
}

// Parse and validate the form. Returns { ok, settings, display } or { ok: false, error }.
function readSettings() {
  const list = steps.map((s) => s.trim()).filter(Boolean);
  if (!list.length) return { ok: false, error: "Enter at least one button selector." };

  for (let i = 0; i < list.length; i++) {
    try {
      document.createDocumentFragment().querySelector(list[i]);
    } catch (_) {
      return {
        ok: false,
        error: list.length > 1 ? `Button ${i + 1}: that CSS selector is not valid.` : "That CSS selector is not valid.",
      };
    }
  }

  const mode = els.mode.value === "random" ? "random" : "fixed";

  // Fall back to 0 on blank, NaN, negative; floor decimals.
  // 0 means "use the default of 50 clicks" — there is no unlimited mode.
  let maxClicks = parseInt(els.maxClicks.value, 10);
  if (!Number.isFinite(maxClicks) || maxClicks < 0) maxClicks = 0;
  if (maxClicks === 0) maxClicks = DEFAULT_MAX_CLICKS;

  // Clicks per round: 1..20, fallback 1. (Ignored when there are several buttons.)
  let perRound = parseInt(els.perRound.value, 10);
  if (!Number.isFinite(perRound) || perRound < 1) perRound = 1;
  if (perRound > MAX_PER_ROUND) perRound = MAX_PER_ROUND;

  let stepDelay = parseFloat(els.stepDelay.value);
  if (!Number.isFinite(stepDelay) || stepDelay < 0) stepDelay = DEFAULTS.stepDelay;

  // The form is in the chosen unit; the content script always receives seconds.
  const unit = els.unit.value === "minutes" ? "minutes" : "seconds";
  const factor = unit === "minutes" ? 60 : 1;

  const interval = parseFloat(els.interval.value);
  const minDelay = parseFloat(els.minDelay.value);
  const maxDelay = parseFloat(els.maxDelay.value);

  if (mode === "fixed") {
    if (!Number.isFinite(interval) || interval <= 0) {
      return { ok: false, error: `Interval must be greater than 0 ${unit}.` };
    }
  } else {
    if (!Number.isFinite(minDelay) || !Number.isFinite(maxDelay) || minDelay <= 0 || maxDelay <= 0) {
      return { ok: false, error: `Min and max must be greater than 0 ${unit}.` };
    }
    if (minDelay > maxDelay) {
      return { ok: false, error: "Min must not be greater than max." };
    }
  }

  // What the form shows (saved so it restores as typed); unused fields fall back to defaults.
  const display = {
    unit,
    perRound,
    interval: interval > 0 ? interval : DEFAULTS.interval,
    minDelay: minDelay > 0 ? minDelay : DEFAULTS.minDelay,
    maxDelay: maxDelay > 0 ? maxDelay : DEFAULTS.maxDelay,
  };

  const settings = {
    selectors: list,
    selector: list[0],
    mode,
    maxClicks,
    onceEach: list.length === 1 && els.onceEach.checked,
    perRound: list.length > 1 || els.onceEach.checked ? 1 : perRound, // one click per button, so nothing is sent twice
    stepDelay,
    interval: display.interval * factor,
    minDelay: display.minDelay * factor,
    maxDelay: display.maxDelay * factor,
  };

  return { ok: true, settings, display };
}

// Save the form as typed, so closing the popup (e.g. to Pick) never loses it.
function saveDraft() {
  const num = (el, d) => {
    const v = parseFloat(el.value);
    return Number.isFinite(v) ? v : d;
  };
  const draft = {
    selectors: steps.slice(),
    selector: steps[0] || "",
    stepDelay: num(els.stepDelay, DEFAULTS.stepDelay),
    mode: els.mode.value === "random" ? "random" : "fixed",
    unit: els.unit.value === "minutes" ? "minutes" : "seconds",
    interval: num(els.interval, DEFAULTS.interval),
    minDelay: num(els.minDelay, DEFAULTS.minDelay),
    maxDelay: num(els.maxDelay, DEFAULTS.maxDelay),
    maxClicks: Math.max(0, parseInt(els.maxClicks.value, 10) || 0),
    perRound: Math.min(MAX_PER_ROUND, Math.max(1, parseInt(els.perRound.value, 10) || 1)),
    onceEach: els.onceEach.checked,
    draftNonce: Date.now() + Math.random(), // marks this write as ours, so we don't re-render on it
  };
  return chrome.storage.local.set(draft).catch(() => {});
}

function populateForm(s) {
  steps = Array.isArray(s.selectors) && s.selectors.length ? s.selectors.map((x) => String(x || "")) : [s.selector || ""];
  els.mode.value = s.mode;
  els.unit.value = s.unit === "minutes" ? "minutes" : "seconds";
  els.interval.value = s.interval;
  els.minDelay.value = s.minDelay;
  els.maxDelay.value = s.maxDelay;
  els.maxClicks.value = s.maxClicks;
  els.perRound.value = s.perRound;
  els.onceEach.checked = s.onceEach === true;
  els.stepDelay.value = s.stepDelay;
  renderSteps();
  updateUnitUI();
  updateModeUI();
  updateRunningUI(!!s.running);
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

// Content scripts only load on pages opened after install. If the tab predates
// the extension, inject content.js on demand and retry once.
async function sendToTab(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch (_) {
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ["content.js"] });
    return await chrome.tabs.sendMessage(tabId, message);
  }
}

// Live counter: shows progress while the popup is open.
// idleMs: time since the last click (from storage). Shown as a warning when the
// run looks frozen, which usually means Chrome paused the hidden tab.
function renderStatus(s, idleMs = 0, stallMs = Infinity, pausedFor = 0) {
  if (!s) return;
  const total = s.maxClicks || 0;
  const showBar = s.running || s.finished;
  els.progress.classList.toggle("hidden", !showBar);
  if (!showBar) return;

  const multi = (s.steps || 1) > 1;
  const noun = multi ? "rounds" : "clicks";
  els.progress.max = total || 1;
  els.progress.value = Math.min(s.clickCount, total || 1);

  if (s.running && s.waiting) {
    setStatus(`Waiting for button ${s.step || 1}… ${s.clickCount} / ${total} ${noun}`);
  } else if (s.running && idleMs > stallMs && pausedFor > 0) {
    // Confirmed: Chrome froze this tab, and the page recorded it.
    setStatus(
      `Chrome paused this tab for ${Math.round(pausedFor / 1000)} s while it was in the background, ` +
        "so no clicks happened then. Keep the Chrome window open and not minimized, and turn off Memory Saver for this site.",
      true
    );
  } else if (s.running && idleMs > stallMs) {
    setStatus(
      `No click for ${Math.round(idleMs / 1000)} s. Chrome may be pausing this tab. ` +
        "Keep the tab open, and turn off Memory Saver and Sleeping tabs for this site.",
      true
    );
  } else if (s.running) {
    // Chrome only keeps a page running in the background after the page has had one click.
    const tip =
      s.audio === "suspended"
        ? " Tip: click once anywhere on this page so Chrome keeps it running in the background."
        : "";
    setStatus(
      (multi
        ? `Running — ${s.clickCount} / ${total} ${noun} (button ${s.step} of ${s.steps})`
        : `Running — ${s.clickCount} / ${total} ${noun}`) + tip
    );
  } else {
    setStatus(`Done — ${s.clickCount} / ${total} ${noun}`);
  }
}

async function refreshStatus() {
  const st = await chrome.storage.local.get(["tabId", "lastBeatAt", "lastFrozenFor", "lastResumeAt", "mode", "unit", "interval", "maxDelay"]);
  if (st.tabId == null) return;
  let s;
  try {
    s = await chrome.tabs.sendMessage(st.tabId, { type: "GET_STATUS" });
  } catch (_) {
    return; // tab closed, navigated, or content script not loaded
  }
  // Stored values are in the chosen unit (seconds or minutes).
  const factor = st.unit === "minutes" ? 60000 : 1000;
  const delayMs = (st.mode === "random" ? Number(st.maxDelay) || 8 : Number(st.interval) || 5) * factor;
  const stallMs = Math.max(15000, delayMs * 4);
  const idleMs = st.lastBeatAt ? Date.now() - st.lastBeatAt : 0;
  // A pause counts only if it happened after the last click.
  const pausedFor = st.lastResumeAt && st.lastResumeAt > (st.lastBeatAt || 0) ? st.lastFrozenFor || 0 : 0;
  renderStatus(s, idleMs, stallMs, pausedFor);
}

let starting = false; // ignore a second click while Start is being handled

async function onStart() {
  if (starting) return;
  const result = readSettings();
  if (!result.ok) {
    setStatus(result.error, true);
    return;
  }

  const tab = await getActiveTab();
  if (!tab || tab.id == null) {
    setStatus("No active tab found.", true);
    return;
  }

  starting = true;
  try {
    await startRun(result, tab);
  } finally {
    starting = false;
  }
}

async function startRun(result, tab) {
  // Only one run at a time. If another tab is still running, stop it first;
  // otherwise it would keep clicking with no way to stop it from here.
  const prev = await chrome.storage.local.get(["running", "tabId"]);
  if (prev.running && prev.tabId != null && prev.tabId !== tab.id) {
    try {
      await chrome.tabs.sendMessage(prev.tabId, { type: "STOP" });
    } catch (_) {
      /* that tab was closed or reloaded: nothing to stop */
    }
  }

  const { settings, display } = result;
  // Store what the user typed (unit + values as shown, 0 stays 0); send seconds and the effective limit.
  const rawMax = Math.max(0, parseInt(els.maxClicks.value, 10) || 0);
  await chrome.storage.local.set({
    ...settings,
    ...display,
    selectors: steps.slice(),
    maxClicks: rawMax,
    running: true,
    finished: false,
    stopReason: "",
    lastBeatAt: Date.now(),
    tabId: tab.id,
  });

  try {
    await sendToTab(tab.id, { type: "START", ...settings });
    chrome.runtime.sendMessage({ type: "STARTED", tabId: tab.id }).catch(() => {});
    updateRunningUI(true);
    const noun = settings.selectors.length > 1 ? "rounds" : "clicks";
    setStatus(`Running — 0 / ${settings.maxClicks} ${noun}`);
    refreshStatus();
  } catch (err) {
    await chrome.storage.local.set({ running: false, finished: false });
    updateRunningUI(false);
    setStatus("Can't run on this page (browser pages and the Web Store are blocked).", true);
  }
}

// Ask the page to enter pick mode for button #index, then close the popup so
// the page is usable. The content script writes the chosen selector into that
// slot of the saved list; it shows up the next time the popup opens.
async function onPick(index) {
  const tab = await getActiveTab();
  if (!tab || tab.id == null) {
    setStatus("No active tab found.", true);
    return;
  }
  try {
    await saveDraft(); // keep everything typed so far
    await chrome.storage.local.set({ pickIndex: index });
    await sendToTab(tab.id, { type: "PICK_START" });
    window.close();
  } catch (_) {
    setStatus("Can't pick on this page (browser pages and the Web Store are blocked).", true);
  }
}

async function onStop() {
  const { tabId } = await chrome.storage.local.get("tabId");
  const tab = tabId != null ? { id: tabId } : await getActiveTab();

  await chrome.storage.local.set({ running: false, finished: false });
  if (tab && tab.id != null) {
    try {
      await chrome.tabs.sendMessage(tab.id, { type: "STOP" });
    } catch (_) {
      /* content script not present — nothing to stop */
    }
  }
  chrome.runtime.sendMessage({ type: "STOPPED" }).catch(() => {});
  updateRunningUI(false);
  els.progress.classList.add("hidden");
  setStatus("Stopped.");
}

async function showShortcut() {
  try {
    const commands = await chrome.commands.getAll();
    const cmd = commands.find((c) => c.name === "toggle-clicker");
    els.shortcut.textContent = cmd && cmd.shortcut ? cmd.shortcut : "not set";
  } catch (_) {
    els.shortcut.textContent = "Alt+Shift+C";
  }
}

// If storage says "running" but the page no longer is (reloaded, closed, crashed),
// clear the stale state so Start isn't stuck disabled.
async function reconcile() {
  const { tabId, running } = await chrome.storage.local.get(["tabId", "running"]);
  if (!running) return;
  let alive = false;
  if (tabId != null) {
    try {
      const st = await chrome.tabs.sendMessage(tabId, { type: "GET_STATUS" });
      alive = !!(st && st.running);
    } catch (_) {
      alive = false;
    }
  }
  if (!alive) {
    await chrome.storage.local.set({
      running: false,
      finished: false,
      stopReason: "The page was reloaded, or Chrome put it to sleep, so the run stopped.",
    });
    updateRunningUI(false);
    els.progress.classList.add("hidden");
  }
}

async function init() {
  const stored = await chrome.storage.local.get(Object.keys(DEFAULTS));
  const s = { ...DEFAULTS, ...stored };
  s.maxClicks = Number.isFinite(parseInt(s.maxClicks, 10)) ? Math.max(0, parseInt(s.maxClicks, 10)) : 0;
  s.perRound = Math.min(MAX_PER_ROUND, Math.max(1, parseInt(s.perRound, 10) || 1));
  populateForm(s);
  if (s.running) setStatus("Running…");
  else if (s.stopReason) setStatus(s.stopReason, true);

  els.mode.addEventListener("change", updateModeUI);
  els.unit.addEventListener("change", updateUnitUI);
  els.onceEach.addEventListener("change", updateStepUI);
  els.addStep.addEventListener("click", () => {
    if (steps.length >= MAX_STEPS) return;
    steps.push("");
    renderSteps();
    const inputs = els.stepsBox.querySelectorAll(".stepInput");
    if (inputs.length) inputs[inputs.length - 1].focus();
    saveDraft();
  });
  els.startBtn.addEventListener("click", onStart);
  els.stopBtn.addEventListener("click", onStop);

  // Autosave every edit so nothing is lost when the popup closes.
  document.addEventListener("input", saveDraft);
  document.addEventListener("change", saveDraft);

  showShortcut();

  // Keep the popup in sync if the limit is reached, the shortcut is used,
  // or a button is picked while it's open.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    // A selectors change without our own draftNonce came from the page (the picker).
    if (changes.selectors && !changes.draftNonce && Array.isArray(changes.selectors.newValue)) {
      const next = changes.selectors.newValue.map((x) => String(x || ""));
      if (JSON.stringify(next) !== JSON.stringify(steps)) {
        steps = next.length ? next : [""];
        renderSteps();
        setStatus("Button picked.");
      }
    }
    if (changes.running) {
      updateRunningUI(!!changes.running.newValue);
      refreshStatus();
    }
    // Explain why a run stopped on its own (page reloaded, tab closed, etc.).
    if (changes.stopReason && changes.stopReason.newValue && !(changes.running && changes.running.newValue)) {
      setStatus(changes.stopReason.newValue, true);
    }
  });

  // Live counter while the popup is open.
  reconcile().then(refreshStatus);
  setInterval(refreshStatus, 500);
}

init();
