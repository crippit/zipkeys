# Zip Captions Companion Add-On (`zipkeys`)

Chrome Extension (Manifest V3) bridge between **Bitfocus Companion** (`bitfocus/companion-module-zipsolutions-zipcaptions`) and [Zip Captions](https://zipcaptions.app).

## What's New in v4.0.0

- **Zip Captions v0.6.x support:**
  - Language-agnostic controls using `data-testid` selectors (works in all 11 UI languages, both Web Speech and Azure).
  - Fixed Play/Pause resume (`heroPlayPause`).
  - Added **Clear Screen**, **Translation** controls (enable, mode, 17 target languages, split orientation, swap panes), **Document PiP** feed switching and return-to-window, **Display** adjustments (text size, line height, history lines, text flow), **Start / Toggle / End Broadcast** (with room selection and join-code control), and **Live Audio Level** sampling (~10 Hz peak-hold VU meter telemetry).
  - **Document PiP–aware observers:** Keeps streaming live captions and model download status even while captions float in the Document PiP window.
  - **Split-pane caption telemetry:** Tracks original and translated captions separately while stripping language badges and skipping pending `…` placeholders.
  - **4-state recognition status:** `running`, `paused`, `stopped`, and `error`.
  - **Stored settings telemetry:** Reads exact language, dialect, translation, display, theme, font, OBS feed, shortcuts (including `togglePipShortcut`), and transcription state from `localStorage['settings']`.
- **Extension-only superpowers:**
  - Toolbar popup for configuring Companion **Protocol (`ws`/`wss`)**, **Host/IP** (enables remote CompanionPi rigs on the LAN), and **Port** (default `8082`).
  - Smart tab targeting + manual tab pinning when multiple Zip Captions tabs are open.
  - Programmatic **Window Fullscreen**, **Chromeless Popout / Dock**, **Focus / Open** (restoring minimized windows and optionally blurring active inputs for hotkey prep), **Navigate**, and **Reload Tab** controls.
  - Resilient MV3 reconnection using `chrome.alarms` and `chrome.storage`.
- **Protocol v2 with backward compatibility:** Speaks structured v2 JSON while continuing to accept legacy `TOGGLE_LISTEN` and `PLAY_PAUSE` commands from Companion v1.1.0.

![Live Control](https://github.com/crippit/zipkeys/blob/main/images/01-screenshot-live-control-1280x800.png)
![Picture in Picture Control](https://github.com/crippit/zipkeys/blob/main/images/02-screenshot-popup-setup-1280x800.png)
![Translation Control](https://github.com/crippit/zipkeys/blob/main/images/03-screenshot-translation-split-1280x800.png)
![Picture in Picture Display](https://github.com/crippit/zipkeys/blob/main/images/04-screenshot-pip-display-1280x800.png)
![Broadcast Control](https://github.com/crippit/zipkeys/blob/main/images/05-screenshot-broadcast-feedback-1280x800.png)


## Browser Security Notes

Chrome requires a direct user interaction to open a Document PiP window, enter DOM fullscreen, or trigger a first-time Chrome Translator language-pack download. Closing PiP, switching PiP feeds, exiting fullscreen, switching already-downloaded translation pairs, and toggling **Window Fullscreen** (`chrome.windows.update`) all work directly from Companion. The Companion module v1.2+ also includes a one-button **Document PiP: Open / Close / Toggle** action that uses `togglePipShortcut` syncing and `tab_focus` (`blurActiveElement: true`) to trigger the real OS shortcut locally when Companion and Chrome run on the same machine.

## Development & Tests

```bash
node --test test/dom-bridge.test.js
node --check background.js
node --check content.js
node --check lib/dom-bridge.js
node --check popup.js
```
