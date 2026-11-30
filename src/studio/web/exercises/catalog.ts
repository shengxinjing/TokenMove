import { AirShotTracker } from "./air-shot.js";
import { ChestOpenTracker } from "./chest-open.js";
import { IronShoulderTracker } from "./iron-shoulder.js";
import { KamehamehaTracker } from "./kamehameha.js";
import { NeckTiltTracker } from "./neck-tilt.js";
import { NeckWriteTracker } from "./neck-write.js";
import { OverheadReachTracker } from "./overhead-reach.js";
import { PunchBagTracker } from "./punch-bag.js";
import { ShoulderShrugTracker } from "./shoulder-shrug.js";
import { SideBendTracker } from "./side-bend.js";
import { SquatTracker } from "./squat.js";
import type { ExerciseId, ExerciseTracker, GuidanceCode } from "./types.js";
import { UltramanBeamTracker } from "./ultraman-beam.js";

export interface ExerciseDefinition {
  readonly id: ExerciseId;
  readonly name: string;
  readonly category: "desk" | "active" | "fun";
  readonly badge: string;
  readonly featuredTag?: string;
  readonly targetReps: number;
  readonly unitLabel: string;
  readonly estimatedDurationLabel: string;
  readonly accent: "mint" | "sky" | "amber" | "coral";
  readonly framingHint: string;
  readonly startGuidance: GuidanceCode;
  readonly steps: readonly string[];
  createTracker(): ExerciseTracker;
}

