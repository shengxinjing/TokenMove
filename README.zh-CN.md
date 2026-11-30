<p align="center">
  <img src="./assets/banner.svg" alt="TokenMove - Burn tokens, move your body." width="860" />
</p>

<p align="center">
  <strong>Burn tokens, move your body.</strong><br />
  面向 AI 编程开发者的非中断式运动提醒工具：支持按 AI Token 消耗、活跃定时间隔或随时主动触发运动，并通过 100% 本地离线 MediaPipe Pose 核验动作，绝不打断任何正在运行的 Agent。
</p>

<p align="center">
  <a href="./README.md">English</a> | <strong>简体中文</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Node-%3E%3D22-339933?style=flat-square" alt="Node >= 22" />
  <img src="https://img.shields.io/badge/Agents-Never%20Blocked-2EE6A6?style=flat-square" alt="Never Blocks Agents" />
  <img src="https://img.shields.io/badge/Camera-100%25%20Local%20Offline-38BDF8?style=flat-square" alt="100% Local Offline" />
  <a href="./docs/PRD.md"><img src="https://img.shields.io/badge/PRD-设计文档-FF6B4A?style=flat-square" alt="PRD" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-94A3B8?style=flat-square" alt="MIT License" /></a>
</p>

---

## 为什么做 TokenMove？

用 Claude Code、Codex、OpenCode 或 Cursor 写代码时，人很容易在「派任务 -> 等生成 -> 看 diff -> 再派任务」的循环里一坐就是两三个小时：

- **普通定时闹钟**不管你有没有锁屏、离开工位或正处专注高峰，响得不是时候就会被顺手关掉；
- **强行拦截 Agent 的硬门禁**会打断工具循环、让人烦躁，几天就会被卸载；
- **只弹窗不核验**的提醒很快会沦为视而不见的通知噪音。

**TokenMove** 把你在电脑前活跃开发的工作节奏变成一个轻量运动闭环：无论是 AI 虚拟 Token 能量槽满额、活跃定时间隔到期，还是你自己想主动活动一下，只需花 30-45 秒在本地浏览器用摄像头 + MediaPipe Pose 完成一组动作核验即可重置。**无论你什么时候响应，正在运行的 Agent 永远不受任何影响。**

---

## 三条不可违背的原则

1. **绝不中断或污染任何 Agent**：不拦网关请求，不返回阻塞退出码（如 `exit 2`），不拖慢 Prompt 提交，不向 `stdout`/`stderr` 或模型上下文注入任何提醒文本。
2. **摄像头与识别 100% 本地离线**：所有 MediaPipe WASM 与 `.task` 模型文件均从 `http://127.0.0.1:<port>` 本地同源提供（CSP 强制 `connect-src 'self'`）；视频帧与骨骼关键点只留在浏览器内存，完成、取消、切走标签页、超时或报错都会立刻释放摄像头轨道。
3. **公平记账、绝不刷债**：只统计你在电脑前活跃亮屏的时间与用量；锁屏、休眠、重启、过夜挂机或长时间 AFK 产生 0 新增运动债；并发子 Agent 狂烧数百万 Token 也封顶 `100%`，最多只欠 **1 次**休息。

---

## 工作流一览

```mermaid
flowchart LR
    A["Coding Agents (Claude Code / Codex / OpenCode)"] -->|"日常开发消耗"| M["Magpie 本地网关 (可选, WIP 工作中, 127.0.0.1:3425)"]
    A -.->|"静默异步 Hook (仅 task-start 信号)"| D["TokenMove Daemon (127.0.0.1:4193)"]
    M -->|"GET /v1/magpie/usage/requests?cursor=..."| D
    T["活跃定时提醒 (默认 30m) / 手动主动触发"] --> D
    D -->|"满额 / 到期 / 节流续提 (弹出前复核在场)"| N["桌面通知 (macOS / Windows / Linux)"]
    N -->|"主动点击"| W["本地体感页 (127.0.0.1:4193)"]
    W -->|"100% 离线 MediaPipe Pose 核验"| W
    W -->|"按 breakId 幂等核销"| D
```

