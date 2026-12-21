# Woodpecker

*Woodpecker taps the button for you, again and again, so you don't have to.*

A Manifest V3 Chrome extension that automatically clicks a button on a web page, at a fixed or random time, with a click limit. It also works for buttons inside iframes and for lists such as "one Send button per row".

> **Use responsibly.** Automated clicking, especially sending email, may be restricted by a website's terms or by your organisation's policies. Always test with a small limit first.

| Pick a button on the page | Single button, random 1 to 5 minutes | Ordered sequence of buttons |
|---|---|---|
| ![Picker](docs/picker.png) | ![Single button](docs/popup-single.png) | ![Sequence](docs/popup-sequence.png) |

The page in the first screenshot is a demo page, not a real site.

## Features

- **Fixed interval or random range**, in seconds or minutes (for example, a random gap between 1 and 5 minutes).
- **Click limit.** `0` or blank means 50. There is no unlimited mode.
- **Element picker.** Press *Pick*, then click the button on the page. *Shift+click* picks every similar button.
- **Ordered sequence of buttons**, for example "open mail", then "send".
- **Works inside iframes**, including nested cross-origin frames.
- **Click each matching button only once**, for lists (never double-sends).
- **Clicks per round** (single button): several quick clicks, then the wait.
- **Runs in background tabs.** Timers run in a Web Worker, so Chrome doesn't slow them down.
- **Waits for a missing button** without wasting CPU.
- **Live counter** in the popup, **ON / DONE badge** on the icon, and a keyboard shortcut (Alt+Shift+C by default).

## Install (unpacked)

1. Download or clone this repository. Keep all files in **one folder**.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and select the folder that contains `manifest.json`.
4. Pin the extension to the toolbar.

If a managed browser profile blocks unpacked extensions, ask your administrator.

## How to use

1. Open the page and click the extension icon.
2. Press **Pick**, then click the button. Or type a CSS selector yourself, for example `button.cdr-send` (a selector is the button's address on the page, not its text).
3. Choose the timing: fixed interval, or a random min/max range, and the unit.
4. Set **Max clicks**. Start with a small number such as 2.
5. For a list of buttons, tick **Click each matching button only once**.
6. Press **Start**. The icon shows **ON**, then **DONE** when the limit is reached.

### Several buttons in order
Press **+ Add another button** and pick each one. The extension clicks them top to bottom, waits for each to appear, then repeats. The limit counts finished rounds.

## How it works

```
popup.html / popup.js        content.js (in every frame)        background.js
 settings form + Pick   ->   START message: runs the loop   ->  badge ON / DONE
 saves to storage            click -> count -> wait -> repeat    keyboard shortcut
 shows live counter     <-   status replies                      cleanup on reload
```

| File | Role |
|---|---|
| `manifest.json` | Name, permissions, content script (all frames), shortcut |
| `popup.html`, `popup.js` | Settings window, validation, picker button, live status |
| `content.js` | The click loop, element picker and status replies |
| `background.js` | Badge, keyboard shortcut and cleanup when a tab reloads or closes |

**The loop.** On START the counter resets to 0. The script waits a delay, finds the button, clicks it, and adds 1. When the count reaches the limit it stops, sets `running = false`, and sends `CLICK_LIMIT_REACHED`. Each step is a recursive `setTimeout`, not `setInterval`.

**Realistic clicks.** It dispatches the same events a real mouse produces: hover, pointer down, mouse down, pointer up, mouse up, click.

**Frames.** The content script runs in every frame. Only the frame that contains the button does any clicking. Status requests go to all frames and the working frame answers first.

**Once-each mode.** It remembers every button it clicked, both the element and its row text, in case the page rebuilds the list. It finishes when no unclicked button is left. It waits about 1.5 seconds first, in case the list is only being redrawn.

## Testing

The extension was tested in a real Chromium browser, with the extension loaded, using automated Playwright tests. They cover the click limit, the badge, page and extension reloads, the picker with real mouse events, the popup, two-button flows, nested cross-origin iframes, once-each lists (stay enabled, vanish, rebuilt, briefly empty), a strictly sandboxed frame, and a missing button.

## Known limits

- Clicks are synthetic (`isTrusted = false`). A few sites ignore them.
- A sequence of several buttons needs all its buttons in the same frame.
- If a page only changes a row's label (for example to "Sent") and leaves the same button enabled, once-each mode may click that row again. Test with a small limit first.
- A page reload stops the run on purpose.
- Pages such as `chrome://` and the Chrome Web Store can't be automated.