export const EXERCISE_CATALOG: readonly ExerciseDefinition[] = [
  {
    id: "neck-write",
    name: "下巴写「米」",
    category: "desk",
    badge: "颈椎活络",
    targetReps: 10,
    unitLabel: "个",
    estimatedDurationLabel: "约 90 秒",
    accent: "mint",
    framingHint: "正对镜头看屏幕中央，面部完整入镜，动作慢一点",
    startGuidance: "neck-center",
    steps: [
      "正对镜头看屏幕中央，保持静止完成校准",
      "跟着亮起方向用下巴写横、竖、撇、捺，每识别一步实时亮绿",
      "8 个方向全部亮绿即完成 1 个「米」，回正后再写下一个，共 10 个",
    ],
    createTracker: () => new NeckWriteTracker(),
  },
  {
    id: "shoulder-shrug",
    name: "耸肩放松",
    category: "desk",
    badge: "肩颈解压",
    targetReps: 20,
    unitLabel: "次",
    estimatedDurationLabel: "约 55 秒",
    accent: "sky",
    framingHint: "坐正或站直，面部与双肩入镜，双手自然放下",
    startGuidance: "shrug-ready",
    steps: [
      "坐正或站直，双手自然放下",
      "双肩同时向耳朵方向耸起，停一下",
      "慢慢放松落下，重复 20 次",
    ],
    createTracker: () => new ShoulderShrugTracker(),
  },
  {
    id: "side-bend",
    name: "坐姿侧腰伸展",
    category: "desk",
    badge: "侧腰拉伸",
    targetReps: 20,
    unitLabel: "次",
    estimatedDurationLabel: "约 80 秒",
    accent: "mint",
    framingHint: "坐正面向镜头，头部、双肩与抬起手臂入镜即可",
    startGuidance: "side-bend-ready",
    steps: [
      "坐正面向镜头完成校准，举起外侧手臂过头顶",
      "跟着提示向目标侧轻轻弯腰拉伸，保持约 0.7 秒",
      "慢慢回正并换另一侧交替完成，共 20 次",
    ],
    createTracker: () => new SideBendTracker(),
  },
  {
    id: "neck-tilt",
    name: "左右歪头拉伸",
    category: "desk",
    badge: "颈侧放松",
    targetReps: 20,
    unitLabel: "次",
    estimatedDurationLabel: "约 65 秒",
    accent: "sky",
    framingHint: "正对镜头坐正，面部与双肩入镜，动作轻缓",
    startGuidance: "neck-tilt-ready",
    steps: [
      "正对镜头坐正、双肩放平，保持静止完成校准",
      "保持肩膀不动，耳朵向提示方向轻轻靠拢并停顿一下",
      "缓慢回正头部再换另一侧交替拉伸，共 20 次",
    ],
    createTracker: () => new NeckTiltTracker(),
  },
  {
    id: "overhead-reach",
    name: "桌面举手伸展",
    category: "desk",
    badge: "上肢伸展",
    targetReps: 20,
    unitLabel: "次",
    estimatedDurationLabel: "约 65 秒",
    accent: "amber",
    framingHint: "肩、肘、腕入镜即可",
    startGuidance: "start-rest",
    steps: [
      "双手自然放下，坐正或原地站立",
      "双腕举过耳线 / 头顶并保持约 1 秒",
      "慢慢放下双手回到肩下完成 1 次，共 20 次",
    ],
    createTracker: () => new OverheadReachTracker(),
  },
  {
    id: "chest-open",
    name: "W 字扩胸开肩",
    category: "desk",
    badge: "挺胸开肩",
    targetReps: 20,
    unitLabel: "次",
    estimatedDurationLabel: "约 50 秒",
    accent: "mint",
    framingHint: "坐正或站直，双肩、双肘与双手入镜即可",
    startGuidance: "chest-start",
    steps: [
      "双手曲肘在胸前合拢，手腕与手肘保持在胸肩高度",
      "双臂向两侧展开成 W 字扩胸，夹紧肩胛骨停顿一下",
      "双手合拢回到胸前完成 1 次，共 20 次",
    ],
    createTracker: () => new ChestOpenTracker(),
  },
  {
    id: "punch-bag",
    name: "沙袋出拳",
    category: "active",
    badge: "虚拟沙袋",
    featuredTag: "互动",
    targetReps: 20,
    unitLabel: "拳",
    estimatedDurationLabel: "约 40 秒",
    accent: "coral",
    framingHint: "坐姿直接面对屏幕即可，双肩与拳头入镜就行（无需露出手肘）",
    startGuidance: "punch-ready",
    steps: [
      "坐正面向屏幕，抬起双拳（或单拳）入镜即可快速激活虚拟沙袋",
      "左右拳均可自由出击：直接击打屏幕中的虚拟沙袋，或正对镜头出直拳",
      "击中后稍微拉回拳头即可再次出击，连打满 20 拳完成解压",
    ],
    createTracker: () => new PunchBagTracker(),
  },
  {
    id: "squat",
    name: "深蹲",
    category: "active",
    badge: "步退全身",
    targetReps: 20,
    unitLabel: "次",
    estimatedDurationLabel: "约 75 秒",
    accent: "amber",
    framingHint: "后退约 1-1.5 米，肩、髋、双膝入镜即可（无需拍到脚踝）",
    startGuidance: "start-stand",
    steps: [
      "后退约 1-1.5 米站直完成校准（拍到膝盖即可，无需脚踝）",
      "屈髋下蹲，膝盖朝脚尖方向",
      "起身完全站直完成 1 次，共 20 次",
    ],
    createTracker: () => new SquatTracker(),
  },
  {
    id: "air-shot",
    name: "空气投篮",
    category: "fun",
    badge: "丝滑压腕",
    featuredTag: "热门",
    targetReps: 15,
    unitLabel: "球",
    estimatedDurationLabel: "约 45 秒",
    accent: "coral",
    framingHint: "坐正面向镜头，头顶上方留一点空间，双肩与投篮手入镜即可",
    startGuidance: "air-shot-ready",
    steps: [
      "坐正面向屏幕，手放在胸前/下巴前做出虚拟抱球准备",
      "单手或双手标准跳投举过头顶压腕出手，触发空心入网特效",
      "收回投篮手回到胸前重新接球，连投 15 球完成热身",
    ],
    createTracker: () => new AirShotTracker(),
  },
  {
    id: "iron-shoulder",
    name: "铁山靠",
    category: "fun",
    badge: "两年半功底",
    featuredTag: "玩梗",
    targetReps: 20,
    unitLabel: "靠",
    estimatedDurationLabel: "约 40 秒",
    accent: "amber",
    framingHint: "坐正面向镜头，头肩完整入镜，左右肩旁稍微留出一点活动余量",
    startGuidance: "iron-shoulder-ready",
    steps: [
      "正对镜头坐正静止 0.35 秒完成中线校准",
      "随着节奏左右发力顶肩靠击画面两侧撞击垫，活动胸椎与肩背",
      "左右交替连靠或回正再靠均可计数，连靠 20 次激活状态",
    ],
    createTracker: () => new IronShoulderTracker(),
  },
  {
    id: "kamehameha",
    name: "龟派气功",
    category: "fun",
    badge: "中二蓄力",
    featuredTag: "玩梗",
    targetReps: 10,
    unitLabel: "发",
    estimatedDurationLabel: "约 50 秒",
    accent: "sky",
    framingHint: "坐正面向镜头，双肩与双手完整入镜，向一侧收手蓄力",
    startGuidance: "kamehameha-charge",
    steps: [
      "双手合拢收在身体左侧或右侧腰胸旁，保持 0.25 秒凝聚蓝色气弹",
      "待能量球蓄满后，双手并拢向对侧或正前方猛力推出发射气功波",
      "再次收手到身侧蓄力连发，共发射 10 发龟派气功",
    ],
    createTracker: () => new KamehamehaTracker(),
  },
  {
    id: "ultraman-beam",
    name: "奥特曼光线",
    category: "fun",
    badge: "光之巨人",
    featuredTag: "玩梗",
    targetReps: 12,
    unitLabel: "发",
    estimatedDurationLabel: "约 45 秒",
    accent: "mint",
    framingHint: "坐正面向镜头，双肩、双肘与双手入镜即可，胸前留出比划空间",
    startGuidance: "ultraman-spread",
    steps: [
      "双臂向两侧张开扩胸，为胸前彩色计时器充能（顺便开肩）",
      "双手在胸前迅速比出经典「十」字交叉手势（一小臂竖直、另一小臂横抵）",
      "保持十字姿势瞬间发射斯派修姆光线，再次张臂充能连发 12 发",
    ],
    createTracker: () => new UltramanBeamTracker(),
  },
];

export function getExerciseDefinition(id: ExerciseId): ExerciseDefinition {
  const found = EXERCISE_CATALOG.find((item) => item.id === id);
  if (!found) {
    return EXERCISE_CATALOG[0]!;
  }
  return found;
}

export function resolveExerciseIdFromQuery(
  raw: string | null | undefined,
): ExerciseId {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    const found = EXERCISE_CATALOG.find((item) => item.id === trimmed);
    if (found) {
      return found.id;
    }
  }
  return EXERCISE_CATALOG[0]!.id;
}