---

## 环境要求

- **Node.js `>= 22.0.0`**
- **跨平台支持（macOS、Windows、Linux）**：
  - **本地体感核验页（`tokenmove` / `tokenmove studio`）**：支持 **macOS、Windows 和 Linux**，在任意带摄像头的现代桌面浏览器打开 `http://127.0.0.1:4193` 即可使用。
  - **macOS**：原生 `ioreg` 锁屏/键鼠空闲与息屏检测、可选 `swiftc` + `codesign` 交互通知（「动一动 / 稍后 30 分钟」，未构建时自动降级 `osascript`）、`open` 打开浏览器与 POSIX 静默 Hook。
  - **Windows（10/11）**：零代码签名门槛的单常驻隐藏 PowerShell Win32 助手（`WTSInfoEx` 会话锁屏检测、`GUID_SESSION_DISPLAY_STATUS` 息屏检测、防 49.7 天回绕的 `GetLastInputInfo` 活跃检测，以及点击直达本地 Studio 的非模态 WinForms 托盘气泡通知）、`rundll32.exe` 打开浏览器、`cmd.exe` 静默 Hook 与 NTFS 原子重命名重试。若遇企业安全策略限制（Constrained Language Mode / 应用控制 / Defender 拦截），会自动降级为 `manual-fallback` 手动模式，绝不卡死或崩溃循环。
  - **Linux**：覆盖 GNOME Wayland（`loginctl` + Mutter `IdleMonitor` / `ScreenSaver` / `DisplayConfig`）与 X11（`xprintidle` + DPMS + `loginctl`）在场检测、D-Bus `org.freedesktop.Notifications`（自动回退 `notify-send`）桌面通知、`xdg-open` 打开浏览器与 POSIX 静默 Hook。无头环境或暂未适配的 Wayland 合成器（如 Sway / Hyprland）会自动降级为 `manual-fallback`，避免无人在场时误弹提醒。
