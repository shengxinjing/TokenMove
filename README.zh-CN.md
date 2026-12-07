<p align="center">
  <img src="./assets/banner.svg" alt="TokenMove - Burn tokens, move your body." width="860" />
</p>

<p align="center">
  <strong>Burn tokens, move your body.</strong><br />
  零安装纯网页体感 + AI Agent 自动督促运动：让 Claude Code、Codex 或 OpenClaw 每 30 分钟或长任务结束后提醒你起身动一分钟，摄像头识别 100% 浏览器本地完成。
</p>

<p align="center">
  <a href="https://tokenmove.deepdrink.ai/studio/"><strong>立即在线体验（零安装）</strong></a> |
  <a href="./README.md">English</a> |
  <strong>简体中文</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Zero%20Install-Web%20%2B%20Agent%20Skill-0EA472?style=flat-square" alt="Zero Install Web + Agent Skill" />
  <img src="https://img.shields.io/badge/Agents-Never%20Blocked-2EE6A6?style=flat-square" alt="Never Blocks Agents" />
  <img src="https://img.shields.io/badge/Camera-100%25%20Local%20Offline-38BDF8?style=flat-square" alt="100% Local Offline" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-94A3B8?style=flat-square" alt="MIT License" /></a>
</p>

---

## 快速开始

### 1. 让 AI Agent 自动督促你动一动（零安装，推荐）

安装官方 TokenMove Agent Skill（支持 Claude Code、Codex、OpenClaw、Cursor 等）：

```bash
npx skills add shengxinjing/TokenMove
```

内置 3 项防打扰机制（见 [`skills/tokenmove/`](./skills/tokenmove/SKILL.md)）：
- **自动轮换 10 个内置动作**：每次换着练不容易腻（支持 `--pool seated` 仅工位坐姿动作）。
- **不抢焦点、不打断对话**：默认发系统通知提醒（`--mode notify`），按需才静默打开网页（`--mode background`）。
- **离座 / 锁屏自动跳过**：macOS 下自动检测锁屏与 5 分钟无键鼠操作，离开工位绝不堆积标签页。

**也可以不装任何东西，直接复制一句话给你的 Agent：**

- **通用提示词（Claude Code / Codex / OpenClaw）：**

```text
每 30 分钟或跑完长任务后，提醒我起身做 1 分钟 TokenMove：轮换打开 https://tokenmove.deepdrink.ai/studio/?exercise=<id>（neck-write、punch-bag、shoulder-shrug、air-shot、neck-tilt、iron-shoulder、side-bend、chest-open、overhead-reach、squat）。锁屏或离开工位时跳过，绝不打断正在执行的任务。
```

- **Claude Code `/loop` 一键定时：**

```text
/loop 30m 如果我还在电脑前，用一句简短通知和轮换后的 https://tokenmove.deepdrink.ai/studio/?exercise=<id> 链接提醒我活动 1 分钟。
```

### 2. 直接浏览器打开（零安装）

直接访问 **[https://tokenmove.deepdrink.ai/studio/](https://tokenmove.deepdrink.ai/studio/)**，选一个动作点击开始即可，完成后自动关闭摄像头。

也支持用 `?exercise=<id>` 参数直达指定动作，例如：

```text
https://tokenmove.deepdrink.ai/studio/?exercise=punch-bag
```

摄像头画面与 MediaPipe 姿态识别全程在浏览器本地运行，不上传、不留存。

### 3. 本地 CLI 与后台守护进程（可选，需要 Node.js >= 22）

如果你希望离线跑本地页面（`http://127.0.0.1:4193`），或脱离 Agent 会话由系统后台常驻提醒：

```bash
npx tokenmove               # 启动本地体感页并自动打开浏览器
npm install -g tokenmove    # 或全局安装
```

#### 本地后台定时提醒（默认每 30 分钟）

只在你亮屏活跃工作时计时，锁屏或离开电脑不会攒提醒：

```bash
tokenmove daemon              # 启动后台服务（默认每 30 分钟提醒）
tokenmove move                # 立即触发一次运动打卡
tokenmove interval 45         # 调整为每 45 分钟提醒
tokenmove snooze --minutes 30 # 推迟当前提醒 30 分钟
tokenmove status              # 查看当前状态与倒计时
```

#### 接入 Coding Agent Hook 与 Magpie Token 模式（可选）

安装静默 Hook（支持 Claude Code / Codex），不阻塞任务，也不往对话里注入任何内容：

```bash
tokenmove hook install --client claude
tokenmove hook install --client codex
```

如果本地使用 Magpie 网关，可开启按 AI Token 消耗触发：

```bash
tokenmove daemon --mode token
tokenmove daemon --interval 30 --mode hybrid
```

> macOS 如需带操作按钮的原生交互通知，可执行 `tokenmove notifier build && tokenmove notifier authorize`。

---

## 内置 10 项动作

- **工位热身（坐姿可做）**：下巴写米（`neck-write`）、耸肩放松（`shoulder-shrug`）、侧腰伸展（`side-bend`）、歪头拉伸（`neck-tilt`）、举手伸展（`overhead-reach`）、扩胸开肩（`chest-open`）
- **燃脂解压**：沙袋出拳（`punch-bag`）、深蹲（`squat`）
- **趣味动作**：空气投篮（`air-shot`）、铁山靠（`iron-shoulder`）

任意动作均可直接通过 `https://tokenmove.deepdrink.ai/studio/?exercise=<id>` 链接直达。

---

## CLI 命令速查

| 命令 | 说明 |
|---|---|
| `tokenmove` | 启动并打开本地体感页（`http://127.0.0.1:4193`） |
| `tokenmove daemon` | 启动后台提醒服务与本地体感页 |
| `tokenmove move` | 手动立即触发一次运动打卡 |
| `tokenmove interval <分钟\|off>` | 查看或设置定时提醒间隔 |
| `tokenmove snooze [--minutes 30]` | 推迟当前提醒 |
| `tokenmove status` | 查看当前状态与统计 |
| `tokenmove hook install\|uninstall --client claude\|codex` | 安装或卸载 Agent 静默 Hook |
| `tokenmove --help` | 查看完整参数说明 |

> 摄像头画面与姿态识别 100% 本地离线运行，不上传、不留存；更多设计细节见 [docs/PRD.md](./docs/PRD.md)。

---

## 作者

由 **花果山大圣 / Dasheng（`@shengxinjing`）** 独立开发：

- B 站：[花果山大圣](https://space.bilibili.com/26995758)
- 小红书：[花果山大圣](https://www.xiaohongshu.com/user/profile/5c7f6b130000000016008ed7)
- GitHub：[@shengxinjing](https://github.com/shengxinjing)
- X：[@shengxj1](https://x.com/shengxj1)
- YouTube：[@shengxj](https://www.youtube.com/@shengxj)
- 抖音：搜索抖音号 `itdasheng`（花果山大圣）

---

## 协议

第三方声明见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)，本项目基于 [MIT](./LICENSE) 协议开源 © 2026 shengxinjing。
