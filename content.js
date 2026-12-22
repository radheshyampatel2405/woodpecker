(() => {
  "use strict";

  // Guard against double injection (declared content script + on-demand inject).
  if (window.__autoClickerLoaded) return;
  window.__autoClickerLoaded = true;

  const DEFAULT_MAX_CLICKS = 50; // used when the limit is 0 / blank — there is no unlimited mode
  const MAX_PER_ROUND = 20;

  // ---------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------
  let running = false;
  let waiting = false; // running, but the button is missing/disabled
  let clickCount = 0; // clicks for one button; completed rounds for several buttons
  let stepIndex = 0; // which button in the sequence is next
  let lastResult = null; // null | "limit" | "stopped"
  let config = null;
  // The script runs in every frame of the page. Only the frame that actually
  // contains the button does any clicking; the others just wait quietly.
  let engaged = false; // this frame has found the button during this run
  let clicked = new WeakSet(); // "click each once" mode: elements already clicked
  let clickedSigs = new Set(); // ...and the rows' text, in case the page rebuilds its list with fresh elements
  let graceStart = 0; // "click each once": when the list first looked finished

  function nextDelayMs() {
    let seconds;
    if (config.mode === "random") {
      const min = Math.min(config.minDelay, config.maxDelay);
      const max = Math.max(config.minDelay, config.maxDelay);
      seconds = min + Math.random() * (max - min);
    } else {
      seconds = config.interval;
    }
    // Never go below 50 ms so a bad value can't freeze the page.
    return Math.max(50, Math.round(seconds * 1000));
  }

  // ---------------------------------------------------------------------
  // Timer. Each round is one setTimeout, re-armed after the click (a
  // recursive timeout chain, not setInterval). The timeout runs inside a
  // Web Worker because Chrome throttles page timers in background tabs to
  // ~1/second (and far less after 5 minutes hidden); worker timers are not
  // throttled that way. If a worker can't be created (e.g. a strict page
  // CSP) it falls back to a normal setTimeout.
  // ---------------------------------------------------------------------
  const WORKER_SRC = `
    let id = null;
    self.onmessage = (e) => {
      const d = e.data || {};
      clearTimeout(id);
      id = null;
      if (d.cmd === "start") id = setTimeout(() => self.postMessage({ gen: d.gen }), d.ms);
    };`;

  let worker = null;
  let workerFailed = false;
  let timerGen = 0; // invalidates stale ticks after a clear/reschedule
  let fallbackId = null;
  let pendingMs = null;

  function getWorker() {
    if (worker || workerFailed) return worker;
    try {
      const url = URL.createObjectURL(new Blob([WORKER_SRC], { type: "text/javascript" }));
      worker = new Worker(url);
      worker.onmessage = (e) => {
        if (e.data && e.data.gen === timerGen) tick();
      };
      worker.onerror = () => {
        workerFailed = true;
        try {
          worker.terminate();
        } catch (_) {}
        worker = null;
        // Re-arm whatever was pending on the plain timer.
        if (running && !waiting && pendingMs !== null && fallbackId === null) {
          fallbackId = setTimeout(tick, pendingMs);
        }
      };
    } catch (_) {
      workerFailed = true;
      worker = null;
    }
    return worker;
  }

  function schedule(ms) {
    clearTimer();
    pendingMs = ms;
    const w = getWorker();
    if (w) w.postMessage({ cmd: "start", ms, gen: timerGen });
    else fallbackId = setTimeout(tick, ms);
  }

  function clearTimer() {
    timerGen += 1;
    pendingMs = null;
    if (worker) worker.postMessage({ cmd: "stop" });
    if (fallbackId !== null) {
      clearTimeout(fallbackId);
      fallbackId = null;
    }
  }

  // Holding a Web Lock helps stop Chrome from freezing a hidden tab.
  const lockName = "woodpecker-" + Math.random().toString(36).slice(2);
  let lockWanted = false;
  let releaseLock = null;

  function acquireKeepAlive() {
    if (lockWanted || !navigator.locks) return;
    lockWanted = true;
    try {
      navigator.locks
        .request(lockName, () => (lockWanted ? new Promise((res) => (releaseLock = res)) : undefined))
        .catch(() => {});
    } catch (_) {
      lockWanted = false;
    }
  }

  // Chrome slows down, and can discard, a hidden tab that is not making sound.
  // A tab that is playing audio is exempt, so while a run is active we play a tone
  // that is far too quiet to hear (gain 0.00001).
  let audioCtx = null;
  let audioOsc = null;
  let audioResumeOn = false;
  const resumeAudio = () => {
    if (audioCtx && audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
  };

  function startAudioKeepAlive() {
    try {
      if (audioCtx) return resumeAudio();
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      audioCtx = new AC();
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      gain.gain.value = 0.00001;
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start();
      audioOsc = osc;
      resumeAudio();
      if (audioCtx.state === "suspended" && !audioResumeOn) {
        // Chrome may need one click on the page before audio can start; the Pick click counts.
        audioResumeOn = true;
        document.addEventListener("pointerdown", resumeAudio, true);
        document.addEventListener("keydown", resumeAudio, true);
      }
    } catch (_) {}
  }

  function stopAudioKeepAlive() {
    if (audioResumeOn) {
      document.removeEventListener("pointerdown", resumeAudio, true);
      document.removeEventListener("keydown", resumeAudio, true);
      audioResumeOn = false;
    }
    try {
      if (audioOsc) audioOsc.stop();
    } catch (_) {}
    try {
      if (audioCtx) audioCtx.close().catch(() => {});
    } catch (_) {}
    audioOsc = null;
    audioCtx = null;
  }

  function releaseKeepAlive() {
    lockWanted = false;
    if (releaseLock) {
      releaseLock();
      releaseLock = null;
    }
  }

  // ---------------------------------------------------------------------
  // Finding and clicking the target
  // ---------------------------------------------------------------------
  function isClickable(el) {
    if (!el || !el.isConnected) return false;
    try {
      if (el.matches(":disabled")) return false;
    } catch (_) {}
    if (el.getAttribute("aria-disabled") === "true") return false;
    if (el.getClientRects().length === 0) return false; // display:none / detached layout
    const cs = getComputedStyle(el);
    return cs.visibility !== "hidden" && cs.display !== "none";
  }

  // First match that is actually clickable (visible and enabled), or null.
  function findTarget(sel = config.selectors[stepIndex]) {
    try {
      const list = document.querySelectorAll(sel);
      for (let i = 0; i < list.length; i++) {
        if (config.onceEach && alreadyClicked(list[i])) continue;
        if (isClickable(list[i])) return list[i];
      }
    } catch (err) {
      console.warn("[Woodpecker] bad selector:", err);
    }
    return null;
  }

  // Identify a button by its row's text, so it is still recognised if the page
  // re-renders the list with brand-new elements. The row is the nearest ancestor
  // that has a sibling row containing another match of the same selector.
  function rowSignature(el) {
    const sel = config.selectors[0];
    let row = el;
    // Checking the neighbours is enough (rows sit next to each other). Looking at
    // every sibling made each click O(rows²), which was ~0.2 s per click on 1,500 rows.
    const isKin = (s, n) => !!s && s.tagName === n.tagName && (s.matches(sel) || !!s.querySelector(sel));
    for (let n = el, depth = 0; n.parentElement && depth < 8; n = n.parentElement, depth++) {
      if (isKin(n.previousElementSibling, n) || isKin(n.nextElementSibling, n)) {
        row = n;
        break;
      }
    }
    if (row === el) return null; // not part of a list of rows: nothing reliable to compare
    const norm = (t) => String(t || "").replace(/\s+/g, " ").trim();
    return norm(row.textContent).slice(0, 300) + "|" + norm(el.textContent).slice(0, 60);
  }

  function alreadyClicked(el) {
    if (clicked.has(el)) return true;
    if (clickedSigs.size === 0) return false;
    const sig = rowSignature(el);
    return sig !== null && clickedSigs.has(sig);
  }

  // Work out the row signature BEFORE clicking (the click may make the page rebuild
  // or remove the row). It is only usable when no other button shares the same text.
  function signatureBeforeClick(el) {
    if (!config.onceEach) return null;
    try {
      const sig = rowSignature(el);
      if (sig === null) return null;
      let same = 0;
      document.querySelectorAll(config.selectors[0]).forEach((m) => {
        if (rowSignature(m) === sig) same += 1;
      });
      return same === 1 ? sig : null;
    } catch (_) {
      return null;
    }
  }

  function rememberClicked(el, sig) {
    clicked.add(el);
    if (sig) clickedSigs.add(sig);
  }

  // "Click each once" mode: true when we already clicked something and every
  // matching button has been clicked (or there are none left at all).
  // A button the page has already disabled (sent in an earlier session) also counts as done.
  // An empty list means the page isn't ready yet, so we keep waiting.
  function isDisabledEl(el) {
    try {
      if (el.matches(":disabled")) return true;
    } catch (_) {}
    return el.getAttribute("aria-disabled") === "true";
  }

  function nothingLeft() {
    if (!config.onceEach) return false;
    let list;
    try {
      list = document.querySelectorAll(config.selectors[0]);
    } catch (_) {
      return false;
    }
    if (list.length === 0) return false;
    for (let i = 0; i < list.length; i++) {
      if (alreadyClicked(list[i]) || isDisabledEl(list[i])) continue;
      return false;
    }
    return true;
  }

  // A realistic click: hover, press, release, click — with coordinates.
  function fullClick(el) {
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    const base = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      clientX: x,
      clientY: y,
      screenX: x + (window.screenX || 0),
      screenY: y + (window.screenY || 0),
      button: 0,
    };
    const ptr = { pointerId: 1, pointerType: "mouse", isPrimary: true };

    el.dispatchEvent(new MouseEvent("mouseover", { ...base, buttons: 0 }));
    el.dispatchEvent(new MouseEvent("mousemove", { ...base, buttons: 0 }));
    el.dispatchEvent(new PointerEvent("pointerdown", { ...base, ...ptr, buttons: 1 }));
    el.dispatchEvent(new MouseEvent("mousedown", { ...base, buttons: 1, detail: 1 }));
    if (typeof el.focus === "function") el.focus({ preventScroll: true });
    el.dispatchEvent(new PointerEvent("pointerup", { ...base, ...ptr, buttons: 0 }));
    el.dispatchEvent(new MouseEvent("mouseup", { ...base, buttons: 0, detail: 1 }));
    el.dispatchEvent(new MouseEvent("click", { ...base, buttons: 0, detail: 1 }));
  }

  // Remember when we last clicked, so the popup can tell when a run has stalled
  // (for example, when Chrome has paused the tab while it was hidden).
  function beat() {
    try {
      chrome.storage.local.set({ lastBeatAt: Date.now() }).catch(() => {});
    } catch (_) {}
  }

  // One round = config.perRound clicks; every click counts toward the limit.
  function doRound(el) {
    for (let i = 0; i < config.perRound; i++) {
      if (i > 0 && !isClickable(el)) break; // button vanished/disabled after a click
      try {
        fullClick(el);
      } catch (err) {
        console.warn("[Woodpecker]", err);
      }
      clickCount += 1;
      if (clickCount >= config.maxClicks) break;
    }
  }

  // ---------------------------------------------------------------------
  // Waiting for a missing/disabled button without busy polling:
  // a MutationObserver wakes us when the DOM changes, plus a slow safety
  // check for changes the observer can't see (e.g. stylesheet toggles).
  // ---------------------------------------------------------------------
  let observer = null;
  let waitCheckTimer = null;
  let waitPollTimer = null;

  function checkWaiting() {
    waitCheckTimer = null;
    if (!running || !waiting) return;
    if (extensionGone()) return;
    if (nothingLeft()) {
      stopWaiting();
      schedule(300); // let tick() apply the short grace period before finishing
      return;
    }
    if (findTarget()) {
      stopWaiting();
      // Resume from the moment it's back: short step delay mid-sequence, normal pacing otherwise.
      schedule(stepIndex > 0 ? config.stepDelayMs : nextDelayMs());
    }
  }

  function queueWaitCheck() {
    if (waitCheckTimer === null) waitCheckTimer = setTimeout(checkWaiting, 100); // coalesce bursts
  }

  // Observer callbacks run even in background tabs, but page timers are throttled
  // there. So check right away (at most every 100 ms) and let a timer catch the tail.
  let lastWaitCheck = 0;
  function onWaitMutation() {
    const now = performance.now();
    if (now - lastWaitCheck >= 100) {
      lastWaitCheck = now;
      checkWaiting();
    } else {
      queueWaitCheck();
    }
  }

  function pollWaiting() {
    waitPollTimer = setTimeout(() => {
      checkWaiting();
      if (waiting) pollWaiting();
    }, 3000);
  }

  function startWaiting() {
    if (waiting) return;
    waiting = true;
    clearTimer();
    observer = new MutationObserver(onWaitMutation);
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["disabled", "class", "style", "hidden", "aria-disabled"],
    });
    pollWaiting();
  }

  function stopWaiting() {
    waiting = false;
    if (observer) observer.disconnect();
    observer = null;
    clearTimeout(waitCheckTimer);
    clearTimeout(waitPollTimer);
    waitCheckTimer = null;
    waitPollTimer = null;
  }

  // ---------------------------------------------------------------------
  // Main loop
  // ---------------------------------------------------------------------
  // After the extension is reloaded or updated, pages keep their old content
  // script, but chrome.runtime.id disappears. Stop instead of clicking forever.
  function extensionGone() {
    let gone = false;
    try {
      gone = !chrome.runtime || !chrome.runtime.id;
    } catch (_) {
      gone = true;
    }
    if (gone) stopLoop();
    return gone;
  }

  function stopLoop() {
    clearTimer();
    stopWaiting();
    releaseKeepAlive();
    stopAudioKeepAlive();
    running = false;
  }

  function limitReached() {
    stopLoop();
    lastResult = "limit";
    // One write for both flags so the badge can't catch a half-updated state.
    chrome.storage.local.set({ running: false, finished: true }).catch(() => {});
    chrome.runtime.sendMessage({ type: "CLICK_LIMIT_REACHED", clickCount }).catch(() => {});
  }

  function tick() {
    fallbackId = null;
    pendingMs = null;
    if (!running) return;
    if (extensionGone()) return; // extension was reloaded/removed: this copy is orphaned

    const el = findTarget();
    if (!el) {
      if (nothingLeft()) {
        // Every button has been clicked once. Wait a moment before finishing, in case
        // the page is just re-drawing its list and new rows are about to appear.
        if (!graceStart) graceStart = Date.now();
        if (Date.now() - graceStart >= 1500) {
          limitReached();
          return;
        }
        schedule(300);
        return;
      }
      graceStart = 0;
      startWaiting(); // missing or disabled: wait for it instead of spinning
      return;
    }
    engaged = true;
    graceStart = 0;

    // One button: every click counts toward the limit.
    if (config.selectors.length === 1) {
      const sig = signatureBeforeClick(el);
      doRound(el);
      beat();
      if (config.onceEach) rememberClicked(el, sig);
      if (clickCount >= config.maxClicks) {
        limitReached();
        return;
      }
      schedule(nextDelayMs());
      return;
    }

    // Several buttons: click the current one, then move to the next.
    // The limit counts finished rounds, so it never stops half-way through a sequence.
    try {
      fullClick(el);
    } catch (err) {
      console.warn("[Woodpecker]", err);
    }
    beat();

    if (stepIndex < config.selectors.length - 1) {
      stepIndex += 1;
      schedule(config.stepDelayMs); // short pause; if the next button isn't there yet, we wait for it
      return;
    }

    stepIndex = 0;
    clickCount += 1;
    if (clickCount >= config.maxClicks) {
      limitReached();
      return;
    }
    schedule(nextDelayMs());
  }

  function startLoop(settings) {
    stopLoop(); // clear any previous run
    const num = (v, fallback) => (Number(v) > 0 ? Number(v) : fallback);
    const list = (Array.isArray(settings.selectors) && settings.selectors.length ? settings.selectors : [settings.selector])
      .map((s) => String(s || "").trim())
      .filter(Boolean);
    if (!list.length) {
      chrome.storage.local.set({ running: false }).catch(() => {});
      return; // nothing to click
    }
    config = {
      selectors: list,
      stepDelayMs: Math.max(
        50,
        Math.round((Number.isFinite(parseFloat(settings.stepDelay)) && parseFloat(settings.stepDelay) >= 0 ? parseFloat(settings.stepDelay) : 1) * 1000)
      ),
      mode: settings.mode === "random" ? "random" : "fixed",
      interval: num(settings.interval, 5),
      minDelay: num(settings.minDelay, 3),
      maxDelay: num(settings.maxDelay, 8),
      // 0 / blank / invalid -> default of 50 clicks.
      maxClicks: Math.max(0, parseInt(settings.maxClicks, 10) || 0) || DEFAULT_MAX_CLICKS,
      // Several buttons, or "click each once": exactly one click per button (never send twice).
      onceEach: list.length === 1 && settings.onceEach === true,
      perRound:
        list.length > 1 || settings.onceEach === true
          ? 1
          : Math.min(MAX_PER_ROUND, Math.max(1, parseInt(settings.perRound, 10) || 1)),
    };
    clickCount = 0; // reset on every START
    stepIndex = 0;
    lastResult = null;
    engaged = false;
    clicked = new WeakSet();
    clickedSigs = new Set();
    graceStart = 0;
    running = true;
    acquireKeepAlive();
    startAudioKeepAlive();
    schedule(nextDelayMs());
  }

  // ---------------------------------------------------------------------
  // Element picker: hover to highlight, click to capture a CSS selector.
  // ---------------------------------------------------------------------
  const PICK_ATTRS = ["data-testid", "data-test", "data-qa", "data-cy", "name", "aria-label", "title"];
  const CLICKABLE = 'button, a, [role="button"], input[type="button"], input[type="submit"], summary';
  const PICK_EVENTS_SWALLOWED = ["mousedown", "mouseup", "pointerdown", "pointerup"];

  let picking = false;
  let pickUi = null;
  let toastEl = null;
  let toastTimer = null;

  function cssEscape(s) {
    return window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/([^\w-])/g, "\\$1");
  }

  function countMatches(sel) {
    try {
      return document.querySelectorAll(sel).length;
    } catch (_) {
      return 0;
    }
  }

  // Skip ids/classes that look auto-generated (long digit runs, hashes, very long).
  function looksGenerated(s) {
    return /\d{4,}/.test(s) || /^[a-f0-9]{8,}$/i.test(s) || s.length > 40;
  }

  // Exact structural path, e.g. "#app > div:nth-of-type(2) > button:nth-of-type(3)".
  function pathSelector(el) {
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && node !== document.documentElement) {
      if (node.id && !looksGenerated(node.id)) {
        parts.unshift("#" + cssEscape(node.id));
        break;
      }
      let part = node.tagName.toLowerCase();
      const parent = node.parentElement;
      if (parent) {
        const same = Array.from(parent.children).filter((c) => c.tagName === node.tagName);
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(node) + 1})`;
      }
      parts.unshift(part);
      node = parent;
    }
    return parts.join(" > ");
  }

  // Shortest reasonably stable selector that matches exactly this element.
  // similar=true (Shift+click while picking): a class-based selector that matches
  // every button of the same kind, e.g. all the "Send" buttons in a list.
  function buildSelector(el, similar = false) {
    const tag = el.tagName.toLowerCase();

    if (similar) {
      const cls = Array.from(el.classList).filter((c) => !looksGenerated(c));
      if (cls.length) return tag + cls.map((c) => "." + cssEscape(c)).join("");
    }

    if (el.id && !looksGenerated(el.id)) {
      const s = "#" + cssEscape(el.id);
      if (countMatches(s) === 1) return s;
    }

    for (const attr of PICK_ATTRS) {
      const v = el.getAttribute(attr);
      if (v && v.length <= 60 && !/[\r\n]/.test(v)) {
        const s = `${tag}[${attr}="${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"]`;
        if (countMatches(s) === 1) return s;
      }
    }

    const classes = Array.from(el.classList).filter((c) => !looksGenerated(c));
    for (const c of classes) {
      const s = `${tag}.${cssEscape(c)}`;
      if (countMatches(s) === 1) return s;
    }
    if (classes.length > 1) {
      const s = tag + classes.map((c) => "." + cssEscape(c)).join("");
      if (countMatches(s) === 1) return s;
    }

    return pathSelector(el);
  }

  function showToast(text) {
    if (!toastEl) {
      toastEl = document.createElement("div");
      toastEl.style.cssText =
        "position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:2147483647;" +
        "pointer-events:none;background:#1f2328;color:#fff;font:13px/1.4 system-ui,sans-serif;" +
        "padding:8px 14px;border-radius:8px;box-shadow:0 4px 14px rgba(0,0,0,.35);" +
        "max-width:90vw;white-space:pre-line;word-break:break-all;text-align:center;";
    }
    toastEl.textContent = text;
    document.documentElement.appendChild(toastEl);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl && toastEl.remove(), 4000);
  }

  function targetAt(x, y) {
    const el = document.elementFromPoint(x, y);
    return el ? el.closest(CLICKABLE) || el : null;
  }

  function swallow(e) {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
  }

  // Picking runs in every frame at once. When one frame finishes (or Esc is
  // pressed) it tells the others through storage so none is left in pick mode.
  function finishPicking() {
    stopPicking();
    chrome.storage.local.set({ pickDone: Date.now() + ":" + Math.random() }).catch(() => {});
  }

  function onPickMove(e) {
    const el = targetAt(e.clientX, e.clientY);
    // Over a frame: let that frame's own copy of this script do the highlighting.
    if (!el || el.tagName === "IFRAME" || el.tagName === "FRAME") {
      pickUi.style.display = "none";
      return;
    }
    const r = el.getBoundingClientRect();
    Object.assign(pickUi.style, {
      display: "block",
      left: r.left + "px",
      top: r.top + "px",
      width: r.width + "px",
      height: r.height + "px",
    });
  }

  function onPickClick(e) {
    swallow(e);
    if (e.detail === 0) return; // keyboard-triggered click has no coordinates
    const el = targetAt(e.clientX, e.clientY);
    if (!el) return;
    if (el.tagName === "IFRAME" || el.tagName === "FRAME") return;
    const selector = buildSelector(el, e.shiftKey);
    const matches = countMatches(selector);
    finishPicking();
    // Put the pick into the slot the popup asked for (button 1, 2, 3 …).
    chrome.storage.local
      .get(["selectors", "pickIndex"])
      .then(({ selectors, pickIndex }) => {
        const arr = Array.isArray(selectors) ? selectors.map((x) => String(x || "")) : [];
        const i = Number.isInteger(pickIndex) && pickIndex >= 0 ? pickIndex : 0;
        while (arr.length <= i) arr.push("");
        arr[i] = selector;
        return chrome.storage.local.set({ selectors: arr, selector: arr[0] });
      })
      .catch(() => {});
    // A class-based selector (Shift+click) can match more than the buttons you meant.
    showToast(
      `Selector saved (matches ${matches} button${matches === 1 ? "" : "s"} in this frame):\n${selector}\nOpen the extension to continue.`
    );
  }

  function onPickKey(e) {
    if (e.key === "Escape") {
      swallow(e);
      finishPicking();
      showToast("Picking cancelled.");
    }
  }

  function startPicking() {
    if (picking) return;
    picking = true;
    clearTimeout(toastTimer);
    if (toastEl) toastEl.remove();

    pickUi = document.createElement("div");
    pickUi.style.cssText =
      "position:fixed;z-index:2147483646;pointer-events:none;display:none;box-sizing:border-box;" +
      "border:2px solid #1a7f37;background:rgba(26,127,55,.18);border-radius:3px;";
    document.documentElement.appendChild(pickUi);

    if (window === window.top) {
      showToast("Click the button you want to auto-click\nShift+click = all similar buttons (lists)\nEsc to cancel");
      clearTimeout(toastTimer); // keep the hint visible while picking
    }

    document.addEventListener("mousemove", onPickMove, true);
    document.addEventListener("click", onPickClick, true);
    document.addEventListener("keydown", onPickKey, true);
    PICK_EVENTS_SWALLOWED.forEach((t) => document.addEventListener(t, swallow, true));
  }

  function stopPicking() {
    if (!picking) return;
    picking = false;
    document.removeEventListener("mousemove", onPickMove, true);
    document.removeEventListener("click", onPickClick, true);
    document.removeEventListener("keydown", onPickKey, true);
    PICK_EVENTS_SWALLOWED.forEach((t) => document.removeEventListener(t, swallow, true));
    if (pickUi) pickUi.remove();
    pickUi = null;
    if (toastEl) toastEl.remove();
  }

  // ---------------------------------------------------------------------
  // Messaging
  // ---------------------------------------------------------------------
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg.type !== "string") return;

    if (msg.type === "START") {
      startLoop(msg);
      sendResponse({ ok: true });
    } else if (msg.type === "STOP") {
      const wasRunning = running;
      stopLoop();
      if (wasRunning) lastResult = "stopped";
      sendResponse({ ok: true, clickCount });
    } else if (msg.type === "GET_STATUS") {
      // Every frame hears this and the first answer wins, so the frame doing the
      // work answers first: engaged/finished frame, then idle-but-running, then the rest.
      const delay = engaged || clickCount > 0 || lastResult === "limit" ? 0 : running ? 40 : 80;
      const reply = () => ({
        running,
        waiting,
        clickCount,
        maxClicks: config ? config.maxClicks : 0,
        perRound: config ? config.perRound : 1,
        steps: config ? config.selectors.length : 1,
        step: stepIndex + 1,
        finished: lastResult === "limit",
        timer: worker ? "worker" : "main",
        onceEach: !!(config && config.onceEach),
        // "running" = Chrome lets this page keep going in the background;
        // "suspended" = it's waiting for one click on the page (see startAudioKeepAlive).
        audio: audioCtx ? audioCtx.state : "none",
      });
      if (delay === 0) sendResponse(reply());
      else setTimeout(() => sendResponse(reply()), delay);
      return true; // answer may be asynchronous
    } else if (msg.type === "PICK_START") {
      startPicking();
      sendResponse({ ok: true });
    } else if (msg.type === "PICK_CANCEL") {
      stopPicking();
      sendResponse({ ok: true });
    }
  });

  // If the popup/background flips running to false, halt this tab's loop.
  // ---------------------------------------------------------------------
  // Diagnostics: Chrome's Page Lifecycle "freeze" / "resume" events tell us
  // when it paused this page. A frozen page can't finish a write, so we only
  // record the pause on "resume", when the page is running again. The popup
  // uses this to explain a stall instead of guessing.
  // ---------------------------------------------------------------------
  let frozenAt = 0;
  document.addEventListener("freeze", () => {
    frozenAt = Date.now();
  });
  document.addEventListener("resume", () => {
    if (!frozenAt) return;
    const frozenFor = Date.now() - frozenAt;
    frozenAt = 0;
    if (!running) return;
    try {
      chrome.storage.local.set({ lastFrozenFor: frozenFor, lastResumeAt: Date.now() }).catch(() => {});
    } catch (_) {}
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.running && changes.running.newValue === false && running) {
      stopLoop();
      lastResult = "stopped";
    }
    if (changes.pickDone) stopPicking();
  });
})();
