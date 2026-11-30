import { clamp } from "./exercises/pose-math.js";
import type {
  ExerciseId,
  GuidanceCode,
  NeckSector,
  NeckStrokeId,
  NeckWriteVisualState,
} from "./exercises/types.js";

export type VisualTone = "warning" | "calibrating" | "active" | "success" | "return";

export interface SessionGuidanceContext {
  readonly exerciseId: ExerciseId;
  readonly phase: string;
  readonly gateOk: boolean;
  readonly progress: number;
  readonly metrics: Readonly<Record<string, number>>;
}

const GUIDANCE_TEXT: Readonly<Record<GuidanceCode, string>> = {
  "no-pose": "没有看到你：请面向光源，退后半步，让上半身进入画面",
  "frame-shoulders": "请退后半步，让双肩和双肘进入画面",
  "frame-wrists": "请把双手抬到画面内，或退后半步让手腕入镜",
  "frame-legs": "请后退约 1-1.5 米，让肩、髋、双膝进入画面（无需拍到脚踝）",
  "frame-head": "请坐正并退后半步，让面部和双肩进入画面",
  "relax-arms": "双手自然放下，只动肩膀",
  "keep-head": "保持头部稳定，用肩膀完成耸肩",
  "start-rest": "双手自然放下，坐正或站直，准备开始",
  "start-stand": "站直，双脚与肩同宽，准备开始",
  "raise-arms": "双手举过头顶",
  hold: "保持住",
  "lower-arms": "慢慢放下双手",
  "squat-down": "下蹲，膝盖朝脚尖方向",
  "squat-deeper": "再蹲低一点",
  "stand-up": "起身站直",
  "stand-tall": "站直，完成一次",
  "shrug-ready": "双肩放松，准备耸肩",
  "shrug-up": "双肩向耳朵方向耸起",
  "shrug-hold": "在最高点停一下",
  "shrug-down": "慢慢放松落下",
  "neck-center": "正对镜头看屏幕中央，保持静止完成校准",
  "neck-write": "用下巴跟着屏幕「米」字慢慢写：横、竖、撇、捺",
  "neck-done": "这个「米」写完了！下巴回到中心圆圈，准备下一个",
  "chest-start": "双手在胸前合拢，准备开始 W 字扩胸",
  "chest-lift-arms": "请把双手与双肘抬至胸肩高度，不要垂在身下",
  "chest-open": "双臂向两侧打开成 W 字扩胸，夹紧肩胛骨",
  "chest-hold": "扩胸到位，保持一下！",
  "chest-close": "慢慢将双手合拢回胸前",
  "side-bend-ready": "坐正面向镜头，保持静止完成校准",
  "side-bend-left": "举起右侧手臂过头顶，向左侧轻轻弯腰伸展",
  "side-bend-right": "举起左侧手臂过头顶，向右侧轻轻弯腰伸展",
  "side-bend-raise-arm": "请把外侧手臂举过头顶再侧弯",
  "side-bend-hold": "侧腰拉伸到位，保持一下！",
  "side-bend-center": "慢慢回正上身，准备换边",
  "side-bend-wrong-side": "方向反啦！请跟随画面箭头向目标侧弯腰",
  "neck-tilt-ready": "正对镜头坐正、双肩放平，正在校准...",
  "neck-tilt-left": "双肩放平不动，耳朵轻轻向左侧歪头",
  "neck-tilt-right": "双肩放平不动，耳朵轻轻向右侧歪头",
  "neck-tilt-hold": "拉伸到位，保持一下！",
  "neck-tilt-center": "慢慢回正头部，准备换边",
  "neck-tilt-keep-shoulders": "双肩保持水平，不要跟着歪头或耸肩",
  "neck-tilt-wrong-side": "方向反啦！请向画面提示的一侧歪头",
  "punch-ready": "抬拳至胸前，直接击打屏幕中的虚拟沙袋",
  "punch-guard-up": "请把拳头抬到胸前高度，不要垂在身下",
  "punch-left": "左右拳均可出击，直接击打屏幕中的虚拟沙袋！",
  "punch-right": "左右拳均可出击，直接击打屏幕中的虚拟沙袋！",
  "punch-retract": "收拳拉回再出击，或换另一只手连打",
  "punch-wrong-hand": "换另一只手出拳！",
};

