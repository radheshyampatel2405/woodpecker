# Auto Button Clicker

A Manifest V3 Chrome extension that automatically clicks a button on a web page.

## Features
- Fixed interval or random range (seconds or minutes)
- Click limit (0 = 50; there is no unlimited mode)
- Element picker (Shift+click = all similar buttons)
- Ordered sequence of several buttons (e.g. open mail, then send)
- Works inside iframes, including nested cross-origin frames
- "Click each matching button only once" for lists (e.g. one Send per row)
- Runs in background tabs; live counter; ON / DONE badge; Alt+Shift+C shortcut

## Install (unpacked)
1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and select this folder.
3. Pin the extension, open it on a page, press **Pick** and click the button.

## Files
| File | Role |
|---|---|
| `manifest.json` | Permissions, content script, shortcut |
| `popup.html`, `popup.js` | Settings window |
| `content.js` | Runs in every frame; finds and clicks the button |
| `background.js` | Badge, keyboard shortcut, cleanup |

Use responsibly: automated clicking (especially sending email) may be restricted by a site's terms.
