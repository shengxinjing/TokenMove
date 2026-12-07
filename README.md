<p align="center">
  <img src="./assets/banner.svg" alt="TokenMove - Burn tokens, move your body." width="860" />
</p>

<p align="center">
  <strong>Burn tokens, move your body.</strong><br />
  Zero-install web Pose Studio and AI Agent movement reminders - let Claude Code, Codex, or OpenClaw nudge you to stretch every 30 minutes or after long tasks, verified 100% locally in your browser.
</p>

<p align="center">
  <a href="https://tokenmove.deepdrink.ai/studio/"><strong>Try Online (Zero Install)</strong></a> |
  <strong>English</strong> |
  <a href="./README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Zero%20Install-Web%20%2B%20Agent%20Skill-0EA472?style=flat-square" alt="Zero Install Web + Agent Skill" />
  <img src="https://img.shields.io/badge/Agents-Never%20Blocked-2EE6A6?style=flat-square" alt="Never Blocks Agents" />
  <img src="https://img.shields.io/badge/Camera-100%25%20Local%20Offline-38BDF8?style=flat-square" alt="100% Local Offline" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-94A3B8?style=flat-square" alt="MIT License" /></a>
</p>

---

## Quick Start

### 1. Let Your AI Agent Remind You (Zero Install, Recommended)

Install the official TokenMove Agent Skill (works with Claude Code, Codex, OpenClaw, Cursor, and more):

```bash
npx skills add shengxinjing/TokenMove
```

Built-in safeguards in [`skills/tokenmove/`](./skills/tokenmove/SKILL.md):
- **Rotates all 10 exercises** so every break feels fresh (`--pool seated` available for desk-only moves).
- **Never steals focus** during meetings or typing (`--mode notify` by default, or `--mode background` if requested).
- **Skips when locked or idle** (macOS screen lock / 5-minute HID idle detection) so AFK periods never stack browser tabs.

**Or paste one sentence directly (zero install at all):**

- **General prompt (Claude Code / Codex / OpenClaw):**

```text
Remind me to take a 1-minute TokenMove break every 30 minutes or after long tasks: rotate across https://tokenmove.deepdrink.ai/studio/?exercise=<id> (neck-write, punch-bag, shoulder-shrug, air-shot, neck-tilt, iron-shoulder, side-bend, chest-open, overhead-reach, squat). Skip when locked or away, and never interrupt running tasks.
```

- **Claude Code `/loop` one-liner:**

```text
/loop 30m Remind me with a short desktop notice and a rotated https://tokenmove.deepdrink.ai/studio/?exercise=<id> link when I am active at my desk.
```

### 2. Open in Browser Directly (Zero Install)

Open **[https://tokenmove.deepdrink.ai/studio/](https://tokenmove.deepdrink.ai/studio/)** in any modern desktop or mobile browser, pick an exercise, and click **Start**.

Jump straight to any move with `?exercise=<id>`, for example:

```text
https://tokenmove.deepdrink.ai/studio/?exercise=punch-bag
```

Camera frames and MediaPipe Pose inference run 100% locally in your browser and never leave your device.

### 3. Local CLI & Background Daemon (Optional, Node.js >= 22)

Prefer an offline local server (`http://127.0.0.1:4193`) or OS-level background daemon without relying on an active agent session?

```bash
npx tokenmove               # Start local Pose Studio and open browser
npm install -g tokenmove    # Or install globally
```

#### Local Background Interval Reminders (Every 30 Minutes by Default)

Counts only active time at your computer - locked, sleeping, or away time never builds up reminders:

```bash
tokenmove daemon              # Start background daemon (default: 30 active minutes)
tokenmove move                # Trigger a movement break right now
tokenmove interval 45         # Change reminder interval to 45 minutes
tokenmove snooze --minutes 30 # Snooze the current reminder for 30 minutes
tokenmove status              # Check current timer and stats
```

#### Coding Agent Hooks & Magpie Token Mode (Optional)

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

- **Desk Warm-Ups (Seated)**: Chin "Mi" (`neck-write`), Shrugs (`shoulder-shrug`), Side Bend (`side-bend`), Neck Tilt (`neck-tilt`), Arm Raise (`overhead-reach`), Chest Open (`chest-open`)
- **Active Stress Relief**: Punch Bag (`punch-bag`), Squats (`squat`)
- **Fun Moves**: Air Shot (`air-shot`), Iron Shoulder (`iron-shoulder`)

Deep-link any exercise via `https://tokenmove.deepdrink.ai/studio/?exercise=<id>`.

---

## Common CLI Commands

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