const PHASE_TEXT: Readonly<Record<string, string>> = {
  framing: "机位调整",
  calibrating: "姿态校准",
  "awaiting-rest": "准备起手",
  "awaiting-close": "胸前起手",
  "awaiting-guard": "双拳护架",
  ready: "已就绪",
  raising: "抬臂中",
  opening: "扩胸中",
  open: "扩胸到位",
  closing: "收拢回位",
  holding: "顶峰保持",
  lowering: "回落复位",
  bending: "侧弯中",
  tilting: "歪头中",
  returning: "回正换边",
  punching: "出拳中",
  retracting: "收拳回防",
  up: "耸肩到位",
  down: "放松回落",
  standing: "站立就绪",
  descending: "下蹲中",
  bottom: "蹲底到位",
  ascending: "起身中",
  centering: "回正",
  writing: "写「米」中",
};

const NECK_SECTOR_ACTION: Readonly<Record<NeckSector, string>> = {
  L: "向左写「横」",
  R: "向右写「横」",
  U: "向上抬头写「竖」",
  D: "向下低头写「竖」",
  UR: "向右上方写「撇」",
  DL: "向左下方写「撇」",
  UL: "向左上方写「捺」",
  DR: "向右下方写「捺」",
};

const NECK_STROKE_LABELS: Readonly<Record<NeckStrokeId, string>> = {
  heng: "横",
  shu: "竖",
  pie: "撇",
  na: "捺",
};

export function formatGuidance(code: GuidanceCode | null): string {
  if (!code) {
    return "保持自然呼吸，跟随画面提示完成动作";
  }
  return GUIDANCE_TEXT[code];
}

export function resolveExerciseVisualTone(
  exerciseId: ExerciseId,
  phase: string,
  gateOk: boolean,
  metrics?: Readonly<Record<string, number>>,
): VisualTone {
  if (!gateOk || phase === "framing") {
    if (
      phase === "calibrating" ||
      phase === "awaiting-rest" ||
      phase === "awaiting-close" ||
      phase === "awaiting-guard"
    ) {
      return "calibrating";
    }
    return "warning";
  }

  if (
    phase === "calibrating" ||
    phase === "awaiting-rest" ||
    phase === "awaiting-close" ||
    phase === "awaiting-guard"
  ) {
    return "calibrating";
  }

  if (exerciseId === "shoulder-shrug") {
    if (phase === "up") {
      return (metrics?.qualified ?? 0) >= 1 ? "return" : "success";
    }
    if (phase === "down") {
      return "return";
    }
    return "active";
  }

  if (exerciseId === "chest-open") {
    if (phase === "open") {
      return (metrics?.qualified ?? 0) >= 1 ? "return" : "success";
    }
    if (phase === "closing") {
      return (metrics?.qualified ?? 0) >= 1 ? "return" : "active";
    }
    return "active";
  }

  if (exerciseId === "side-bend" || exerciseId === "neck-tilt") {
    if (phase === "holding") {
      return (metrics?.qualified ?? 0) >= 1 ? "return" : "success";
    }
    if (phase === "returning") {
      return "return";
    }
    return "active";
  }

  if (exerciseId === "overhead-reach") {
    if (phase === "holding") {
      return "success";
    }
    if (phase === "lowering") {
      return (metrics?.qualified ?? 0) >= 1 ? "return" : "active";
    }
    return "active";
  }

  if (exerciseId === "punch-bag") {
    if ((metrics?.wrongHand ?? 0) >= 1) {
      return "warning";
    }
    if (phase === "retracting") {
      return "return";
    }
    if (phase === "punching" && (metrics?.punchProgress ?? 0) >= 0.75) {
      return "success";
    }
    return "active";
  }

  if (exerciseId === "squat") {
    if (phase === "bottom") {
      return "success";
    }
    if (phase === "ascending") {
      return (metrics?.reachedBottom ?? 0) >= 1 ? "return" : "active";
    }
    return "active";
  }

  if (phase === "centering") {
    return "success";
  }
  return "active";
}

