# Woodpecker: complete guide

Woodpecker is a Chrome and Edge extension (Manifest V3) that clicks a button on a web page for you, at a fixed or random interval, up to a click limit you choose.

> **Use it responsibly.** Automated clicking, especially sending email, may break a website's terms of service or your organisation's policies. Always test on a demo page first and start with a small limit.

---

## 1. What it does

| Feature | What it means |
|---|---|
| Fixed or random timing | Wait a set time, or a random time between a minimum and maximum (for example 1 to 5 minutes). |
| Seconds or minutes | Pick the unit in the popup. |
| Click limit | Stop after N clicks. `0` or blank means **50**. There is no unlimited mode. |
| Element picker | Press **Pick**, then click the button on the page. Shift+click picks every similar button, such as all the "Send" buttons in a list. |
| Sequence of buttons | Add several buttons, for example "Compose" then "Send". They are clicked top to bottom, then the sequence repeats. |
| Clicks per round | For one button, click it several times quickly each round (1 to 20). |
| Click each matching button once | For lists: never click the same row twice, and finish when every button has been clicked. |
| Works inside frames | Buttons inside an iframe (including cross-site frames) are found and clicked. |
| Background tabs | Its timer runs in a Web Worker, so Chrome doesn't slow it down in a hidden tab. |
| Waits for missing buttons | If the button isn't there yet, it waits (using a MutationObserver) and continues when it appears. |
| Live status | The popup shows progress, for example "Running: 3 / 10 clicks". |
| Badge | The toolbar icon shows **ON** while running and **DONE** when the limit is reached. |
| Keyboard shortcut | **Alt+Shift+C** starts or stops the run on the current tab. You can change it at `chrome://extensions/shortcuts`. |

---

## 2. Install it

### Option A: from the repository (developer install)
1. Download the code: https://github.com/radheshyampatel2405/woodpecker → **Code → Download ZIP**, then unzip it.
2. Keep all the files in **one folder**. It must contain `manifest.json` at the top level, with `background.js`, `content.js`, `popup.html`, `popup.js` and `icons/` beside it.
3. Open `chrome://extensions` (or `edge://extensions` in Edge).
4. Turn on **Developer mode**.
5. Click **Load unpacked** and select that folder.
6. Pin the Woodpecker icon to the toolbar.

To update: replace the files with the new ones, then click the **reload** icon on the Woodpecker card.

### Option B: from a store
When it's published, install it from the Edge Add-ons store (or the Chrome Web Store, if you publish there). Store installs update automatically after each approved version.

### Troubleshooting install
- **"The default_popup file doesn't exist":** the `popup.html` file isn't next to `manifest.json`. Keep every file in the same folder.
- **Warnings button:** read it; it usually points to a missing file or an invalid manifest entry.
- **Blocked by policy:** on a managed profile, an administrator may need to allow developer extensions.

---

## 3. How to use it (step by step)

### Single button
1. Open the page that has the button (use `docs/demo.html` to practise).
2. Click the Woodpecker icon.
3. Press **Pick**, then click the button on the page. The selector fills in (for example `button.cdr-send`).
4. Choose **Fixed interval** or **Random range**, and the unit (seconds or minutes).
5. Enter **Interval** (or **Min** and **Max**).
6. Set **Max clicks**. Start with **2**.
7. Press **Start**. The toolbar shows **ON**, then **DONE** when finished.
8. Press **Stop** at any time.

### A list of buttons (for example "Send" in every row)
1. Press **Pick**, then **Shift+click** one button. The selector matches all similar buttons.
2. Tick **Click each matching button only once**. This prevents the same row being clicked twice.
3. Set **Max clicks** to the number of rows you want to process, or leave it at 0 (50).
4. Start with a small number, check the result, then continue.

### A sequence of buttons (for example "Compose" then "Send")
1. Pick the first button, then press **+ Add another button** and pick the second.
2. Set **Wait between buttons** (for example 2 seconds).
3. Set the **Interval** between rounds.
4. Set **Max rounds**. Each round clicks all buttons in order.

### Keyboard shortcut
- **Alt+Shift+C** starts the run with the saved settings on the current tab, and stops it if it's already running.
- You must pick a button in the popup first.

---

## 4. Settings reference

| Setting | Default | Notes |
|---|---|---|
| Buttons | empty | CSS selector(s). Use Pick, or type a selector such as `button.cdr-send`. |
| Mode | Fixed | Fixed interval, or random range. |
| Unit | Seconds | Seconds or minutes. The values are converted internally. |
| Interval | 5 | Used in fixed mode. Must be greater than 0. |
| Min / Max | 3 / 8 | Used in random mode. Min must not exceed Max. |
| Max clicks | 0 (= 50) | Number of clicks, or completed rounds with several buttons. |
| Clicks per round | 1 | 1 to 20. Ignored for several buttons or once-each mode. |
| Wait between buttons | 1 s | Only for sequences. |
| Click each once | off | Only for a single button. |