- **零外部服务依赖**：开箱即可全程离线运行。Magpie 与 Agent Hook 均为**可选项**（Magpie 网关支持当前标记为 **WIP 工作中**，详见 [下一步开发任务](#下一步开发任务)）。

---

## 安装方式

### 方式一：通过 npm 全局安装（推荐日常使用）

```bash
npm install -g tokenmove
```

> 如果需要常驻后台 Daemon 或安装 Claude Code / Codex Hook，推荐使用全局安装，确保 Hook 指向稳定的 CLI 路径。

### 方式二：免安装直接体验体感页

```bash
npx tokenmove
```

### 方式三：从 GitHub 源码运行

```bash
git clone https://github.com/shengxinjing/TokenMove.git
cd TokenMove
npm install
npm run build
npm link   # 可选：把 `tokenmove` 命令链接到全局
```

---

## 详细使用指南

你可以按自己的习惯选择下面任意一种用法，且随时可以在网页或命令行里无缝切换模式。

### 场景 1：立刻体验离线摄像头动作核验（零配置、不依赖 Magpie）

```bash
tokenmove
```

直接输入 `tokenmove` 就会启动本地 `http://127.0.0.1:4193` 并自动打开浏览器（如果本机已有运行中的 Daemon 或 Studio，则直接打开已有页面）：

- **内置 8 项工位热身与燃脂动作**：右侧双列动作面板分为「工位热身 · 无需挪座（6 项）」与「燃脂解压 · 略留空间（2 项）」，选定后点击 **开始摄像头验证** 授权摄像头（仅申请视频 `audio: false`，绝不申请麦克风）。
- **运动中途随时切换动作**：摄像头开启期间可以直接点击其他动作无缝切换，无需重新授权或重启摄像头，进度与提示自动重置。
- **实时视觉指引与离线语音陪伴**：画面自带 5 色状态提示、身体目标参考线、右上角虚拟参考小人（下巴写「米」自带 8 方向实时亮灯「米」字盘）；开练后自动播放轻快的本地合成配乐与预置离线豆包语音（动作提示、每完成一次实时鼓励与完赛庆祝，顶栏可随时点击 **配乐** / **语音** 开关）。
- **用完自动释放摄像头**：完成次数、点击停止、切换浏览器标签页或超时，都会立即关闭摄像头轨道，绿灯自动熄灭。
- **手机端网页与 PWA 支持**：支持竖屏自适应机位比例、顶栏前置/后置摄像头切换（`切换镜头`）、运动期间自动申请 Screen Wake Lock 屏幕常亮（退出或切走立即释放）、iOS Safari 同步 WebAudio 解锁与 `manifest.webmanifest` 独立应用安装。
- **静态 HTTPS 网页导出**：执行 `npm run build:web` 可将完整的纯前端 Pose Studio 导出至 `docs/studio/`（同时生成 Cloudflare Pages `docs/_headers`，强制 `connect-src 'self'` 与摄像头同源权限），手机浏览器访问 HTTPS 页面即可零后端本地推理开练。
- **调试模式**：在网址后加上 `?debug=1`（`http://127.0.0.1:4193/?debug=1`）可展开底部实时识别指标面板，方便排查机位与角度。

### 场景 2：按固定活跃时长定时提醒（默认日常模式，无需 Magpie）

直接运行 `tokenmove daemon` 即默认以 **30 分钟活跃用机定时（`interval` 模式）**启动，完全无需配置 Magpie：

```bash
# 直接启动后台服务（默认每 30 分钟活跃工作提醒一次）
tokenmove daemon

# 或自定义活跃间隔（例如每 45 分钟）
tokenmove daemon --interval 45 --mode interval
```

随时可在终端调整节奏、查看状态或推迟提醒（`interval` 无论 Daemon 是否在运行都能写入配置）：

```bash
tokenmove interval                  # 查看当前触发模式、间隔与剩余时间
tokenmove interval 30               # 设为每 30 分钟提醒（自动切为 interval 纯定时模式）
tokenmove interval 45 --mode hybrid # 设为混合模式（Token 满额或 45 分钟，先到者触发）
tokenmove interval off              # 关闭定时提醒，恢复仅按 Token 触发（token 模式）

tokenmove status                    # 查看当前阶段、计时与统计（支持 --json）
tokenmove snooze --minutes 30       # 推迟当前到期提醒（默认 30 分钟）
```

也可以直接打开 Studio 页面（`http://127.0.0.1:4193`），在右侧 **提醒节奏** 面板实时切换模式（按 Token / 定时间隔 / 混合触发），点击 `15m`、`30m`、`45m`、`60m` 快捷按钮或自定义 `1-240` 分钟，设置会实时生效并持久化到 `~/.tokenmove/config.json`。

- **三端公平活跃计时（macOS / Windows / Linux）**：
  - 仅在未锁屏、亮屏且有真实键鼠活跃输入时累计计时，自动剔除离开前的拖尾空闲时间，避免误把离开前的空白算作活跃。
  - 当系统确认为连续离开/休息 **15 分钟及以上**（`naturalBreakResetMs`，可配置或设为 `null` / `0` 关闭）时，自动清零当前活跃计时，避免刚休息完回到工位就立刻弹窗；探针状态未知时绝不误清零。
  - 每次弹出桌面通知前会做一次即时在场复核，离开电脑时不会堆积提醒。
  - 若当前系统环境不支持或受策略限制无法探测在场状态，会自动降级为 `manual-fallback` 手动模式（`tokenmove status` 与 Studio 顶部会明确提示），绝不崩溃或误弹。
- **（可选，macOS）构建并授权原生交互通知助手**：让系统通知自带「动一动 / 稍后 30 分钟」按钮（需要 Xcode Command Line Tools 的 `swiftc`；未构建时自动降级为 `osascript` 通知）：
  ```bash
  tokenmove notifier build
  tokenmove notifier authorize
  ```

### 场景 3：随时主动开始运动打卡（无需等待提醒）

想活动的时候随时可以直接开始：

- **在 Studio 页面点击**：打开 `http://127.0.0.1:4193`，空闲时直接点击 **主动开始运动**；动作完成后立即核销并重置本轮 Token 进度与定时计时；如果中途取消、切走标签页或超时，不会产生任何虚拟欠债。
- **在终端一键发起**：
  ```bash
  tokenmove move             # 立即触发一次运动检查并打开 Studio
  tokenmove move --no-open   # 仅触发并打印 Studio 链接，不自动弹浏览器
  tokenmove move --notify    # 触发的同时发一条系统桌面通知
  ```
  （`tokenmove check`、`tokenmove trigger` 为 `tokenmove move` 的别名。）

### 场景 4：安装 Coding Agent 静默 Hook（可选，支持 Claude Code / Codex）

为 Claude Code 或 Codex 安装静默异步 `UserPromptSubmit` Hook 后，每次提交任务会自动通知本地 Daemon 打开活跃工作窗口，并在到期且过了节流期后温和续提，全程零输出、零阻塞：

```bash
# 先预览将写入的 Hook 配置片段
tokenmove hook snippet --client claude
tokenmove hook snippet --client codex

# 安全合并到对应客户端配置中
tokenmove hook install --client claude
tokenmove hook install --client codex   # 安装后需在 Codex 中执行 /hooks 确认信任

# 随时一键卸载
tokenmove hook uninstall --client claude
tokenmove hook uninstall --client codex
```

> 更多 Agent 客户端（Cursor、VS Code / GitHub Copilot、Gemini CLI、Windsurf、Cline、OpenCode）的 Hook 适配已列入 [下一步开发任务](#下一步开发任务)。

### 场景 5：接入 Coding Agent + Magpie 完整闭环（Token 模式 / 混合模式，WIP 工作中）

> **当前状态（WIP 工作中）：** Magpie 网关支持已作为下一步开发任务持续完善，详见 [下一步开发任务](#下一步开发任务)。日常开箱使用无需依赖 Magpie，可直接使用 Pose Studio（`tokenmove`）或默认 30 分钟活跃定时后台（`tokenmove daemon`）。

如果你通过本地 Magpie 网关（默认 `http://127.0.0.1:3425`）使用 Claude Code、Codex 或 OpenCode：

```bash
# 纯 Token 模式（默认阈值 200,000 虚拟输出 Token）
tokenmove daemon --mode token

# 或混合模式（Token 满额与 30 分钟活跃时长双触发，先到者提醒）
tokenmove daemon --interval 30 --mode hybrid
```

---

## 内置 8 项体感动作

所有动作均使用带滞回防抖的姿态计数算法、5 色实时视觉指引与右上角虚拟参考小人，适配日常笔记本摄像头；前 6 项工位热身无需挪座，后 2 项为燃脂解压动作：

| 分组 | 动作 | 目标次数 | 预计耗时 | 机位与说明 |
|---|---|---|---|---|
| 工位热身 | **下巴写「米」** | 10 个 | 约 90 秒 | 颈椎活络；坐正面对镜头，跟着实时亮灯方向用下巴划出「米」字 8 个方向，写完一个回正后开始下一个。 |
| 工位热身 | **耸肩放松** | 20 次 | 约 55 秒 | 肩颈解压；坐正或站直，面部与双肩入镜、双手自然放下；双肩向耳朵方向耸起再慢慢放松。 |
| 工位热身 | **坐姿侧腰伸展** | 20 次 | 约 80 秒 | 侧腰拉伸；坐正举起外侧手臂过头顶，向提示方向轻轻弯腰拉伸并停顿一下，左右交替完成。 |
| 工位热身 | **左右歪头拉伸** | 20 次 | 约 65 秒 | 颈侧放松；坐正并保持双肩放平不动，耳朵向提示方向轻轻歪头拉伸，左右交替完成。 |
| 工位热身 | **桌面举手伸展** | 20 次 | 约 65 秒 | 上肢伸展；坐姿或原地站立，肩、肘、腕入镜即可；双腕举过耳线 / 头顶保持约 1 秒后放下。 |
| 工位热身 | **W 字扩胸开肩** | 20 次 | 约 50 秒 | 挺胸开肩；双手曲肘在胸前合拢并保持在胸肩高度，双臂向两侧展开成 W 字夹紧肩胛骨，再合拢回位。 |
| 燃脂解压 | **沙袋出拳** | 20 拳 | 约 40 秒 | 虚拟沙袋（互动）；坐姿面对屏幕抬拳即可激活（无需露出手肘），左右拳自由击打屏幕中的虚拟沙袋或正对镜头出直拳，击中实时物理晃动、触发爆裂特效并伴随拳击音效。 |
| 燃脂解压 | **深蹲** | 20 次 | 约 75 秒 | 步退全身；后退约 1-1.5 米，肩、髋、双膝入镜即可（无需拍到脚踝）；内置实时髋部目标线与机位指引。 |

---

## 常用 CLI 命令速查

| 命令 | 说明 |
|---|---|
| `tokenmove [--port 4193] [--no-open]` | 默认入口：直接启动离线 Pose Studio 并自动打开浏览器（若本机已运行则直接复用打开）。 |
| `tokenmove daemon [--port 4193] [--magpie <url>] [--interval <1-240>] [--mode token\|interval\|hybrid]` | 启动单写者后台服务与本地 Pose Studio。 |
| `tokenmove studio [--port 4193] [--open] [--no-open]` | 仅启动离线 Pose Studio（独立体验模式，不连 Daemon 和 Magpie）。 |
| `tokenmove status [--port 4193] [--json]` | 查看当前模式、阶段、Token 能量槽、定时进度、Magpie 状态与累计统计。 |
| `tokenmove move [--port 4193] [--no-open] [--notify]` | 手动触发一次运动检查（别名：`check`、`trigger`）。 |
| `tokenmove interval [<1-240>\|off] [--mode token\|interval\|hybrid] [--port 4193]` | 查看或修改活跃定时间隔与提醒模式。 |
| `tokenmove open [--port 4193]` | 在浏览器打开当前运行的本地 Pose Studio。 |
| `tokenmove snooze [--minutes <1-180>] [--port 4193]` | 推迟当前到期提醒（默认 30 分钟）。 |
| `tokenmove hook snippet\|install\|uninstall --client claude\|codex [--port 4193] [--target <path>]` | 预览、安装或卸载静默异步 `UserPromptSubmit` Hook。 |
| `tokenmove notifier build\|authorize` | 编译并授权本地 macOS 原生交互通知助手。 |
| `tokenmove --help` | 查看完整命令行帮助。 |

---

## 配置与本地文件

TokenMove 的所有状态与配置均保存在 `~/.tokenmove/`（可通过环境变量 `TOKENMOVE_HOME` 指定其他目录）：

- `~/.tokenmove/config.json`：持久化配置文件（由 `tokenmove interval` 和 Studio 页面自动维护，也可手动编辑）
- `~/.tokenmove/state.json`：单写者 Daemon 状态账本（原子写入 + 目录刷盘 + 事务回滚恢复）
- `~/.tokenmove/auth.token`：本地 CLI 与 Hook 鉴权令牌（权限 `0600`）
- `~/.tokenmove/notifier/TokenMoveNotifier.app`：可选的本地编译 macOS 通知助手

`config.json` 默认配置项：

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

## 隐私与可靠性设计

- **零云端依赖**：MediaPipe Pose（精确锁定 `@mediapipe/tasks-vision@0.10.21`，避开 `1.x` 外连上报）与 `pose_landmarker_lite.task` 全部由 `127.0.0.1` 同源提供，并由 CSP `connect-src 'self'` 限制外连。
- **零图像留存**：摄像头视频帧仅用于浏览器内存中的实时关键点计算，不截图、不录像、不落盘、不上传。
- **零 Prompt 读取**：`UserPromptSubmit` Hook 仅向本地 Daemon 发送无载荷 `task-start` 信号。macOS / Linux 下配置 `async: true`（5 秒超时），外层由 `/usr/bin/perl` 施以 1 秒 `SIGALRM` 进程硬上限、CLI 内部设 450ms 快速预算；Windows 下使用 `cmd.exe` 静默后台调用（`>NUL 2>NUL`）。全平台均零 `stdout`/零 `stderr`、异常恒返回 `0`。
- **异常安全落盘**：状态与配置更新采用带事务 ID 的两阶段原子提交与目录 `fsync`，Windows 下内置 NTFS 原子重命名重试，异常中断时自动回滚恢复。

---

## 下一步开发任务

- **Magpie 网关支持（WIP 工作中）**：
  - **当前进展**：Daemon 侧已完成本地增量拉取客户端（`GET /v1/magpie/usage/requests?cursor=...`）、按请求 `id` 去重、删除墓碑处理、游标过期自动恢复，以及 `token` / `hybrid` 状态机记账逻辑。
  - **后续计划（WIP 工作中）**：补齐真实 Magpie 网关环境的端到端联调与兼容验证，优化 Magpie 未启动或重启时的状态提示与降级体验，将其作为可选进阶接入持续演进。
- **更多 Coding Agent Hook 适配（规划中）**：
  - 在现有 Claude Code 与 Codex 基础上，按「绝不阻塞、零输出」原则逐步扩展 `tokenmove hook install` 对 Cursor、VS Code / GitHub Copilot、Gemini CLI、Windsurf、Cline、OpenCode 等主流客户端的支持。
- **Windows Phase 2 签名原生助手与更多 Linux 合成器（规划中）**：
  - 后续具备 Windows 代码签名条件时，在 `WindowsDesktopHelper` 抽象层后平滑替换为签名原生助手（支持原生 Toast 按钮）；Linux 侧在现有 GNOME Wayland 与 X11 之外，继续补齐 Sway / Hyprland（`ext-idle-notify-v1`）在场适配。

---

## 本地开发与验证

```bash
npm install
npm run typecheck          # 严格 TypeScript 类型检查
npm test                   # 编译并运行全部单元、回放与集成测试
npm run build:web          # 编译并导出静态 HTTPS Pose Studio 到 docs/studio/
npm run generate:voice     # 可选：读取 .env 中的 DOUBAO_API_KEY 重新生成豆包离线语音包
npm pack --dry-run         # 预览 npm 发布包内容
```

### 目录结构

```text
TokenMove/
├── assets/                  # 品牌 SVG 图标与 Banner
├── docs/PRD.md              # 详细需求、使用效果、状态机、架构与验收标准
├── AGENTS.md                # 产品红线与工程约定（CLAUDE.md 软链至此）
├── THIRD_PARTY_NOTICES.md   # MediaPipe WASM 与离线模型 Apache-2.0 声明
├── src/
│   ├── cli.ts               # 命令行入口（`tokenmove`）
│   ├── daemon/              # 状态机、Daemon、配置、原子存储、Magpie、活跃检测、Hook、通知
│   └── studio/              # 本地 127.0.0.1 HTTP 服务、离线体感前端与动作计数引擎
└── test/                    # 状态机、存储回放、服务端安全与集成测试
```

---

## 品牌资产

| 主图标 | 深色无底 | 浅色无底 | 菜单栏单色 |
| :---: | :---: | :---: | :---: |
| <img src="./assets/logo.svg" width="56" alt="logo" /> | <img src="./assets/logo-dark.svg" width="56" alt="logo dark" /> | <img src="./assets/logo-light.svg" width="56" alt="logo light" /> | <img src="./assets/logo-mono.svg" width="44" alt="logo mono" /> |

---

## 作者与关注

由 **花果山大圣 / Dasheng（`@shengxinjing`）** 独立开发：

- B 站：[花果山大圣](https://space.bilibili.com/26995758)
- 小红书：[花果山大圣](https://www.xiaohongshu.com/user/profile/5c7f6b130000000016008ed7)
- GitHub：[@shengxinjing](https://github.com/shengxinjing)
- X：[@shengxj1](https://x.com/shengxj1)
- YouTube：[@shengxj](https://www.youtube.com/@shengxj)
- 抖音：搜索抖音号 `itdasheng`（花果山大圣）

---

## 第三方声明与开源协议

- MediaPipe WASM 与离线模型许可归属见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。
- 本项目基于 [MIT](./LICENSE) 协议开源 © 2026 shengxinjing。
