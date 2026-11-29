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
    A["Coding Agents (Claude Code / Codex / OpenCode)"] -->|"Normal dev usage"| M["Magpie Gateway (optional, 127.0.0.1:3425)"]
    A -.->|"Silent async hook (task-start signal only)"| D["TokenMove Daemon (127.0.0.1:4193)"]
    M -->|"GET /v1/magpie/usage/requests?cursor=..."| D
    T["Active-Time Timer / Manual Trigger"] --> D
    D -->|"Due / Throttled follow-up"| N["macOS Notification (Move / Snooze 30m)"]
    N -->|"User click"| W["Local Pose Studio (127.0.0.1:4193)"]
    W -->|"100% offline MediaPipe Pose check"| W
    W -->|"Idempotent break completion"| D
```

---

## Requirements

- **Node.js `>= 22.0.0`**
- **Platform**: Built primarily for **macOS** (uses `ioreg` for screen-lock/idle detection, `open` to launch the browser, and optional native macOS notifications via `swiftc` + `codesign` with automatic `osascript` fallback). Local Pose Studio (`http://127.0.0.1:4193`) runs in any modern desktop browser with webcam access.
- **No external services required**: Works completely offline. Magpie and agent hooks are **optional** (only needed if you want token-based tracking or hook-triggered active windows).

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

Running bare `tokenmove` starts the local offline server at `http://127.0.0.1:4193` and opens your browser immediately (if a local TokenMove daemon or Studio is already running on that port, it opens the running page directly). Choose one of the 4 exercises, click **Start** to grant video-only camera permission (`audio: false`), enjoy gentle procedural background music plus pre-bundled offline Doubao Chinese voice guidance and rep cheers (toggleable anytime via the **配乐** / **语音** pills in the top bar), and watch the camera release automatically once you finish.

### 2. Fixed Active-Time Interval Reminders (Standalone, No Magpie Needed)

Want reliable stretch reminders every N minutes of active coding without configuring Magpie or hooks? Use `interval` mode:

```bash
# Start the daemon with a 30-minute active-time reminder
tokenmove daemon --interval 30 --mode interval
```

Or adjust the schedule at any time from the terminal (works whether the daemon is running or offline):

```bash
tokenmove interval                  # Show current trigger mode and remaining time
tokenmove interval 30               # Remind every 30 active minutes (switches to interval mode)
tokenmove interval 45 --mode hybrid # Remind when token limit OR 45 active minutes hits first
tokenmove interval off              # Disable timer and return to token-only mode
```

You can also change the mode (`token` / `interval` / `hybrid`) and interval (`15m`, `30m`, `45m`, `60m` presets or custom `1-240` minutes) live inside the Studio UI's **提醒节奏** (Reminder Schedule) panel. Settings are saved atomically to `~/.tokenmove/config.json`.

- **Fair active-time counting**: Time accumulates only while your Mac is unlocked and active. Locking the screen, sleeping, or stepping away pauses the timer with zero accumulated debt.

### 3. Proactive / Manual Exercise Check-In (Move Whenever You Want)

You never have to wait for a reminder to exercise:

- **From Studio UI**: Open `http://127.0.0.1:4193` while idle and click **主动开始运动** (Start Exercise Proactively). Finishing resets the current token meter and interval timer. Canceling mid-session, switching tabs, or timing out creates **zero** phantom debt.
- **From Terminal**:
  ```bash
  tokenmove move             # Trigger a break immediately and open Studio
  tokenmove move --no-open   # Trigger a break and print the Studio URL only
  tokenmove move --notify    # Trigger a break and also send a macOS notification
  ```
  (`tokenmove check` and `tokenmove trigger` are aliases for `tokenmove move`.)

### 4. Full AI Coding Agent + Magpie Loop (Token or Hybrid Mode)

If you route Claude Code, Codex, or OpenCode through a local Magpie gateway (`http://127.0.0.1:3425`):