---

## 5. How it works (plain English)

1. **Popup** (`popup.html`, `popup.js`): you set the options. It checks them, saves them to `chrome.storage.local`, and sends a `START` message to the page.
2. **Content script** (`content.js`): runs inside the page (and every frame in it). On `START` it resets the counter and starts a loop.
3. **The loop:** wait the delay, find the button with your selector, click it, add 1 to the counter, and schedule the next round. When the counter reaches the limit, it stops and reports `CLICK_LIMIT_REACHED`.
4. **Background** (`background.js`): shows the ON/DONE badge, handles the keyboard shortcut, and cleans up when a tab reloads or closes.

### Why it's built this way
- **Recursive `setTimeout`, not `setInterval`:** each round schedules the next, so timing never piles up.
- **Web Worker timer:** Chrome throttles page timers in background tabs; worker timers are not throttled that way.
- **Realistic click events:** it sends hover, pointer down, mouse down, focus, pointer up, mouse up and click, with coordinates, because many sites ignore a bare `.click()`.
- **MutationObserver for waiting:** no busy polling. It reacts only when the page changes.
- **Frames:** the script runs in every frame. Only the frame that contains the button clicks. Status answers come from the working frame.
- **Once-each memory:** it remembers each clicked element and its row text, in case the page rebuilds the list. It waits 1.5 seconds before finishing, in case the list is being redrawn.
- **Reload safety:** after an extension reload, old page copies stop clicking. A page reload stops the run.

---

## 6. Code map

| File | Lines (approx.) | Contents |
|---|---|---|
| `manifest.json` | 40 | Name, version, permissions (`storage`, `activeTab`, `scripting`), `<all_urls>`, content script with `all_frames`, shortcut, icons. |
| `popup.html` | 160 | Settings form, styles, the once-each checkbox. |
| `popup.js` | 460 | Form handling, validation, saving drafts, Start/Stop, live status, Pick. |
| `content.js` | 720 | Loop, timer, waiting, once-each logic, picker, messages. |
| `background.js` | 190 | Badge, shortcut, cleanup, tab checks, fallback injection. |

### Key pieces of code

**Limit and defaults** (`content.js`):
```js
const DEFAULT_MAX_CLICKS = 50; // 0 / blank -> 50, there is no unlimited mode
const MAX_PER_ROUND = 20;
```

**The recursive timer** (`content.js`, simplified):
```js
function tick() {
  if (!running) return;
  const el = findTarget();            // first visible, enabled match
  if (!el) { startWaiting(); return; } // wait for it, don't spin
  doRound(el);                         // clicks, counts each click
  if (clickCount >= config.maxClicks) { limitReached(); return; }
  schedule(nextDelayMs());             // next round, after a random or fixed delay
}
```

**Realistic click** (`content.js`, simplified):
```js
el.dispatchEvent(new MouseEvent("mouseover", base));
el.dispatchEvent(new PointerEvent("pointerdown", { ...base, ...ptr }));
el.dispatchEvent(new MouseEvent("mousedown", base));
el.focus?.({ preventScroll: true });
el.dispatchEvent(new PointerEvent("pointerup", { ...base, ...ptr }));
el.dispatchEvent(new MouseEvent("mouseup", base));
el.dispatchEvent(new MouseEvent("click", base));
```

**Once-each check** (`content.js`, simplified):
```js
function alreadyClicked(el) {
  if (clicked.has(el)) return true;          // same element
  const sig = rowSignature(el);               // row text, if unique
  return sig !== null && clickedSigs.has(sig); // same row after a re-render
}
```

**Status answered by the working frame** (`content.js`, simplified):
```js
const delay = engaged || clickCount > 0 || lastResult === "limit" ? 0 : running ? 40 : 80;
// the frame that is doing the work replies first; the first answer wins
```

**Starting the run** (`popup.js`, simplified):
```js
await chrome.storage.local.set({ ...settings, running: true, finished: false, tabId });
await chrome.tabs.sendMessage(tab.id, { type: "START", ...settings });
```

The complete source is in the repository: https://github.com/radheshyampatel2405/woodpecker

---

## 7. Testing

The project was tested in a real Chromium browser with the extension loaded, using automated Playwright tests. They cover:

- the click limit and the DONE badge;
- the badge across 25 quick runs;
- page reload and extension reload;
- the picker with real mouse events, including Shift+click and Esc;
- the popup flow, including the saved form;
- a two-button sequence;
- nested, cross-site iframes;
- once-each lists that stay enabled, vanish, are rebuilt, or briefly empty;
- a strictly sandboxed frame;
- a missing button.

