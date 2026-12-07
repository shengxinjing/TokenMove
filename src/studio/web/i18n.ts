export type Locale = "zh" | "en" | "ja" | "ko";

export const SUPPORTED_LOCALES: readonly Locale[] = ["zh", "en", "ja", "ko"];
export const LOCALE_STORAGE_KEY = "tokenmove.locale";

export const LOCALE_HTML_LANG: Readonly<Record<Locale, string>> = {
  zh: "zh-CN",
  en: "en",
  ja: "ja",
  ko: "ko",
};

export const LOCALE_SPEECH_LANG: Readonly<Record<Locale, string>> = {
  zh: "zh-CN",
  en: "en-US",
  ja: "ja-JP",
  ko: "ko-KR",
};

export const LOCALE_DISPLAY_NAME: Readonly<Record<Locale, string>> = {
  zh: "中文",
  en: "English",
  ja: "日本語",
  ko: "한국어",
};

export interface NavigatorLike {
  readonly languages?: readonly string[];
  readonly language?: string;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem?(key: string, value: string): void;
}

export function normalizeLocale(raw: string | null | undefined): Locale | null {
  if (typeof raw !== "string") {
    return null;
  }
  const normalized = raw.trim().toLowerCase().replace(/_/g, "-");
  if (!normalized) {
    return null;
  }
  if (normalized === "zh" || normalized.startsWith("zh-")) {
    return "zh";
  }
  if (normalized === "en" || normalized.startsWith("en-")) {
    return "en";
  }
  if (normalized === "ja" || normalized.startsWith("ja-")) {
    return "ja";
  }
  if (normalized === "ko" || normalized.startsWith("ko-")) {
    return "ko";
  }
  return null;
}

export function detectSystemLocale(nav?: NavigatorLike | null): Locale {
  const target =
    nav !== undefined
      ? nav
      : typeof navigator !== "undefined"
        ? navigator
        : null;
  if (!target) {
    return "zh";
  }

  const candidates: string[] = [];
  if (Array.isArray(target.languages)) {
    for (const entry of target.languages) {
      if (typeof entry === "string" && entry.trim().length > 0) {
        candidates.push(entry);
      }
    }
  }
  if (typeof target.language === "string" && target.language.trim().length > 0) {
    candidates.push(target.language);
  }

  if (candidates.length === 0) {
    return "zh";
  }

  for (const candidate of candidates) {
    const matched = normalizeLocale(candidate);
    if (matched) {
      return matched;
    }
  }

  // Non-CJK unsupported system languages default to English.
  return "en";
}

export function readStoredLocale(storage?: StorageLike | null): Locale | null {
  try {
    const store =
      storage !== undefined
        ? storage
        : typeof window !== "undefined"
          ? window.localStorage
          : null;
    if (!store) {
      return null;
    }
    return normalizeLocale(store.getItem(LOCALE_STORAGE_KEY));
  } catch {
    return null;
  }
}

export function writeStoredLocale(
  locale: Locale,
  storage?: StorageLike | null,
): void {
  try {
    const store =
      storage !== undefined
        ? storage
        : typeof window !== "undefined"
          ? window.localStorage
          : null;
    store?.setItem?.(LOCALE_STORAGE_KEY, locale);
  } catch {
    // Ignore storage write failures in strict browser modes.
  }
}

export function resolveInitialLocale(options?: {
  search?: string;
  storage?: StorageLike | null;
  navigator?: NavigatorLike | null;
}): Locale {
  const search =
    options?.search !== undefined
      ? options.search
      : typeof window !== "undefined"
        ? window.location.search
        : "";
  if (search) {
    try {
      const qs = new URLSearchParams(search).get("lang");
      const fromQuery = normalizeLocale(qs);
      if (fromQuery) {
        return fromQuery;
      }
    } catch {
      // Ignore malformed query string.
    }
  }

  const stored = readStoredLocale(options?.storage);
  if (stored) {
    return stored;
  }

  return detectSystemLocale(options?.navigator);
}

let currentLocale: Locale = "zh";
const listeners = new Set<(locale: Locale) => void>();

function syncDocumentLang(locale: Locale): void {
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.lang = LOCALE_HTML_LANG[locale];
  }
}

export function getLocale(): Locale {
  return currentLocale;
}

export function setLocale(
  next: Locale,
  options?: { persist?: boolean; storage?: StorageLike | null },
): Locale {
  const resolved = normalizeLocale(next) ?? "zh";
  const changed = resolved !== currentLocale;
  currentLocale = resolved;
  if (options?.persist !== false) {
    writeStoredLocale(resolved, options?.storage);
  }
  syncDocumentLang(resolved);
  if (changed) {
    for (const listener of listeners) {
      try {
        listener(resolved);
      } catch {
        // Listener failures must not break locale updates.
      }
    }
  }
  return resolved;
}

export function initLocale(options?: {
  search?: string;
  storage?: StorageLike | null;
  navigator?: NavigatorLike | null;
}): Locale {
  const resolved = resolveInitialLocale(options);
  currentLocale = resolved;
  syncDocumentLang(resolved);
  return resolved;
}

