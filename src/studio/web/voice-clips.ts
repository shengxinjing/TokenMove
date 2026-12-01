import type { ExerciseId } from "./exercises/types.js";
import { SUPPORTED_LOCALES, type Locale } from "./i18n.js";

export const VOICE_ASSET_VERSION = "20261201-v3";

export type VoiceClipId =
  | "start-overhead-reach"
  | "start-squat"
  | "start-shoulder-shrug"
  | "start-neck-write"
  | "start-chest-open"
  | "start-side-bend"
  | "start-neck-tilt"
  | "start-punch-bag"
  | "start-air-shot"
  | "start-iron-shoulder"
  | "start-kamehameha"
  | "start-ultraman-beam"
  | "rep-first"
  | "rep-neck-first"
  | "rep-halfway"
  | "rep-last"
  | "rep-cheer-1"
  | "rep-cheer-2"
  | "rep-cheer-3"
  | "rep-cheer-4"
  | "rep-cheer-5"
  | "complete-1"
  | "complete-2";

export interface VoiceClipDefinition {
  readonly id: VoiceClipId;
  readonly filename: `${VoiceClipId}.mp3`;
  readonly text: string;
  readonly context: string;
}

const START_CONTEXT =
  "语气轻松自然、亲切元气，像身边的运动伙伴在温柔带领热身，语速适中清晰，不要播音腔。";
const CHEER_CONTEXT =
  "语气轻快上扬、真诚鼓励，像好朋友在旁边给你加油打气，短促自然充满活力。";
const COMPLETE_CONTEXT =
  "语气开心赞赏、温暖轻松，像一起完成目标后的击掌庆祝，自然有感染力。";

export const VOICE_CLIP_DEFINITIONS: readonly VoiceClipDefinition[] = [
  {
    id: "start-overhead-reach",
    filename: "start-overhead-reach.mp3",
    text: "开始桌面举手伸展。双手举过头顶停一秒再放下，共二十次，来吧！",
    context: START_CONTEXT,
  },
  {
    id: "start-squat",
    filename: "start-squat.mp3",
    text: "开始深蹲。站远一点，屈髋下蹲再站直，共二十次，加油！",
    context: START_CONTEXT,
  },
  {
    id: "start-shoulder-shrug",
    filename: "start-shoulder-shrug.mp3",
    text: "开始耸肩放松。双肩向耳朵方向耸起，再慢慢放下，共二十次！",
    context: START_CONTEXT,
  },
  {
    id: "start-neck-write",
    filename: "start-neck-write.mp3",
    text: "开始下巴写米。先居中校准，跟着屏幕亮起的方向慢慢写，共十遍！",
    context: START_CONTEXT,
  },
  {
    id: "start-chest-open",
    filename: "start-chest-open.mp3",
    text: "开始 W 字扩胸开肩。双手先在胸前合拢，再向两侧打开扩胸，共二十次，来吧！",
    context: START_CONTEXT,
  },
  {
    id: "start-side-bend",
    filename: "start-side-bend.mp3",
    text: "开始坐姿侧腰伸展。举起手臂过头顶，跟着画面左右交替侧弯，共二十次，慢慢拉！",
    context: START_CONTEXT,
  },
  {
    id: "start-neck-tilt",
    filename: "start-neck-tilt.mp3",
    text: "开始左右歪头拉伸。双肩放平，跟着提示轻轻向左右歪头，共二十次，放松肩颈！",
    context: START_CONTEXT,
  },
  {
    id: "start-punch-bag",
    filename: "start-punch-bag.mp3",
    text: "开始虚拟沙袋打拳。抬起拳头面向屏幕，左右自由击打虚拟沙袋，共二十拳，出拳解压！",
    context: START_CONTEXT,
  },
  {
    id: "start-air-shot",
    filename: "start-air-shot.mp3",
    text: "开始空气投篮！双手胸前抱球，举过头顶丝滑压腕出手，连投十五球，球球空心！",
    context: START_CONTEXT,
  },
  {
    id: "start-iron-shoulder",
    filename: "start-iron-shoulder.mp3",
    text: "开始铁山靠热身！先静止校准，踩准节奏肩膀先往上顶、再往下顶，共二十次，展示两年半功底！",
    context: START_CONTEXT,
  },
  {
    id: "start-kamehameha",
    filename: "start-kamehameha.mp3",
    text: "开始龟派气功！双手合拢在身侧蓄满能量球，再猛力推出发射，共十发，释放中二之魂！",
    context: START_CONTEXT,
  },
  {
    id: "start-ultraman-beam",
    filename: "start-ultraman-beam.mp3",
    text: "开始奥特曼光线！先张开双臂扩胸充能，再在胸前比出十字手势发射光线，共十二发，你相信光吗！",
    context: START_CONTEXT,
  },
  {
    id: "rep-first",
    filename: "rep-first.mp3",
    text: "第一个，节奏很好！",
    context: CHEER_CONTEXT,
  },
  {
    id: "rep-neck-first",
    filename: "rep-neck-first.mp3",
    text: "第一个米字完成，很稳，继续！",
    context: CHEER_CONTEXT,
  },
  {
    id: "rep-halfway",
    filename: "rep-halfway.mp3",
    text: "已经过半啦，保持住！",
    context: CHEER_CONTEXT,
  },
  {
    id: "rep-last",
    filename: "rep-last.mp3",
    text: "最后一个，冲呀！",
    context: CHEER_CONTEXT,
  },
  {
    id: "rep-cheer-1",
    filename: "rep-cheer-1.mp3",
    text: "不错，继续！",
    context: CHEER_CONTEXT,
  },
  {
    id: "rep-cheer-2",
    filename: "rep-cheer-2.mp3",
    text: "很标准，加油！",
    context: CHEER_CONTEXT,
  },
  {
    id: "rep-cheer-3",
    filename: "rep-cheer-3.mp3",
    text: "做得好，稳住！",
    context: CHEER_CONTEXT,
  },
  {
    id: "rep-cheer-4",
    filename: "rep-cheer-4.mp3",
    text: "状态真棒！",
    context: CHEER_CONTEXT,
  },
  {
    id: "rep-cheer-5",
    filename: "rep-cheer-5.mp3",
    text: "漂亮，再来一个！",
    context: CHEER_CONTEXT,
  },
  {
    id: "complete-1",
    filename: "complete-1.mp3",
    text: "太棒了！运动完成，肩颈轻松多了，继续高效写代码吧！",
    context: COMPLETE_CONTEXT,
  },
  {
    id: "complete-2",
    filename: "complete-2.mp3",
    text: "漂亮，全部完成！休息到位，状态满格出发！",
    context: COMPLETE_CONTEXT,
  },
];