export function formatSessionGuidance(
  code: GuidanceCode | null,
  neckWrite?: NeckWriteVisualState,
  completedReps?: number,
  context?: SessionGuidanceContext,
): string {
  if (!neckWrite) {
    if (context && context.exerciseId === "shoulder-shrug") {
      if (context.phase === "calibrating") {
        return "双肩自然放松并保持静止，正在校准基准高度...";
      }
      if (context.phase === "ready") {
        const shrinkRatio = context.metrics.shrinkRatio ?? context.progress;
        if (shrinkRatio >= 0.35) {
          return "正在发力：继续向上耸肩，让肩线越过绿色目标线";
        }
        return "准备就绪：双肩向耳朵方向耸起，越过上方目标线";
      }
      if (context.phase === "up") {
        return (context.metrics.qualified ?? 0) >= 1
          ? "耸肩到位 ✓ 慢慢放松落回下方蓝线完成 1 次"
          : "已过目标线！在最高点停顿一下...";
      }
      if (context.phase === "down") {
        return "放松回落中，稳住一下完成本次计数...";
      }
    }
    if (context && context.exerciseId === "squat") {
      if (context.phase === "framing" && code === "frame-legs") {
        if (
          (context.metrics.missingHips ?? 1) < 1 &&
          (context.metrics.missingKnees ?? 0) >= 1
        ) {
          return "已检测到髋部：请再退后半步或稍微调低屏幕角度，让膝盖入镜（无需脚踝）";
        }
        return GUIDANCE_TEXT["frame-legs"];
      }
      if (context.phase === "calibrating") {
        return "请站直并保持静止，正在校准深蹲基准高度...";
      }
      if (context.phase === "standing") {
        const depthRatio = context.metrics.depthRatio ?? context.progress;
        if (depthRatio >= 0.3) {
          return "正在下蹲：继续屈髋向下，让髋部越过绿色目标线";
        }
        return "站姿就绪：屈髋下蹲，让髋部越过下方绿色目标线";
      }
      if (context.phase === "descending") {
        return "继续蹲低一点，让髋部越过绿色目标线";
      }
      if (context.phase === "bottom") {
        return "蹲底到位 ✓ 发力起身站直完成 1 次";
      }
      if (context.phase === "ascending") {
        return "起身中：完全站直回到上方蓝线即可 +1";
      }
    }
    if (context && context.exerciseId === "chest-open") {
      if (context.phase === "framing" && code === "chest-lift-arms") {
        return GUIDANCE_TEXT["chest-lift-arms"];
      }
      if (context.phase === "awaiting-close") {
        return "请把双手与手肘合拢在胸前，稳住开始 W 字扩胸...";
      }
      if (context.phase === "ready") {
        return "准备就绪：双臂向两侧展开成 W 字，打开双肩和胸口";
      }
      if (context.phase === "opening") {
        const openRatio = clamp(context.metrics.openRatio ?? context.progress, 0, 1);
        return openRatio >= 0.45
          ? "正在展开：继续向外拉成 W 字，夹紧肩胛骨"
          : "双臂向两侧打开，保持手腕和手肘在胸肩高度";
      }
      if (context.phase === "open") {
        return (context.metrics.qualified ?? 0) >= 1
          ? "扩胸到位 ✓ 慢慢将双手合拢回胸前完成 1 次"
          : "已打开到位！保持 W 字夹背停顿一下...";
      }
      if (context.phase === "closing") {
        return "收拢回位中：双手合拢回胸前即可 +1";
      }
    }
    if (context && context.exerciseId === "side-bend") {
      const targetLeft = (context.metrics.targetSide ?? -1) < 0;
      const sideLabel = targetLeft ? "左侧" : "右侧";
      const armSideLabel = targetLeft ? "右侧" : "左侧";
      if (context.phase === "calibrating") {
        return "坐正面向镜头并保持静止，正在校准上身基准...";
      }
      if (context.phase === "holding") {
        return (context.metrics.qualified ?? 0) >= 1
          ? `向${sideLabel}拉伸到位 ✓ 慢慢回正上身换边`
          : `已到达${sideLabel}侧弯角度！保持拉伸停顿一下...`;
      }
      if (context.phase === "returning") {
        return "回正中：回到正中坐姿即可 +1 并自动换边";
      }
      if (context.phase === "ready" || context.phase === "bending") {
        if (code === "side-bend-wrong-side" || (context.metrics.wrongSide ?? 0) >= 1) {
          return `方向反啦！请向${sideLabel}弯腰（举起${armSideLabel}手臂）`;
        }
        if (code === "side-bend-raise-arm") {
          return `请先举起${armSideLabel}手臂过头顶，再向${sideLabel}侧弯`;
        }
        if ((context.metrics.armRaised ?? 0) < 1) {
          return `请举起${armSideLabel}手臂过头顶，准备向${sideLabel}侧弯`;
        }
        const bendRatio = Math.max(
          0,
          (context.metrics.towardTargetBend ?? 0) /
            Math.max(1, context.metrics.targetBendDeg ?? 12),
        );
        if (bendRatio >= 0.35) {
          return `正在向${sideLabel}侧弯：继续缓缓弯腰拉伸侧腰...`;
        }
        return `手臂已就位：向${sideLabel}轻轻弯腰拉伸侧腰`;
      }
    }
    if (context && context.exerciseId === "neck-tilt") {
      const sideLabel = (context.metrics.targetSide ?? -1) < 0 ? "左侧" : "右侧";
      if (context.phase === "framing" && code === "neck-tilt-keep-shoulders") {
        return GUIDANCE_TEXT["neck-tilt-keep-shoulders"];
      }
      if (context.phase === "calibrating") {
        return "正对镜头坐正、双肩放平并保持静止，正在校准头部基准...";
      }
      if (context.phase === "holding") {
        return (context.metrics.qualified ?? 0) >= 1
          ? `向${sideLabel}歪头到位 ✓ 慢慢回正头部换边`
          : `向${sideLabel}拉伸到位！保持轻缓停顿一下...`;
      }
      if (context.phase === "returning") {
        return "回正中：头部回到正中即可 +1 并自动换边";
      }
      if (context.phase === "ready" || context.phase === "tilting") {
        if (code === "neck-tilt-wrong-side" || (context.metrics.wrongSide ?? 0) >= 1) {
          return `方向反啦！请保持双肩放平，向${sideLabel}歪头`;
        }
        const rollRatio = Math.max(
          0,
          (context.metrics.towardTargetRoll ?? 0) /
            Math.max(1, context.metrics.targetRollDeg ?? 15),
        );
        if (rollRatio >= 0.35) {
          return `正在向${sideLabel}歪头：继续让耳朵轻靠向${sideLabel}肩膀...`;
        }
        return `准备就绪：双肩放平，耳朵轻轻向${sideLabel}歪头拉伸`;
      }
    }
    if (context && context.exerciseId === "punch-bag") {
      if (context.phase === "framing") {
        if (code === "no-pose") {
          return GUIDANCE_TEXT["no-pose"];
        }
        if (code === "frame-shoulders") {
          return "请面向镜头坐正，让双肩完整进入画面";
        }
        if (code === "frame-wrists") {
          return "请把至少一只拳头抬进画面中（无需露出手肘）";
        }
        if (code === "punch-guard-up") {
          return "请把拳头抬到胸前高度，不要垂在身下";
        }
        return formatGuidance(code);
      }
      if (context.phase === "awaiting-guard") {
        return "拳头已入镜，正在激活虚拟沙袋...";
      }
      if (context.phase === "retracting" || code === "punch-retract") {
        return "命中！把拳头拉回胸前或换另一只手继续连击";
      }
      const p = context.metrics.punchProgress ?? context.progress;
      const combo = Math.round(context.metrics.combo ?? 0);
      if (p >= 0.55) {
        return "就差一点！直接击打屏幕中的虚拟沙袋！";
      }
      if (combo >= 3) {
        return `连击 x${combo}！左右拳自由击打沙袋，拉回即可连打`;
      }
      return "左右拳均可出击：直接击打屏幕中的沙袋，或正对镜头出直拳";
    }
    return formatGuidance(code);
  }

  if (neckWrite.phase === "framing") {
    if (code === "no-pose") {
      return GUIDANCE_TEXT["no-pose"];
    }
    return "请正对镜头，让面部完整进入画面中央";
  }

  if (neckWrite.phase === "calibrating") {
    if (
      neckWrite.holdProgress <= 0 &&
      Math.hypot(neckWrite.cursorX, neckWrite.cursorY) > 0.35
    ) {
      return "请转回正对镜头，让橙点回到中心圆圈完成校准";
    }
    return "请正对镜头看屏幕中央，保持静止完成校准...";
  }

  const repPrefix =
    typeof completedReps === "number" && completedReps > 0
      ? `第 ${completedReps + 1} 个「米」· `
      : "";

  if (neckWrite.phase === "centering") {
    if (typeof completedReps === "number" && completedReps > 0) {
      return `第 ${completedReps} 个「米」写完了！笔画已重置，下巴回中心开始第 ${completedReps + 1} 个`;
    }
    return "这个「米」写完了！笔画已重置，下巴回到中心圆圈准备写下一个";
  }

  const visitedCount = neckWrite.visitedSectors.length;
  const nextPrompt = neckWrite.nextSector
    ? `下巴${NECK_SECTOR_ACTION[neckWrite.nextSector]}`
    : "继续完成剩余笔画";

  if (visitedCount === 0) {
    if (typeof completedReps === "number" && completedReps > 0) {
      return `第 ${completedReps + 1} 个「米」已就绪！跟随亮起方向：${nextPrompt}（0/8）`;
    }
    return `校准完成！跟随亮起方向：${nextPrompt}（0/8）`;
  }

  if (neckWrite.completedStrokes.length > 0) {
    const doneLabels = neckWrite.completedStrokes
      .map((id) => NECK_STROKE_LABELS[id])
      .join("、");
    return `${repPrefix}已识别 ${visitedCount}/8 步（已完成：${doneLabels}）· 下一步：${nextPrompt}`;
  }

  return `${repPrefix}已识别 ${visitedCount}/8 步 · 下一步：${nextPrompt}`;
}

export function formatPhase(phase: string): string {
  return PHASE_TEXT[phase] ?? phase;
}