To test it yourself, open `docs/demo.html` in Chrome, load the extension, and follow section 3.

---

## 8. Known limits

- Clicks are synthetic (`isTrusted = false`). A few sites ignore them.
- A sequence of buttons must be in the same frame.
- If a page only changes a row's label (for example to "Sent") and keeps the button enabled, once-each mode may click it again. Test with a small limit first.
- A page reload stops the run.
- Browser pages (`chrome://`, the Web Store, Edge add-ons pages) can't be automated.
- Some sites detect automation and block it. Respect their rules.

---

## 9. Responsible use

- Test on `docs/demo.html` first.
- Use a small limit (for example 2) on the real site, and check the result before you continue.
- Don't use it to send unsolicited messages or email people who haven't agreed to it.
- Check your company's policies and the site's terms before automating anything.

---

## 10. Making a YouTube video

### Video plan (about 6 to 8 minutes)

| Time | Scene | What to show | What to say (summary) |
|---|---|---|---|
| 0:00 | Hook | A list of 20 Send buttons, and your hand getting tired. | "Clicking the same button 20 times is boring. Here's how to let your computer do it." |
| 0:20 | What it is | The popup and the demo page side by side. | Name, one-line purpose, and the safety note. |
| 0:50 | Install | `chrome://extensions`, Developer mode, Load unpacked, pin the icon. | Keep all files in one folder. |
| 1:40 | Pick a button | Press Pick, click a button; show the selector. | "A selector is the button's address." |
| 2:20 | Single button | Fixed interval, Max clicks 3, Start, show the counter and DONE. | Explain the limit and the default of 50. |
| 3:10 | Random timing | Random range in minutes, show the status. | "Random gaps look more natural." |
| 4:00 | A list | Shift+click, tick "Click each matching button only once", run on the demo page. | Show that no row is clicked twice. |
| 5:00 | Sequence | Two buttons, wait between them. | "Compose, then Send." |
| 5:45 | Shortcut and stop | Alt+Shift+C, Stop. | How to stop it at any time. |
| 6:15 | Safety | Show the limit warning and the terms. | Test first, use small limits, respect the site's rules. |
| 6:45 | Outro | Link to GitHub and the store. | Subscribe, ask questions in the comments. |

### Shot-by-shot checklist
1. Record at 1920×1080. Zoom into the popup when you use it.
2. Use the demo page, not a real client site.
3. Turn off notifications and close unrelated tabs.
4. Show each step before you explain it.
5. Blur any real names or email addresses.

### Title ideas
- "Auto-click any button in Chrome and Edge (free extension)"
- "I built a free extension that clicks buttons for me"
- "Stop clicking the same button: Woodpecker extension tutorial"

### Description (paste into YouTube)
```
Woodpecker is a free Chrome and Edge extension that clicks a button on a web page for you, at a fixed or random interval, up to a limit you set.

Download and code: https://github.com/radheshyampatel2405/woodpecker

Chapters:
0:00 Intro
0:20 What it is
0:50 Install
1:40 Pick a button
2:20 Single button
3:10 Random timing
4:00 A list of buttons
5:00 A sequence of buttons
5:45 Shortcut and stop
6:15 Safety

Use it responsibly. Automated clicking, especially sending email, may break a website's terms. Test on a demo page first.
```

### Tags
chrome extension, edge extension, auto clicker, browser automation, javascript, manifest v3, tutorial, productivity

### Thumbnail
- The bird logo on the left, a bold title ("Auto-click buttons") on the right, and a bright orange accent.
- Keep the text to 3 to 4 words so it reads on a phone.
- Use the thumbnail images in `store/` as a starting point.

### Video checklist before publishing
- [ ] The demo ran with a small limit, and the DONE badge showed.
- [ ] No real client data or email addresses are visible.
- [ ] The chapters match the timestamps.
- [ ] The description links to the repository.
- [ ] The safety note is in the video and the description.

---

## 11. Changelog (highlights)

- **1.4.6:** new bird logo for the store and toolbar icons.
- **1.4.5:** toolbar and store icons; store images.
- **1.4.4:** shortened the manifest description for Edge validation.
- **1.4.3:** renamed to Woodpecker.
- **1.4.2:** popup files moved next to `manifest.json`.
- **1.4.1:** click each matching button only once; a re-rendered list is recognised; a short wait before finishing.
- **1.4.0:** works inside frames, including nested cross-site frames; Shift+click picks similar buttons.
- **1.3.x:** the badge, reload handling, the picker and the popup were stabilised, and the test suite was added.

---

## 12. License

Apache License 2.0. See `LICENSE`.