export const VOICE_CLIP_FILENAMES: ReadonlySet<string> = new Set(
  VOICE_CLIP_DEFINITIONS.map((clip) => clip.filename),
);

export const VOICE_CLIP_LOCALES: readonly Locale[] = SUPPORTED_LOCALES;

export function getVoiceClipRelativePath(
  id: VoiceClipId,
  locale: Locale = "zh",
): string {
  return locale === "zh" ? `${id}.mp3` : `${locale}/${id}.mp3`;
}

export const VOICE_CLIP_RELATIVE_PATHS: ReadonlySet<string> = new Set(
  VOICE_CLIP_LOCALES.flatMap((locale) =>
    VOICE_CLIP_DEFINITIONS.map((clip) =>
      getVoiceClipRelativePath(clip.id, locale),
    ),
  ),
);

export const VOICE_CHEER_INTERVAL = 5;

const MILESTONE_REP_CHEERS: readonly VoiceClipId[] = [
  "rep-cheer-1",
  "rep-cheer-2",
  "rep-cheer-3",
  "rep-cheer-4",
];

const COMPLETION_CLIPS: readonly VoiceClipId[] = ["complete-1", "complete-2"];

export function getVoiceClipUrl(
  id: VoiceClipId,
  locale: Locale = "zh",
): string {
  return `/audio/${getVoiceClipRelativePath(id, locale)}`;
}

export function resolveVoiceClipUrl(
  id: VoiceClipId,
  moduleUrl?: string,
  locale: Locale = "zh",
): string {
  const relPath = getVoiceClipRelativePath(id, locale);
  if (moduleUrl) {
    try {
      return new URL(`../audio/${relPath}`, moduleUrl).toString();
    } catch {
      // Fall back to root-relative URL when moduleUrl cannot be parsed.
    }
  }
  return getVoiceClipUrl(id, locale);
}

export function resolveVersionedVoiceClipUrl(
  id: VoiceClipId,
  moduleUrl?: string,
  locale: Locale = "zh",
): string {
  const baseUrl = resolveVoiceClipUrl(id, moduleUrl, locale);
  const sep = baseUrl.includes("?") ? "&" : "?";
  return `${baseUrl}${sep}v=${VOICE_ASSET_VERSION}`;
}

export const LOCALIZED_VOICE_CONTEXTS: Readonly<
  Record<
    Locale,
    {
      readonly start: string;
      readonly cheer: string;
      readonly complete: string;
    }
  >
