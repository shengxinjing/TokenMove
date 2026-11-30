<p align="center">
  <img src="./assets/banner.svg" alt="TokenMove - Burn tokens, move your body." width="860" />
</p>

<p align="center">
  <strong>Burn tokens, move your body.</strong><br />
  Non-blocking movement reminders for AI coding developers - triggered by AI token usage, active-time intervals, or manual check-ins, verified locally with offline MediaPipe Pose.
</p>

<p align="center">
  <strong>English</strong> | <a href="./README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Node-%3E%3D22-339933?style=flat-square" alt="Node >= 22" />
  <img src="https://img.shields.io/badge/Agents-Never%20Blocked-2EE6A6?style=flat-square" alt="Never Blocks Agents" />
  <img src="https://img.shields.io/badge/Camera-100%25%20Local%20Offline-38BDF8?style=flat-square" alt="100% Local Offline" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-94A3B8?style=flat-square" alt="MIT License" /></a>
</p>

---

## Why TokenMove?

When coding with Claude Code, Codex, OpenCode, or Cursor, it is easy to sit still for hours inside the loop of "delegate task -> wait for generation -> review diff -> delegate next task":

- **Plain timers** ignore whether you are locked, away, or deep in flow and quickly get dismissed.
- **Hard agent gates** that block tool loops or reject gateway calls feel disruptive and get uninstalled within days.
- **Passive notifications** without a quick movement check-in turn into background noise.

**TokenMove** turns your active AI coding work into a calm movement loop: when your virtual token meter or active-time interval fills up (or whenever you feel like moving proactively), you take 30-45 seconds to complete a quick desk or full-body exercise verified in your local browser with MediaPipe Pose. **Your coding agents are never blocked, slowed down, or polluted.**

---

## Three Non-Negotiable Principles

1. **Never interrupt or pollute any coding agent**: Never reject gateway requests, never return blocking hook exit codes (such as exit code `2`), never delay prompt submission, and never write reminder text to stdout/stderr or model context.
2. **100% local, offline camera and pose verification**: All MediaPipe WASM binaries and the `.task` model file are served locally from `http://127.0.0.1:<port>` with CSP `connect-src 'self'`. Video frames and pose landmarks never leave browser memory, and every camera track stops immediately on completion, cancel, tab switch, timeout, or error.
3. **Fair accounting with zero phantom debt**: Only active time at your computer counts. Screen lock, sleep, restarts, overnight runs, and AFK time add zero debt. Bursting millions of tokens across parallel subagents caps the meter at `100%` and creates at most **one** due break.

---

## How It Works

```mermaid
flowchart LR
    A["Coding Agents (Claude Code / Codex / OpenCode)"] -->|"Normal dev usage"| M["Magpie Gateway (optional, WIP, 127.0.0.1:3425)"]
    A -.->|"Silent async hook (task-start signal only)"| D["TokenMove Daemon (127.0.0.1:4193)"]
    M -->|"GET /v1/magpie/usage/requests?cursor=..."| D
    T["Active-Time Timer (30m default) / Manual Trigger"] --> D
    D -->|"Due / Throttled follow-up (presence re-checked)"| N["Desktop Notification (macOS / Windows / Linux)"]
    N -->|"User click"| W["Local Pose Studio (127.0.0.1:4193)"]
    W -->|"100% offline MediaPipe Pose check"| W
    W -->|"Idempotent break completion"| D
```

---

## Requirements

- **Node.js `>= 22.0.0`**
- **Platform (macOS, Windows, and Linux)**:
  - **Pose Studio (`tokenmove` / `tokenmove studio`)**: Runs on **macOS, Windows, and Linux** in any modern desktop browser with webcam access (`http://127.0.0.1:4193`).
  - **macOS**: Native lock/HID idle + display-awake detection (`ioreg`), optional `swiftc` + `codesign` interactive notifications (`Move` / `Snooze 30m`) with `osascript` fallback, `open` browser launch, and POSIX silent hooks.
  - **Windows (10/11)**: Zero-certificate single persistent hidden PowerShell Win32 helper (`WTSInfoEx` lock/session state, `GUID_SESSION_DISPLAY_STATUS` display power, rollover-safe `GetLastInputInfo`, and non-modal WinForms tray balloon clicking directly to local Studio), `rundll32.exe` browser launch, `cmd.exe`-safe silent hooks, and NTFS retry-safe atomic writes. If restricted by enterprise policy (Constrained Language Mode / App Control / Defender), automatically degrades to `manual-fallback` without blocking or crash-looping.
  - **Linux**: GNOME Wayland (`loginctl` + Mutter `IdleMonitor` / `ScreenSaver` / `DisplayConfig`) and X11 (`xprintidle` + DPMS + `loginctl`) presence detection, D-Bus `org.freedesktop.Notifications` with `notify-send` fallback, `xdg-open` browser launch, and POSIX silent hooks. Headless or unsupported Wayland compositors (such as Sway/Hyprland) automatically degrade to `manual-fallback` rather than emitting phantom AFK reminders.