1. **Start the daemon**:
   ```bash
   # Token-only mode (default: 200,000 virtual output tokens)
   tokenmove daemon

   # Or hybrid mode (token threshold OR 45 active minutes, whichever comes first)
   tokenmove daemon --interval 45 --mode hybrid
   ```
2. **Check live status**:
   ```bash
   tokenmove status
   tokenmove status --json
   ```
3. **(Optional, macOS) Build native interactive notifications** with **Move** and **Snooze 30m** buttons (requires Xcode Command Line Tools `swiftc`; otherwise falls back to `osascript`):
   ```bash
   tokenmove notifier build
   tokenmove notifier authorize
   ```
4. **(Optional) Install silent async `UserPromptSubmit` hooks** for Claude Code and/or Codex so interactive turns open the active work window and gently re-remind you after the throttle period if a break is still due:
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

---

## Built-In Exercises

All 4 exercises use hysteresis-based rep counting to prevent jitter and work with a standard laptop webcam:

| Exercise | Target | Est. Time | Framing & Notes |
|---|---|---|---|
| **Overhead Reach** (`1A`) | 8 reps | ~30s | Zero desk movement; sit or stand with shoulders, elbows, and wrists visible. Raise wrists past ear/head line and hold ~1s. |
| **Squats** (`1B`) | 10 reps | ~45s | Step back 1.5-2m so shoulders, hips, knees, and ankles are visible; live framing guidance included. |
| **Shoulder Shrug** (`1C`) | 10 reps | ~30s | Zero desk movement; sit or stand with face and shoulders visible, arms relaxed. Shrug shoulders toward ears and lower slowly. |
| **Neck Letter "米"** (`1D`) | 3 reps | ~40s | Seated neck mobility; slowly trace the 8-direction strokes of "米" with your chin, returning to center after each rep. |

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
  "triggerMode": "token",
  "intervalMs": null,
  "activeWindowMs": 900000,
  "cooldownMs": 1200000,
  "remindThrottleMs": 1200000,
  "snoozeDurationMs": 1800000,
  "pollIntervalMs": 5000,
  "maxIdleMs": 300000
}
```

---

## Privacy & Safety Architecture

- **Zero cloud calls**: MediaPipe Pose (`@mediapipe/tasks-vision@0.10.21`, pinned to avoid `1.x` telemetry) and `pose_landmarker_lite.task` run strictly from `127.0.0.1` under CSP `connect-src 'self'`.
- **Zero video or image storage**: Frames are processed only in browser memory. Nothing is saved to disk or uploaded.
- **Zero prompt inspection**: The `UserPromptSubmit` hook sends only an empty `task-start` signal with a client label (`claude` / `codex`). It runs with `async: true`, a `/usr/bin/perl` 1s `SIGALRM` process cap, a 450ms CLI budget, zero stdout/stderr output, and always exits `0`.
- **Crash-safe persistence**: State and settings updates use two-phase atomic commit with directory `fsync` and transaction-ID rollback recovery.

---

## Development

```bash
npm install
npm run typecheck          # Strict TypeScript check
npm test                   # Build and run all unit, replay, and integration tests
npm run generate:voice     # Optional: regenerate offline Doubao MP3 voice clips using DOUBAO_API_KEY in .env
npm pack --dry-run         # Preview published npm tarball contents
```


---

## Brand Assets

| Primary | Dark | Light | Menu Bar Mono |
| :---: | :---: | :---: | :---: |
| <img src="./assets/logo.svg" width="56" alt="logo" /> | <img src="./assets/logo-dark.svg" width="56" alt="logo dark" /> | <img src="./assets/logo-light.svg" width="56" alt="logo light" /> | <img src="./assets/logo-mono.svg" width="44" alt="logo mono" /> |

---

## Third-Party Notices & License

- Third-party software and offline model attributions are documented in [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).
- Licensed under [MIT](./LICENSE) © 2026 shengxinjing.