> = {
  zh: {
    start: START_CONTEXT,
    cheer: CHEER_CONTEXT,
    complete: COMPLETE_CONTEXT,
  },
  en: {
    start:
      "Warm, natural, upbeat tone like a friendly workout buddy guiding a quick desk stretch, clear conversational pace, not a stiff announcer.",
    cheer:
      "Bright, upbeat, genuinely encouraging tone like a close friend cheering you on, short, natural, and energetic.",
    complete:
      "Happy, warm, relaxed tone like celebrating a quick win together with a high-five, natural and lively.",
  },
  ja: {
    start:
      "明るく親しみやすく自然なトーンで、身近な運動パートナーがやさしくストレッチを案内するように、聞き取りやすいテンポで話してください。アナウンサー調は避けてください。",
    cheer:
      "軽やかで前向き、心から応援するトーンで、仲の良い友達が隣で声をかけるように短く元気に話してください。",
    complete:
      "嬉しそうで温かくリラックスしたトーンで、一緒に目標を達成してハイタッチするような自然な達成感を込めて話してください。",
  },
  ko: {
    start:
      "따뜻하고 자연스러우며 활기찬 말투로, 옆에서 함께 스트레칭을 안내하는 운동 친구처럼 또렷하고 편안한 속도로 말해 주세요. 아나운서 톤은 피해 주세요.",
    cheer:
      "경쾌하고 밝으며 진심으로 응원하는 말투로, 친한 친구가 옆에서 힘을 북돋워 주듯 짧고 생기 있게 말해 주세요.",
    complete:
      "기쁘고 따뜻하며 편안한 말투로, 함께 목표를 마치고 하이파이브하듯 자연스럽게 축하하는 느낌을 담아 말해 주세요.",
  },
};

export function getLocalizedVoiceContext(
  clipId: VoiceClipId,
  locale: Locale,
): string {
  const contexts = LOCALIZED_VOICE_CONTEXTS[locale] ?? LOCALIZED_VOICE_CONTEXTS.en;
  if (clipId.startsWith("start-")) {
    return contexts.start;
  }
  if (clipId.startsWith("complete-")) {
    return contexts.complete;
  }
  return contexts.cheer;
}

const VOICE_TEXT_BY_CLIP_ZH: Readonly<Record<VoiceClipId, string>> = Object.fromEntries(
  VOICE_CLIP_DEFINITIONS.map((clip) => [clip.id, clip.text]),
) as Record<VoiceClipId, string>;

export const LOCALIZED_VOICE_SCRIPTS: Readonly<
  Record<Locale, Readonly<Record<VoiceClipId, string>>>
