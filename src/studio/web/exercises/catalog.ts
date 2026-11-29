import { NeckWriteTracker } from "./neck-write.js";
import { OverheadReachTracker } from "./overhead-reach.js";
import { ShoulderShrugTracker } from "./shoulder-shrug.js";
import { SquatTracker } from "./squat.js";
import type { ExerciseId, ExerciseTracker, GuidanceCode } from "./types.js";

export interface ExerciseDefinition {
  readonly id: ExerciseId;
  readonly name: string;
  readonly badge: string;
  readonly targetReps: number;
  readonly estimatedDurationLabel: string;
  readonly framingHint: string;
  readonly startGuidance: GuidanceCode;
  readonly steps: readonly string[];
  createTracker(): ExerciseTracker;
}

export const EXERCISE_CATALOG: readonly ExerciseDefinition[] = [
  {
    id: "overhead-reach",
    name: "桌面举手伸展",
    badge: "1A · 工位零挪动",
    targetReps: 8,
    estimatedDurationLabel: "约 30 秒",
    framingHint: "肩、肘、腕入镜即可",
    startGuidance: "start-rest",
    steps: [
      "双手自然放下，坐正或原地站立",
      "双腕举过耳线 / 头顶并保持约 1 秒",
      "慢慢放下双手回到肩下完成 1 次",
    ],
    createTracker: () => new OverheadReachTracker(),
  },
  {
    id: "squat",
    name: "深蹲",
    badge: "1B · 步退全身",
    targetReps: 10,
    estimatedDurationLabel: "约 45 秒",
    framingHint: "后退 1.5-2 米，肩、髋、膝、脚踝入镜",
    startGuidance: "start-stand",
    steps: [
      "后退 1.5-2 米站直完成姿态校准",
      "屈髋下蹲，膝盖朝脚尖方向",
      "起身完全站直完成 1 次",
    ],
    createTracker: () => new SquatTracker(),
  },
  {
    id: "shoulder-shrug",
    name: "耸肩放松",
    badge: "1C · 工位零挪动",
    targetReps: 10,
    estimatedDurationLabel: "约 30 秒",
    framingHint: "坐正或站直，面部与双肩入镜，双手自然放下",
    startGuidance: "shrug-ready",
    steps: [
      "坐正或站直，双手自然放下",
      "双肩同时向耳朵方向耸起，停一下",
      "慢慢放松落下，重复 10 次",
    ],
    createTracker: () => new ShoulderShrugTracker(),
  },
  {
    id: "neck-write",
    name: "下巴写「米」",
    badge: "1D · 颈椎活动",
    targetReps: 3,
    estimatedDurationLabel: "约 40 秒",
    framingHint: "坐正看屏幕，面部与双肩入镜，动作慢一点",
    startGuidance: "neck-center",
    steps: [
      "坐正看屏幕，下巴停在屏幕「米」字中心完成校准",
      "跟着亮起方向用下巴写横、竖、撇、捺，每识别一步实时亮绿",
      "8 个方向全部亮绿即完成 1 个「米」，回正后再写下一个，共 3 个",
    ],
    createTracker: () => new NeckWriteTracker(),
  },
];

export function getExerciseDefinition(id: ExerciseId): ExerciseDefinition {
  const found = EXERCISE_CATALOG.find((item) => item.id === id);
  if (!found) {
    return EXERCISE_CATALOG[0]!;
  }
  return found;
}
