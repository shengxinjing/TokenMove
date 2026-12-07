---
name: tokenmove
description: Use when the user asks to take a stretch or movement break now, set up periodic exercise reminders during coding, or trigger a rotated TokenMove exercise after long agent tasks. Never blocks or stalls coding workflows.
---

# TokenMove

Zero-install, pure-web desk movement breaks powered by `https://tokenmove.deepdrink.ai/studio/`. Camera frames and MediaPipe Pose inference run 100% locally in the browser and never leave the user's device.

## Invariants

1. **Never interrupt or block coding workflows.** Never install blocking hooks, never block on a user workout, and never run `sleep` loops in a shell to wait for the next break.
2. **100% local camera and pose privacy.** Only link to or open the official Studio URL (`https://tokenmove.deepdrink.ai/studio/`). Video and landmarks stay inside the browser.
3. **Skip AFK and locked-screen breaks.** For automatic periodic reminders, always keep `--check-active` enabled (default for `notify` and `background`) so locked or idle machines never stack browser tabs or notifications.
4. **Keep daemon state isolated.** Never read or modify `~/.tokenmove/state.json`. This skill stores only its lightweight rotation cursor in `~/.tokenmove/skill-state.json`.

## Modes (Choose One)

### 1. Move Now (Immediate Break)

When the user asks to stretch or take a break right now:

- Run [scripts/tokenmove-break.mjs](scripts/tokenmove-break.mjs) from this skill directory:

```bash
node scripts/tokenmove-break.mjs --mode open
```

- Optional filters: `--pool seated` (excludes standing squats), `--exercise <id>`, or `--lang <zh|en|ja|ko>`.
- In headless, SSH, or remote environments where opening a local browser does not apply, pass `--mode url` and share the returned link directly in 1 short line.

### 2. Periodic Session Reminders

When the user wants a gentle reminder every N minutes (default 30m) while coding:

- Prefer the host agent's native session scheduler (`Claude Code` `/loop 30m` or `CronCreate`, or built-in timer/cron tools in `Codex` / `OpenClaw` / `Antigravity`).
- Configure each scheduled trigger to run in non-intrusive notification mode so it never steals focus while typing or in a meeting:

```bash
node scripts/tokenmove-break.mjs --mode notify --check-active --min-interval-minutes 20
```

- Use `--mode background --check-active` only when the user explicitly asks to auto-open browser tabs in the background.
- If the host agent has no built-in scheduler, do **not** run `sleep` in the shell. Instead, give the user a copyable `/loop 30m` prompt or suggest `npx tokenmove daemon --interval 30`.

### 3. Post-Task Break

When the user asks to be reminded after a long coding or build task finishes:

1. Complete and verify the requested coding work first.
2. Run `--mode notify` (default) or `--mode open` (if the user asked to pop the page open) once after finishing.
3. Include the rotated exercise name and clickable URL in a single short line at the end of your reply.

## Helper Script (`scripts/tokenmove-break.mjs`)

| Flag | Default | Purpose |
|---|---|---|
| `--mode <open\|background\|notify\|url>` | `open` | `open`: foreground tab; `background`: background tab (`open -g` on macOS); `notify`: OS notification only; `url`: print rotated URL |
| `--pool <all\|seated\|desk\|active\|fun>` | `all` | Rotation pool (`seated` keeps all 9 seated-friendly exercises) |
| `--exercise <id>` | rotated | Jump to a specific exercise ID |
| `--lang <zh\|en\|ja\|ko>` | auto | Append `lang=` query param to the Studio URL |
| `--base-url <url>` | `https://tokenmove.deepdrink.ai/studio/` | Override Studio URL (e.g., local `http://127.0.0.1:4193/`) |
| `--check-active` / `--no-check-active` | on for `notify`/`background` | Skip if screen is locked or HID idle exceeds threshold (macOS) |
| `--max-idle-minutes <n>` | `5` | Idle cutoff when `--check-active` is enabled |
| `--min-interval-minutes <n>` | `0` | Cooldown guard between automatic breaks |
| `--json` | off | Print machine-readable JSON output |

### Pure-URL Fallback (No Node.js Required)

If `node` is unavailable in the environment, construct the link directly using an exercise ID from the table below:

```text
https://tokenmove.deepdrink.ai/studio/?exercise=neck-write
```

Rotate manually across `neck-write`, `punch-bag`, `shoulder-shrug`, `air-shot`, `neck-tilt`, `iron-shoulder`, `side-bend`, `chest-open`, `overhead-reach`, and `squat`.

## Built-In Exercises (10)

| ID | Chinese | English | Posture | Target | Duration |
|---|---|---|---|---|---|
| `neck-write` | 下巴写米 | Chin "Mi" | seated | 10 reps | ~90s |
| `shoulder-shrug` | 耸肩放松 | Shrugs | seated | 20 reps | ~55s |
| `side-bend` | 侧腰伸展 | Side Bend | seated | 20 reps | ~80s |
| `neck-tilt` | 歪头拉伸 | Neck Tilt | seated | 20 reps | ~65s |
| `overhead-reach` | 举手伸展 | Arm Raise | seated | 20 reps | ~65s |
| `chest-open` | 扩胸开肩 | Chest Open | seated | 20 reps | ~50s |
| `punch-bag` | 沙袋出拳 | Punch Bag | seated | 20 hits | ~40s |
| `squat` | 深蹲 | Squats | standing | 20 reps | ~75s |
| `air-shot` | 空气投篮 | Air Shot | seated | 15 shots | ~45s |
| `iron-shoulder` | 铁山靠 | Iron Shoulder | seated | 20 pops | ~40s |

## Boundaries

- **Quiet / meeting mode:** Default to `--mode notify` or `--mode url` for scheduled or post-task triggers unless the user explicitly asks to open the browser automatically.
- **Keep nudges brief:** Limit the chat reminder to 1-2 lines with the exercise name and Studio link so it never clutters the user's conversation.