- **No external services required**: Works completely offline out of the box. Magpie and agent hooks are **optional** (Magpie gateway integration is currently **WIP**; see [Roadmap and Next Steps](#roadmap-and-next-steps)).

---

## Installation

### Option 1: Install globally via npm (Recommended)

```bash
npm install -g tokenmove
```

> Installing globally is recommended if you run the background daemon or install Claude Code / Codex hooks, because hooks reference a permanent CLI path.

### Option 2: Try Pose Studio with zero install

```bash
npx tokenmove
```

### Option 3: Run from source

```bash
git clone https://github.com/shengxinjing/TokenMove.git
cd TokenMove
npm install
npm run build
npm link   # Optional: exposes the `tokenmove` command globally
```

---

## Usage Guide

Pick the workflow that matches how you work. You can switch modes at any time without restarting.

### 1. Try Pose Studio Right Away (No Daemon, No Magpie)

```bash
tokenmove
```

Running bare `tokenmove` starts the local offline server at `http://127.0.0.1:4193` and opens your browser immediately (if a local TokenMove daemon or Studio is already running on that port, it opens the running page directly):

- **8 built-in desk & active exercises**: Grouped into 6 zero-chair-movement desk warm-ups and 2 active/space moves in the right-hand 2-column grid; click **Start** to grant video-only camera permission (`audio: false`).
- **Switch exercises anytime**: You can switch directly between exercises while the camera is active without restarting the session or re-granting permission.
- **Real-time visual & offline audio coaching**: Includes 5-tone posture status feedback, on-body target guide lines, a top-right virtual reference figure (plus an interactive 8-direction "米" stroke guide for Neck Letter "米"), gentle procedural background music, and pre-bundled offline Doubao Chinese voice prompts and rep cheers (toggleable anytime via the **配乐** / **语音** pills in the top bar).
- **Automatic camera release**: Camera tracks stop immediately when you finish, cancel, switch tabs, or time out.
- **Mobile Web & PWA support**: Responsive portrait camera framing (`3 / 4` portrait fallback and dynamic video aspect ratio), front/rear camera toggle (`切换镜头`), Screen Wake Lock during active workouts, synchronous iOS Safari WebAudio unlock, and a standalone PWA `manifest.webmanifest`.
- **Static HTTPS web export**: Run `npm run build:web` to export a self-contained static bundle into `docs/studio/` (with Cloudflare Pages `docs/_headers` enforcing `connect-src 'self'` and `Permissions-Policy: camera=(self), microphone=()`) so phones can run Pose Studio directly over HTTPS without a local Node daemon.
- **Framing debug view**: Append `?debug=1` (`http://127.0.0.1:4193/?debug=1`) to inspect live pose angles and detection metrics if you want to tune your camera setup.

### 2. Fixed Active-Time Interval Reminders (Default Daily Mode, No Magpie Needed)

Running `tokenmove daemon` starts in **30-minute active-time `interval` mode** by default - zero Magpie configuration required:

```bash
# Start the daemon (defaults to 30-minute active-time interval mode)
tokenmove daemon

# Or customize the interval explicitly (e.g., 45 active minutes)
tokenmove daemon --interval 45 --mode interval
```

Adjust the schedule, check status, or snooze anytime from the terminal (works whether the daemon is running or offline for `interval`):

```bash
tokenmove interval                  # Show current trigger mode and remaining time
tokenmove interval 30               # Remind every 30 active minutes (switches to interval mode)
tokenmove interval 45 --mode hybrid # Remind when token limit OR 45 active minutes hits first
tokenmove interval off              # Disable timer and return to token-only mode

tokenmove status                    # Check current phase, timer, and stats (--json supported)
tokenmove snooze --minutes 30       # Snooze a due break (default: 30 minutes)
```

You can also change the mode (`token` / `interval` / `hybrid`) and interval (`15m`, `30m`, `45m`, `60m` presets or custom `1-240` minutes) live inside the Studio UI's **提醒节奏** (Reminder Schedule) panel. Settings are saved atomically to `~/.tokenmove/config.json`.

- **Fair active-time counting across macOS, Windows, and Linux**:
  - Time accumulates only while your screen is unlocked, awake, and you have real input activity. Trailing idle time right before you step away is excluded instead of falsely credited.
  - Stepping away for a verified natural break of **15+ continuous minutes** (`naturalBreakResetMs`, configurable or set to `null`/`0` to disable) automatically resets the active timer so you are not nagged right when you return. Unknown probe states never falsely reset progress.
  - Before firing any desktop reminder, the daemon performs a fresh presence re-check so notifications never pile up while you are AFK.
  - If OS presence probes are unavailable or restricted (for example Windows enterprise policy or an unsupported Linux Wayland compositor), TokenMove cleanly enters `manual-fallback` (shown in `tokenmove status` and Studio) without crashing or firing phantom AFK reminders.
- **(Optional, macOS) Native interactive notifications**: Build the local notification helper to get **Move** and **Snooze 30m** buttons directly on macOS alerts (requires Xcode Command Line Tools `swiftc`; otherwise falls back to `osascript`):
  ```bash
  tokenmove notifier build
  tokenmove notifier authorize
  ```

### 3. Proactive / Manual Exercise Check-In (Move Whenever You Want)

You never have to wait for a reminder to exercise:

- **From Studio UI**: Open `http://127.0.0.1:4193` while idle and click **主动开始运动** (Start Exercise Proactively). Finishing resets the current token meter and interval timer. Canceling mid-session, switching tabs, or timing out creates **zero** phantom debt.
- **From Terminal**:
  ```bash
  tokenmove move             # Trigger a break immediately and open Studio
  tokenmove move --no-open   # Trigger a break and print the Studio URL only
  tokenmove move --notify    # Trigger a break and also send a desktop notification
  ```
  (`tokenmove check` and `tokenmove trigger` are aliases for `tokenmove move`.)

### 4. Coding Agent Hooks (Optional - Claude Code & Codex)

Install silent, fail-open async `UserPromptSubmit` hooks so interactive turns signal your local daemon without ever delaying prompt submission or printing to stdout/stderr:

```bash
# Preview the JSON snippet before touching your settings file
tokenmove hook snippet --client claude
tokenmove hook snippet --client codex

# Safely merge TokenMove's hook into your client config
tokenmove hook install --client claude
tokenmove hook install --client codex   # Then run `/hooks` inside Codex to trust the hook

# Remove cleanly anytime
tokenmove hook uninstall --client claude
tokenmove hook uninstall --client codex
```

> Broader hook adapters for Cursor, VS Code / GitHub Copilot, Gemini CLI, Windsurf, Cline, and OpenCode are tracked in [Roadmap and Next Steps](#roadmap-and-next-steps).

### 5. AI Coding Agent + Magpie Loop (Token or Hybrid Mode - WIP)

> **Status (WIP):** Magpie gateway integration is currently a work in progress and tracked under [Roadmap and Next Steps](#roadmap-and-next-steps). For out-of-the-box usage without Magpie, start with Pose Studio (`tokenmove`) or the default 30-minute Active-Time Interval daemon (`tokenmove daemon`).

If you route Claude Code, Codex, or OpenCode through a local Magpie gateway (`http://127.0.0.1:3425`):

```bash
# Token-only mode (default threshold: 200,000 virtual output tokens)
tokenmove daemon --mode token

# Or hybrid mode (token threshold OR 30 active minutes, whichever comes first)
tokenmove daemon --interval 30 --mode hybrid
```

---

## Built-In Exercises

All 8 exercises use hysteresis-based rep counting with live visual guides and work with a standard laptop webcam. The 6 zero-chair-movement desk warm-ups come first, followed by 2 active/space moves:

| Group | Exercise | Target | Est. Time | Framing & Notes |
|---|---|---|---|---|
| Desk Warm-Up | **Neck Letter "米"** | 10 reps | ~90s | Seated neck mobility; trace the 8-direction strokes of "米" with your chin following the live highlighted guide, returning to center after each rep. |
| Desk Warm-Up | **Shoulder Shrug** | 20 reps | ~55s | Zero chair movement; sit or stand with face and shoulders visible, arms relaxed. Shrug shoulders toward ears and lower slowly. |
| Desk Warm-Up | **Seated Side Bend** | 20 reps | ~80s | Seated oblique stretch; raise the outer arm overhead and gently bend to the prompted side, alternating left and right. |
| Desk Warm-Up | **Neck Side Tilt** | 20 reps | ~65s | Gentle neck side stretch; keep shoulders level and tilt ear gently toward the prompted side, alternating left and right. |
| Desk Warm-Up | **Overhead Reach** | 20 reps | ~65s | Zero chair movement; sit or stand with shoulders, elbows, and wrists visible. Raise wrists past ear/head line and hold ~1s. |
| Desk Warm-Up | **W-Shape Chest Open** | 20 reps | ~50s | Desk posture opener; start with hands and elbows together at chest height, open arms wide into a W shape squeezing shoulder blades, then close. |
| Active | **Virtual Punching Bag** | 20 punches | ~40s | Seated-friendly interactive boxing; raise one or both fists (elbows not required) and strike the hanging virtual bag freely with either hand, or throw straight jabs at the camera, with physics swing, sparks, and punch audio. |
| Active | **Squats** | 20 reps | ~75s | Step back ~1-1.5m so shoulders, hips, and knees are visible (ankles not required); includes live hip-depth guide line. |

---

## CLI Reference

| Command | Description |
|---|---|
| `tokenmove [--port 4193] [--no-open]` | Default command: start Pose Studio and open it in your browser (or open an already-running local Studio/daemon). |
| `tokenmove daemon [--port 4193] [--magpie <url>] [--interval <1-240>] [--mode token\|interval\|hybrid]` | Start the single-writer background daemon and local Pose Studio server. |
| `tokenmove studio [--port 4193] [--open] [--no-open]` | Start Pose Studio in standalone mode without the daemon or Magpie. |
| `tokenmove status [--port 4193] [--json]` | Display current mode, phase, token meter, interval timer, Magpie health, and stats. |
| `tokenmove move [--port 4193] [--no-open] [--notify]` | Manually trigger an exercise break right now (aliases: `check`, `trigger`). |
| `tokenmove interval [<1-240>\|off] [--mode token\|interval\|hybrid] [--port 4193]` | View or update the active-time reminder interval and trigger mode. |
| `tokenmove open [--port 4193]` | Open the running local Pose Studio URL in your browser. |
| `tokenmove snooze [--minutes <1-180>] [--port 4193]` | Snooze the current due break (default: 30 minutes). |
| `tokenmove hook snippet\|install\|uninstall --client claude\|codex [--port 4193] [--target <path>]` | Preview, install, or remove the silent fail-open `UserPromptSubmit` hook. |
| `tokenmove notifier build\|authorize` | Build and authorize the local macOS native notification helper app. |
| `tokenmove --help` | Show CLI help. |

---

## Configuration & Local Data

All local data is stored under `~/.tokenmove/` (override with the `TOKENMOVE_HOME` environment variable):

- `~/.tokenmove/config.json` - persistent configuration (updated automatically by `tokenmove interval` and the Studio UI, or editable manually)
- `~/.tokenmove/state.json` - single-writer daemon ledger and break state (atomic write + fsync + rollback recovery)
- `~/.tokenmove/auth.token` - local bearer token (`0600`) authorizing local CLI and hook requests
- `~/.tokenmove/notifier/TokenMoveNotifier.app` - optional locally compiled macOS notification helper

Default `config.json` options:

```json
{
  "magpieBaseUrl": "http://127.0.0.1:3425",
  "daemonPort": 4193,
  "thresholdTokens": 200000,
  "originPolicy": "gateway-only",
  "triggerMode": "interval",
  "intervalMs": 1800000,
  "activeWindowMs": 900000,
  "cooldownMs": 1200000,
  "remindThrottleMs": 1200000,
  "snoozeDurationMs": 1800000,
  "pollIntervalMs": 5000,
  "maxIdleMs": 300000,
  "naturalBreakResetMs": 900000
}
```

---

## Privacy & Safety Architecture

- **Zero cloud calls**: MediaPipe Pose (`@mediapipe/tasks-vision@0.10.21`, pinned to avoid `1.x` telemetry) and `pose_landmarker_lite.task` run strictly from `127.0.0.1` under CSP `connect-src 'self'`.
- **Zero video or image storage**: Frames are processed only in browser memory. Nothing is saved to disk or uploaded.
- **Zero prompt inspection**: The `UserPromptSubmit` hook sends only an empty `task-start` signal with a client label (`claude` / `codex`). On macOS and Linux it runs with `async: true`, a `/usr/bin/perl` 1s `SIGALRM` process cap, and a 450ms CLI budget; on Windows it uses a `cmd.exe`-safe silent background invocation (`>NUL 2>NUL`). Hooks emit zero stdout/stderr output and always exit `0`.
- **Crash-safe persistence**: State and settings updates use two-phase atomic commit with directory `fsync`, NTFS retry-safe atomic replacement on Windows, and transaction-ID rollback recovery.

---

## Roadmap and Next Steps

- **Magpie Gateway Support (WIP)**:
  - **Current progress**: Core local change-feed polling client (`GET /v1/magpie/usage/requests?cursor=...`), row deduplication by stable request `id`, deleted tombstone handling, cursor-expiration recovery, and `token` / `hybrid` accounting are implemented in the daemon.
  - **Next tasks (WIP)**: End-to-end validation against live Magpie gateway setups, clearer health diagnostics and graceful fallback when Magpie is offline or restarted, and keeping Magpie as an optional advanced integration.
- **More Coding Agent Hook Adapters (Planned)**:
  - Expand `tokenmove hook install` beyond Claude Code and Codex to support Cursor, VS Code / GitHub Copilot, Gemini CLI, Windsurf, Cline, and OpenCode while preserving strict zero-blocking and zero-output invariants.
- **Windows Phase 2 Signed Native Helper & Extra Linux Compositors (Planned)**:
  - Replace the zero-certificate PowerShell Win32 helper behind `WindowsDesktopHelper` with a signed native Windows helper (native Toast actions) when code-signing is available, and add native presence adapters for Sway/Hyprland (`ext-idle-notify-v1`) beyond GNOME Wayland and X11.

---

## Development

```bash
npm install
npm run typecheck          # Strict TypeScript check
npm test                   # Build and run all unit, replay, and integration tests
npm run build:web          # Build and export static HTTPS Pose Studio to docs/studio/
npm run generate:voice     # Optional: regenerate offline Doubao MP3 voice clips using DOUBAO_API_KEY in .env
npm pack --dry-run         # Preview published npm tarball contents
```


---

## Brand Assets

| Primary | Dark | Light | Menu Bar Mono |
| :---: | :---: | :---: | :---: |
| <img src="./assets/logo.svg" width="56" alt="logo" /> | <img src="./assets/logo-dark.svg" width="56" alt="logo dark" /> | <img src="./assets/logo-light.svg" width="56" alt="logo light" /> | <img src="./assets/logo-mono.svg" width="44" alt="logo mono" /> |

---

## Author

Built by **Dasheng (`@shengxinjing`) / 花果山大圣**:

- GitHub: [@shengxinjing](https://github.com/shengxinjing)
- X (Twitter): [@shengxj1](https://x.com/shengxj1)
- YouTube: [@shengxj](https://www.youtube.com/@shengxj)
- Bilibili: [花果山大圣](https://space.bilibili.com/26995758)
- Xiaohongshu: [花果山大圣](https://www.xiaohongshu.com/user/profile/5c7f6b130000000016008ed7)
- Douyin: Search `itdasheng` (花果山大圣)

---

## Third-Party Notices & License

- Third-party software and offline model attributions are documented in [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).
- Licensed under [MIT](./LICENSE) © 2026 shengxinjing.