> = {
  zh: VOICE_TEXT_BY_CLIP_ZH,
  en: {
    "start-overhead-reach":
      "Starting overhead reach. Raise both hands overhead, hold one second, and lower. Twenty reps, let's go!",
    "start-squat":
      "Starting bodyweight squats. Step back slightly, squat down and stand tall. Twenty reps, you got this!",
    "start-shoulder-shrug":
      "Starting shoulder shrugs. Lift both shoulders toward your ears and relax down slowly. Twenty reps!",
    "start-neck-write":
      "Starting chin trace Mi. Center yourself first, then follow the lit directions slowly. Ten reps!",
    "start-chest-open":
      "Starting W-shape chest opens. Bring hands together at chest height, then open wide. Twenty reps, let's go!",
    "start-side-bend":
      "Starting seated side bends. Raise your outer arm overhead and alternate side stretches. Twenty reps, nice and slow!",
    "start-neck-tilt":
      "Starting neck side tilts. Keep shoulders level and gently tilt side to side. Twenty reps to relax your neck!",
    "start-punch-bag":
      "Starting virtual punch bag. Raise your fists and punch freely at the bag on screen. Twenty hits, let it out!",
    "start-air-shot":
      "Starting air jump shot! Load the ball at your chest, flick overhead to shoot, fifteen swishes let's go!",
    "start-iron-shoulder":
      "Starting iron shoulder pop! Hold still to calibrate, then pop your shoulders up and drive them down on the beat. Twenty reps!",
    "start-kamehameha":
      "Starting Kamehameha blast! Cup both hands at your side to charge the orb, then thrust forward to fire. Ten blasts!",
    "start-ultraman-beam":
      "Starting Spacium beam! Spread both arms wide to charge, then cross your forearms into a plus sign to fire. Twelve beams!",
    "rep-first": "First one done, great rhythm!",
    "rep-neck-first": "First Mi complete, nice and steady!",
    "rep-halfway": "Halfway there, keep it up!",
    "rep-last": "Last one, finish strong!",
    "rep-cheer-1": "Nice work, keep going!",
    "rep-cheer-2": "Clean form, you got this!",
    "rep-cheer-3": "Great pace, stay steady!",
    "rep-cheer-4": "Looking great!",
    "rep-cheer-5": "Awesome, keep moving!",
    "complete-1":
      "Awesome job! Workout complete. Your shoulders feel lighter already, back to coding!",
    "complete-2":
      "All done! Great break, you are recharged and ready to go!",
  },
  ja: {
    "start-overhead-reach":
      "デスク挙手ストレッチを始めます。両手を頭上に上げて一秒キープ、ゆっくり下ろしましょう。二十回です！",
    "start-squat":
      "スクワットを始めます。少し下がって、しゃがんでしっかり立ち上がりましょう。二十回、ファイト！",
    "start-shoulder-shrug":
      "肩すくめリラックスを始めます。両肩を耳へ引き上げて、ゆっくり下ろします。二十回いきましょう！",
    "start-neck-write":
      "あごで米の字を描きます。まず正面で校正し、光る方向へゆっくり動かしましょう。十回です！",
    "start-chest-open":
      "W 字胸開きストレッチを始めます。胸の前で手を合わせてから左右に大きく開きます。二十回いきましょう！",
    "start-side-bend":
      "座位体側ストレッチを始めます。腕を頭上に上げて、左右交互にゆっくり倒しましょう。二十回です！",
    "start-neck-tilt":
      "左右首傾げストレッチを始めます。肩を水平に保ち、左右へやさしく傾けましょう。二十回でリフレッシュ！",
    "start-punch-bag":
      "バーチャルサンドバッグを始めます。拳を上げて画面のバッグを自由にパンチ！二十発、ストレス発散！",
    "start-air-shot":
      "エアシュートを始めます！胸の前で構えて頭上へきれいにシュート、十五本決めましょう！",
    "start-iron-shoulder":
      "鉄山靠を始めます！まず静止して校正し、リズムに合わせて肩を上へ突き上げてから下へ落とし込みましょう。二十回です！",
    "start-kamehameha":
      "かめはめ波を始めます！両手を横で構えて気を溜め、前へ一気に放出！十発いきましょう！",
    "start-ultraman-beam":
      "スペシウム光線を始めます！両腕を大きく広げてチャージし、胸前で十字に組んで発射！十二発です！",
    "rep-first": "いいリズムです！",
    "rep-neck-first": "一回目完了、とても安定しています！",
    "rep-halfway": "もう半分です、その調子！",
    "rep-last": "ラスト一回、がんばって！",
    "rep-cheer-1": "ナイス！続けましょう！",
    "rep-cheer-2": "きれいなフォームです、ファイト！",
    "rep-cheer-3": "順調です、そのまま！",
    "rep-cheer-4": "とてもいい調子です！",
    "rep-cheer-5": "いいですね、あと少し！",
    "complete-1":
      "お疲れさまでした！運動完了です。肩も首もすっきり、また快適にコードを進めましょう！",
    "complete-2":
      "全部完了しました！しっかりリフレッシュできましたね、フルパワーで再開しましょう！",
  },
  ko: {
    "start-overhead-reach":
      "데스크 만세 스트레칭을 시작합니다. 양손을 머리 위로 들어 일 초 멈췄다 내리세요. 총 스무 번, 출발!",
    "start-squat":
      "스쿼트를 시작합니다. 조금 뒤로 서서 앉았다 완전히 일어서세요. 총 스무 번, 파이팅!",
    "start-shoulder-shrug":
      "어깨 으쓱 릴랙스를 시작합니다. 양어깨를 귀 쪽으로 올렸다 천천히 내리세요. 총 스무 번!",
    "start-neck-write":
      "턱으로 미 자 쓰기를 시작합니다. 정면 보정 후 불 켜진 방향을 천천히 따라가세요. 총 열 번!",
    "start-chest-open":
      "W자 가슴 열기를 시작합니다. 가슴 앞에서 양손을 모았다 양옆으로 시원하게 여세요. 총 스무 번!",
    "start-side-bend":
      "앉아서 옆구리 늘리기를 시작합니다. 팔을 머리 위로 들고 좌우 번갈아 천천히 기울이세요. 총 스무 번!",
    "start-neck-tilt":
      "좌우 목 기울이기를 시작합니다. 양어깨를 수평으로 두고 부드럽게 좌우로 기울이세요. 총 스무 번!",
    "start-punch-bag":
      "가상 샌드백 펀치를 시작합니다. 주먹을 들고 화면의 샌드백을 자유롭게 치세요. 스무 타, 스트레스 해소!",
    "start-air-shot":
      "에어 점프슛을 시작합니다! 가슴 앞에서 공을 잡고 머리 위로 부드럽게 슛하세요. 총 열다섯 골!",
    "start-iron-shoulder":
      "철산고를 시작합니다! 잠시 멈춰 보정한 뒤 리듬에 맞춰 어깨를 위로 톡 올렸다 아래로 꾹 내려 주세요. 총 스무 번!",
    "start-kamehameha":
      "에네르기파를 시작합니다! 양손을 옆구리에 모아 기를 충전하고 앞으로 힘껏 발사하세요. 총 열 발!",
    "start-ultraman-beam":
      "울트라맨 광선을 시작합니다! 양팔을 크게 펼쳐 충전한 뒤 가슴 앞에서 십자 포즈로 발사하세요. 총 열두 발!",
    "rep-first": "첫 회 완료, 리듬이 아주 좋아요!",
    "rep-neck-first": "첫 미 자 완료, 아주 안정적이에요!",
    "rep-halfway": "벌써 절반 넘었어요, 계속 가요!",
    "rep-last": "마지막 한 번, 힘내세요!",
    "rep-cheer-1": "좋아요, 계속 이어가요!",
    "rep-cheer-2": "자세가 아주 좋아요, 파이팅!",
    "rep-cheer-3": "잘하고 있어요, 그대로 유지!",
    "rep-cheer-4": "컨디션 최고예요!",
    "rep-cheer-5": "멋져요, 조금만 더!",
    "complete-1":
      "수고했어요! 운동 완료입니다. 어깨와 목이 한결 가벼워졌으니 다시 즐겁게 코딩하세요!",
    "complete-2":
      "모두 완료했습니다! 알차게 리프레시했으니 에너지 가득 채우고 출발해요!",
  },
};

