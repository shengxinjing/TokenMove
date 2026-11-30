import type { ExerciseId } from "./exercises/types.js";

export type VoiceClipId =
  | "start-overhead-reach"
  | "start-squat"
  | "start-shoulder-shrug"
  | "start-neck-write"
  | "start-chest-open"
  | "start-side-bend"
  | "start-neck-tilt"
  | "start-punch-bag"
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

const ROTATING_REP_CHEERS: readonly VoiceClipId[] = [
  "rep-cheer-1",
  "rep-cheer-2",
  "rep-cheer-3",
  "rep-cheer-4",
  "rep-cheer-5",
];

const COMPLETION_CLIPS: readonly VoiceClipId[] = ["complete-1", "complete-2"];

export function getVoiceClipUrl(id: VoiceClipId): string {
  return `/audio/${id}.mp3`;
}

export function resolveVoiceClipUrl(
  id: VoiceClipId,
  moduleUrl?: string,
): string {
  if (moduleUrl) {
    try {
      return new URL(`../audio/${id}.mp3`, moduleUrl).toString();
    } catch {
      // Fall back to root-relative URL when moduleUrl cannot be parsed.
    }
  }
  return getVoiceClipUrl(id);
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
  }
}

export function pickRepCheerClip(
  exerciseId: ExerciseId,
  reps: number,
  targetReps: number,
): VoiceClipId | null {
  if (reps <= 0 || reps >= targetReps) {
    return null;
  }
  if (reps === targetReps - 1) {
    return "rep-last";
  }
  if (reps === 1) {
    return exerciseId === "neck-write" ? "rep-neck-first" : "rep-first";
  }
  if (targetReps >= 6 && reps === Math.floor(targetReps / 2)) {
    return "rep-halfway";
  }
  const index = (reps - 2) % ROTATING_REP_CHEERS.length;
  return ROTATING_REP_CHEERS[index] ?? "rep-cheer-1";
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