export function onLocaleChange(listener: (locale: Locale) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const UI_COPY = {
  zh: {
    "page.title": "TokenMove Pose Studio",
    "brand.subtitle": "身体是烧 Token 的本钱",
    "topbar.home": "返回首页",
    "topbar.langLabel": "切换界面语言",
    "topbar.flipFront": "切换镜头",
    "topbar.flipRear": "后置镜头",
    "topbar.flipTitle": "切换前置/后置摄像头",
    "topbar.bgmOn": "配乐 开",
    "topbar.bgmOff": "配乐 关",
    "topbar.bgmTitle": "开关运动背景配乐",
    "topbar.voiceOn": "语音 开",
    "topbar.voiceOff": "语音 关",
    "topbar.voiceTitle": "开关语音动作提示与每 5 次加油鼓励",
    "topbar.offline": "100% 本地离线",
    "topbar.switchGame": "切换游戏",
    "topbar.switchGameTitle": "打开动作列表切换游戏",
    "topbar.author": "关于作者",
    "topbar.authorTitle": "关于作者 · 花果山大圣",

    "exerciseModal.title": "切换游戏",
    "exerciseModal.closeAria": "关闭切换游戏弹窗",

    "panel.exercises": "选择动作",
    "panel.progress": "实时进度",
    "panel.schedule": "提醒节奏",
    "panel.scheduleHint": "实时生效",
    "panel.guide": "机位与步骤",
    "panel.privacy":
      "视频帧与骨骼关键点只留在当前浏览器内存，完成、取消、切走标签页或超时都会立刻停止摄像头轨道。",

    "btn.startVerify": "开始摄像头验证",
    "btn.startReady": "开始动作",
    "btn.startProactive": "主动开始运动",
    "btn.loadingAssets": "资源加载中 {pct}%",
    "btn.retryPreload": "重新加载资源",
    "btn.restart": "重新开始",
    "btn.nextExercise": "下一个动作 · {name}",
    "btn.nextExerciseTitle": "切换到下一个动作：{name}",
    "btn.resume": "继续 / 重新开始",
    "btn.retry": "重试",
    "btn.cancel": "停止并释放摄像头",
    "btn.snooze": "稍后提醒",
    "btn.snoozeMinutes": "稍后 {minutes} 分钟",
    "btn.retrySync": "重试核销",
    "btn.applySchedule": "应用设置",
    "btn.applyingSchedule": "应用中...",

    "mode.staleWithActive": "原通知已过期 · 核销编号: {breakId}",
    "mode.staleLocalOnly": "通知编号已过期（仅本地练习）",
    "mode.activeBreak": "核销编号: {breakId}",
    "mode.invalidBreak": "原型模式（breakId 无效，仅本地完成）",
    "mode.daemonConnected": "Daemon 已连接",

    "daemon.dueNow": "已到期",
    "daemon.lessThanMin": "剩余 < 1 分钟",
    "daemon.remainingMins": "剩余约 {mins} 分钟",
    "daemon.timing": "计时中",
    "daemon.intervalStatus": "定时提醒 · {remaining}",
    "daemon.hybridStatus": "混合提醒 · {pct}{remaining}",
    "daemon.tokenStatus": "守护进程 · 充能 {pct}",
    "daemon.cooldownDue": "冷却中 · 定时已到期",
    "daemon.cooldownInterval": "冷却中 · 定时{remaining}",
    "daemon.cooldownSimple": "冷却中 · {remaining}",
    "daemon.dueInterval": "DUE · 定时到期",
    "daemon.dueToken": "DUE · 100%",

    "schedule.modeToken": "按 Token",
    "schedule.modeInterval": "定时间隔",
    "schedule.modeHybrid": "混合触发",
    "schedule.intervalLabel": "间隔",
    "schedule.intervalUnit": "分钟",
    "schedule.fallbackNote": "（自动在座检测受限，支持手动打卡）",
    "schedule.currentInterval": "当前：定时间隔 · 每 {minutes} 分钟{note}",
    "schedule.currentIntervalPlain": "当前：定时间隔{note}",
    "schedule.currentHybrid": "当前：混合触发 · Token 满额或每 {minutes} 分钟{note}",
    "schedule.currentHybridPlain": "当前：混合触发{note}",
    "schedule.currentToken": "当前：按 Token 满额触发{note}",
    "schedule.invalidMinutes": "请输入 1 到 240 之间的整数分钟数。",
    "schedule.saving": "正在保存设置...",
    "schedule.saveFailed": "设置保存失败：{error}",
    "schedule.savedToken": "已切换为按 Token 满额触发。",
    "schedule.savedHybrid": "已切换为混合触发（Token 满额或每 {minutes} 分钟）。",
    "schedule.savedInterval": "已切换为每 {minutes} 分钟定时提醒。",
    "schedule.saveTimeout": "设置保存超时或无法连接本地服务，请稍后重试。",

    "selector.loading": "加载中...",
    "selector.switchDuring": "练习中可直接切换",
    "selector.switchAnytime": "随时可切换",
    "phase.notStarted": "未开始",
    "phase.loading": "加载中",
    "phase.switched": "已切换",
    "phase.paused": "已暂停",
    "phase.stopped": "已停止",

    "stage.idleBadge": "已就绪",
    "stage.idleTitle": "{name} · 准备开始",
    "stage.idleDesc":
      "点击「{btn}」后才会请求摄像头权限（仅视频，无音频）。{hint}。",
    "stage.idleDescGranted":
      "摄像头已授权，点击「{btn}」或直接点选其他动作即可立即开始。{hint}。",
    "stage.preloadBadge": "资源加载中",
    "stage.preloadTitle": "正在加载动作识别资源",
    "stage.preloadDescStatic":
      "首次进入先加载本地姿态模型与语音资源，完成后点击即可直接开玩（视频帧不离开浏览器）。",
    "stage.preloadDescLocal":
      "首次进入先从 127.0.0.1 加载本地姿态模型与语音资源，完成后点击即可直接开玩。",
    "stage.preloadEngine": "正在准备识别引擎... {pct}%",
    "stage.preloadModel": "正在加载本地姿态模型与语音... {pct}%",
    "stage.preloadInit": "正在初始化姿态识别引擎... {pct}%",
    "stage.preloadErrorBadge": "加载失败",
    "stage.preloadErrorTitle": "动作识别资源加载失败",
    "stage.preloadErrorDesc":
      "本地姿态模型或 WASM 引擎加载未完成，请检查网络连接后点击下方按钮重试。",
    "stage.openingCameraTitle": "正在打开摄像头",
    "stage.openingCameraDesc":
      "识别资源已就绪，请在浏览器弹窗中允许摄像头权限（仅视频，无音频）。",
    "stage.openingCameraDescGranted":
      "识别资源已就绪，正在直接打开摄像头（仅视频，无音频）。",
    "stage.demoCaption": "动作示范",
    "stage.demoIronShoulderAlt": "鸡哥铁山靠动作示范动画",
    "stage.loadingBadge": "准备中",
    "stage.loadingTitle": "正在加载本地姿态模型与摄像头",
    "stage.loadingDescStatic":
      "全部模型与 WASM 均从当前同源本地加载，视频帧不离开浏览器。",
    "stage.loadingDescLocal":
      "全部模型与 WASM 均从 127.0.0.1 本地加载，不会上传任何画面。",
    "stage.completedBadge": "已完成",
    "stage.completedTitle": "动作核验完成，摄像头已释放",
    "stage.completedDesc": "已完成 {reps} {unit}{name}。",
    "stage.pausedBadge": "已暂停",
    "stage.pausedTitle": "标签页已切换，摄像头已自动关闭",
    "stage.pausedDesc":
      "为保护隐私与电量，离开页面后已停止采样。请点击下方按钮重新开始。",
    "stage.errorBadge": "需要处理",
    "stage.errorTitle": "无法继续当前核验",
    "stage.errorDesc": "发生未知错误，摄像头已安全释放。请重试。",

    "msg.tabHidden":
      "检测到标签页切换或最小化，已立即关闭摄像头并停止识别。切回后请手动点击重新开始。",
    "msg.staleReplaced":
      "原通知编号已过期，已自动切换为当前待核销休息（{breakId}）",
    "msg.staleExpired":
      "通知链接中的编号已过期或已核销（当前无待核销休息），现在练习不会重复核销。",
    "msg.cameraDisconnected":
      "摄像头连接已断开或权限被系统收回，请确认设备后重试。",
    "msg.flipFailed": "切换摄像头失败，已安全释放摄像头，请重试。",
    "msg.stoppedByUser": "已停止并释放摄像头，可随时重新开始。",
    "msg.initTimeout":
      "摄像头或本地姿态模型准备超时，已停止启动并释放设备，请重试。",
    "msg.snoozedBeforeStart":
      "该提醒刚刚已被推迟，摄像头已保持关闭。如需现在活动，请再次点击「{btn}」。",
    "msg.detectorFailed":
      "本地姿态识别引擎初始化失败，请确认依赖与模型文件完整后重试。",
    "msg.runtimeError": "姿态识别运行时出现异常，摄像头已关闭，请重试。",
    "msg.inactivityTimeout":
      "长时间未检测到有效动作进展，已自动超时并释放摄像头。",
    "msg.sessionTimeout": "本次动作核验已超时，摄像头已自动关闭，请重试。",
    "msg.snoozing": "正在推迟提醒...",
    "msg.snoozedUntil": "（预计 {time} 再次提醒）",
    "msg.snoozedDone": "已推迟提醒{until}，摄像头已保持关闭。仍可随时手动开始动作。",
    "msg.snoozeFailed": "稍后提醒请求未成功：{error}",
    "msg.snoozeTimeout": "稍后提醒请求超时或无法连接本地服务，请稍后重试。",

    "summary.title": "{name} · 已完成 {reps}/{target} {unit}",
    "summary.meta": "本地用时 {seconds} 秒 · 摄像头指示灯已熄灭。",
    "summary.staticDone": "网页离线核验完成，摄像头与屏幕常亮已安全释放。",
    "summary.protoDone": "原型模式：未提供有效 breakId，本次仅在本地完成计数核验。",
    "summary.syncing": "正在向本地服务发送完成信号...",
    "summary.invalidBreak": "该核销编号已失效或不是当前待完成休息",
    "summary.manualHttpErr":
      "本地运动已完成；打卡同步返回 HTTP {status}，可点击「重试核销」。",
    "summary.breakHttpErr":
      "本地核验已完成；完成信号返回 HTTP {status}（不影响本次运动记录）。",
    "summary.manualDone": "本次主动运动已记录完成。",
    "summary.manualDoneKept":
      "已完成主动运动打卡（已独立记录，未影响当前进行中的提醒周期）。",
    "summary.manualDoneReset": "已完成主动运动打卡，本轮进度与提醒计时已重置。",
    "summary.breakIdempotent": "breakId {breakId} 已核销（幂等确认）。",
    "summary.breakConfirmed": "breakId {breakId} 核销信号已确认。",
    "summary.invalidResp": "本地核验已完成；本地确认响应异常，但不影响本次运动。",
    "summary.syncTimeout":
      "本地核验已完成；无法连接本地核销接口或请求超时，可点击「重试核销」。",

    "camera.insecure":
      "当前浏览器无法启用摄像头：手机端需要通过 HTTPS（https://）或本机 127.0.0.1 访问才能授权摄像头",
    "camera.denied": "摄像头权限被拒绝，请在浏览器站点设置中允许摄像头后重试",
    "camera.toyDenied": "B站未获得摄像头授权，请允许 B站的摄像头请求后重试。",
    "camera.toyUnavailable": "暂时无法通过 B站 Toy 启动摄像头，请刷新页面后重试。",
    "camera.notFound": "没有找到可用摄像头，请检查设备连接或切换前置/后置镜头",
    "camera.inUse": "摄像头被其他应用占用，关闭后重试",
    "camera.generic": "无法打开摄像头，请检查设备状态或浏览器权限后重试",
    "camera.playFailed": "摄像头画面无法播放，请检查浏览器权限或设备状态后重试",

    "author.title": "关于作者 · 花果山大圣",
    "author.subtitle": "TokenMove · 身体是烧 Token 的本钱",
    "author.closeAria": "关闭作者弹窗",
    "author.xhsName": "小红书",
    "author.biliName": "B 站（哔哩哔哩）",
    "author.ghName": "GitHub",
    "author.xName": "X（Twitter）",
    "author.ytName": "YouTube",
    "author.douyinTitle": "抖音扫码关注",
    "author.douyinHint": "点击二维码放大",
    "author.douyinPrefix": "抖音号：",
    "author.copyDouyin": "复制抖音号",
    "author.copied": "已复制",
  },
  en: {
    "page.title": "TokenMove Pose Studio",
    "brand.subtitle": "Burn tokens, move your body.",
    "topbar.home": "Home",
    "topbar.langLabel": "Switch language",
    "topbar.flipFront": "Flip Cam",
    "topbar.flipRear": "Rear Cam",
    "topbar.flipTitle": "Switch front/rear camera",
    "topbar.bgmOn": "BGM On",
    "topbar.bgmOff": "BGM Off",
    "topbar.bgmTitle": "Toggle workout background music",
    "topbar.voiceOn": "Voice On",
    "topbar.voiceOff": "Voice Off",
    "topbar.voiceTitle": "Toggle voice coaching and every-5-reps cheers",
    "topbar.offline": "100% Local Offline",
    "topbar.switchGame": "Switch Game",
    "topbar.switchGameTitle": "Open exercise picker to switch games",
    "topbar.author": "Author",
    "topbar.authorTitle": "About · Dasheng (@shengxinjing)",

    "exerciseModal.title": "Switch Game",
    "exerciseModal.closeAria": "Close game switcher",

    "panel.exercises": "Choose Exercise",
    "panel.progress": "Live Progress",
    "panel.schedule": "Reminder Schedule",
    "panel.scheduleHint": "Live",
    "panel.guide": "Framing & Steps",
    "panel.privacy":
      "Video frames and pose landmarks stay strictly in browser memory. Camera tracks stop immediately on completion, cancel, tab switch, or timeout.",

    "btn.startVerify": "Start Camera Check",
    "btn.startReady": "Start Exercise",
    "btn.startProactive": "Start Exercise Now",
    "btn.loadingAssets": "Loading Assets {pct}%",
    "btn.retryPreload": "Reload Assets",
    "btn.restart": "Start Again",
    "btn.nextExercise": "Next: {name}",
    "btn.nextExerciseTitle": "Switch to next exercise: {name}",
    "btn.resume": "Resume / Restart",
    "btn.retry": "Retry",
    "btn.cancel": "Stop & Release Camera",
    "btn.snooze": "Snooze",
    "btn.snoozeMinutes": "Snooze {minutes}m",
    "btn.retrySync": "Retry Sync",
    "btn.applySchedule": "Apply Settings",
    "btn.applyingSchedule": "Saving...",

    "mode.staleWithActive": "Old alert expired · Break: {breakId}",
    "mode.staleLocalOnly": "Alert expired (local practice only)",
    "mode.activeBreak": "Break ID: {breakId}",
    "mode.invalidBreak": "Standalone (invalid breakId, local only)",
    "mode.daemonConnected": "Daemon Connected",

    "daemon.dueNow": "Due now",
    "daemon.lessThanMin": "< 1 min left",
    "daemon.remainingMins": "~{mins} min left",
    "daemon.timing": "Timing",
    "daemon.intervalStatus": "Interval · {remaining}",
    "daemon.hybridStatus": "Hybrid · {pct}{remaining}",
    "daemon.tokenStatus": "Daemon · Meter {pct}",
    "daemon.cooldownDue": "Cooldown · Timer due",
    "daemon.cooldownInterval": "Cooldown · Timer {remaining}",
    "daemon.cooldownSimple": "Cooldown · {remaining}",
    "daemon.dueInterval": "DUE · Timer",
    "daemon.dueToken": "DUE · 100%",

    "schedule.modeToken": "Token",
    "schedule.modeInterval": "Interval",
    "schedule.modeHybrid": "Hybrid",
    "schedule.intervalLabel": "Every",
    "schedule.intervalUnit": "min",
    "schedule.fallbackNote": " (limited presence detection; manual check-in ready)",
    "schedule.currentInterval": "Active: Interval · every {minutes} min{note}",
    "schedule.currentIntervalPlain": "Active: Interval{note}",
    "schedule.currentHybrid":
      "Active: Hybrid · token cap or every {minutes} min{note}",
    "schedule.currentHybridPlain": "Active: Hybrid{note}",
    "schedule.currentToken": "Active: Token threshold{note}",
    "schedule.invalidMinutes": "Please enter a whole number between 1 and 240.",
    "schedule.saving": "Saving settings...",
    "schedule.saveFailed": "Failed to save settings: {error}",
    "schedule.savedToken": "Switched to Token threshold mode.",
    "schedule.savedHybrid":
      "Switched to Hybrid mode (token cap or every {minutes} min).",
    "schedule.savedInterval": "Switched to {minutes}-minute active interval.",
    "schedule.saveTimeout":
      "Timed out saving settings or local daemon unreachable. Please retry.",

    "selector.loading": "Loading...",
    "selector.switchDuring": "Switch anytime mid-set",
    "selector.switchAnytime": "Switch anytime",
    "phase.notStarted": "Ready",
    "phase.loading": "Loading",
    "phase.switched": "Switched",
    "phase.paused": "Paused",
    "phase.stopped": "Stopped",

    "stage.idleBadge": "Ready",
    "stage.idleTitle": "{name} · Ready to Start",
    "stage.idleDesc":
      'Camera permission (video only, no audio) is requested only after clicking "{btn}". {hint}.',
    "stage.idleDescGranted":
      'Camera is already authorized. Click "{btn}" or pick another exercise to start right away. {hint}.',
    "stage.preloadBadge": "Loading Assets",
    "stage.preloadTitle": "Loading Pose Studio assets",
    "stage.preloadDescStatic":
      "Preloading local pose model and voice clips so you can play immediately once ready. Video frames never leave your browser.",
    "stage.preloadDescLocal":
      "Preloading local pose model and voice clips from 127.0.0.1 so you can play immediately once ready.",
    "stage.preloadEngine": "Preparing pose engine... {pct}%",
    "stage.preloadModel": "Loading local pose model & voice... {pct}%",
    "stage.preloadInit": "Initializing pose detector... {pct}%",
    "stage.preloadErrorBadge": "Load Failed",
    "stage.preloadErrorTitle": "Failed to load Pose Studio assets",
    "stage.preloadErrorDesc":
      "Could not finish loading the local pose model or WASM runtime. Check your connection and retry.",
    "stage.openingCameraTitle": "Opening camera",
    "stage.openingCameraDesc":
      "Pose assets are ready. Allow camera access (video only, no audio) to start right away.",
    "stage.openingCameraDescGranted":
      "Pose assets are ready. Opening camera directly (video only, no audio).",
    "stage.demoCaption": "Demo",
    "stage.demoIronShoulderAlt": "Iron Shoulder rhythm demo animation",
    "stage.loadingBadge": "Loading",
    "stage.loadingTitle": "Loading local pose model & camera",
    "stage.loadingDescStatic":
      "All models and WASM load locally from this origin. Video frames never leave your browser.",
    "stage.loadingDescLocal":
      "All models and WASM load from local 127.0.0.1. Zero video is ever uploaded.",
    "stage.completedBadge": "Completed",
    "stage.completedTitle": "Workout verified, camera released",
    "stage.completedDesc": "Completed {reps} {unit} of {name}.",
    "stage.pausedBadge": "Paused",
    "stage.pausedTitle": "Tab switched, camera closed automatically",
    "stage.pausedDesc":
      "Tracking stopped to protect privacy and battery. Click below to start again.",
    "stage.errorBadge": "Action Needed",
    "stage.errorTitle": "Unable to continue verification",
    "stage.errorDesc":
      "An unexpected error occurred and the camera was released safely. Please retry.",

    "msg.tabHidden":
      "Tab switch or minimize detected. Camera closed and tracking stopped. Click Start to resume.",
    "msg.staleReplaced":
      "Previous alert expired; switched automatically to current active break ({breakId}).",
    "msg.staleExpired":
      "This alert link expired or was already completed. Practice now without duplicating completion.",
    "msg.cameraDisconnected":
      "Camera disconnected or permission revoked. Check your device and retry.",
    "msg.flipFailed":
      "Failed to switch camera. Camera released safely; please retry.",
    "msg.stoppedByUser": "Stopped and released camera. Restart anytime.",
    "msg.initTimeout":
      "Camera or local pose model timed out. Startup cancelled and device released; please retry.",
    "msg.snoozedBeforeStart":
      'This reminder was just snoozed and camera stayed off. Click "{btn}" again to start now.',
    "msg.detectorFailed":
      "Local pose engine failed to initialize. Check bundled model files and retry.",
    "msg.runtimeError":
      "Pose runtime encountered an error. Camera closed; please retry.",
    "msg.inactivityTimeout":
      "No valid rep progress detected for too long. Timed out and released camera.",
    "msg.sessionTimeout":
      "Verification session timed out. Camera closed; please retry.",
    "msg.snoozing": "Snoozing reminder...",
    "msg.snoozedUntil": " (next alert around {time})",
    "msg.snoozedDone":
      "Reminder snoozed{until}. Camera stayed off; you can still start manually anytime.",
    "msg.snoozeFailed": "Snooze request failed: {error}",
    "msg.snoozeTimeout":
      "Snooze timed out or local daemon unreachable. Please retry.",

    "summary.title": "{name} · Done {reps}/{target} {unit}",
    "summary.meta": "Elapsed {seconds}s locally · Camera LED is off.",
    "summary.staticDone":
      "Offline web check complete. Camera and wake lock safely released.",
    "summary.protoDone":
      "Standalone mode: no active breakId; verified locally only.",
    "summary.syncing": "Sending completion signal to local daemon...",
    "summary.invalidBreak": "This breakId expired or is no longer active.",
    "summary.manualHttpErr":
      'Workout done locally; sync returned HTTP {status}. Click "Retry Sync".',
    "summary.breakHttpErr":
      "Workout verified locally; daemon returned HTTP {status} (your workout still counts).",
    "summary.manualDone": "Proactive workout recorded.",
    "summary.manualDoneKept":
      "Proactive workout recorded (logged separately without altering your active reminder cycle).",
    "summary.manualDoneReset":
      "Proactive workout recorded. Current meter and timer reset.",
    "summary.breakIdempotent": "breakId {breakId} already completed (idempotent).",
    "summary.breakConfirmed": "breakId {breakId} completion confirmed.",
    "summary.invalidResp":
      "Verified locally; unexpected local response, but your workout is complete.",
    "summary.syncTimeout":
      'Verified locally; daemon unreachable or timed out. Click "Retry Sync".',

    "camera.insecure":
      "Camera unavailable here: mobile browsers require HTTPS (https://) or local 127.0.0.1 to grant camera access.",
    "camera.denied":
      "Camera permission denied. Allow camera access in browser site settings and retry.",
    "camera.toyDenied":
      "Bilibili could not access your camera. Allow Bilibili's camera request and try again.",
    "camera.toyUnavailable":
      "Bilibili Toy could not start the camera. Reload the page and try again.",
    "camera.notFound":
      "No camera found. Check your device connection or switch front/rear camera.",
    "camera.inUse":
      "Camera is in use by another app. Close it and retry.",
    "camera.generic":
      "Unable to open camera. Check device status or browser permissions and retry.",
    "camera.playFailed":
      "Camera video failed to start. Check browser permissions or device status and retry.",

    "author.title": "About · Dasheng (@shengxinjing)",
    "author.subtitle": "TokenMove · Burn tokens, move your body.",
    "author.closeAria": "Close author modal",
    "author.xhsName": "Xiaohongshu",
    "author.biliName": "Bilibili",
    "author.ghName": "GitHub",
    "author.xName": "X (Twitter)",
    "author.ytName": "YouTube",
    "author.douyinTitle": "Follow on Douyin",
    "author.douyinHint": "Click QR to zoom",
    "author.douyinPrefix": "Douyin ID: ",
    "author.copyDouyin": "Copy Douyin ID",
    "author.copied": "Copied",
  },
  ja: {
    "page.title": "TokenMove Pose Studio",
    "brand.subtitle": "健康こそトークンを燃やす資本。",
    "topbar.home": "ホーム",
    "topbar.langLabel": "言語を切り替え",
    "topbar.flipFront": "カメラ切替",
    "topbar.flipRear": "背面カメラ",
    "topbar.flipTitle": "前面/背面カメラを切り替え",
    "topbar.bgmOn": "BGM オン",
    "topbar.bgmOff": "BGM オフ",
    "topbar.bgmTitle": "ワークアウト BGM のオン/オフ",
    "topbar.voiceOn": "音声 オン",
    "topbar.voiceOff": "音声 オフ",
    "topbar.voiceTitle": "音声ガイドと 5 回ごとの応援を切り替え",
    "topbar.offline": "100% ローカル処理",
    "topbar.switchGame": "ゲーム切替",
    "topbar.switchGameTitle": "種目一覧を開いてゲームを切り替え",
    "topbar.author": "作者について",
    "topbar.authorTitle": "作者 · Dasheng (@shengxinjing)",

    "exerciseModal.title": "ゲームを切り替え",
    "exerciseModal.closeAria": "ゲーム切替モーダルを閉じる",

    "panel.exercises": "種目を選ぶ",
    "panel.progress": "進捗",
    "panel.schedule": "リマインダー設定",
    "panel.scheduleHint": "即時反映",
    "panel.guide": "カメラ位置と手順",
    "panel.privacy":
      "映像と骨格データはブラウザ内メモリのみで処理されます。完了・中止・タブ切替・タイムアウト時にカメラは即時停止します。",

    "btn.startVerify": "カメラ検証を開始",
    "btn.startReady": "運動を始める",
    "btn.startProactive": "今すぐ運動を始める",
    "btn.loadingAssets": "リソース読込中 {pct}%",
    "btn.retryPreload": "リソースを再読込",
    "btn.restart": "もう一度始める",
    "btn.nextExercise": "次の種目 · {name}",
    "btn.nextExerciseTitle": "次の種目に切り替え：{name}",
    "btn.resume": "再開 / やり直す",
    "btn.retry": "再試行",
    "btn.cancel": "停止してカメラ解放",
    "btn.snooze": "あとで通知",
    "btn.snoozeMinutes": "{minutes}分あとで",
    "btn.retrySync": "同期を再試行",
    "btn.applySchedule": "設定を適用",
    "btn.applyingSchedule": "保存中...",

    "mode.staleWithActive": "古い通知は期限切れ · ID: {breakId}",
    "mode.staleLocalOnly": "通知 ID 期限切れ（ローカル練習）",
    "mode.activeBreak": "消化 ID: {breakId}",
    "mode.invalidBreak": "スタンドアロン（無効な breakId）",
    "mode.daemonConnected": "Daemon 接続済み",

    "daemon.dueNow": "時間到達",
    "daemon.lessThanMin": "残り 1 分未満",
    "daemon.remainingMins": "残り約 {mins} 分",
    "daemon.timing": "計測中",
    "daemon.intervalStatus": "タイマー · {remaining}",
    "daemon.hybridStatus": "ハイブリッド · {pct}{remaining}",
    "daemon.tokenStatus": "Daemon · 蓄積 {pct}",
    "daemon.cooldownDue": "クールダウン · タイマー到達",
    "daemon.cooldownInterval": "クールダウン · {remaining}",
    "daemon.cooldownSimple": "クールダウン · {remaining}",
    "daemon.dueInterval": "DUE · 時間到達",
    "daemon.dueToken": "DUE · 100%",

    "schedule.modeToken": "Token",
    "schedule.modeInterval": "タイマー",
    "schedule.modeHybrid": "ハイブリッド",
    "schedule.intervalLabel": "間隔",
    "schedule.intervalUnit": "分",
    "schedule.fallbackNote": "（在席検知制限中・手動開始可）",
    "schedule.currentInterval": "現在：タイマー · {minutes} 分ごと{note}",
    "schedule.currentIntervalPlain": "現在：タイマー{note}",
    "schedule.currentHybrid":
      "現在：ハイブリッド · Token 上限または {minutes} 分ごと{note}",
    "schedule.currentHybridPlain": "現在：ハイブリッド{note}",
    "schedule.currentToken": "現在：Token 上限トリガー{note}",
    "schedule.invalidMinutes": "1 から 240 の整数を入力してください。",
    "schedule.saving": "設定を保存中...",
    "schedule.saveFailed": "保存に失敗しました：{error}",
    "schedule.savedToken": "Token モードに切り替えました。",
    "schedule.savedHybrid":
      "ハイブリッドモードに切り替えました（Token 上限または {minutes} 分ごと）。",
    "schedule.savedInterval": "{minutes} 分ごとのタイマーに切り替えました。",
    "schedule.saveTimeout":
      "保存がタイムアウトしたかローカルサービスに接続できません。再試行してください。",

    "selector.loading": "読み込み中...",
    "selector.switchDuring": "運動中でも切替可能",
    "selector.switchAnytime": "いつでも切替可能",
    "phase.notStarted": "待機中",
    "phase.loading": "読込中",
    "phase.switched": "切替済み",
    "phase.paused": "一時停止",
    "phase.stopped": "停止",

    "stage.idleBadge": "準備完了",
    "stage.idleTitle": "{name} · 開始準備完了",
    "stage.idleDesc":
      "「{btn}」を押した時だけカメラ権限（映像のみ・音声なし）を要求します。{hint}。",
    "stage.idleDescGranted":
      "カメラは許可済みです。「{btn}」を押すか別の種目を選ぶとすぐ開始できます。{hint}。",
    "stage.preloadBadge": "リソース読込中",
    "stage.preloadTitle": "姿勢認識リソースを読み込み中",
    "stage.preloadDescStatic":
      "ローカル姿勢モデルと音声を先に読み込みます。完了後はそのまま開始できます（映像は外部送信されません）。",
    "stage.preloadDescLocal":
      "127.0.0.1 からローカル姿勢モデルと音声を先に読み込みます。完了後はそのまま開始できます。",
    "stage.preloadEngine": "認識エンジンを準備中... {pct}%",
    "stage.preloadModel": "ローカルモデルと音声を読み込み中... {pct}%",
    "stage.preloadInit": "姿勢検出器を初期化中... {pct}%",
    "stage.preloadErrorBadge": "読込失敗",
    "stage.preloadErrorTitle": "リソースの読み込みに失敗しました",
    "stage.preloadErrorDesc":
      "ローカルモデルまたは WASM エンジンの読み込みを完了できませんでした。接続を確認して再試行してください。",
    "stage.openingCameraTitle": "カメラを起動中",
    "stage.openingCameraDesc":
      "認識リソースは準備完了です。ブラウザの許可ダイアログでカメラ（映像のみ・音声なし）を許可してください。",
    "stage.openingCameraDescGranted":
      "認識リソースは準備完了です。カメラ（映像のみ・音声なし）をそのまま起動しています。",
    "stage.demoCaption": "お手本",
    "stage.demoIronShoulderAlt": "鉄山靠リズムのお手本アニメーション",
    "stage.loadingBadge": "準備中",
    "stage.loadingTitle": "ローカル姿勢モデルとカメラを読み込み中",
    "stage.loadingDescStatic":
      "モデルと WASM はすべて同一オリジンから読み込み、映像は外部送信しません。",
    "stage.loadingDescLocal":
      "モデルと WASM は 127.0.0.1 からローカル読込し、映像は一切送信しません。",
    "stage.completedBadge": "完了",
    "stage.completedTitle": "検証完了・カメラを解放しました",
    "stage.completedDesc": "{name}を {reps} {unit} 完了しました。",
    "stage.pausedBadge": "一時停止",
    "stage.pausedTitle": "タブ切替のためカメラを自動停止しました",
    "stage.pausedDesc":
      "プライバシーとバッテリー保護のため計測を停止しました。下のボタンで再開できます。",
    "stage.errorBadge": "要確認",
    "stage.errorTitle": "検証を続行できません",
    "stage.errorDesc":
      "予期せぬエラーが発生し、カメラを安全に解放しました。再試行してください。",

    "msg.tabHidden":
      "タブ切替または最小化を検出したため、カメラを即時停止しました。戻ってから再開してください。",
    "msg.staleReplaced":
      "古い通知は期限切れのため、現在の待機中休憩（{breakId}）へ自動切替しました。",
    "msg.staleExpired":
      "この通知リンクは期限切れまたは完了済みです。そのまま練習できます。",
    "msg.cameraDisconnected":
      "カメラが切断されたか権限が取り消されました。接続を確認して再試行してください。",
    "msg.flipFailed":
      "カメラ切替に失敗しました。カメラを安全に解放しましたので再試行してください。",
    "msg.stoppedByUser": "停止してカメラを解放しました。いつでも再開できます。",
    "msg.initTimeout":
      "カメラまたは姿勢モデルの初期化がタイムアウトしました。再試行してください。",
    "msg.snoozedBeforeStart":
      "このリマインダーは延期済みです。今すぐ運動する場合はもう一度「{btn}」を押してください。",
    "msg.detectorFailed":
      "ローカル姿勢エンジンの初期化に失敗しました。モデルファイルを確認して再試行してください。",
    "msg.runtimeError":
      "姿勢認識の実行中にエラーが発生しました。カメラを停止しました。",
    "msg.inactivityTimeout":
      "しばらく動きが検出されなかったためタイムアウトし、カメラを解放しました。",
    "msg.sessionTimeout":
      "検証がタイムアウトしたためカメラを自動停止しました。再試行してください。",
    "msg.snoozing": "通知を延期中...",
    "msg.snoozedUntil": "（{time} ごろ再通知）",
    "msg.snoozedDone":
      "通知を延期しました{until}。カメラはオフのままです。手動でいつでも始められます。",
    "msg.snoozeFailed": "延期リクエストに失敗しました：{error}",
    "msg.snoozeTimeout":
      "延期がタイムアウトしたかローカルサービスに接続できません。",

    "summary.title": "{name} · 完了 {reps}/{target} {unit}",
    "summary.meta": "ローカル所要時間 {seconds} 秒 · カメラランプ消灯済み。",
    "summary.staticDone":
      "オフライン Web 検証が完了し、カメラと画面スリープ防止を解放しました。",
    "summary.protoDone":
      "スタンドアロンモード：有効な breakId がないためローカル検証のみ完了しました。",
    "summary.syncing": "ローカルサービスへ完了信号を送信中...",
    "summary.invalidBreak": "この breakId は期限切れか対象外です。",
    "summary.manualHttpErr":
      "ローカル運動は完了しましたが同期が HTTP {status} を返しました。「同期を再試行」を押してください。",
    "summary.breakHttpErr":
      "ローカル検証は完了しましたが HTTP {status} が返りました（運動記録は有効です）。",
    "summary.manualDone": "自主ワークアウトを記録しました。",
    "summary.manualDoneKept":
      "自主ワークアウトを記録しました（現在のリマインダー周期には影響しません）。",
    "summary.manualDoneReset":
      "自主ワークアウトを記録し、現在の進捗とタイマーをリセットしました。",
    "summary.breakIdempotent": "breakId {breakId} はすでに完了済みです。",
    "summary.breakConfirmed": "breakId {breakId} の完了を確認しました。",
    "summary.invalidResp":
      "ローカル検証は完了しました（応答形式に異常がありましたが問題ありません）。",
    "summary.syncTimeout":
      "ローカル検証は完了しましたが同期に接続できません。「同期を再試行」を押してください。",

    "camera.insecure":
      "このブラウザではカメラを起動できません：モバイルでは HTTPS（https://）または 127.0.0.1 で開く必要があります。",
    "camera.denied":
      "カメラ権限が拒否されました。ブラウザのサイト設定でカメラを許可してから再試行してください。",
    "camera.toyDenied":
      "Bilibili のカメラアクセスが許可されていません。アクセスを許可してから再試行してください。",
    "camera.toyUnavailable":
      "Bilibili Toy でカメラを起動できませんでした。ページを再読み込みしてから再試行してください。",
    "camera.notFound":
      "利用可能なカメラが見つかりません。接続確認またはカメラ切替を試してください。",
    "camera.inUse":
      "カメラが他のアプリで使用中です。閉じてから再試行してください。",
    "camera.generic":
      "カメラを開けません。デバイス状態または権限設定を確認して再試行してください。",
    "camera.playFailed":
      "カメラ映像を再生できません。権限またはデバイス状態を確認して再試行してください。",

    "author.title": "作者 · Dasheng (@shengxinjing)",
    "author.subtitle": "TokenMove · 健康こそトークンを燃やす資本。",
    "author.closeAria": "作者モーダルを閉じる",
    "author.xhsName": "Xiaohongshu",
    "author.biliName": "Bilibili",
    "author.ghName": "GitHub",
    "author.xName": "X (Twitter)",
    "author.ytName": "YouTube",
    "author.douyinTitle": "Douyin QR フォロー",
    "author.douyinHint": "クリックで拡大",
    "author.douyinPrefix": "Douyin ID: ",
    "author.copyDouyin": "ID をコピー",
    "author.copied": "コピー済み",
  },
  ko: {
    "page.title": "TokenMove Pose Studio",
    "brand.subtitle": "건강이 곧 토큰을 태우는 밑천입니다.",
    "topbar.home": "홈",
    "topbar.langLabel": "언어 전환",
    "topbar.flipFront": "카메라 전환",
    "topbar.flipRear": "후면 카메라",
    "topbar.flipTitle": "전면/후면 카메라 전환",
    "topbar.bgmOn": "배경음 켜짐",
    "topbar.bgmOff": "배경음 꺼짐",
    "topbar.bgmTitle": "운동 배경 음악 켜기/끄기",
    "topbar.voiceOn": "음성 켜짐",
    "topbar.voiceOff": "음성 꺼짐",
    "topbar.voiceTitle": "음성 가이드 및 5회마다 응원 켜기/끄기",
    "topbar.offline": "100% 로컬 오프라인",
    "topbar.switchGame": "게임 전환",
    "topbar.switchGameTitle": "운동 목록을 열어 게임 전환",
    "topbar.author": "제작자",
    "topbar.authorTitle": "제작자 · Dasheng (@shengxinjing)",

    "exerciseModal.title": "게임 전환",
    "exerciseModal.closeAria": "게임 전환 창 닫기",

    "panel.exercises": "운동 선택",
    "panel.progress": "실시간 진행",
    "panel.schedule": "알림 주기",
    "panel.scheduleHint": "즉시 적용",
    "panel.guide": "카메라 구도 및 방법",
    "panel.privacy":
      "영상 프레임과 포즈 좌표는 브라우저 메모리에서만 처리됩니다. 완료·취소·탭 전환·시간 초과 시 카메라가 즉시 꺼집니다.",

    "btn.startVerify": "카메라 인증 시작",
    "btn.startReady": "운동 시작",
    "btn.startProactive": "지금 바로 운동하기",
    "btn.loadingAssets": "리소스 로딩 중 {pct}%",
    "btn.retryPreload": "리소스 다시 불러오기",
    "btn.restart": "다시 시작",
    "btn.nextExercise": "다음 운동 · {name}",
    "btn.nextExerciseTitle": "다음 운동으로 전환: {name}",
    "btn.resume": "계속 / 다시 시작",
    "btn.retry": "다시 시도",
    "btn.cancel": "중지 및 카메라 해제",
    "btn.snooze": "나중에 알림",
    "btn.snoozeMinutes": "{minutes}분 뒤 알림",
    "btn.retrySync": "동기화 재시도",
    "btn.applySchedule": "설정 적용",
    "btn.applyingSchedule": "저장 중...",

    "mode.staleWithActive": "이전 알림 만료 · ID: {breakId}",
    "mode.staleLocalOnly": "알림 ID 만료 (로컬 연습 전용)",
    "mode.activeBreak": "인증 ID: {breakId}",
    "mode.invalidBreak": "스탠드얼론 (잘못된 breakId)",
    "mode.daemonConnected": "Daemon 연결됨",

    "daemon.dueNow": "알림 도달",
    "daemon.lessThanMin": "1분 미만 남음",
    "daemon.remainingMins": "약 {mins}분 남음",
    "daemon.timing": "측정 중",
    "daemon.intervalStatus": "타이머 · {remaining}",
    "daemon.hybridStatus": "하이브리드 · {pct}{remaining}",
    "daemon.tokenStatus": "Daemon · 누적 {pct}",
    "daemon.cooldownDue": "쿨다운 · 타이머 도달",
    "daemon.cooldownInterval": "쿨다운 · {remaining}",
    "daemon.cooldownSimple": "쿨다운 · {remaining}",
    "daemon.dueInterval": "DUE · 시간 도달",
    "daemon.dueToken": "DUE · 100%",

    "schedule.modeToken": "토큰",
    "schedule.modeInterval": "타이머",
    "schedule.modeHybrid": "하이브리드",
    "schedule.intervalLabel": "간격",
    "schedule.intervalUnit": "분",
    "schedule.fallbackNote": " (자동 자리 감지 제한, 수동 시작 지원)",
    "schedule.currentInterval": "현재: 타이머 · {minutes}분마다{note}",
    "schedule.currentIntervalPlain": "현재: 타이머{note}",
    "schedule.currentHybrid":
      "현재: 하이브리드 · 토큰 한도 또는 {minutes}분마다{note}",
    "schedule.currentHybridPlain": "현재: 하이브리드{note}",
    "schedule.currentToken": "현재: 토큰 한도 트리거{note}",
    "schedule.invalidMinutes": "1에서 240 사이의 정수를 입력하세요.",
    "schedule.saving": "설정 저장 중...",
    "schedule.saveFailed": "설정 저장 실패: {error}",
    "schedule.savedToken": "토큰 모드로 전환했습니다.",
    "schedule.savedHybrid":
      "하이브리드 모드로 전환했습니다(토큰 한도 또는 {minutes}분마다).",
    "schedule.savedInterval": "{minutes}분 간격 타이머로 전환했습니다.",
    "schedule.saveTimeout":
      "설정 저장 시간이 초과되었거나 로컬 서비스에 연결할 수 없습니다.",

    "selector.loading": "불러오는 중...",
    "selector.switchDuring": "운동 중 즉시 전환 가능",
    "selector.switchAnytime": "언제든 전환 가능",
    "phase.notStarted": "대기 중",
    "phase.loading": "로딩 중",
    "phase.switched": "전환됨",
    "phase.paused": "일시 정지",
    "phase.stopped": "중지됨",

    "stage.idleBadge": "준비 완료",
    "stage.idleTitle": "{name} · 시작 준비",
    "stage.idleDesc":
      '"{btn}"을 누른 후에만 카메라 권한(영상 전용, 오디오 없음)을 요청합니다. {hint}.',
    "stage.idleDescGranted":
      '카메라 권한이 이미 허용되어 있습니다. "{btn}"을 누르거나 다른 운동을 선택하면 바로 시작됩니다. {hint}.',
    "stage.preloadBadge": "리소스 로딩 중",
    "stage.preloadTitle": "포즈 인식 리소스 불러오는 중",
    "stage.preloadDescStatic":
      "로컬 포즈 모델과 음성을 먼저 불러옵니다. 완료되면 바로 시작할 수 있으며 영상은 브라우저 밖으로 전송되지 않습니다.",
    "stage.preloadDescLocal":
      "127.0.0.1에서 로컬 포즈 모델과 음성을 먼저 불러옵니다. 완료되면 바로 시작할 수 있습니다.",
    "stage.preloadEngine": "인식 엔진 준비 중... {pct}%",
    "stage.preloadModel": "로컬 포즈 모델과 음성 불러오는 중... {pct}%",
    "stage.preloadInit": "포즈 감지기 초기화 중... {pct}%",
    "stage.preloadErrorBadge": "로딩 실패",
    "stage.preloadErrorTitle": "포즈 인식 리소스 로딩 실패",
    "stage.preloadErrorDesc":
      "로컬 포즈 모델 또는 WASM 엔진을 불러오지 못했습니다. 연결을 확인한 뒤 다시 시도해 주세요.",
    "stage.openingCameraTitle": "카메라 여는 중",
    "stage.openingCameraDesc":
      "인식 리소스가 준비되었습니다. 브라우저 팝업에서 카메라 권한(영상 전용, 오디오 없음)을 허용하면 바로 시작됩니다.",
    "stage.openingCameraDescGranted":
      "인식 리소스가 준비되었습니다. 카메라(영상 전용, 오디오 없음)를 바로 열고 있습니다.",
    "stage.demoCaption": "시범",
    "stage.demoIronShoulderAlt": "철산고 리듬 시범 애니메이션",
    "stage.loadingBadge": "준비 중",
    "stage.loadingTitle": "로컬 포즈 모델과 카메라 불러오는 중",
    "stage.loadingDescStatic":
      "모든 모델과 WASM은 현재 도메인에서 로컬 로드되며 영상은 외부로 전송되지 않습니다.",
    "stage.loadingDescLocal":
      "모든 모델과 WASM은 127.0.0.1에서 로드되며 영상은 업로드되지 않습니다.",
    "stage.completedBadge": "완료",
    "stage.completedTitle": "운동 인증 완료 · 카메라 해제됨",
    "stage.completedDesc": "{name} {reps} {unit} 완료했습니다.",
    "stage.pausedBadge": "일시 정지",
    "stage.pausedTitle": "탭 전환으로 카메라가 자동 종료되었습니다",
    "stage.pausedDesc":
      "개인정보와 배터리 보호를 위해 측정을 중지했습니다. 아래 버튼으로 다시 시작하세요.",
    "stage.errorBadge": "확인 필요",
    "stage.errorTitle": "인증을 계속할 수 없습니다",
    "stage.errorDesc":
      "알 수 없는 오류가 발생해 카메라를 안전하게 해제했습니다. 다시 시도해 주세요.",

    "msg.tabHidden":
      "탭 전환 또는 최소화가 감지되어 카메라를 즉시 종료했습니다. 돌아온 후 다시 시작해 주세요.",
    "msg.staleReplaced":
      "이전 알림이 만료되어 현재 대기 중인 휴식({breakId})으로 자동 전환했습니다.",
    "msg.staleExpired":
      "이 알림 링크는 만료되었거나 이미 완료되었습니다. 중복 반영 없이 연습할 수 있습니다.",
    "msg.cameraDisconnected":
      "카메라 연결이 끊어졌거나 권한이 철회되었습니다. 장치를 확인하고 다시 시도하세요.",
    "msg.flipFailed":
      "카메라 전환에 실패했습니다. 카메라를 안전하게 해제했으니 다시 시도해 주세요.",
    "msg.stoppedByUser": "중지하고 카메라를 해제했습니다. 언제든 다시 시작할 수 있습니다.",
    "msg.initTimeout":
      "카메라 또는 로컬 포즈 모델 준비 시간이 초과되었습니다. 다시 시도해 주세요.",
    "msg.snoozedBeforeStart":
      '방금 알림이 미뤄져 카메라가 꺼져 있습니다. 지금 운동하려면 "{btn}"을 다시 누르세요.',
    "msg.detectorFailed":
      "로컬 포즈 엔진 초기화에 실패했습니다. 모델 파일을 확인하고 다시 시도하세요.",
    "msg.runtimeError":
      "포즈 인식 실행 중 오류가 발생하여 카메라를 종료했습니다. 다시 시도하세요.",
    "msg.inactivityTimeout":
      "오랫동안 유효한 동작이 감지되지 않아 시간 초과로 카메라를 해제했습니다.",
    "msg.sessionTimeout":
      "운동 인증 시간이 초과되어 카메라를 자동 종료했습니다. 다시 시도해 주세요.",
    "msg.snoozing": "알림을 미루는 중...",
    "msg.snoozedUntil": " ({time}쯤 다시 알림)",
    "msg.snoozedDone":
      "알림을 미뤘습니다{until}. 카메라는 꺼져 있으며 언제든 직접 시작할 수 있습니다.",
    "msg.snoozeFailed": "알림 미루기 실패: {error}",
    "msg.snoozeTimeout":
      "요청 시간이 초과되었거나 로컬 서비스에 연결할 수 없습니다.",

    "summary.title": "{name} · 완료 {reps}/{target} {unit}",
    "summary.meta": "소요 시간 {seconds}초 · 카메라 표시등 꺼짐.",
    "summary.staticDone":
      "오프라인 웹 인증이 완료되어 카메라와 화면 켜짐 유지가 해제되었습니다.",
    "summary.protoDone":
      "스탠드얼론 모드: 유효한 breakId가 없어 로컬 인증만 완료했습니다.",
    "summary.syncing": "로컬 서비스로 완료 신호를 보내는 중...",
    "summary.invalidBreak": "이 breakId는 만료되었거나 현재 활성 휴식이 아닙니다.",
    "summary.manualHttpErr":
      '로컬 운동은 완료되었으나 동기화가 HTTP {status}를 반환했습니다. "동기화 재시도"를 누르세요.',
    "summary.breakHttpErr":
      "로컬 인증은 완료되었으나 HTTP {status}가 반환되었습니다(운동 기록은 유지됩니다).",
    "summary.manualDone": "자발적 운동이 기록되었습니다.",
    "summary.manualDoneKept":
      "자발적 운동이 별도로 기록되었습니다(현재 알림 주기는 유지됩니다).",
    "summary.manualDoneReset":
      "자발적 운동이 기록되어 현재 진행률과 타이머가 초기화되었습니다.",
    "summary.breakIdempotent": "breakId {breakId}는 이미 완료 처리되었습니다.",
    "summary.breakConfirmed": "breakId {breakId} 완료 신호가 확인되었습니다.",
    "summary.invalidResp":
      "로컬 인증은 완료되었으나 응답 형식이 올바르지 않습니다.",
    "summary.syncTimeout":
      '로컬 인증은 완료되었으나 서비스에 연결할 수 없습니다. "동기화 재시도"를 누르세요.',

    "camera.insecure":
      "카메라를 열 수 없습니다: 모바일 브라우저는 HTTPS(https://) 또는 로컬 127.0.0.1 접속이 필요합니다.",
    "camera.denied":
      "카메라 권한이 거부되었습니다. 브라우저 사이트 설정에서 카메라를 허용한 뒤 다시 시도하세요.",
    "camera.toyDenied":
      "Bilibili의 카메라 접근이 허용되지 않았습니다. 카메라 접근을 허용한 뒤 다시 시도하세요.",
    "camera.toyUnavailable":
      "Bilibili Toy에서 카메라를 열 수 없습니다. 페이지를 새로고침한 뒤 다시 시도하세요.",
    "camera.notFound":
      "사용 가능한 카메라를 찾지 못했습니다. 장치 연결을 확인하거나 카메라를 전환해 보세요.",
    "camera.inUse":
      "다른 앱에서 카메라를 사용 중입니다. 해당 앱을 닫고 다시 시도하세요.",
    "camera.generic":
      "카메라를 열 수 없습니다. 장치 상태나 브라우저 권한을 확인하고 다시 시도하세요.",
    "camera.playFailed":
      "카메라 영상을 재생할 수 없습니다. 권한이나 장치 상태를 확인하고 다시 시도하세요.",

    "author.title": "제작자 · Dasheng (@shengxinjing)",
    "author.subtitle": "TokenMove · 건강이 곧 토큰을 태우는 밑천입니다.",
    "author.closeAria": "제작자 창 닫기",
    "author.xhsName": "Xiaohongshu",
    "author.biliName": "Bilibili",
    "author.ghName": "GitHub",
    "author.xName": "X (Twitter)",
    "author.ytName": "YouTube",
    "author.douyinTitle": "Douyin QR 팔로우",
    "author.douyinHint": "클릭해서 확대",
    "author.douyinPrefix": "Douyin ID: ",
    "author.copyDouyin": "ID 복사",
    "author.copied": "복사됨",
  },
} as const;

export type UiCopyKey = keyof (typeof UI_COPY)["zh"];

export function t(
  key: UiCopyKey,
  vars?: Readonly<Record<string, string | number>>,
  locale: Locale = currentLocale,
): string {
  const table = UI_COPY[locale] ?? UI_COPY.zh;
  let template: string = table[key] ?? UI_COPY.zh[key] ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      template = template.replaceAll(`{${k}}`, String(v));
    }
  }
  return template;
}

