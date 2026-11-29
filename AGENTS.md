# AGENTS.md

Shared project instructions for coding agents working in `TokenMove`.
`CLAUDE.md` is a symlink to this file; edit only `AGENTS.md`.

## Product Invariants (Never Violate)

1. **Never interrupt or block any coding agent.**
   - TokenMove must NEVER reject LLM gateway requests, return blocking hook exit codes (such as exit code `2`), delay prompt submission, or stall tool loops.
   - All agent hooks must fail open, run silently/asynchronously with bounded timeouts, and emit **zero stdout/stderr text into model context**.
   - Reminders are delivered strictly outside the agent UI (macOS native notifications, local CLI, local Exercise Studio).
2. **100% local camera and pose privacy.**
   - Webcam frames and MediaPipe landmarks never leave the browser.
   - Serve MediaPipe WASM and model assets from the local `127.0.0.1` origin so verification works completely offline.
   - Request video only (`audio: false`) after an explicit user click. Stop every `MediaStreamTrack` and inference loop on completion, cancel, tab hide (`visibilitychange`), inactivity timeout, or late permission resolution after exit.
3. **Fair Virtual Token accounting.**
   - Count usage only inside an active local work window (never accumulate movement debt from overnight/AFK runs).
   - Cap the meter at `100%`, latch `DUE`, and discard overflow so parallel subagent bursts create at most one due break.
   - Deduplicate Magpie `usage/requests` rows by stable `id`, respect `deleted` tombstones, and persist state updates with `next_cursor` atomically.

## Source of Truth

- Product requirements, UX effects, architecture, and phased roadmap live in `docs/PRD.md`.
- Public overview and quickstart live in `README.md`.
- Brand SVGs live in `assets/`.

## Engineering Conventions

- Toolchain: TypeScript (strict ESM) + `npm` (Node >= 22; target Node 24 LTS for releases). Keep one npm package with minimal dependencies.
- Keep `daemon` as the single writer of `~/.tokenmove/state.json` (atomic temp-file + rename).
- Write deterministic unit/replay tests for change-feed ingestion, state machine transitions, and exercise rep hysteresis before adding UI polish.
- Never use the em dash character (`U+2014`) in English text or code; use a plain dash (`-`).
- Never commit `.env*` files, API tokens, or personal data.
