import { clamp } from "./exercises/pose-math.js";
import type {
  ExerciseId,
  GuidanceCode,
  NeckWriteVisualState,
} from "./exercises/types.js";
import { type Locale, getLocale } from "./i18n.js";
import {
  HUD_GUIDANCE_TEXT,
  HUD_NECK_SECTOR_ACTION,
  HUD_NECK_STROKE_LABELS,
  HUD_PHASE_TEXT,
  getHudDynamicCopy,
} from "./i18n-hud.js";

export type VisualTone = "warning" | "calibrating" | "active" | "success" | "return";

export interface SessionGuidanceContext {
  readonly exerciseId: ExerciseId;
  readonly phase: string;
  readonly gateOk: boolean;
  readonly progress: number;
  readonly metrics: Readonly<Record<string, number>>;
}

export function formatGuidance(
  code: GuidanceCode | null,
  locale: Locale = getLocale(),
): string {
  const dyn = getHudDynamicCopy(locale);
  if (!code) {
    return dyn.defaultGuidance;
  }
  return HUD_GUIDANCE_TEXT[locale]?.[code] ?? HUD_GUIDANCE_TEXT.zh[code];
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
      phase === "awaiting-guard" ||
      phase === "awaiting-load"
    ) {
      return "calibrating";
    }
    return "warning";
  }

  if (
    phase === "calibrating" ||
    phase === "awaiting-rest" ||
    phase === "awaiting-close" ||
    phase === "awaiting-guard" ||
    phase === "awaiting-load"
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

  if (exerciseId === "air-shot") {
    if (phase === "reloading") {
      return "return";
    }
    if (phase === "shooting" && (metrics?.shotProgress ?? 0) >= 0.85) {
      return "success";
    }
    return "active";
  }

  if (exerciseId === "iron-shoulder") {
    if ((metrics?.wrongSide ?? 0) >= 1) {
      return "warning";
    }
    if (phase === "strike-right") {
      return (metrics?.rightProgress ?? 0) >= 0.8 ? "success" : "return";
    }
    if (phase === "pop-up" && (metrics?.upProgress ?? 0) >= 0.75) {
      return "success";
    }
    return "active";
  }

  if (exerciseId === "kamehameha") {
    if (phase === "firing" || phase === "charged") {
      return "success";
    }
    if (phase === "cooldown") {
      return "return";
    }
    if (phase === "charging") {
      return "calibrating";
    }
    return "active";
  }

  if (exerciseId === "ultraman-beam") {
    if (phase === "firing" || phase === "crossing") {
      return "success";
    }
    if (phase === "cooldown") {
      return "return";
    }
    if (phase === "charging") {
      return "calibrating";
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
  locale: Locale = getLocale(),
): string {
  const dyn = getHudDynamicCopy(locale);
  const guidanceTable = HUD_GUIDANCE_TEXT[locale] ?? HUD_GUIDANCE_TEXT.zh;
  const sectorActions = HUD_NECK_SECTOR_ACTION[locale] ?? HUD_NECK_SECTOR_ACTION.zh;
  const strokeLabels = HUD_NECK_STROKE_LABELS[locale] ?? HUD_NECK_STROKE_LABELS.zh;

  if (!neckWrite) {
    if (context && context.exerciseId === "shoulder-shrug") {
      if (context.phase === "calibrating") {
        return dyn.shrugCalibrating;
      }
      if (context.phase === "ready") {
        const shrinkRatio = context.metrics.shrinkRatio ?? context.progress;
        if (shrinkRatio >= 0.35) {
          return dyn.shrugProgressing;
        }
        return dyn.shrugReady;
      }
      if (context.phase === "up") {
        return (context.metrics.qualified ?? 0) >= 1
          ? dyn.shrugQualified
          : dyn.shrugHold;
      }
      if (context.phase === "down") {
        return dyn.shrugDown;
      }
    }
    if (context && context.exerciseId === "squat") {
      if (context.phase === "framing" && code === "frame-legs") {
        if (
          (context.metrics.missingHips ?? 1) < 1 &&
          (context.metrics.missingKnees ?? 0) >= 1
        ) {
          return dyn.squatMissingKnees;
        }
        return guidanceTable["frame-legs"];
      }
      if (context.phase === "calibrating") {
        return dyn.squatCalibrating;
      }
      if (context.phase === "standing") {
        const depthRatio = context.metrics.depthRatio ?? context.progress;
        if (depthRatio >= 0.3) {
          return dyn.squatProgressing;
        }
        return dyn.squatReady;
      }
      if (context.phase === "descending") {
        return dyn.squatDescending;
      }
      if (context.phase === "bottom") {
        return dyn.squatBottom;
      }
      if (context.phase === "ascending") {
        return dyn.squatAscending;
      }
    }
    if (context && context.exerciseId === "chest-open") {
      if (context.phase === "framing" && code === "chest-lift-arms") {
        return guidanceTable["chest-lift-arms"];
      }
      if (context.phase === "awaiting-close") {
        return dyn.chestAwaitingClose;
      }
      if (context.phase === "ready") {
        return dyn.chestReady;
      }
      if (context.phase === "opening") {
        const openRatio = clamp(context.metrics.openRatio ?? context.progress, 0, 1);
        return openRatio >= 0.45 ? dyn.chestOpeningMid : dyn.chestOpeningStart;
      }
      if (context.phase === "open") {
        return (context.metrics.qualified ?? 0) >= 1
          ? dyn.chestQualified
          : dyn.chestHold;
      }
      if (context.phase === "closing") {
        return dyn.chestClosing;
      }
    }
    if (context && context.exerciseId === "side-bend") {
      const targetLeft = (context.metrics.targetSide ?? -1) < 0;
      const sideLabel = targetLeft ? dyn.leftSide : dyn.rightSide;
      const armSideLabel = targetLeft ? dyn.rightSide : dyn.leftSide;
      if (context.phase === "calibrating") {
        return dyn.sideBendCalibrating;
      }
      if (context.phase === "holding") {
        return (context.metrics.qualified ?? 0) >= 1
          ? dyn.sideBendQualified(sideLabel)
          : dyn.sideBendHold(sideLabel);
      }
      if (context.phase === "returning") {
        return dyn.sideBendReturning;
      }
      if (context.phase === "ready" || context.phase === "bending") {
        if (code === "side-bend-wrong-side" || (context.metrics.wrongSide ?? 0) >= 1) {
          return dyn.sideBendWrong(sideLabel, armSideLabel);
        }
        if (code === "side-bend-raise-arm") {
          return dyn.sideBendRaiseArm(sideLabel, armSideLabel);
        }
        if ((context.metrics.armRaised ?? 0) < 1) {
          return dyn.sideBendNeedArm(sideLabel, armSideLabel);
        }
        const bendRatio = Math.max(
          0,
          (context.metrics.towardTargetBend ?? 0) /
            Math.max(1, context.metrics.targetBendDeg ?? 12),
        );
        if (bendRatio >= 0.35) {
          return dyn.sideBendProgressing(sideLabel);
        }
        return dyn.sideBendReady(sideLabel);
      }
    }
    if (context && context.exerciseId === "neck-tilt") {
      const sideLabel =
        (context.metrics.targetSide ?? -1) < 0 ? dyn.leftSide : dyn.rightSide;
      if (context.phase === "framing" && code === "neck-tilt-keep-shoulders") {
        return guidanceTable["neck-tilt-keep-shoulders"];
      }
      if (context.phase === "calibrating") {
        return dyn.neckTiltCalibrating;
      }
      if (context.phase === "holding") {
        return (context.metrics.qualified ?? 0) >= 1
          ? dyn.neckTiltQualified(sideLabel)
          : dyn.neckTiltHold(sideLabel);
      }
      if (context.phase === "returning") {
        return dyn.neckTiltReturning;
      }
      if (context.phase === "ready" || context.phase === "tilting") {
        if (code === "neck-tilt-wrong-side" || (context.metrics.wrongSide ?? 0) >= 1) {
          return dyn.neckTiltWrong(sideLabel);
        }
        const rollRatio = Math.max(
          0,
          (context.metrics.towardTargetRoll ?? 0) /
            Math.max(1, context.metrics.targetRollDeg ?? 15),
        );
        if (rollRatio >= 0.35) {
          return dyn.neckTiltProgressing(sideLabel);
        }
        return dyn.neckTiltReady(sideLabel);
      }
    }
    if (context && context.exerciseId === "punch-bag") {
      if (context.phase === "framing") {
        if (code === "no-pose") {
          return guidanceTable["no-pose"];
        }
        if (code === "frame-shoulders") {
          return dyn.punchFrameShoulders;
        }
        if (code === "frame-wrists") {
          return dyn.punchFrameWrists;
        }
        if (code === "punch-guard-up") {
          return dyn.punchGuardUp;
        }
        return formatGuidance(code, locale);
      }
      if (context.phase === "awaiting-guard") {
        return dyn.punchActivating;
      }
      if (context.phase === "retracting" || code === "punch-retract") {
        return dyn.punchRetract;
      }
      const p = context.metrics.punchProgress ?? context.progress;
      const combo = Math.round(context.metrics.combo ?? 0);
      if (p >= 0.55) {
        return dyn.punchAlmostHit;
      }
      if (combo >= 3) {
        return dyn.punchCombo(combo);
      }
      return dyn.punchReady;
    }
    if (context && context.exerciseId === "air-shot") {
      if (context.phase === "framing") {
        return formatGuidance(code, locale);
      }
      if (context.phase === "awaiting-load") {
        return dyn.airShotLoad;
      }
      if (context.phase === "reloading") {
        return dyn.airShotReload;
      }
      const streak = Math.round(context.metrics.streak ?? 0);
      if (context.phase === "shooting" && (context.metrics.shotProgress ?? 0) >= 0.85) {
        return dyn.airShotFollow;
      }
      if (streak >= 3) {
        return dyn.airShotStreak(streak);
      }
      return dyn.airShotShoot;
    }
    if (context && context.exerciseId === "iron-shoulder") {
      if (context.phase === "framing") {
        return formatGuidance(code, locale);
      }
      if (context.phase === "calibrating") {
        return dyn.ironShoulderCalibrating;
      }
      if (
        code === "iron-shoulder-wrong-side" ||
        (context.metrics.wrongSide ?? 0) >= 1
      ) {
        return dyn.ironShoulderWrongSide;
      }
      if (context.phase === "strike-right") {
        return dyn.ironShoulderStrikeRight;
      }
      const combo = Math.round(context.metrics.combo ?? 0);
      if (combo >= 3) {
        return dyn.ironShoulderCombo(combo);
      }
      return dyn.ironShoulderPopUp;
    }
    if (context && context.exerciseId === "kamehameha") {
      if (context.phase === "framing") {
        return formatGuidance(code, locale);
      }
      if (context.phase === "charging") {
        return dyn.kamehamehaCharging;
      }
      if (context.phase === "charged") {
        const blastDirLabel =
          (context.metrics.chargeSide ?? -1) < 0 ? dyn.rightSide : dyn.leftSide;
        return dyn.kamehamehaBlast(blastDirLabel);
      }
      if (context.phase === "firing" || context.phase === "cooldown") {
        return dyn.kamehamehaFired;
      }
      return dyn.kamehamehaReady;
    }
    if (context && context.exerciseId === "ultraman-beam") {
      if (context.phase === "framing") {
        return formatGuidance(code, locale);
      }
      if (context.phase === "charging") {
        return dyn.ultramanCharging;
      }
      if (context.phase === "charged") {
        return dyn.ultramanCross;
      }
      if (context.phase === "crossing") {
        return dyn.ultramanHold;
      }
      if (context.phase === "firing" || context.phase === "cooldown") {
        return dyn.ultramanFired;
      }
      return dyn.ultramanSpread;
    }
    return formatGuidance(code, locale);
  }

  if (neckWrite.phase === "framing") {
    if (code === "no-pose") {
      return guidanceTable["no-pose"];
    }
    return dyn.neckFrameFace;
  }

  if (neckWrite.phase === "calibrating") {
    if (
      neckWrite.holdProgress <= 0 &&
      Math.hypot(neckWrite.cursorX, neckWrite.cursorY) > 0.35
    ) {
      return dyn.neckRecenterCalib;
    }
    return dyn.neckHoldCalib;
  }

  const repPrefix =
    typeof completedReps === "number" && completedReps > 0
      ? dyn.neckRepPrefix(completedReps + 1)
      : "";

  if (neckWrite.phase === "centering") {
    if (typeof completedReps === "number" && completedReps > 0) {
      return dyn.neckCenteringDone(completedReps, completedReps + 1);
    }
    return dyn.neckCenteringGeneric;
  }

  const visitedCount = neckWrite.visitedSectors.length;
  const nextPrompt = neckWrite.nextSector
    ? dyn.neckChinPrefix(sectorActions[neckWrite.nextSector])
    : dyn.neckNextFallback;

  if (visitedCount === 0) {
    if (typeof completedReps === "number" && completedReps > 0) {
      return dyn.neckFirstReadyRep(completedReps + 1, nextPrompt);
    }
    return dyn.neckFirstReadyCalib(nextPrompt);
  }

  if (neckWrite.completedStrokes.length > 0) {
    const doneLabels = neckWrite.completedStrokes
      .map((id) => strokeLabels[id])
      .join(dyn.strokeJoiner);
    return dyn.neckProgressWithStrokes(repPrefix, visitedCount, doneLabels, nextPrompt);
  }

  return dyn.neckProgressSimple(repPrefix, visitedCount, nextPrompt);
}

export function formatPhase(
  phase: string,
  locale: Locale = getLocale(),
): string {
  return HUD_PHASE_TEXT[locale]?.[phase] ?? HUD_PHASE_TEXT.zh[phase] ?? phase;
}