export function applyDomTranslations(
  root: ParentNode = document,
  locale: Locale = currentLocale,
): void {
  if (typeof document !== "undefined") {
    document.title = t("page.title", undefined, locale);
  }
  root.querySelectorAll<HTMLElement>("[data-i18n]").forEach((el) => {
    const key = el.dataset.i18n as UiCopyKey | undefined;
    if (!key || !(key in UI_COPY.zh)) {
      return;
    }
    el.textContent = t(key, undefined, locale);
  });
  root.querySelectorAll<HTMLElement>("[data-i18n-title]").forEach((el) => {
    const key = el.dataset.i18nTitle as UiCopyKey | undefined;
    if (!key || !(key in UI_COPY.zh)) {
      return;
    }
    el.setAttribute("title", t(key, undefined, locale));
  });
  root.querySelectorAll<HTMLElement>("[data-i18n-aria-label]").forEach((el) => {
    const key = el.dataset.i18nAriaLabel as UiCopyKey | undefined;
    if (!key || !(key in UI_COPY.zh)) {
      return;
    }
    el.setAttribute("aria-label", t(key, undefined, locale));
  });
  root.querySelectorAll<HTMLElement>("[data-i18n-alt]").forEach((el) => {
    const key = el.dataset.i18nAlt as UiCopyKey | undefined;
    if (!key || !(key in UI_COPY.zh)) {
      return;
    }
    el.setAttribute("alt", t(key, undefined, locale));
  });
}
