<p align="center">
  <img src="./assets/banner.svg" alt="TokenMove - Burn tokens, move your body." width="860" />
</p>

<p align="center">
  <strong>Burn tokens, move your body.</strong><br />
  Non-blocking movement reminders for desk workers and AI coding developers - triggered by active-time intervals, AI token usage, or anytime on demand, verified 100% locally with offline MediaPipe Pose.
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

## Quick Start

Requires **Node.js >= 22** and a desktop browser with a webcam (macOS, Windows, or Linux).

### 1. Try Immediately (No Install)

```bash
npx tokenmove
```

This starts the local studio at `http://127.0.0.1:4193` and opens your browser. Pick an exercise, click **Start**, and the camera stops automatically once you finish.

### 2. Install Globally (Recommended)

```bash
npm install -g tokenmove
```

---

## Usage

### Move Anytime

```bash
tokenmove          # Open local Pose Studio
tokenmove move     # Trigger a movement break right now
```

### Background Interval Reminders (Every 30 Minutes by Default)

Counts only active time at your computer - locked, sleeping, or away time never builds up reminders:

```bash
tokenmove daemon              # Start background daemon (default: 30 active minutes)
tokenmove interval 45         # Change reminder interval to 45 minutes
tokenmove snooze --minutes 30 # Snooze the current reminder for 30 minutes
tokenmove status              # Check current timer and stats
```

You can also switch trigger modes and intervals directly in the Pose Studio sidebar.

### Coding Agent Integration (Optional)

Install silent, non-blocking hooks for Claude Code or Codex (zero stdout/stderr, never slows down prompts):

```bash
tokenmove hook install --client claude
tokenmove hook install --client codex
```

If you run a local Magpie gateway, you can trigger breaks by AI token usage:

```bash
tokenmove daemon --mode token
tokenmove daemon --interval 30 --mode hybrid
```

> On macOS, run `tokenmove notifier build && tokenmove notifier authorize` for interactive native notifications with action buttons.

---

## Built-In Exercises (10)

- **Desk Warm-Ups (Seated)**: Chin "Mi", Shrugs, Side Bend, Neck Tilt, Arm Raise, Chest Open
- **Active Stress Relief**: Punch Bag, Squats
- **Fun Moves**: Air Shot, Iron Shoulder

---

## Common Commands

| Command | Description |
|---|---|
| `tokenmove` | Start and open local Pose Studio (`http://127.0.0.1:4193`) |
| `tokenmove daemon` | Start the background reminder daemon and Pose Studio |
| `tokenmove move` | Trigger a movement check-in immediately |
| `tokenmove interval <minutes\|off>` | View or update the active-time reminder interval |
| `tokenmove snooze [--minutes 30]` | Snooze the current due break |
| `tokenmove status` | Show current phase, timer, and stats |
| `tokenmove hook install\|uninstall --client claude\|codex` | Install or remove the silent agent hook |
| `tokenmove --help` | Show all CLI options |

> Camera frames and MediaPipe Pose inference run 100% locally offline and never leave your browser. See [docs/PRD.md](./docs/PRD.md) for architecture details.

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

## License

Third-party attributions are listed in [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md). Licensed under [MIT](./LICENSE) © 2026 shengxinjing.