export function getLocalizedVoiceScript(
  clipId: VoiceClipId,
  locale: Locale,
): string {
  return (
    LOCALIZED_VOICE_SCRIPTS[locale]?.[clipId] ??
    LOCALIZED_VOICE_SCRIPTS.en[clipId]
  );
}

export function getStartClipId(exerciseId: ExerciseId): VoiceClipId {
  switch (exerciseId) {
    case "overhead-reach":
      return "start-overhead-reach";
    case "squat":
      return "start-squat";
    case "shoulder-shrug":
      return "start-shoulder-shrug";
    case "neck-write":
      return "start-neck-write";
    case "chest-open":
      return "start-chest-open";
    case "side-bend":
      return "start-side-bend";
    case "neck-tilt":
      return "start-neck-tilt";
    case "punch-bag":
      return "start-punch-bag";
    case "air-shot":
      return "start-air-shot";
    case "iron-shoulder":
      return "start-iron-shoulder";
    case "kamehameha":
      return "start-kamehameha";
    case "ultraman-beam":
      return "start-ultraman-beam";
  }
}

export function isRepVoiceMilestone(reps: number, targetReps: number): boolean {
  return reps > 0 && reps < targetReps && reps % VOICE_CHEER_INTERVAL === 0;
}

export function pickRepCheerClip(
  _exerciseId: ExerciseId,
  reps: number,
  targetReps: number,
): VoiceClipId | null {
  if (!isRepVoiceMilestone(reps, targetReps)) {
    return null;
  }
  if (
    targetReps >= VOICE_CHEER_INTERVAL * 2 &&
    reps === Math.floor(targetReps / 2)
  ) {
    return "rep-halfway";
  }
  const milestoneIndex = Math.floor(reps / VOICE_CHEER_INTERVAL) - 1;
  const index = milestoneIndex % MILESTONE_REP_CHEERS.length;
  return MILESTONE_REP_CHEERS[index] ?? "rep-cheer-1";
}

export function pickCompletionClip(completionCount: number): VoiceClipId {
  const safeIndex = Math.abs(Math.floor(completionCount)) % COMPLETION_CLIPS.length;
  return COMPLETION_CLIPS[safeIndex] ?? "complete-1";
}

export function getPreloadClipsForExercise(
  exerciseId: ExerciseId,
  targetReps: number,
): readonly VoiceClipId[] {
  const unique = new Set<VoiceClipId>([getStartClipId(exerciseId)]);
  for (let rep = 1; rep < targetReps; rep += 1) {
    const cheer = pickRepCheerClip(exerciseId, rep, targetReps);
    if (cheer) {
      unique.add(cheer);
    }
  }
  for (const clip of COMPLETION_CLIPS) {
    unique.add(clip);
  }
  return Array.from(unique);
}
