<p align="center">
  <img src="./assets/banner.svg" alt="TokenMove - Burn tokens, move your body." width="860" />
</p>

<p align="center">
  <strong>Burn tokens, move your body.</strong><br />
  上班族的运动提醒工具：支持定时提醒、AI Token 消耗触发或随时开练，通过 100% 本地离线摄像头完成动作核验，绝不打断正在运行的 Agent。
</p>

<p align="center">
  <a href="./README.md">English</a> | <strong>简体中文</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Node-%3E%3D22-339933?style=flat-square" alt="Node >= 22" />
  <img src="https://img.shields.io/badge/Agents-Never%20Blocked-2EE6A6?style=flat-square" alt="Never Blocks Agents" />
  <img src="https://img.shields.io/badge/Camera-100%25%20Local%20Offline-38BDF8?style=flat-square" alt="100% Local Offline" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-94A3B8?style=flat-square" alt="MIT License" /></a>
</p>

---

## 快速开始

需要 **Node.js >= 22** 和带摄像头的桌面浏览器（支持 macOS / Windows / Linux）。

### 1. 直接体验（免安装）

```bash
npx tokenmove
```

会自动启动本地页面 `http://127.0.0.1:4193` 并打开浏览器。选一个动作点击开始即可，完成后自动关闭摄像头。

### 2. 全局安装（推荐）

```bash
npm install -g tokenmove
```

---

## 怎么用

### 随时开练

```bash
tokenmove          # 打开本地体感页
tokenmove move     # 立即触发一次运动打卡
```

### 后台定时提醒（默认每 30 分钟）

只在你亮屏活跃工作时计时，锁屏或离开电脑不会攒提醒：

```bash
tokenmove daemon              # 启动后台服务（默认每 30 分钟提醒）
tokenmove interval 45         # 调整为每 45 分钟提醒
tokenmove snooze --minutes 30 # 推迟当前提醒 30 分钟
tokenmove status              # 查看当前状态与倒计时
```

也可以直接在网页右侧面板修改提醒模式与间隔。

### 接入 Coding Agent（可选）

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

- **工位热身（坐姿可做）**：下巴写米、耸肩放松、侧腰伸展、歪头拉伸、举手伸展、扩胸开肩
- **燃脂解压**：沙袋出拳、深蹲
- **趣味动作**：空气投篮、铁山靠

---

## 命令速查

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
