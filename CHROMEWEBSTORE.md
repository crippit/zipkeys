# Chrome Web Store Listing — Zip Captions Companion Add-On

**Last Updated:** 2026-12-30  
**Version:** 4.0.0  
**Manifest Version:** 3

## Store Listing Copy

### Short Description (<= 132 chars)
Connects Bitfocus Companion and Stream Deck buttons to Zip Captions for live caption, translation, PiP, and window control.

### Detailed Description
Zip Captions Companion Add-On links your Zip Captions browser tab to Bitfocus Companion so you can control live captioning from a Stream Deck or Companion web panel — either on the same computer or across your local network (such as CompanionPi).

Key capabilities:
- Start, stop, pause, resume, and clear live captions in any Zip Captions interface language.
- Control live on-device translation: turn translation on or off, switch display modes (split, translated only, original only), choose among 17 target languages, change split orientation, and swap caption panes.
- Switch Document Picture-in-Picture feed content (original, translated, or split) and return captions to the main window.
- Adjust text size, line height, history length, and text flow direction.
- Manage your Zip Captions browser tab and window: focus, open, reload, navigate views, toggle window fullscreen, or pop captions out into a clean window.
- View live status feedback in Companion, including recognition state, live audio level meter, active captions (original and translated separately), translation model download status, Picture-in-Picture state, OBS indicator, broadcast join code, and connected viewer count.
- Start, toggle, or end Zip Captions broadcasts (including room selection and join-code control).
- Configure Companion protocol (`ws` or `wss`), host/IP, port, and pinned tab directly from the extension toolbar popup.

## Permissions Justification

| Permission | Plain-English Justification |
| :--- | :--- |
| `tabs` | Detects open Zip Captions tabs, displays their titles and active route in the extension popup so users can pin a tab, and lets Companion focus, open, reload, or navigate the chosen tab. |
| `storage` | Saves the user's Companion server host, port, protocol, and pinned tab locally, and keeps temporary connection status available while the extension wakes up. |
| `alarms` | Checks periodically whether the connection to Bitfocus Companion has dropped so it automatically reconnects after browser inactivity or Companion restarts. |
| `scripting` | Automatically re-attaches the Zip Captions bridge to already-open Zip Captions tabs after installing, updating, or reloading the extension so controls work immediately without refreshing the page. |
| `https://zipcaptions.app/*` (host permission) | Enables the extension to read live caption status and trigger buttons inside the user's open Zip Captions tab. |
| `http://localhost/*`, `http://127.0.0.1/*`, `https://*.zipcaptions.app/*` (optional host permissions) | Reserved for future optional support of local or staging Zip Captions deployments when explicitly enabled by the user. |

## Privacy & Data Use

- **No analytics, tracking, or advertising.**
- **No developer-operated or third-party servers.** Communication occurs only between the user's Zip Captions tab and the Companion WebSocket address configured by the user (defaults to `ws://localhost:8082/`).
- Caption text and status fields are sent only to the user's configured Companion host for live button feedback and variables; whether that traffic stays on a local network or reaches a remote or cloud host depends on the Companion host the user configures. Nothing is sent to Zip Solutions.

## Assets

- `icons/16.png` (16×16)
- `icons/48.png` (48×48)
- `icons/128.png` (128×128)
- Refresh Chrome Web Store screenshots (1280×800 or 640×400) to show the new v4.0 toolbar popup.

## Version History

- **4.0.0 (2026-12-30):** Updated for Zip Captions v0.6.x (`data-testid` selectors, Play/Pause fix, Clear Screen, live Translation controls & status, Document PiP observers & feed switch, Start/Toggle/End Broadcast & viewer count, 10 Hz live audio level meter, Display & Window controls, split-pane telemetry). Added toolbar popup for Companion Host/Port/Protocol and tab pinning, `"scripting"` auto-injection, plus reliable automatic reconnection.
- **3.0 (2025-06-25):** Added caption word sync and basic running/stopped feedback.
