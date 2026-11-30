import type { NormalizedLandmark } from "@mediapipe/tasks-vision";
import { NECK_STROKES } from "./exercises/neck-write.js";
import {
  POSE_INDEX,
  aspectDistance,
  clamp,
  getVisibility,
  midpoint,
} from "./exercises/pose-math.js";
import {
  computePunchBagBox,
  resolvePunchFistPoint,
} from "./exercises/punch-bag.js";
import type {
  ExerciseId,
  GuidanceCode,
  NeckSector,
  NeckStrokeId,
  NeckWriteVisualState,
} from "./exercises/types.js";
import { type VisualTone, resolveExerciseVisualTone } from "./hud.js";
import { getOverlayCopy } from "./i18n-exercises.js";

const CURATED_JOINTS: readonly number[] = [
  POSE_INDEX.NOSE,
  POSE_INDEX.LEFT_EAR,
  POSE_INDEX.RIGHT_EAR,
  POSE_INDEX.LEFT_SHOULDER,
  POSE_INDEX.RIGHT_SHOULDER,
  POSE_INDEX.LEFT_ELBOW,
  POSE_INDEX.RIGHT_ELBOW,
  POSE_INDEX.LEFT_WRIST,
  POSE_INDEX.RIGHT_WRIST,
  POSE_INDEX.LEFT_HIP,
  POSE_INDEX.RIGHT_HIP,
  POSE_INDEX.LEFT_KNEE,
  POSE_INDEX.RIGHT_KNEE,
  POSE_INDEX.LEFT_ANKLE,
  POSE_INDEX.RIGHT_ANKLE,
];

const CURATED_CONNECTIONS: readonly [number, number][] = [
  [POSE_INDEX.LEFT_SHOULDER, POSE_INDEX.RIGHT_SHOULDER],
  [POSE_INDEX.LEFT_SHOULDER, POSE_INDEX.LEFT_ELBOW],
  [POSE_INDEX.LEFT_ELBOW, POSE_INDEX.LEFT_WRIST],
  [POSE_INDEX.RIGHT_SHOULDER, POSE_INDEX.RIGHT_ELBOW],
  [POSE_INDEX.RIGHT_ELBOW, POSE_INDEX.RIGHT_WRIST],
  [POSE_INDEX.LEFT_SHOULDER, POSE_INDEX.LEFT_HIP],
  [POSE_INDEX.RIGHT_SHOULDER, POSE_INDEX.RIGHT_HIP],
  [POSE_INDEX.LEFT_HIP, POSE_INDEX.RIGHT_HIP],
  [POSE_INDEX.LEFT_HIP, POSE_INDEX.LEFT_KNEE],
  [POSE_INDEX.LEFT_KNEE, POSE_INDEX.LEFT_ANKLE],
  [POSE_INDEX.RIGHT_HIP, POSE_INDEX.RIGHT_KNEE],
  [POSE_INDEX.RIGHT_KNEE, POSE_INDEX.RIGHT_ANKLE],
];

const MIN_DRAW_VISIBILITY = 0.3;
const LINE_COLOR = "#2EE6A6";
const JOINT_COLOR = "#FF6B4A";
const JOINT_BORDER_COLOR = "#0D1018";

const DIAG = Math.SQRT1_2;

const SECTOR_UNIT_VECTORS: Readonly<Record<NeckSector, readonly [number, number]>> = {
  L: [-1, 0],
  R: [1, 0],
  U: [0, -1],
  D: [0, 1],
  UL: [-DIAG, -DIAG],
  UR: [DIAG, -DIAG],
  DL: [-DIAG, DIAG],
  DR: [DIAG, DIAG],
};

const MAX_TRAIL_POINTS = 14;
const SECTOR_FLASH_DURATION_MS = 750;
const TOAST_DURATION_MS = 1100;
const REP_FLASH_DURATION_MS = 520;
const REP_TOAST_DURATION_MS = 950;

export interface NeckWriteOverlayVisualState {
  trail: Array<{ x: number; y: number }>;
  sectorFlashAtMs: Partial<Record<NeckSector, number>>;
  toastText: string | null;
  toastAtMs: number;
  lastPhase: NeckWriteVisualState["phase"] | null;
}

export interface ExerciseOverlayContext {
  readonly exerciseId: ExerciseId;
  readonly phase: string;
  readonly guidance: GuidanceCode | null;
  readonly progress: number;
  readonly gateOk: boolean;
  readonly reps: number;
  readonly targetReps: number;
  readonly repCompleted: boolean;
  readonly metrics: Readonly<Record<string, number>>;
}

export interface ExerciseOverlayVisualState {
  repFlashAtMs: number;
  toastText: string | null;
  toastAtMs: number;
  bagHitAtMs: number;
  bagHitDir: -1 | 1;
  bagCombo: number;
}

export interface DrawPoseOverlayOptions {
  neckWrite?: NeckWriteVisualState;
  neckVisual?: NeckWriteOverlayVisualState;
  exercise?: ExerciseOverlayContext;
  exerciseVisual?: ExerciseOverlayVisualState;
  nowMs?: number;
  mirrored?: boolean;
}

export function createExerciseOverlayVisualState(): ExerciseOverlayVisualState {
  return {
    repFlashAtMs: 0,
    toastText: null,
    toastAtMs: 0,
    bagHitAtMs: 0,
    bagHitDir: 1,
    bagCombo: 0,
  };
}

export function resetExerciseOverlayVisualState(
  state: ExerciseOverlayVisualState,
): void {
  state.repFlashAtMs = 0;
  state.toastText = null;
  state.toastAtMs = 0;
  state.bagHitAtMs = 0;
  state.bagHitDir = 1;
  state.bagCombo = 0;
}

export function updateExerciseOverlayVisualState(
  state: ExerciseOverlayVisualState,
  exercise: ExerciseOverlayContext,
  nowMs: number,
): void {
  if (exercise.repCompleted) {
    const oc = getOverlayCopy();
    state.repFlashAtMs = nowMs;
    if (exercise.exerciseId === "punch-bag") {
      const combo = Math.max(
        1,
        Math.round(exercise.metrics.combo ?? exercise.reps),
      );
      state.toastText =
        combo >= 2
          ? oc.punchHitCombo(combo)
          : oc.punchHitReps(exercise.reps);
      state.bagHitAtMs = nowMs;
      state.bagCombo = combo;
      const hitHand = exercise.metrics.lastHitHand ?? -1;
      state.bagHitDir = hitHand < 0 ? 1 : -1;
    } else {
      state.toastText = oc.repDoneToast(exercise.reps);
    }
    state.toastAtMs = nowMs;
  }
}

export function createNeckWriteOverlayVisualState(): NeckWriteOverlayVisualState {
  return {
    trail: [],
    sectorFlashAtMs: {},
    toastText: null,
    toastAtMs: 0,
    lastPhase: null,
  };
}

export function resetNeckWriteOverlayVisualState(
  state: NeckWriteOverlayVisualState,
): void {
  state.trail.length = 0;
  state.sectorFlashAtMs = {};
  state.toastText = null;
  state.toastAtMs = 0;
  state.lastPhase = null;
}

export function updateNeckWriteOverlayVisualState(
  state: NeckWriteOverlayVisualState,
  neckWrite: NeckWriteVisualState,
  repCompleted: boolean,
  nowMs: number,
): void {
  if (
    repCompleted ||
    (state.lastPhase !== neckWrite.phase &&
      (neckWrite.phase === "calibrating" ||
        neckWrite.phase === "centering" ||
        neckWrite.phase === "writing"))
  ) {
    state.trail.length = 0;
    state.sectorFlashAtMs = {};
  }
  state.lastPhase = neckWrite.phase;

  if (neckWrite.cursorValid && neckWrite.phase === "writing" && !repCompleted) {
    state.trail.push({ x: neckWrite.cursorX, y: neckWrite.cursorY });
    if (state.trail.length > MAX_TRAIL_POINTS) {
      state.trail.shift();
    }
  } else if (!neckWrite.cursorValid || neckWrite.phase !== "writing") {
    state.trail.length = 0;
  }

  if (!repCompleted && neckWrite.newlyRecognizedSector) {
    state.sectorFlashAtMs[neckWrite.newlyRecognizedSector] = nowMs;
  }

  const oc = getOverlayCopy();
  if (repCompleted) {
    state.toastText = oc.neckMiDoneToast;
    state.toastAtMs = nowMs;
  } else if (neckWrite.newlyCompletedStroke) {
    const label = oc.strokeLabels[neckWrite.newlyCompletedStroke];
    state.toastText = oc.neckStrokeToast(label);
    state.toastAtMs = nowMs;
  } else if (neckWrite.newlyRecognizedSector) {
    const dir = oc.sectorShort[neckWrite.newlyRecognizedSector];
    state.toastText = oc.neckSectorToast(dir, neckWrite.visitedSectors.length);
    state.toastAtMs = nowMs;
  }
}

export function clearPoseOverlay(canvas: HTMLCanvasElement): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return;
  }
  ctx.clearRect(0, 0, canvas.width, canvas.height);
}

export function drawPoseOverlay(
  canvas: HTMLCanvasElement,
  video: HTMLVideoElement,
  landmarks: readonly NormalizedLandmark[] | null,
  options?: DrawPoseOverlayOptions,
): void {
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return;
  }

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const targetWidth = Math.max(1, Math.round(rect.width * dpr));
  const targetHeight = Math.max(1, Math.round(rect.height * dpr));
  if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
    canvas.width = targetWidth;
    canvas.height = targetHeight;
  }

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return;
  }

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, rect.width, rect.height);

  const neckWrite = options?.neckWrite;
  const exercise = options?.exercise;
  const exerciseVisual = options?.exerciseVisual;
  const nowMs = options?.nowMs ?? performance.now();

  const repFlashElapsed =
    exerciseVisual && exerciseVisual.repFlashAtMs > 0
      ? nowMs - exerciseVisual.repFlashAtMs
      : -1;
  const isRepFlashing =
    repFlashElapsed >= 0 && repFlashElapsed < REP_FLASH_DURATION_MS;

  const visualTone: VisualTone | null = exercise
    ? isRepFlashing
      ? "success"
      : resolveExerciseVisualTone(
          exercise.exerciseId,
          exercise.phase,
          exercise.gateOk,
          exercise.metrics,
        )
    : null;
  const tonePalette = visualTone
    ? getTonePalette(visualTone, exercise ? exercise.progress : 0)
    : null;

  // For neck-write, keep the face clean behind the 「米」 calligraphy HUD so stray
  // ear/shoulder skeleton dots do not distract from the live chin cursor.
  if (landmarks && landmarks.length > 0 && !neckWrite) {
    const videoWidth = video.videoWidth > 0 ? video.videoWidth : rect.width;
    const videoHeight = video.videoHeight > 0 ? video.videoHeight : rect.height;

    // Match CSS `object-fit: cover` and mirrored `scaleX(-1)` (or unmirrored rear) display.
    const mirrored = options?.mirrored !== false;
    const coverScale = Math.max(rect.width / videoWidth, rect.height / videoHeight);
    const renderedWidth = videoWidth * coverScale;
    const renderedHeight = videoHeight * coverScale;
    const offsetX = (rect.width - renderedWidth) / 2;
    const offsetY = (rect.height - renderedHeight) / 2;

    const projectPoint = (lm: NormalizedLandmark): { x: number; y: number } => ({
      x: offsetX + (mirrored ? 1 - lm.x : lm.x) * renderedWidth,
      y: offsetY + lm.y * renderedHeight,
    });
    const projectY = (normY: number): number => offsetY + normY * renderedHeight;

    const leftShoulderLm = landmarks[POSE_INDEX.LEFT_SHOULDER];
    const rightShoulderLm = landmarks[POSE_INDEX.RIGHT_SHOULDER];
    const videoAspect =
      videoWidth > 0 && videoHeight > 0 ? videoWidth / videoHeight : 1;

    if (
      exercise?.exerciseId === "punch-bag" &&
      exercise.repCompleted &&
      exerciseVisual &&
      leftShoulderLm &&
      rightShoulderLm
    ) {
      const hitHand = (exercise.metrics.lastHitHand ?? -1) < 0 ? "left" : "right";
      const shoulderMid = midpoint(leftShoulderLm, rightShoulderLm);
      const scale = aspectDistance(leftShoulderLm, rightShoulderLm, videoAspect);
      const bagBox = computePunchBagBox(shoulderMid, scale, videoAspect);
      const hitFist = resolvePunchFistPoint(landmarks, hitHand, scale, videoAspect);
      if (hitFist) {
        const bagCenterPt = projectPoint({
          x: bagBox.centerX,
          y: bagBox.centerY,
          z: 0,
          visibility: 1,
        });
        const hitPt = projectPoint({
          x: hitFist.x,
          y: hitFist.y,
          z: 0,
          visibility: 1,
        });
        exerciseVisual.bagHitDir = hitPt.x <= bagCenterPt.x ? 1 : -1;
      }
    }

    if (exercise && tonePalette) {
      drawExerciseTargetZones(
        ctx,
        rect.width,
        rect.height,
        landmarks,
        exercise,
        visualTone!,
        tonePalette,
        projectPoint,
        projectY,
        nowMs,
        videoAspect,
        exerciseVisual,
      );
    }

    const strokeColor = tonePalette ? tonePalette.stroke : LINE_COLOR;
    const jointColor = tonePalette ? tonePalette.joint : JOINT_COLOR;

    const sideBendOuterIsLeft =
      exercise?.exerciseId === "side-bend" && leftShoulderLm && rightShoulderLm
        ? (() => {
            const leftScreenLeft =
              projectPoint(leftShoulderLm).x <= projectPoint(rightShoulderLm).x;
            const targetLeft = (exercise.metrics.targetSide ?? -1) < 0;
            // Outer arm is screen-right when bending screen-left, screen-left when bending screen-right.
            return targetLeft ? !leftScreenLeft : leftScreenLeft;
          })()
        : null;
    const isPunchBagMode = exercise?.exerciseId === "punch-bag";

    ctx.save();
    ctx.lineWidth = 3;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    for (const [startIdx, endIdx] of CURATED_CONNECTIONS) {
      const startLm = landmarks[startIdx];
      const endLm = landmarks[endIdx];
      if (
        !startLm ||
        !endLm ||
        getVisibility(startLm) <= MIN_DRAW_VISIBILITY ||
        getVisibility(endLm) <= MIN_DRAW_VISIBILITY
      ) {
        continue;
      }

      const start = projectPoint(startLm);
      const end = projectPoint(endLm);
      const isShoulderBar =
        (exercise?.exerciseId === "shoulder-shrug" ||
          exercise?.exerciseId === "side-bend" ||
          exercise?.exerciseId === "neck-tilt") &&
        startIdx === POSE_INDEX.LEFT_SHOULDER &&
        endIdx === POSE_INDEX.RIGHT_SHOULDER;
      const isHipBar =
        exercise?.exerciseId === "squat" &&
        startIdx === POSE_INDEX.LEFT_HIP &&
        endIdx === POSE_INDEX.RIGHT_HIP;
      const isChestOpenArm =
        exercise?.exerciseId === "chest-open" &&
        ((startIdx === POSE_INDEX.LEFT_SHOULDER && endIdx === POSE_INDEX.LEFT_ELBOW) ||
          (startIdx === POSE_INDEX.LEFT_ELBOW && endIdx === POSE_INDEX.LEFT_WRIST) ||
          (startIdx === POSE_INDEX.RIGHT_SHOULDER && endIdx === POSE_INDEX.RIGHT_ELBOW) ||
          (startIdx === POSE_INDEX.RIGHT_ELBOW && endIdx === POSE_INDEX.RIGHT_WRIST));
      const isSideBendOuterArm =
        sideBendOuterIsLeft !== null &&
        (sideBendOuterIsLeft
          ? (startIdx === POSE_INDEX.LEFT_SHOULDER && endIdx === POSE_INDEX.LEFT_ELBOW) ||
            (startIdx === POSE_INDEX.LEFT_ELBOW && endIdx === POSE_INDEX.LEFT_WRIST)
          : (startIdx === POSE_INDEX.RIGHT_SHOULDER && endIdx === POSE_INDEX.RIGHT_ELBOW) ||
            (startIdx === POSE_INDEX.RIGHT_ELBOW && endIdx === POSE_INDEX.RIGHT_WRIST));
      const isHighlightBar =
        isShoulderBar ||
        isHipBar ||
        isChestOpenArm ||
        isSideBendOuterArm;

      ctx.save();
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = isHighlightBar ? 5 : isPunchBagMode ? 2.2 : 3;
      if (isPunchBagMode) {
        ctx.globalAlpha = 0.55;
      }
      if (isHighlightBar && tonePalette) {
        ctx.shadowColor = tonePalette.glow;
        ctx.shadowBlur = 12;
      }
      ctx.beginPath();
      ctx.moveTo(start.x, start.y);
      ctx.lineTo(end.x, end.y);
      ctx.stroke();
      ctx.restore();
    }

    const fistPulse = 0.5 + 0.5 * Math.sin(nowMs / 170);
    for (const idx of CURATED_JOINTS) {
      const lm = landmarks[idx];
      if (!lm || getVisibility(lm) <= MIN_DRAW_VISIBILITY) {
        continue;
      }
      const point = projectPoint(lm);
      const isAlertJoint =
        ((exercise?.guidance === "relax-arms" ||
          exercise?.guidance === "chest-lift-arms" ||
          exercise?.guidance === "punch-guard-up") &&
          (idx === POSE_INDEX.LEFT_ELBOW ||
            idx === POSE_INDEX.RIGHT_ELBOW ||
            idx === POSE_INDEX.LEFT_WRIST ||
            idx === POSE_INDEX.RIGHT_WRIST)) ||
        (exercise?.guidance === "keep-head" && idx === POSE_INDEX.NOSE) ||
        (exercise?.guidance === "neck-tilt-keep-shoulders" &&
          (idx === POSE_INDEX.LEFT_SHOULDER || idx === POSE_INDEX.RIGHT_SHOULDER));
      const isPrimaryShoulder =
        (exercise?.exerciseId === "shoulder-shrug" ||
          exercise?.exerciseId === "side-bend" ||
          exercise?.exerciseId === "neck-tilt") &&
        (idx === POSE_INDEX.LEFT_SHOULDER || idx === POSE_INDEX.RIGHT_SHOULDER);
      const isPrimaryHip =
        exercise?.exerciseId === "squat" &&
        (idx === POSE_INDEX.LEFT_HIP || idx === POSE_INDEX.RIGHT_HIP);
      const isPrimaryChestOpen =
        exercise?.exerciseId === "chest-open" &&
        (idx === POSE_INDEX.LEFT_ELBOW ||
          idx === POSE_INDEX.RIGHT_ELBOW ||
          idx === POSE_INDEX.LEFT_WRIST ||
          idx === POSE_INDEX.RIGHT_WRIST);
      const isPrimarySideBendArm =
        sideBendOuterIsLeft !== null &&
        (sideBendOuterIsLeft
          ? idx === POSE_INDEX.LEFT_ELBOW || idx === POSE_INDEX.LEFT_WRIST
          : idx === POSE_INDEX.RIGHT_ELBOW || idx === POSE_INDEX.RIGHT_WRIST);
      const isPrimaryNeckHead =
        exercise?.exerciseId === "neck-tilt" &&
        (idx === POSE_INDEX.NOSE ||
          idx === POSE_INDEX.LEFT_EAR ||
          idx === POSE_INDEX.RIGHT_EAR);
      const isPrimaryJoint =
        isPrimaryShoulder ||
        isPrimaryHip ||
        isPrimaryChestOpen ||
        isPrimarySideBendArm ||
        isPrimaryNeckHead;

      if (isAlertJoint) {
        const alertPulse = 0.5 + 0.5 * Math.sin(nowMs / 170);
        ctx.beginPath();
        ctx.arc(point.x, point.y, 10 + alertPulse * 4, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(255, 107, 74, 0.25)";
        ctx.fill();
        ctx.lineWidth = 1.8;
        ctx.strokeStyle = "#FF6B4A";
        ctx.stroke();
      }

      ctx.beginPath();
      ctx.arc(
        point.x,
        point.y,
        isPrimaryJoint ? 6 : isPunchBagMode ? 3.5 : 4.5,
        0,
        Math.PI * 2,
      );
      ctx.fillStyle = isAlertJoint ? "#FF6B4A" : jointColor;
      ctx.fill();
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = JOINT_BORDER_COLOR;
      ctx.stroke();
    }

    // Draw dedicated boxing-glove target rings on the actual tracked fist/knuckle points.
    if (isPunchBagMode && exercise && leftShoulderLm && rightShoulderLm) {
      const punchScale = aspectDistance(
        leftShoulderLm,
        rightShoulderLm,
        videoAspect,
      );
      const hands: ReadonlyArray<{
        hand: "left" | "right";
        armed: boolean;
        ratio: number;
      }> = [
        {
          hand: "left",
          armed: (exercise.metrics.leftArmed ?? 0) >= 1,
          ratio: clamp(exercise.metrics.leftRatio ?? 0, 0, 1),
        },
        {
          hand: "right",
          armed: (exercise.metrics.rightArmed ?? 0) >= 1,
          ratio: clamp(exercise.metrics.rightRatio ?? 0, 0, 1),
        },
      ];

      for (const item of hands) {
        const fist = resolvePunchFistPoint(
          landmarks,
          item.hand,
          punchScale,
          videoAspect,
        );
        if (!fist) {
          continue;
        }
        const pt = projectPoint({ x: fist.x, y: fist.y, z: 0, visibility: 1 });
        ctx.save();
        if (item.armed) {
          const isHot = item.ratio >= 0.45;
          const gloveR = (isHot ? 16 : 14) + fistPulse * 3.5;
          ctx.shadowColor = isHot
            ? "rgba(46, 230, 166, 0.9)"
            : "rgba(255, 107, 74, 0.85)";
          ctx.shadowBlur = isHot ? 16 : 13;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, gloveR, 0, Math.PI * 2);
          ctx.fillStyle = isHot
            ? "rgba(46, 230, 166, 0.28)"
            : "rgba(255, 107, 74, 0.24)";
          ctx.fill();
          ctx.lineWidth = 2.6;
          ctx.strokeStyle = isHot
            ? "#2EE6A6"
            : fistPulse > 0.5
              ? "#FF6B4A"
              : "#FFB84D";
          ctx.stroke();

          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 6, 0, Math.PI * 2);
          ctx.fillStyle = isHot ? "#2EE6A6" : "#FFB84D";
          ctx.fill();
          ctx.lineWidth = 1.6;
          ctx.strokeStyle = JOINT_BORDER_COLOR;
          ctx.stroke();
        } else {
          ctx.setLineDash([4, 3]);
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 12.5, 0, Math.PI * 2);
          ctx.fillStyle = "rgba(56, 189, 248, 0.16)";
          ctx.fill();
          ctx.lineWidth = 1.8;
          ctx.strokeStyle = "rgba(56, 189, 248, 0.85)";
          ctx.stroke();
          ctx.setLineDash([]);

          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 4.5, 0, Math.PI * 2);
          ctx.fillStyle = "#38BDF8";
          ctx.fill();
        }
        ctx.restore();
      }
    }

    ctx.restore();
  }

  if (neckWrite) {
    drawNeckWriteGuide(
      ctx,
      rect.width,
      rect.height,
      neckWrite,
      options?.neckVisual,
      nowMs,
    );
  } else if (exercise && visualTone && tonePalette) {
    drawExerciseCoachHud(
      ctx,
      rect.width,
      rect.height,
      exercise,
      visualTone,
      tonePalette,
      exerciseVisual,
      nowMs,
    );
  }
}

export function drawNeckWriteGuide(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  neckWrite: NeckWriteVisualState,
  visual: NeckWriteOverlayVisualState | undefined,
  nowMs: number,
): void {
  const visitedSet = new Set<NeckSector>(neckWrite.visitedSectors);
  const completedStrokeSet = new Set<NeckStrokeId>(neckWrite.completedStrokes);

  // Reserve space for the top stroke pill bar, recognition toast, and bottom HUD banner.
  const isCompact = height < 380 || width < 440;
  const topBarY = isCompact ? 8 : 12;
  const topBarH = isCompact ? 30 : 34;
  const bottomReserve = isCompact ? 56 : 78;
  const usableTop = topBarY + topBarH + (isCompact ? 14 : 30);
  const usableBottom = Math.max(usableTop + 100, height - bottomReserve);
  const usableH = usableBottom - usableTop;

  const cx = width * 0.5;
  const cy = usableTop + usableH * 0.5;
  const radius = Math.max(44, Math.min(width * 0.26, usableH * 0.36));
  const boxHalf = radius * 1.18;

  ctx.save();

  // 1. Top 4-stroke progress bar (横 · 竖 · 撇 · 捺 + X/8).
  drawStrokeStatusBar(ctx, width, topBarY, topBarH, neckWrite, visitedSet, completedStrokeSet);

  // 2. Traditional Mi-Zi-Ge (米字格) translucent calligraphy card.
  ctx.save();
  drawRoundedRectPath(ctx, cx - boxHalf, cy - boxHalf, boxHalf * 2, boxHalf * 2, 18);
  ctx.fillStyle =
    neckWrite.phase === "framing"
      ? "rgba(13, 16, 24, 0.34)"
      : "rgba(13, 16, 24, 0.44)";
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle =
    neckWrite.phase === "centering"
      ? "rgba(46, 230, 166, 0.55)"
      : "rgba(248, 250, 252, 0.22)";
  ctx.stroke();

  // Subtle dashed 米字格 grid inside the square.
  ctx.save();
  ctx.setLineDash([5, 6]);
  ctx.lineWidth = 1;
  ctx.strokeStyle = "rgba(148, 163, 184, 0.24)";
  ctx.beginPath();
  ctx.moveTo(cx - boxHalf + 10, cy);
  ctx.lineTo(cx + boxHalf - 10, cy);
  ctx.moveTo(cx, cy - boxHalf + 10);
  ctx.lineTo(cx, cy + boxHalf - 10);
  ctx.moveTo(cx - boxHalf + 14, cy - boxHalf + 14);
  ctx.lineTo(cx + boxHalf - 14, cy + boxHalf - 14);
  ctx.moveTo(cx + boxHalf - 14, cy - boxHalf + 14);
  ctx.lineTo(cx - boxHalf + 14, cy + boxHalf - 14);
  ctx.stroke();
  ctx.restore();

  // Faint target compass circle showing exact recognition boundary (radius = R).
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.lineWidth = 1;
  ctx.strokeStyle = "rgba(148, 163, 184, 0.18)";
  ctx.stroke();

  // Subtle large 「米」 watermark behind the interactive strokes.
  ctx.save();
  ctx.fillStyle = "rgba(248, 250, 252, 0.1)";
  ctx.font = `700 ${Math.round(radius * 1.95)}px "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("米", cx, cy + radius * 0.05);
  ctx.restore();
  ctx.restore();

  // 3. Draw the 8 interactive strokes forming the character 「米」.
  const pulse = 0.5 + 0.5 * Math.sin(nowMs / 210);
  const allSectors: readonly NeckSector[] = ["L", "R", "U", "D", "UL", "UR", "DL", "DR"];

  for (const sector of allSectors) {
    const isVisited = visitedSet.has(sector);
    const isNext = neckWrite.phase === "writing" && neckWrite.nextSector === sector;
    const isActive = neckWrite.phase === "writing" && neckWrite.activeSector === sector;
    drawMiRayStroke(ctx, cx, cy, radius, sector, isVisited, isNext, isActive, pulse);
  }

  // 4. Draw the 8 directional target nodes on the compass ring.
  for (const sector of allSectors) {
    const [ux, uy] = SECTOR_UNIT_VECTORS[sector];
    const tx = cx + ux * radius;
    const ty = cy + uy * radius;
    const isVisited = visitedSet.has(sector);
    const isNext = neckWrite.phase === "writing" && neckWrite.nextSector === sector;
    const flashAt = visual?.sectorFlashAtMs[sector];
    const flashElapsed = flashAt !== undefined ? nowMs - flashAt : -1;

    drawTargetNode(
      ctx,
      tx,
      ty,
      sector,
      isVisited,
      isNext,
      pulse,
      flashElapsed >= 0 && flashElapsed < SECTOR_FLASH_DURATION_MS
        ? flashElapsed / SECTOR_FLASH_DURATION_MS
        : null,
      radius,
    );
  }

  // 5. Center hub / calibration / recentering ring.
  drawCenterHub(ctx, cx, cy, radius, neckWrite, pulse);

  // 6. Motion trail + live chin cursor.
  if (neckWrite.cursorValid) {
    if (visual && visual.trail.length > 1 && neckWrite.phase === "writing") {
      ctx.save();
      ctx.lineCap = "round";
      for (let i = 1; i < visual.trail.length; i += 1) {
        const prev = visual.trail[i - 1]!;
        const curr = visual.trail[i]!;
        const frac = i / visual.trail.length;
        ctx.beginPath();
        ctx.moveTo(cx + prev.x * radius, cy + prev.y * radius);
        ctx.lineTo(cx + curr.x * radius, cy + curr.y * radius);
        ctx.strokeStyle = `rgba(56, 189, 248, ${(frac * 0.55).toFixed(3)})`;
        ctx.lineWidth = 2 + frac * 4.5;
        ctx.stroke();
      }
      ctx.restore();
    }

    const px = cx + neckWrite.cursorX * radius;
    const py = cy + neckWrite.cursorY * radius;
    const cursorDist = Math.hypot(neckWrite.cursorX, neckWrite.cursorY);
    const isHitting = cursorDist >= 1.0 && neckWrite.phase === "writing";
    const isCentered =
      cursorDist <= neckWrite.centerRadius &&
      (neckWrite.phase === "calibrating" || neckWrite.phase === "centering");

    // Elastic guide tether from center to current chin pointer.
    if (cursorDist > 0.08) {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(px, py);
      ctx.lineWidth = 2;
      ctx.strokeStyle = isHitting
        ? "rgba(46, 230, 166, 0.72)"
        : "rgba(255, 107, 74, 0.45)";
      ctx.stroke();
      ctx.restore();
    }

    const pointerColor = isHitting || isCentered ? "#2EE6A6" : "#FF6B4A";
    ctx.save();
    ctx.beginPath();
    ctx.arc(px, py, isHitting ? 15 : 12, 0, Math.PI * 2);
    ctx.fillStyle =
      isHitting || isCentered
        ? "rgba(46, 230, 166, 0.28)"
        : "rgba(255, 107, 74, 0.28)";
    ctx.fill();

    ctx.beginPath();
    ctx.arc(px, py, 7.5, 0, Math.PI * 2);
    ctx.fillStyle = pointerColor;
    ctx.fill();
    ctx.lineWidth = 2.2;
    ctx.strokeStyle = "#F8FAFC";
    ctx.stroke();
    ctx.restore();
  }

  // 7. Floating recognition callout toast docked cleanly between top bar and 米字格.
  if (visual?.toastText) {
    const toastElapsed = nowMs - visual.toastAtMs;
    if (toastElapsed >= 0 && toastElapsed < TOAST_DURATION_MS) {
      const fadeOut =
        toastElapsed > TOAST_DURATION_MS - 300
          ? Math.max(0, (TOAST_DURATION_MS - toastElapsed) / 300)
          : 1;
      const rise = Math.min(1, toastElapsed / 240) * (isCompact ? 3 : 5);
      const toastY = isCompact
        ? topBarY + topBarH + 2 - rise
        : (topBarY + topBarH + (cy - boxHalf)) / 2 - rise;
      drawRecognitionToast(ctx, cx, toastY, visual.toastText, fadeOut, isCompact);
    }
  }

  ctx.restore();
}

function drawStrokeStatusBar(
  ctx: CanvasRenderingContext2D,
  width: number,
  topY: number,
  barH: number,
  neckWrite: NeckWriteVisualState,
  visitedSet: ReadonlySet<NeckSector>,
  completedStrokeSet: ReadonlySet<NeckStrokeId>,
): void {
  const chipW = width < 440 ? 46 : 56;
  const chipGap = 6;
  const counterW = width < 440 ? 58 : 72;
  const padX = 10;
  const totalW = padX * 2 + NECK_STROKES.length * chipW + NECK_STROKES.length * chipGap + counterW;
  const startX = Math.max(8, (width - totalW) / 2);

  ctx.save();
  drawRoundedRectPath(ctx, startX, topY, totalW, barH, 999);
  ctx.fillStyle = "rgba(13, 16, 24, 0.8)";
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
  ctx.stroke();

  let x = startX + padX;
  const chipH = 22;
  const chipY = topY + (barH - chipH) / 2;

  for (const stroke of NECK_STROKES) {
    const doneCount =
      (visitedSet.has(stroke.sectors[0]) ? 1 : 0) +
      (visitedSet.has(stroke.sectors[1]) ? 1 : 0);
    const isComplete = completedStrokeSet.has(stroke.id);
    const isGuided =
      neckWrite.nextSector !== null &&
      (stroke.sectors[0] === neckWrite.nextSector ||
        stroke.sectors[1] === neckWrite.nextSector);

    drawRoundedRectPath(ctx, x, chipY, chipW, chipH, 999);
    if (isComplete) {
      ctx.fillStyle = "rgba(46, 230, 166, 0.2)";
      ctx.strokeStyle = "rgba(46, 230, 166, 0.72)";
    } else if (doneCount === 1) {
      ctx.fillStyle = "rgba(56, 189, 248, 0.18)";
      ctx.strokeStyle = "rgba(56, 189, 248, 0.65)";
    } else if (isGuided) {
      ctx.fillStyle = "rgba(255, 184, 77, 0.18)";
      ctx.strokeStyle = "rgba(255, 184, 77, 0.7)";
    } else {
      ctx.fillStyle = "rgba(255, 255, 255, 0.04)";
      ctx.strokeStyle = "rgba(148, 163, 184, 0.24)";
    }
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = isComplete
      ? "#2EE6A6"
      : doneCount === 1
        ? "#38BDF8"
        : isGuided
          ? "#FFB84D"
          : "#94A3B8";
    ctx.font = `700 ${width < 440 ? 11 : 12}px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const oc = getOverlayCopy();
    const strokeText = oc.strokeLabels[stroke.id];
    const text = isComplete
      ? `${strokeText} ✓`
      : doneCount === 1
        ? `${strokeText} ½`
        : strokeText;
    ctx.fillText(text, x + chipW / 2, chipY + chipH / 2 + 0.5);

    x += chipW + chipGap;
  }

  const ocBar = getOverlayCopy();
  const countLabel =
    neckWrite.phase === "calibrating"
      ? ocBar.neckCalibrating
      : neckWrite.phase === "centering"
        ? ocBar.neckCentering
        : neckWrite.phase === "framing"
          ? ocBar.neckFraming
          : ocBar.neckStepCount(neckWrite.visitedSectors.length);

  ctx.fillStyle = neckWrite.phase === "centering" ? "#2EE6A6" : "#F8FAFC";
  ctx.font = `700 ${width < 440 ? 11 : 12}px ui-monospace, SFMono-Regular, Menlo, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(countLabel, x + counterW / 2, topY + barH / 2 + 0.5);

  ctx.restore();
}

function drawMiRayStroke(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  sector: NeckSector,
  isVisited: boolean,
  isNext: boolean,
  isActive: boolean,
  pulse: number,
): void {
  const [ux, uy] = SECTOR_UNIT_VECTORS[sector];
  const ex = cx + ux * radius;
  const ey = cy + uy * radius;

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  const strokeColor = isVisited
    ? "#2EE6A6"
    : isNext
      ? `rgba(255, 184, 77, ${(0.58 + pulse * 0.38).toFixed(3)})`
      : isActive
        ? "rgba(56, 189, 248, 0.72)"
        : "rgba(226, 232, 240, 0.3)";

  const lineWidth = isVisited ? 8.5 : isNext ? 7 : 6;

  if (isVisited) {
    ctx.shadowColor = "rgba(46, 230, 166, 0.65)";
    ctx.shadowBlur = 12;
  } else if (isNext) {
    ctx.shadowColor = "rgba(255, 184, 77, 0.45)";
    ctx.shadowBlur = 10;
  }

  // Authentic 「米」 calligraphy stroke shapes aligned to each compass ray:
  // - L / R: horizontal cross-bar (横)
  // - U / D: vertical stem (竖)
  // - UL / UR: detached upper calligraphy dots (点 / 短撇) with faint center guide
  // - DL / DR: graceful sweeping lower diagonals (撇 / 捺)
  if (sector === "UL" || sector === "UR") {
    // Faint guide from center to dot start so the user sees the direction from center.
    ctx.save();
    ctx.shadowBlur = 0;
    ctx.setLineDash([3, 5]);
    ctx.lineWidth = 2;
    ctx.strokeStyle = isVisited
      ? "rgba(46, 230, 166, 0.35)"
      : isNext
        ? "rgba(255, 184, 77, 0.48)"
        : "rgba(148, 163, 184, 0.2)";
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + ux * radius * 0.42, cy + uy * radius * 0.42);
    ctx.stroke();
    ctx.restore();

    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = lineWidth + 1;
    ctx.beginPath();
    ctx.moveTo(cx + ux * radius * 0.4, cy + uy * radius * 0.4);
    ctx.lineTo(ex, ey);
    ctx.stroke();
  } else if (sector === "DL" || sector === "DR") {
    const bow = sector === "DL" ? -radius * 0.08 : radius * 0.08;
    const midX = cx + ux * radius * 0.54;
    const midY = cy + uy * radius * 0.46 + Math.abs(bow) * 0.35;
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = lineWidth;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.quadraticCurveTo(midX, midY, ex, ey);
    ctx.stroke();
  } else {
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = lineWidth;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(ex, ey);
    ctx.stroke();
  }

  ctx.restore();
}

function drawTargetNode(
  ctx: CanvasRenderingContext2D,
  tx: number,
  ty: number,
  sector: NeckSector,
  isVisited: boolean,
  isNext: boolean,
  pulse: number,
  flashProgress: number | null,
  guideRadius: number,
): void {
  const nodeR = guideRadius < 80 ? 11 : 13.5;

  ctx.save();

  // Fresh recognition ripple burst.
  if (flashProgress !== null) {
    ctx.beginPath();
    ctx.arc(tx, ty, nodeR + flashProgress * 22, 0, Math.PI * 2);
    ctx.lineWidth = 3 * (1 - flashProgress);
    ctx.strokeStyle = `rgba(46, 230, 166, ${(0.9 * (1 - flashProgress)).toFixed(3)})`;
    ctx.stroke();
  }

  // Pulsing next-step beacon ring.
  if (isNext && !isVisited) {
    ctx.beginPath();
    ctx.arc(tx, ty, nodeR + 4 + pulse * 7, 0, Math.PI * 2);
    ctx.lineWidth = 2.2;
    ctx.strokeStyle = `rgba(255, 184, 77, ${(0.82 - pulse * 0.45).toFixed(3)})`;
    ctx.stroke();
  }

  ctx.beginPath();
  ctx.arc(tx, ty, nodeR, 0, Math.PI * 2);
  if (isVisited) {
    ctx.fillStyle = "#2EE6A6";
    ctx.strokeStyle = "#0D1018";
    ctx.lineWidth = 2;
  } else if (isNext) {
    ctx.fillStyle = "rgba(13, 16, 24, 0.94)";
    ctx.strokeStyle = "#FFB84D";
    ctx.lineWidth = 2.4;
  } else {
    ctx.fillStyle = "rgba(13, 16, 24, 0.88)";
    ctx.strokeStyle = "rgba(226, 232, 240, 0.48)";
    ctx.lineWidth = 1.5;
  }
  ctx.fill();
  ctx.stroke();

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  if (isVisited) {
    ctx.fillStyle = "#0D1018";
    ctx.font = `800 ${guideRadius < 80 ? 11 : 13}px -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.fillText("✓", tx, ty + 0.5);
  } else {
    const label = getOverlayCopy().sectorShort[sector];
    const fontSize = label.length > 1 ? (guideRadius < 80 ? 8.5 : 9.5) : guideRadius < 80 ? 10 : 11;
    ctx.fillStyle = isNext ? "#FFB84D" : "rgba(248, 250, 252, 0.85)";
    ctx.font = `700 ${fontSize}px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif`;
    ctx.fillText(label, tx, ty + 0.5);
  }

  ctx.restore();
}

function drawCenterHub(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  neckWrite: NeckWriteVisualState,
  pulse: number,
): void {
  const showHoldRing =
    neckWrite.phase === "calibrating" || neckWrite.phase === "centering";
  const ringR = showHoldRing
    ? Math.max(22, radius * neckWrite.centerRadius)
    : 10;

  ctx.save();

  if (showHoldRing) {
    const ringColor = neckWrite.phase === "centering" ? "#2EE6A6" : "#38BDF8";
    ctx.beginPath();
    ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
    ctx.fillStyle =
      neckWrite.phase === "centering"
        ? "rgba(46, 230, 166, 0.14)"
        : "rgba(56, 189, 248, 0.12)";
    ctx.fill();
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 2;
    ctx.strokeStyle =
      neckWrite.phase === "centering"
        ? `rgba(46, 230, 166, ${(0.55 + pulse * 0.35).toFixed(3)})`
        : `rgba(56, 189, 248, ${(0.55 + pulse * 0.35).toFixed(3)})`;
    ctx.stroke();
    ctx.setLineDash([]);

    if (neckWrite.holdProgress > 0.01) {
      ctx.beginPath();
      ctx.arc(
        cx,
        cy,
        ringR,
        -Math.PI / 2,
        -Math.PI / 2 + Math.PI * 2 * Math.min(1, neckWrite.holdProgress),
      );
      ctx.lineWidth = 4;
      ctx.strokeStyle = ringColor;
      ctx.stroke();
    }

    const ocCenter = getOverlayCopy();
    const label =
      neckWrite.phase === "centering"
        ? ocCenter.neckCenterPill
        : ocCenter.neckCalibratePill;
    const badgeW = Math.max(radius < 80 ? 40 : 48, label.length * 7 + 16);
    const badgeH = radius < 80 ? 18 : 20;
    const badgeY = cy + ringR + 6;
    drawRoundedRectPath(ctx, cx - badgeW / 2, badgeY, badgeW, badgeH, 999);
    ctx.fillStyle = "rgba(13, 16, 24, 0.88)";
    ctx.fill();
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = ringColor;
    ctx.stroke();

    ctx.fillStyle = ringColor;
    ctx.font = `700 ${radius < 80 ? 10 : 11}px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, cx, badgeY + badgeH / 2 + 0.5);
  } else {
    ctx.beginPath();
    ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(13, 16, 24, 0.82)";
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = "rgba(248, 250, 252, 0.55)";
    ctx.stroke();
  }

  ctx.restore();
}

function drawRecognitionToast(
  ctx: CanvasRenderingContext2D,
  cx: number,
  y: number,
  text: string,
  alpha: number,
  isCompact: boolean,
): void {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.font = `700 ${isCompact ? 11 : 13}px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif`;
  const textWidth = ctx.measureText(text).width;
  const pillW = textWidth + (isCompact ? 18 : 24);
  const pillH = isCompact ? 22 : 26;
  const clampedY = Math.max(isCompact ? 36 : 48, y - pillH / 2);

  drawRoundedRectPath(ctx, cx - pillW / 2, clampedY, pillW, pillH, 999);
  ctx.fillStyle = "rgba(13, 16, 24, 0.92)";
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "rgba(46, 230, 166, 0.78)";
  ctx.stroke();

  ctx.fillStyle = "#2EE6A6";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, cx, clampedY + pillH / 2 + 0.5);
  ctx.restore();
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}

interface TonePalette {
  readonly stroke: string;
  readonly joint: string;
  readonly softFill: string;
  readonly glow: string;
  readonly borderAlpha: number;
}

function lerpRgb(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  t: number,
): string {
  const k = clamp(t, 0, 1);
  const r = Math.round(a[0] + (b[0] - a[0]) * k);
  const g = Math.round(a[1] + (b[1] - a[1]) * k);
  const bl = Math.round(a[2] + (b[2] - a[2]) * k);
  return `rgb(${r}, ${g}, ${bl})`;
}

function getTonePalette(tone: VisualTone, progress: number): TonePalette {
  switch (tone) {
    case "warning":
      return {
        stroke: "#FF6B4A",
        joint: "#FF6B4A",
        softFill: "rgba(255, 107, 74, 0.18)",
        glow: "rgba(255, 107, 74, 0.55)",
        borderAlpha: 0.72,
      };
    case "calibrating":
      return {
        stroke: "#38BDF8",
        joint: "#7DD3FC",
        softFill: "rgba(56, 189, 248, 0.16)",
        glow: "rgba(56, 189, 248, 0.45)",
        borderAlpha: 0.48,
      };
    case "success":
      return {
        stroke: "#2EE6A6",
        joint: "#2EE6A6",
        softFill: "rgba(46, 230, 166, 0.2)",
        glow: "rgba(46, 230, 166, 0.6)",
        borderAlpha: 0.75,
      };
    case "return":
      return {
        stroke: "#22D3EE",
        joint: "#67E8F9",
        softFill: "rgba(34, 211, 238, 0.18)",
        glow: "rgba(34, 211, 238, 0.5)",
        borderAlpha: 0.52,
      };
    case "active": {
      const blend = clamp((progress - 0.2) / 0.8, 0, 1);
      const dynamicColor = lerpRgb([255, 184, 77], [46, 230, 166], blend);
      return {
        stroke: dynamicColor,
        joint: "#FFB84D",
        softFill: "rgba(255, 184, 77, 0.15)",
        glow: "rgba(255, 184, 77, 0.45)",
        borderAlpha: 0.42,
      };
    }
  }
}

function drawExerciseTargetZones(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  landmarks: readonly NormalizedLandmark[],
  exercise: ExerciseOverlayContext,
  tone: VisualTone,
  palette: TonePalette,
  projectPoint: (lm: NormalizedLandmark) => { x: number; y: number },
  projectY: (normY: number) => number,
  nowMs: number,
  aspectRatio: number,
  exerciseVisual?: ExerciseOverlayVisualState,
): void {
  const pulse = 0.5 + 0.5 * Math.sin(nowMs / 220);

  if (exercise.exerciseId === "shoulder-shrug") {
    const leftShoulder = landmarks[POSE_INDEX.LEFT_SHOULDER];
    const rightShoulder = landmarks[POSE_INDEX.RIGHT_SHOULDER];
    const targetLineY = exercise.metrics.targetLineY;
    const restLineY = exercise.metrics.restLineY;

    if (
      !leftShoulder ||
      !rightShoulder ||
      targetLineY === undefined ||
      restLineY === undefined ||
      !Number.isFinite(targetLineY) ||
      !Number.isFinite(restLineY) ||
      exercise.phase === "calibrating" ||
      exercise.phase === "framing"
    ) {
      return;
    }

    const ls = projectPoint(leftShoulder);
    const rs = projectPoint(rightShoulder);
    const bandLeft = Math.max(16, Math.min(ls.x, rs.x) - 34);
    const bandRight = Math.min(width - 16, Math.max(ls.x, rs.x) + 34);
    const topY = clamp(projectY(targetLineY), 54, height - 92);
    const bottomY = clamp(projectY(restLineY), topY + 12, height - 76);
    const isUpReached = exercise.phase === "up";
    const wantsDown =
      (exercise.phase === "up" && (exercise.metrics.qualified ?? 0) >= 1) ||
      exercise.phase === "down";

    ctx.save();

    // Translucent shrug travel band between relax line and top target line.
    ctx.fillStyle = isUpReached
      ? "rgba(46, 230, 166, 0.14)"
      : wantsDown
        ? "rgba(34, 211, 238, 0.14)"
        : "rgba(255, 184, 77, 0.1)";
    ctx.fillRect(bandLeft, topY, bandRight - bandLeft, bottomY - topY);

    // Top target height line (shoulders must cross above this line).
    ctx.beginPath();
    ctx.setLineDash([7, 5]);
    ctx.moveTo(bandLeft, topY);
    ctx.lineTo(bandRight, topY);
    ctx.lineWidth = isUpReached ? 2.6 : 2;
    ctx.strokeStyle = isUpReached
      ? "#2EE6A6"
      : wantsDown
        ? "rgba(46, 230, 166, 0.45)"
        : `rgba(255, 184, 77, ${(0.72 + pulse * 0.24).toFixed(3)})`;
    ctx.stroke();

    // Bottom relaxed return line (shoulders drop below this line to count +1).
    ctx.beginPath();
    ctx.setLineDash([5, 5]);
    ctx.moveTo(bandLeft, bottomY);
    ctx.lineTo(bandRight, bottomY);
    ctx.lineWidth = wantsDown ? 2.4 : 1.5;
    ctx.strokeStyle = wantsDown
      ? `rgba(34, 211, 238, ${(0.78 + pulse * 0.22).toFixed(3)})`
      : "rgba(226, 232, 240, 0.42)";
    ctx.stroke();
    ctx.setLineDash([]);

    // Place top tag on the left end and bottom tag on the right end so they
    // never vertically overlap even when the target band is narrow.
    const ocShrug = getOverlayCopy();
    drawGuideLineTag(
      ctx,
      bandLeft,
      topY,
      isUpReached ? ocShrug.shrugTargetReached : ocShrug.shrugTargetHeight,
      isUpReached ? "#2EE6A6" : "#FFB84D",
      width,
      "left",
    );
    drawGuideLineTag(
      ctx,
      bandRight,
      bottomY,
      wantsDown ? ocShrug.shrugReturnLine : ocShrug.shrugRelaxLine,
      wantsDown ? "#22D3EE" : "rgba(226, 232, 240, 0.78)",
      width,
      "right",
    );

    // Directional chevron cues directly above/below both shoulders.
    const arrowBob = Math.sin(nowMs / 180) * 4;
    if (exercise.phase === "ready") {
      drawDirectionChevron(ctx, ls.x, ls.y - 20 - arrowBob, "up", palette.stroke);
      drawDirectionChevron(ctx, rs.x, rs.y - 20 - arrowBob, "up", palette.stroke);
    } else if (wantsDown) {
      drawDirectionChevron(ctx, ls.x, ls.y + 20 + arrowBob, "down", "#22D3EE");
      drawDirectionChevron(ctx, rs.x, rs.y + 20 + arrowBob, "down", "#22D3EE");
    } else if (exercise.phase === "up") {
      // Holding at peak: glow ring around shoulder joints.
      const holdPct = exercise.metrics.holdProgress ?? 0;
      for (const pt of [ls, rs]) {
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 14, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * clamp(holdPct, 0.15, 1));
        ctx.lineWidth = 3;
        ctx.strokeStyle = "#2EE6A6";
        ctx.stroke();
      }
    }

    ctx.restore();
    return;
  }

  if (exercise.exerciseId === "overhead-reach") {
    const upLineY = exercise.metrics.upLineY;
    if (upLineY === undefined || !Number.isFinite(upLineY) || !exercise.gateOk) {
      return;
    }
    const lineY = clamp(projectY(upLineY), 54, height - 96);
    const isHolding = exercise.phase === "holding";
    ctx.save();
    ctx.beginPath();
    ctx.setLineDash([8, 6]);
    ctx.moveTo(20, lineY);
    ctx.lineTo(width - 20, lineY);
    ctx.lineWidth = isHolding ? 2.5 : 1.8;
    ctx.strokeStyle = isHolding
      ? "#2EE6A6"
      : tone === "return"
        ? "rgba(34, 211, 238, 0.5)"
        : "rgba(255, 184, 77, 0.75)";
    ctx.stroke();
    ctx.setLineDash([]);
    const ocReach = getOverlayCopy();
    drawGuideLineTag(
      ctx,
      24,
      lineY,
      isHolding ? ocReach.reachHolding : ocReach.reachTargetLine,
      isHolding ? "#2EE6A6" : "#FFB84D",
      width,
    );
    ctx.restore();
    return;
  }

  if (exercise.exerciseId === "squat") {
    const leftHip = landmarks[POSE_INDEX.LEFT_HIP];
    const rightHip = landmarks[POSE_INDEX.RIGHT_HIP];
    if (
      !leftHip ||
      !rightHip ||
      !exercise.gateOk ||
      exercise.phase === "calibrating" ||
      exercise.phase === "framing"
    ) {
      return;
    }

    const baselineHipMidY = exercise.metrics.baselineHipMidY;
    const baselineLegY = exercise.metrics.baselineAnkleHipDistanceY;
    const rawTargetHipY =
      exercise.metrics.targetHipY !== undefined &&
      Number.isFinite(exercise.metrics.targetHipY)
        ? exercise.metrics.targetHipY
        : baselineHipMidY !== undefined &&
            baselineLegY !== undefined &&
            Number.isFinite(baselineHipMidY) &&
            Number.isFinite(baselineLegY)
          ? baselineHipMidY + baselineLegY * 0.22
          : null;
    const rawStandHipY =
      exercise.metrics.standHipY !== undefined &&
      Number.isFinite(exercise.metrics.standHipY)
        ? exercise.metrics.standHipY
        : baselineHipMidY !== undefined &&
            baselineLegY !== undefined &&
            Number.isFinite(baselineHipMidY) &&
            Number.isFinite(baselineLegY)
          ? baselineHipMidY + baselineLegY * 0.08
          : null;

    if (rawTargetHipY === null || rawStandHipY === null) {
      return;
    }

    const lh = projectPoint(leftHip);
    const rh = projectPoint(rightHip);
    const hipMinX = Math.min(lh.x, rh.x);
    const hipMaxX = Math.max(lh.x, rh.x);
    const hipCenterX = (hipMinX + hipMaxX) / 2;
    const halfSpan = Math.max((hipMaxX - hipMinX) / 2 + 40, 78);
    const bandLeft = Math.max(16, hipCenterX - halfSpan);
    const bandRight = Math.min(width - 16, hipCenterX + halfSpan);

    const topY = clamp(projectY(rawStandHipY), 54, height - 108);
    const bottomY = clamp(projectY(rawTargetHipY), topY + 14, height - 86);
    const isBottom = exercise.phase === "bottom";
    const wantsUp =
      isBottom ||
      (exercise.phase === "ascending" &&
        (exercise.metrics.reachedBottom ?? 0) >= 1);

    ctx.save();

    // Translucent hip travel band between standing return line and bottom target line.
    ctx.fillStyle = isBottom
      ? "rgba(46, 230, 166, 0.14)"
      : wantsUp
        ? "rgba(34, 211, 238, 0.14)"
        : "rgba(255, 184, 77, 0.1)";
    ctx.fillRect(bandLeft, topY, bandRight - bandLeft, bottomY - topY);

    // Top standing return line (hips must rise above this line to complete +1).
    ctx.beginPath();
    ctx.setLineDash([5, 5]);
    ctx.moveTo(bandLeft, topY);
    ctx.lineTo(bandRight, topY);
    ctx.lineWidth = wantsUp ? 2.4 : 1.5;
    ctx.strokeStyle = wantsUp
      ? `rgba(34, 211, 238, ${(0.78 + pulse * 0.22).toFixed(3)})`
      : "rgba(226, 232, 240, 0.42)";
    ctx.stroke();

    // Bottom squat target line (hips must cross below this line).
    ctx.beginPath();
    ctx.setLineDash([7, 5]);
    ctx.moveTo(bandLeft, bottomY);
    ctx.lineTo(bandRight, bottomY);
    ctx.lineWidth = isBottom ? 2.6 : 2;
    ctx.strokeStyle = isBottom
      ? "#2EE6A6"
      : wantsUp
        ? "rgba(46, 230, 166, 0.45)"
        : `rgba(255, 184, 77, ${(0.72 + pulse * 0.24).toFixed(3)})`;
    ctx.stroke();
    ctx.setLineDash([]);

    // Place bottom target tag on left and standing return tag on right so they
    // never vertically overlap even when the hip travel band is compact.
    const ocSquat = getOverlayCopy();
    drawGuideLineTag(
      ctx,
      bandLeft,
      bottomY,
      isBottom ? ocSquat.squatBottomReached : ocSquat.squatTargetLine,
      isBottom ? "#2EE6A6" : "#FFB84D",
      width,
      "left",
    );
    drawGuideLineTag(
      ctx,
      bandRight,
      topY,
      wantsUp ? ocSquat.squatStandBack : ocSquat.squatStandLine,
      wantsUp ? "#22D3EE" : "rgba(226, 232, 240, 0.78)",
      width,
      "right",
    );

    const arrowBob = Math.sin(nowMs / 180) * 4;
    if (exercise.phase === "standing" || exercise.phase === "descending") {
      drawDirectionChevron(ctx, lh.x, lh.y + 18 + arrowBob, "down", palette.stroke);
      drawDirectionChevron(ctx, rh.x, rh.y + 18 + arrowBob, "down", palette.stroke);
    } else if (wantsUp) {
      drawDirectionChevron(ctx, lh.x, lh.y - 18 - arrowBob, "up", "#22D3EE");
      drawDirectionChevron(ctx, rh.x, rh.y - 18 - arrowBob, "up", "#22D3EE");
    }

    ctx.restore();
    return;
  }

  if (exercise.exerciseId === "chest-open") {
    const leftShoulder = landmarks[POSE_INDEX.LEFT_SHOULDER];
    const rightShoulder = landmarks[POSE_INDEX.RIGHT_SHOULDER];
    if (!leftShoulder || !rightShoulder || exercise.phase === "framing") {
      return;
    }

    const ls = projectPoint(leftShoulder);
    const rs = projectPoint(rightShoulder);
    const shoulderMidX = (ls.x + rs.x) / 2;
    const shoulderMidY = (ls.y + rs.y) / 2;
    const shoulderScalePx = Math.max(40, Math.hypot(rs.x - ls.x, rs.y - ls.y));

    const bandTop = clamp(shoulderMidY - 0.55 * shoulderScalePx, 54, height - 120);
    const bandBottom = clamp(shoulderMidY + 0.5 * shoulderScalePx, bandTop + 42, height - 80);

    const targetOutRatio = exercise.metrics.targetOutRatio ?? 0.9;
    const closeOutRatio = exercise.metrics.closeOutRatio ?? 0.55;
    const outerLeftX = clamp(shoulderMidX - targetOutRatio * shoulderScalePx, 20, shoulderMidX - 36);
    const outerRightX = clamp(
      shoulderMidX + targetOutRatio * shoulderScalePx,
      shoulderMidX + 36,
      width - 20,
    );
    const innerLeftX = clamp(shoulderMidX - closeOutRatio * shoulderScalePx, 28, shoulderMidX - 18);
    const innerRightX = clamp(
      shoulderMidX + closeOutRatio * shoulderScalePx,
      shoulderMidX + 18,
      width - 28,
    );

    const isOpen = exercise.phase === "open";
    const isQualified = (exercise.metrics.qualified ?? 0) >= 1;
    const wantsClose =
      exercise.phase === "awaiting-close" ||
      exercise.phase === "closing" ||
      (isOpen && isQualified);

    const ocChest = getOverlayCopy();
    ctx.save();
    if (exercise.phase === "awaiting-close") {
      ctx.fillStyle = "rgba(56, 189, 248, 0.14)";
      ctx.fillRect(innerLeftX, bandTop, innerRightX - innerLeftX, bandBottom - bandTop);
      ctx.setLineDash([6, 5]);
      ctx.lineWidth = 2;
      ctx.strokeStyle = "#38BDF8";
      ctx.strokeRect(innerLeftX, bandTop, innerRightX - innerLeftX, bandBottom - bandTop);
      ctx.setLineDash([]);
      drawGuideLineTag(
        ctx,
        shoulderMidX - 42,
        bandTop,
        ocChest.chestStartClose,
        "#38BDF8",
        width,
        "left",
      );
      ctx.restore();
      return;
    }

    // Outer W-shape target lines (both left and right).
    const outerColor = isOpen
      ? "#2EE6A6"
      : wantsClose
        ? "rgba(46, 230, 166, 0.45)"
        : `rgba(255, 184, 77, ${(0.72 + pulse * 0.24).toFixed(3)})`;
    ctx.setLineDash([7, 5]);
    ctx.lineWidth = isOpen ? 2.6 : 2;
    ctx.strokeStyle = outerColor;
    ctx.beginPath();
    ctx.moveTo(outerLeftX, bandTop);
    ctx.lineTo(outerLeftX, bandBottom);
    ctx.moveTo(outerRightX, bandTop);
    ctx.lineTo(outerRightX, bandBottom);
    ctx.stroke();

    if (wantsClose) {
      ctx.fillStyle = "rgba(34, 211, 238, 0.14)";
      ctx.fillRect(innerLeftX, bandTop, innerRightX - innerLeftX, bandBottom - bandTop);
      ctx.setLineDash([5, 5]);
      ctx.lineWidth = 2.2;
      ctx.strokeStyle = `rgba(34, 211, 238, ${(0.78 + pulse * 0.22).toFixed(3)})`;
      ctx.strokeRect(innerLeftX, bandTop, innerRightX - innerLeftX, bandBottom - bandTop);
      ctx.setLineDash([]);
      drawGuideLineTag(
        ctx,
        shoulderMidX - 38,
        bandTop,
        ocChest.chestClosePrompt,
        "#22D3EE",
        width,
        "left",
      );
    } else {
      ctx.setLineDash([]);
      drawGuideLineTag(
        ctx,
        outerLeftX,
        bandTop,
        isOpen ? ocChest.chestOpenReached : ocChest.chestOpenPrompt,
        isOpen ? "#2EE6A6" : "#FFB84D",
        width,
        "left",
      );
      drawGuideLineTag(
        ctx,
        outerRightX,
        bandTop,
        isOpen ? ocChest.chestOpenReached : ocChest.chestOpenPrompt,
        isOpen ? "#2EE6A6" : "#FFB84D",
        width,
        "right",
      );
    }

    ctx.restore();
    return;
  }

  if (exercise.exerciseId === "side-bend") {
    const leftShoulder = landmarks[POSE_INDEX.LEFT_SHOULDER];
    const rightShoulder = landmarks[POSE_INDEX.RIGHT_SHOULDER];
    if (
      !leftShoulder ||
      !rightShoulder ||
      exercise.phase === "calibrating" ||
      exercise.phase === "framing"
    ) {
      return;
    }

    const ls = projectPoint(leftShoulder);
    const rs = projectPoint(rightShoulder);
    const shoulderMidX = (ls.x + rs.x) / 2;
    const shoulderMidY = (ls.y + rs.y) / 2;
    const shoulderScalePx = Math.max(40, Math.hypot(rs.x - ls.x, rs.y - ls.y));
    const targetDir = (exercise.metrics.targetSide ?? -1) < 0 ? -1 : 1;
    const isHolding = exercise.phase === "holding";
    const isReturning =
      exercise.phase === "returning" ||
      (isHolding && (exercise.metrics.qualified ?? 0) >= 1);
    const arcRadius = clamp(shoulderScalePx * 0.68, 48, 86);
    const arcCenterX = shoulderMidX;
    const arcCenterY = clamp(shoulderMidY - shoulderScalePx * 0.12, 92, height - 110);

    ctx.save();
    const arcColor = isReturning
      ? "#22D3EE"
      : isHolding
        ? "#2EE6A6"
        : `rgba(255, 184, 77, ${(0.75 + pulse * 0.25).toFixed(3)})`;
    const startAngle = -Math.PI / 2;
    const endAngle =
      targetDir < 0 ? -Math.PI / 2 - 0.85 : -Math.PI / 2 + 0.85;

    ctx.beginPath();
    ctx.setLineDash([6, 5]);
    ctx.lineWidth = 3;
    ctx.strokeStyle = arcColor;
    ctx.arc(arcCenterX, arcCenterY, arcRadius, startAngle, endAngle, targetDir < 0);
    ctx.stroke();
    ctx.setLineDash([]);

    const tipX = arcCenterX + Math.cos(endAngle) * arcRadius;
    const tipY = arcCenterY + Math.sin(endAngle) * arcRadius;
    const tangent = endAngle + (targetDir < 0 ? -Math.PI / 2 : Math.PI / 2);
    ctx.fillStyle = arcColor;
    ctx.beginPath();
    ctx.moveTo(tipX, tipY);
    ctx.lineTo(
      tipX - Math.cos(tangent - 0.5) * 10,
      tipY - Math.sin(tangent - 0.5) * 10,
    );
    ctx.lineTo(
      tipX - Math.cos(tangent + 0.5) * 10,
      tipY - Math.sin(tangent + 0.5) * 10,
    );
    ctx.closePath();
    ctx.fill();

    const ocBend = getOverlayCopy();
    const bendVal = Math.round(Math.max(0, exercise.metrics.towardTargetBend ?? 0));
    const targetBend = Math.round(exercise.metrics.targetBendDeg ?? 12);
    const arcTag = isReturning
      ? ocBend.sideBendReturn
      : isHolding
        ? ocBend.sideBendReached
        : targetDir < 0
          ? ocBend.sideBendLeftArc(bendVal, targetBend)
          : ocBend.sideBendRightArc(bendVal, targetBend);
    drawGuideLineTag(
      ctx,
      arcCenterX - 54,
      clamp(arcCenterY - arcRadius - 12, 54, height - 110),
      arcTag,
      arcColor,
      width,
      "left",
    );

    if ((exercise.metrics.armRaised ?? 0) < 1 && !isReturning) {
      const cueX =
        targetDir < 0
          ? Math.min(width - 24, shoulderMidX + shoulderScalePx * 0.72)
          : Math.max(24, shoulderMidX - shoulderScalePx * 0.72);
      const cueY = clamp(arcCenterY - arcRadius * 0.65, 62, height - 120);
      drawGuideLineTag(
        ctx,
        cueX,
        cueY,
        targetDir < 0
          ? ocBend.sideBendRaiseRightArm
          : ocBend.sideBendRaiseLeftArm,
        "#FFB84D",
        width,
        targetDir < 0 ? "right" : "left",
      );
    }

    ctx.restore();
    return;
  }

  if (exercise.exerciseId === "neck-tilt") {
    const leftShoulder = landmarks[POSE_INDEX.LEFT_SHOULDER];
    const rightShoulder = landmarks[POSE_INDEX.RIGHT_SHOULDER];
    if (!leftShoulder || !rightShoulder) {
      return;
    }
    const ls = projectPoint(leftShoulder);
    const rs = projectPoint(rightShoulder);

    if (exercise.guidance === "neck-tilt-keep-shoulders") {
      const shoulderMidY = (ls.y + rs.y) / 2;
      const bandLeft = Math.max(16, Math.min(ls.x, rs.x) - 28);
      const bandRight = Math.min(width - 16, Math.max(ls.x, rs.x) + 28);
      ctx.save();
      ctx.setLineDash([6, 5]);
      ctx.lineWidth = 2.6;
      ctx.strokeStyle = "#FF6B4A";
      ctx.beginPath();
      ctx.moveTo(bandLeft, shoulderMidY);
      ctx.lineTo(bandRight, shoulderMidY);
      ctx.stroke();
      ctx.setLineDash([]);
      drawGuideLineTag(
        ctx,
        (bandLeft + bandRight) / 2 - 36,
        shoulderMidY - 18,
        getOverlayCopy().neckTiltKeepShoulders,
        "#FF6B4A",
        width,
        "left",
      );
      ctx.restore();
      return;
    }

    if (exercise.phase === "calibrating" || exercise.phase === "framing") {
      return;
    }

    const shoulderMidX = (ls.x + rs.x) / 2;
    const shoulderMidY = (ls.y + rs.y) / 2;
    const shoulderScalePx = Math.max(40, Math.hypot(rs.x - ls.x, rs.y - ls.y));
    const nose = landmarks[POSE_INDEX.NOSE];
    const headPt =
      nose && getVisibility(nose) > MIN_DRAW_VISIBILITY
        ? projectPoint(nose)
        : { x: shoulderMidX, y: shoulderMidY - shoulderScalePx * 0.48 };

    const arcCx = headPt.x;
    const arcCy = clamp(headPt.y - shoulderScalePx * 0.1, 96, height - 110);
    const arcR = clamp(shoulderScalePx * 0.45, 36, 62);
    const targetDir = (exercise.metrics.targetSide ?? -1) < 0 ? -1 : 1;
    const targetRollDeg = exercise.metrics.targetRollDeg ?? 15;
    const neckRollDeg = clamp(exercise.metrics.neckRollDeg ?? 0, -35, 35);
    const isHolding = exercise.phase === "holding";
    const isReturning =
      exercise.phase === "returning" ||
      (isHolding && (exercise.metrics.qualified ?? 0) >= 1);

    ctx.save();
    ctx.beginPath();
    ctx.arc(arcCx, arcCy, arcR, -Math.PI / 2 - Math.PI / 3, -Math.PI / 2 + Math.PI / 3);
    ctx.lineWidth = 3;
    ctx.strokeStyle = "rgba(148, 163, 184, 0.35)";
    ctx.stroke();

    const wedgeCenter = -Math.PI / 2 + (targetDir * targetRollDeg * Math.PI) / 180;
    const wedgeHalf = (10 * Math.PI) / 180;
    const wedgeColor = isReturning
      ? "#22D3EE"
      : isHolding
        ? "#2EE6A6"
        : `rgba(255, 184, 77, ${(0.8 + pulse * 0.2).toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(arcCx, arcCy, arcR, wedgeCenter - wedgeHalf, wedgeCenter + wedgeHalf);
    ctx.lineWidth = 6;
    ctx.strokeStyle = wedgeColor;
    ctx.stroke();

    const needleAngle = -Math.PI / 2 + (neckRollDeg * Math.PI) / 180;
    const nx = arcCx + Math.cos(needleAngle) * (arcR + 6);
    const ny = arcCy + Math.sin(needleAngle) * (arcR + 6);
    ctx.beginPath();
    ctx.moveTo(arcCx, arcCy);
    ctx.lineTo(nx, ny);
    ctx.lineWidth = 2.8;
    ctx.strokeStyle = palette.stroke;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(nx, ny, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = palette.stroke;
    ctx.fill();

    const ocTilt = getOverlayCopy();
    const rollLabel = isReturning
      ? ocTilt.neckTiltReturn
      : isHolding
        ? ocTilt.neckTiltReached
        : targetDir < 0
          ? ocTilt.neckTiltLeft
          : ocTilt.neckTiltRight;
    drawGuideLineTag(
      ctx,
      arcCx - 36,
      clamp(arcCy - arcR - 14, 52, height - 120),
      rollLabel,
      wedgeColor,
      width,
      "left",
    );

    ctx.restore();
    return;
  }

  if (exercise.exerciseId === "punch-bag") {
    const leftShoulder = landmarks[POSE_INDEX.LEFT_SHOULDER];
    const rightShoulder = landmarks[POSE_INDEX.RIGHT_SHOULDER];
    if (!leftShoulder || !rightShoulder) {
      return;
    }

    const shoulderMid = midpoint(leftShoulder, rightShoulder);
    const scale = aspectDistance(leftShoulder, rightShoulder, aspectRatio);
    const bagBox = computePunchBagBox(shoulderMid, scale, aspectRatio);

    const bagCenterPt = projectPoint({
      x: bagBox.centerX,
      y: bagBox.centerY,
      z: 0,
      visibility: 1,
    });
    const bagLeftPt = projectPoint({
      x: bagBox.centerX - bagBox.halfW,
      y: bagBox.centerY,
      z: 0,
      visibility: 1,
    });
    const bagRightPt = projectPoint({
      x: bagBox.centerX + bagBox.halfW,
      y: bagBox.centerY,
      z: 0,
      visibility: 1,
    });
    const bagTopPt = projectPoint({
      x: bagBox.centerX,
      y: bagBox.centerY - bagBox.halfH,
      z: 0,
      visibility: 1,
    });
    const bagBottomPt = projectPoint({
      x: bagBox.centerX,
      y: bagBox.centerY + bagBox.halfH,
      z: 0,
      visibility: 1,
    });
    const hitLeftPt = projectPoint({
      x: bagBox.centerX - bagBox.hitHalfW,
      y: bagBox.centerY,
      z: 0,
      visibility: 1,
    });
    const hitRightPt = projectPoint({
      x: bagBox.centerX + bagBox.hitHalfW,
      y: bagBox.centerY,
      z: 0,
      visibility: 1,
    });
    const hitTopPt = projectPoint({
      x: bagBox.centerX,
      y: bagBox.centerY - bagBox.hitHalfH,
      z: 0,
      visibility: 1,
    });
    const hitBottomPt = projectPoint({
      x: bagBox.centerX,
      y: bagBox.centerY + bagBox.hitHalfH,
      z: 0,
      visibility: 1,
    });

    const isCompact = height < 380 || width < 460;
    const bagAnchorX = bagCenterPt.x;
    const bagW = Math.max(46, Math.abs(bagRightPt.x - bagLeftPt.x));
    const bagH = Math.max(96, Math.abs(bagBottomPt.y - bagTopPt.y));
    const hitW = Math.max(bagW + 10, Math.abs(hitRightPt.x - hitLeftPt.x));
    const hitH = Math.max(bagH + 10, Math.abs(hitBottomPt.y - hitTopPt.y));
    const bagTopY = Math.min(bagTopPt.y, bagBottomPt.y);
    const chainTopY = Math.min(bagTopY - 22, isCompact ? 36 : 42);
    const bagCenterDist = bagCenterPt.y - chainTopY;

    const hitElapsed =
      exerciseVisual && exerciseVisual.bagHitAtMs > 0
        ? Math.max(0, nowMs - exerciseVisual.bagHitAtMs)
        : -1;
    let swingAngle = 0;
    let squash = 0;
    if (hitElapsed >= 0 && hitElapsed < 900) {
      const s = hitElapsed / 1000;
      const hitDir = exerciseVisual?.bagHitDir ?? 1;
      // In Canvas 2D, positive rotation moves a hanging (+y) point left (-x),
      // so negate hitDir to recoil the bag away from the punching fist.
      swingAngle = -hitDir * 0.4 * Math.exp(-4.2 * s) * Math.sin(13 * s + 0.35);
      if (hitElapsed < 220) {
        squash = Math.sin((hitElapsed / 220) * Math.PI) * 0.15;
      }
    }

    const isGuardWait =
      exercise.phase === "awaiting-guard" || exercise.phase === "framing";
    const isHitFlash = hitElapsed >= 0 && hitElapsed < 260;
    const punchProgress = clamp(exercise.metrics.punchProgress ?? 0, 0, 1);
    const combo = Math.round(exercise.metrics.combo ?? 0);

    ctx.save();

    // Pivot at ceiling chain anchor so bag & chains swing realistically together.
    ctx.translate(bagAnchorX, chainTopY);
    ctx.rotate(swingAngle);

    // Ceiling mount ring.
    ctx.beginPath();
    ctx.arc(0, 0, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(226, 232, 240, 0.72)";
    ctx.fill();

    // Metallic chain links down to bag top.
    const chainBottomY = bagTopY - chainTopY;
    ctx.strokeStyle = "rgba(148, 163, 184, 0.78)";
    ctx.lineWidth = 2.2;
    const linkStep = 9;
    for (let ly = 4; ly < chainBottomY - 4; ly += linkStep) {
      ctx.beginPath();
      ctx.ellipse(0, ly + 3.5, 2.8, 4.4, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    // V-straps from chain hook to bag crown.
    ctx.beginPath();
    ctx.moveTo(0, chainBottomY - 6);
    ctx.lineTo(-bagW * 0.28, chainBottomY + 4);
    ctx.moveTo(0, chainBottomY - 6);
    ctx.lineTo(bagW * 0.28, chainBottomY + 4);
    ctx.strokeStyle = "rgba(203, 213, 225, 0.85)";
    ctx.lineWidth = 2.4;
    ctx.stroke();

    // Apply impact squash & stretch around bag center.
    ctx.save();
    ctx.translate(0, bagCenterDist);
    ctx.scale(1 - squash * 0.65, 1 + squash * 0.45);

    const halfW = bagW / 2;
    const halfH = bagH / 2;

    // Translucent WYSIWYG contact-halo guide when fist approaches or hits.
    if (!isGuardWait && (punchProgress >= 0.35 || isHitFlash)) {
      ctx.save();
      drawRoundedRectPath(
        ctx,
        -hitW / 2,
        -hitH / 2,
        hitW,
        hitH,
        Math.min(26, hitW * 0.34),
      );
      ctx.setLineDash(isHitFlash ? [] : [6, 5]);
      ctx.lineWidth = isHitFlash ? 2.4 : 1.6;
      ctx.strokeStyle = isHitFlash
        ? "rgba(46, 230, 166, 0.9)"
        : "rgba(46, 230, 166, 0.55)";
      ctx.stroke();
      ctx.restore();
    }

    // Translucent glossy leather heavy bag body.
    const bodyGrad = ctx.createLinearGradient(-halfW, 0, halfW, 0);
    bodyGrad.addColorStop(0, "rgba(15, 23, 42, 0.84)");
    bodyGrad.addColorStop(0.28, "rgba(42, 52, 74, 0.84)");
    bodyGrad.addColorStop(0.55, "rgba(22, 29, 45, 0.86)");
    bodyGrad.addColorStop(1, "rgba(10, 14, 23, 0.9)");

    drawRoundedRectPath(ctx, -halfW, -halfH, bagW, bagH, Math.min(22, bagW * 0.34));
    ctx.fillStyle = bodyGrad;
    ctx.fill();

    if (isHitFlash) {
      const flashAlpha = Math.max(0, 1 - hitElapsed / 260) * 0.35;
      ctx.fillStyle = `rgba(46, 230, 166, ${flashAlpha.toFixed(3)})`;
      ctx.fill();
    }

    ctx.lineWidth = isHitFlash ? 2.6 : 1.8;
    ctx.strokeStyle = isHitFlash
      ? "#2EE6A6"
      : exercise.phase === "retracting"
        ? "rgba(56, 189, 248, 0.82)"
        : "rgba(255, 107, 74, 0.72)";
    ctx.stroke();

    // Specular left-side leather sheen.
    drawRoundedRectPath(
      ctx,
      -halfW + 7,
      -halfH + 14,
      Math.max(6, bagW * 0.14),
      bagH - 28,
      999,
    );
    ctx.fillStyle = "rgba(255, 255, 255, 0.12)";
    ctx.fill();

    // Coral / amber heavy-bag accent stripes.
    ctx.fillStyle = "rgba(255, 107, 74, 0.72)";
    ctx.fillRect(-halfW + 3, -halfH + 18, bagW - 6, 5);
    ctx.fillStyle = "rgba(255, 184, 77, 0.68)";
    ctx.fillRect(-halfW + 3, halfH - 23, bagW - 6, 5);

    // Center bullseye target reticle.
    const reticleR = Math.min(bagW * 0.32, 24);
    const reticleColor = isGuardWait
      ? "#38BDF8"
      : isHitFlash
        ? "#2EE6A6"
        : exercise.phase === "retracting"
          ? "#38BDF8"
          : punchProgress >= 0.55
            ? "#2EE6A6"
            : "#FF6B4A";

    ctx.beginPath();
    ctx.arc(0, 0, reticleR + pulse * 4, 0, Math.PI * 2);
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = reticleColor;
    ctx.globalAlpha = 0.45 + pulse * 0.35;
    ctx.stroke();
    ctx.globalAlpha = 1;

    ctx.beginPath();
    ctx.arc(0, 0, reticleR * 0.62, 0, Math.PI * 2);
    ctx.fillStyle = isHitFlash
      ? "rgba(46, 230, 166, 0.3)"
      : "rgba(255, 107, 74, 0.2)";
    ctx.fill();
    ctx.lineWidth = 2.2;
    ctx.strokeStyle = reticleColor;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(0, 0, 4, 0, Math.PI * 2);
    ctx.fillStyle = "#F8FAFC";
    ctx.fill();

    // Status / action badge on the reticle.
    const ocPunch = getOverlayCopy();
    const reticleText =
      exercise.phase === "framing"
        ? exercise.guidance === "punch-guard-up"
          ? ocPunch.punchRaiseFists
          : exercise.guidance === "frame-wrists"
            ? ocPunch.punchShowFist
            : ocPunch.punchShowShoulders
        : exercise.phase === "awaiting-guard"
          ? ocPunch.punchActivateBag
          : isHitFlash
            ? "HIT! +1"
            : exercise.phase === "retracting"
              ? ocPunch.punchRetract
              : combo >= 2
                ? ocPunch.punchComboBadge(combo)
                : ocPunch.punchHitPrompt;

    ctx.font = `800 ${isCompact ? 10 : 11}px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif`;
    const badgeW = Math.max(58, ctx.measureText(reticleText).width + 16);
    const badgeH = 21;
    const badgeY = reticleR + 10;
    drawRoundedRectPath(ctx, -badgeW / 2, badgeY, badgeW, badgeH, 999);
    ctx.fillStyle = "rgba(13, 16, 24, 0.9)";
    ctx.fill();
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = reticleColor;
    ctx.stroke();

    ctx.fillStyle = reticleColor;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(reticleText, 0, badgeY + badgeH / 2 + 0.5);

    // Impact burst shockwave + sparks + combo counter pill on hit!
    if (hitElapsed >= 0 && hitElapsed < 440) {
      const k = hitElapsed / 440;
      const alpha = Math.max(0, 1 - k);

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      ctx.arc(0, 0, reticleR + k * 60, 0, Math.PI * 2);
      ctx.lineWidth = 4.2 * (1 - k * 0.7);
      ctx.strokeStyle = "#FFB84D";
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(0, 0, reticleR * 0.6 + k * 36, 0, Math.PI * 2);
      ctx.lineWidth = 2.6 * (1 - k * 0.6);
      ctx.strokeStyle = "#2EE6A6";
      ctx.stroke();

      const sparkCount = 12;
      for (let i = 0; i < sparkCount; i += 1) {
        const ang = (i / sparkCount) * Math.PI * 2 + 0.25;
        const r1 = reticleR * 0.68 + k * 22;
        const r2 = reticleR * 0.92 + k * 62;
        ctx.beginPath();
        ctx.moveTo(Math.cos(ang) * r1, Math.sin(ang) * r1);
        ctx.lineTo(Math.cos(ang) * r2, Math.sin(ang) * r2);
        ctx.lineWidth = 2.8 * (1 - k * 0.5);
        ctx.strokeStyle = i % 2 === 0 ? "#FFB84D" : "#FF6B4A";
        ctx.stroke();
      }
      ctx.restore();

      if (exerciseVisual && exerciseVisual.bagCombo > 0) {
        const comboText = `COMBO x${exerciseVisual.bagCombo}`;
        ctx.save();
        ctx.globalAlpha = Math.min(1, alpha * 1.4);
        ctx.font = '800 12px ui-monospace, SFMono-Regular, Menlo, sans-serif';
        const cw = ctx.measureText(comboText).width + 18;
        const ch = 22;
        const cy = -halfH - 18 - k * 10;
        drawRoundedRectPath(ctx, -cw / 2, cy - ch / 2, cw, ch, 999);
        ctx.fillStyle = "rgba(13, 16, 24, 0.92)";
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = "#FFB84D";
        ctx.stroke();
        ctx.fillStyle = "#FFB84D";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(comboText, 0, cy + 0.5);
        ctx.restore();
      }
    }

    ctx.restore();
    ctx.restore();
    return;
  }
}

function drawGuideLineTag(
  ctx: CanvasRenderingContext2D,
  anchorX: number,
  y: number,
  label: string,
  color: string,
  canvasWidth: number,
  align: "left" | "right" = "left",
): void {
  ctx.save();
  ctx.font = '700 10.5px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
  const textW = ctx.measureText(label).width;
  const pillW = textW + 14;
  const pillH = 19;
  const rawX = align === "right" ? anchorX - pillW : anchorX;
  const x = clamp(rawX, 12, Math.max(12, canvasWidth - pillW - 12));
  const top = y - pillH / 2;

  drawRoundedRectPath(ctx, x, top, pillW, pillH, 999);
  ctx.fillStyle = "rgba(13, 16, 24, 0.88)";
  ctx.fill();
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = color;
  ctx.stroke();

  ctx.fillStyle = color;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, x + pillW / 2, y + 0.5);
  ctx.restore();
}

function drawDirectionChevron(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  direction: "up" | "down",
  color: string,
): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.6;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const sign = direction === "up" ? 1 : -1;
  ctx.beginPath();
  ctx.moveTo(x - 7, y + sign * 4);
  ctx.lineTo(x, y - sign * 4);
  ctx.lineTo(x + 7, y + sign * 4);
  ctx.stroke();
  ctx.restore();
}

function drawExerciseCoachHud(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  exercise: ExerciseOverlayContext,
  tone: VisualTone,
  palette: TonePalette,
  visual: ExerciseOverlayVisualState | undefined,
  nowMs: number,
): void {
  const isCompact = height < 380 || width < 460;

  // 1. Subtle inset stage border colored by live state.
  ctx.save();
  ctx.strokeStyle = palette.stroke;
  ctx.globalAlpha = palette.borderAlpha;
  ctx.lineWidth = 3;
  drawRoundedRectPath(ctx, 2, 2, width - 4, height - 4, 16);
  ctx.stroke();
  ctx.restore();

  // 2. Centered dashed framing silhouette when pose is missing / framing failed.
  if (exercise.phase === "framing" && exercise.guidance === "no-pose") {
    drawCenterFramingGuide(ctx, width, height, exercise.exerciseId, palette.stroke, nowMs);
  }

  // 3. Top-center step checklist pill bar.
  const topBarY = isCompact ? 8 : 12;
  const topBarH = isCompact ? 28 : 32;
  drawExerciseStepBar(ctx, width, topBarY, topBarH, exercise, tone, palette, isCompact);

  // 4. Top-right virtual reference figure box ("虚拟小人参考框").
  const cardW = isCompact ? 104 : 126;
  const cardH = isCompact ? 132 : 154;
  const cardX = width - cardW - (isCompact ? 8 : 12);
  const cardY = width < 560 ? topBarY + topBarH + 8 : topBarY;
  drawVirtualPoseGuideCard(
    ctx,
    cardX,
    cardY,
    cardW,
    cardH,
    exercise,
    tone,
    palette,
    nowMs,
  );

  // 5. Floating rep-completion toast.
  if (visual?.toastText) {
    const elapsed = nowMs - visual.toastAtMs;
    if (elapsed >= 0 && elapsed < REP_TOAST_DURATION_MS) {
      const fadeOut =
        elapsed > REP_TOAST_DURATION_MS - 260
          ? Math.max(0, (REP_TOAST_DURATION_MS - elapsed) / 260)
          : 1;
      const rise = Math.min(1, elapsed / 220) * 5;
      drawRecognitionToast(
        ctx,
        width * 0.5,
        topBarY + topBarH + 22 - rise,
        visual.toastText,
        fadeOut,
        isCompact,
      );
    }
  }
}

interface ExerciseStepSpec {
  readonly labels: readonly [string, string, string];
  readonly activeIndex: number; // -1 = calibrating/framing, 0/1/2 = step index
  readonly badgeText: string;
}

function getExerciseStepSpec(exercise: ExerciseOverlayContext): ExerciseStepSpec {
  const oc = getOverlayCopy();
  const b = oc.badge;

  if (exercise.exerciseId === "shoulder-shrug") {
    const labels = oc.stepLabels.shrug;
    if (exercise.phase === "framing") {
      return {
        labels,
        activeIndex: -1,
        badgeText:
          exercise.guidance === "relax-arms"
            ? b.relaxArms
            : exercise.guidance === "keep-head"
              ? b.keepHead
              : b.adjustFrame,
      };
    }
    if (exercise.phase === "calibrating") {
      return { labels, activeIndex: -1, badgeText: b.calibrating };
    }
    if (exercise.phase === "ready") {
      return { labels, activeIndex: 0, badgeText: b.shrugUp };
    }
    if (exercise.phase === "up") {
      const qualified = (exercise.metrics.qualified ?? 0) >= 1;
      return {
        labels,
        activeIndex: qualified ? 2 : 1,
        badgeText: qualified ? b.relaxDown : b.holdReached,
      };
    }
    return { labels, activeIndex: 2, badgeText: b.relaxDown };
  }

  if (exercise.exerciseId === "overhead-reach") {
    const labels = oc.stepLabels.reach;
    if (exercise.phase === "framing") {
      return { labels, activeIndex: -1, badgeText: b.adjustFrame };
    }
    if (exercise.phase === "awaiting-rest") {
      return { labels, activeIndex: -1, badgeText: b.getReady };
    }
    if (exercise.phase === "holding") {
      return { labels, activeIndex: 1, badgeText: b.holdTop };
    }
    if (exercise.phase === "lowering" && (exercise.metrics.qualified ?? 0) >= 1) {
      return { labels, activeIndex: 2, badgeText: b.lowerSlow };
    }
    return { labels, activeIndex: 0, badgeText: b.reachUp };
  }

  if (exercise.exerciseId === "chest-open") {
    const labels = oc.stepLabels.chest;
    if (exercise.phase === "framing") {
      return {
        labels,
        activeIndex: -1,
        badgeText:
          exercise.guidance === "chest-lift-arms"
            ? b.liftChestArms
            : b.adjustFrame,
      };
    }
    if (exercise.phase === "awaiting-close") {
      return { labels, activeIndex: 0, badgeText: b.chestStart };
    }
    if (exercise.phase === "open") {
      const qualified = (exercise.metrics.qualified ?? 0) >= 1;
      return {
        labels,
        activeIndex: qualified ? 2 : 1,
        badgeText: qualified ? b.chestClose : b.chestOpenReached,
      };
    }
    if (exercise.phase === "closing") {
      return { labels, activeIndex: 2, badgeText: b.chestClose };
    }
    return { labels, activeIndex: 1, badgeText: b.chestOpenW };
  }

  if (exercise.exerciseId === "side-bend") {
    const labels = oc.stepLabels.sideBend;
    const targetLabel =
      (exercise.metrics.targetSide ?? -1) < 0 ? b.bendLeft : b.bendRight;
    if (exercise.phase === "framing") {
      return { labels, activeIndex: -1, badgeText: b.showUpper };
    }
    if (exercise.phase === "calibrating") {
      return { labels, activeIndex: -1, badgeText: b.sitCalibrate };
    }
    if (exercise.phase === "holding") {
      const qualified = (exercise.metrics.qualified ?? 0) >= 1;
      return {
        labels,
        activeIndex: qualified ? 2 : 1,
        badgeText: qualified ? b.returnSwitch : b.holdStretch,
      };
    }
    if (exercise.phase === "returning") {
      return { labels, activeIndex: 2, badgeText: b.returnSwitch };
    }
    if (
      exercise.guidance !== "side-bend-wrong-side" &&
      (exercise.metrics.armRaised ?? 0) < 1
    ) {
      return { labels, activeIndex: 0, badgeText: b.raiseOuterArm };
    }
    return { labels, activeIndex: 1, badgeText: targetLabel };
  }

  if (exercise.exerciseId === "neck-tilt") {
    const labels = oc.stepLabels.neckTilt;
    const targetLabel =
      (exercise.metrics.targetSide ?? -1) < 0 ? b.tiltLeft : b.tiltRight;
    if (exercise.phase === "framing") {
      return {
        labels,
        activeIndex: -1,
        badgeText:
          exercise.guidance === "neck-tilt-keep-shoulders"
            ? oc.neckTiltKeepShoulders
            : b.showHeadShoulders,
      };
    }
    if (exercise.phase === "calibrating") {
      return { labels, activeIndex: -1, badgeText: b.sitCalibrate };
    }
    if (exercise.phase === "holding") {
      const qualified = (exercise.metrics.qualified ?? 0) >= 1;
      return {
        labels,
        activeIndex: qualified ? 2 : 1,
        badgeText: qualified ? b.returnSwitch : b.holdStretch,
      };
    }
    if (exercise.phase === "returning") {
      return { labels, activeIndex: 2, badgeText: b.returnSwitch };
    }
    return { labels, activeIndex: 1, badgeText: targetLabel };
  }

  if (exercise.exerciseId === "punch-bag") {
    const labels = oc.stepLabels.punch;
    const combo = Math.round(exercise.metrics.combo ?? 0);
    if (exercise.phase === "framing") {
      return {
        labels,
        activeIndex: -1,
        badgeText:
          exercise.guidance === "punch-guard-up"
            ? oc.punchRaiseFists
            : exercise.guidance === "frame-wrists"
              ? oc.punchShowFist
              : oc.punchShowShoulders,
      };
    }
    if (exercise.phase === "awaiting-guard") {
      return { labels, activeIndex: 0, badgeText: oc.punchActivateBag };
    }
    if (exercise.phase === "retracting") {
      return { labels, activeIndex: 2, badgeText: oc.punchRetract };
    }
    return {
      labels,
      activeIndex: 1,
      badgeText: combo >= 2 ? oc.punchComboBadge(combo) : oc.punchFreePunch,
    };
  }

  const labels = oc.stepLabels.squat;
  if (exercise.phase === "framing") {
    const missingHips = (exercise.metrics.missingHips ?? 0) >= 1;
    const missingKnees = (exercise.metrics.missingKnees ?? 0) >= 1;
    return {
      labels,
      activeIndex: -1,
      badgeText: !missingHips && missingKnees ? b.showKnees : b.showSquatBody,
    };
  }
  if (exercise.phase === "calibrating") {
    return { labels, activeIndex: -1, badgeText: b.standCalibrate };
  }
  if (exercise.phase === "bottom") {
    return { labels, activeIndex: 1, badgeText: b.squatBottom };
  }
  if (exercise.phase === "ascending" && (exercise.metrics.reachedBottom ?? 0) >= 1) {
    return { labels, activeIndex: 2, badgeText: b.standUp };
  }
  return { labels, activeIndex: 0, badgeText: b.squatDown };
}

function drawExerciseStepBar(
  ctx: CanvasRenderingContext2D,
  width: number,
  topY: number,
  barH: number,
  exercise: ExerciseOverlayContext,
  tone: VisualTone,
  palette: TonePalette,
  isCompact: boolean,
): void {
  const spec = getExerciseStepSpec(exercise);
  const chipW = isCompact ? 56 : 68;
  const chipGap = 6;
  const padX = 10;
  const totalW = padX * 2 + spec.labels.length * chipW + (spec.labels.length - 1) * chipGap;
  const startX = Math.max(8, (width - totalW) / 2);

  ctx.save();
  drawRoundedRectPath(ctx, startX, topY, totalW, barH, 999);
  ctx.fillStyle = "rgba(13, 16, 24, 0.82)";
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle =
    tone === "warning" || tone === "success"
      ? palette.stroke
      : "rgba(255, 255, 255, 0.14)";
  ctx.stroke();

  let x = startX + padX;
  const chipH = isCompact ? 20 : 22;
  const chipY = topY + (barH - chipH) / 2;

  for (let i = 0; i < spec.labels.length; i += 1) {
    const label = spec.labels[i]!;
    const isActive = spec.activeIndex === i;
    const isPassed = spec.activeIndex > i;

    drawRoundedRectPath(ctx, x, chipY, chipW, chipH, 999);
    if (isActive) {
      ctx.fillStyle = palette.softFill;
      ctx.strokeStyle = palette.stroke;
    } else if (isPassed) {
      ctx.fillStyle = "rgba(46, 230, 166, 0.14)";
      ctx.strokeStyle = "rgba(46, 230, 166, 0.55)";
    } else {
      ctx.fillStyle = "rgba(148, 163, 184, 0.08)";
      ctx.strokeStyle = "rgba(148, 163, 184, 0.2)";
    }
    ctx.lineWidth = 1.2;
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = isActive
      ? palette.stroke
      : isPassed
        ? "#2EE6A6"
        : "rgba(226, 232, 240, 0.6)";
    ctx.font = `700 ${isCompact ? 10 : 11}px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(isPassed ? `${label} ✓` : label, x + chipW / 2, chipY + chipH / 2 + 0.5);

    x += chipW + chipGap;
  }

  ctx.restore();
}

function drawVirtualPoseGuideCard(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  exercise: ExerciseOverlayContext,
  tone: VisualTone,
  palette: TonePalette,
  nowMs: number,
): void {
  const spec = getExerciseStepSpec(exercise);
  const pulse = 0.5 + 0.5 * Math.sin(nowMs / 210);

  ctx.save();

  // Glass container card.
  drawRoundedRectPath(ctx, x, y, w, h, 14);
  ctx.fillStyle = "rgba(13, 16, 24, 0.84)";
  ctx.fill();
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = palette.stroke;
  ctx.stroke();

  // Header status badge inside card.
  const headerH = 22;
  drawRoundedRectPath(ctx, x + 7, y + 7, w - 14, headerH, 999);
  ctx.fillStyle = palette.softFill;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = palette.stroke;
  ctx.stroke();

  ctx.fillStyle = palette.stroke;
  ctx.font = `700 ${w < 115 ? 10 : 11}px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(spec.badgeText, x + w / 2, y + 7 + headerH / 2 + 0.5);

  // Inner silhouette stage box.
  const stageX = x + 9;
  const stageY = y + 34;
  const stageW = w - 18;
  const stageH = h - 64;
  drawRoundedRectPath(ctx, stageX, stageY, stageW, stageH, 10);
  ctx.fillStyle = "rgba(15, 23, 42, 0.62)";
  ctx.fill();
  ctx.setLineDash([4, 4]);
  ctx.lineWidth = 1;
  ctx.strokeStyle = "rgba(148, 163, 184, 0.28)";
  ctx.stroke();
  ctx.setLineDash([]);

  const figCx = stageX + stageW * 0.5;

  if (exercise.exerciseId === "shoulder-shrug") {
    drawVirtualShrugFigure(
      ctx,
      figCx,
      stageY,
      stageW,
      stageH,
      exercise,
      tone,
      palette,
      pulse,
      nowMs,
    );
  } else if (exercise.exerciseId === "overhead-reach") {
    drawVirtualReachFigure(
      ctx,
      figCx,
      stageY,
      stageW,
      stageH,
      exercise,
      palette,
      nowMs,
    );
  } else if (exercise.exerciseId === "chest-open") {
    drawVirtualChestOpenFigure(
      ctx,
      figCx,
      stageY,
      stageW,
      stageH,
      exercise,
      tone,
      palette,
      pulse,
      nowMs,
    );
  } else if (exercise.exerciseId === "side-bend") {
    drawVirtualSideBendFigure(
      ctx,
      figCx,
      stageY,
      stageW,
      stageH,
      exercise,
      tone,
      palette,
      pulse,
      nowMs,
    );
  } else if (exercise.exerciseId === "neck-tilt") {
    drawVirtualNeckTiltFigure(
      ctx,
      figCx,
      stageY,
      stageW,
      stageH,
      exercise,
      tone,
      palette,
      pulse,
      nowMs,
    );
  } else if (exercise.exerciseId === "punch-bag") {
    drawVirtualPunchBagFigure(
      ctx,
      figCx,
      stageY,
      stageW,
      stageH,
      exercise,
      tone,
      palette,
      pulse,
      nowMs,
    );
  } else {
    drawVirtualSquatFigure(
      ctx,
      figCx,
      stageY,
      stageW,
      stageH,
      exercise,
      tone,
      palette,
      pulse,
      nowMs,
    );
  }

  // Footer live meter bar + percentage/state caption.
  const meterX = x + 10;
  const meterY = y + h - 22;
  const meterW = w - 20;
  const meterH = 5;
  const isHoldActive =
    (exercise.phase === "up" ||
      exercise.phase === "open" ||
      exercise.phase === "holding") &&
    (exercise.metrics.qualified ?? 0) < 1;
  const meterValue =
    exercise.phase === "calibrating" ||
    exercise.phase === "awaiting-close" ||
    exercise.phase === "awaiting-guard"
      ? clamp(exercise.metrics.calibrationProgress ?? 0, 0, 1)
      : isHoldActive
        ? clamp(exercise.metrics.holdProgress ?? 0.3, 0, 1)
        : clamp(
            exercise.exerciseId === "squat"
              ? (exercise.metrics.depthRatio ?? exercise.progress)
              : exercise.exerciseId === "chest-open"
                ? (exercise.metrics.openRatio ?? exercise.progress)
                : exercise.exerciseId === "side-bend"
                  ? (exercise.metrics.towardTargetBend ?? 0) /
                    Math.max(1, exercise.metrics.targetBendDeg ?? 12)
                  : exercise.exerciseId === "neck-tilt"
                    ? (exercise.metrics.towardTargetRoll ?? 0) /
                      Math.max(1, exercise.metrics.targetRollDeg ?? 15)
                    : exercise.exerciseId === "punch-bag"
                      ? (exercise.metrics.punchProgress ?? exercise.progress)
                      : exercise.progress,
            0,
            1,
          );

  drawRoundedRectPath(ctx, meterX, meterY, meterW, meterH, 999);
  ctx.fillStyle = "rgba(148, 163, 184, 0.22)";
  ctx.fill();
  if (meterValue > 0.02) {
    drawRoundedRectPath(ctx, meterX, meterY, Math.max(6, meterW * meterValue), meterH, 999);
    ctx.fillStyle = palette.stroke;
    ctx.fill();
  }

  const ocMeter = getOverlayCopy();
  const m = ocMeter.meter;
  const punchCombo = Math.round(exercise.metrics.combo ?? 0);
  const pct = Math.round(meterValue * 100);
  const caption =
    exercise.phase === "calibrating"
      ? m.calibrating(pct)
      : exercise.phase === "awaiting-close"
        ? m.chestClose(pct)
        : exercise.phase === "awaiting-guard"
          ? m.activateBag(pct)
          : exercise.phase === "framing"
            ? m.alignBox
            : exercise.exerciseId === "punch-bag"
              ? exercise.phase === "retracting"
                ? ocMeter.punchRetract
                : punchCombo >= 2
                  ? m.punchComboReps(punchCombo, exercise.reps, exercise.targetReps)
                  : m.punchEitherReps(exercise.reps, exercise.targetReps)
              : tone === "return"
                ? exercise.exerciseId === "squat"
                  ? m.standReturn
                  : exercise.exerciseId === "chest-open"
                    ? m.chestReturn
                    : exercise.exerciseId === "side-bend" ||
                        exercise.exerciseId === "neck-tilt"
                      ? m.returnSwitch
                      : m.baselineReturn
                : tone === "success"
                  ? isHoldActive
                    ? m.holdPct(pct)
                    : m.poseReached
                  : exercise.exerciseId === "chest-open"
                    ? m.chestOpenPct(pct)
                    : exercise.exerciseId === "side-bend"
                      ? m.sideBendDeg(
                          Math.round(Math.max(0, exercise.metrics.towardTargetBend ?? 0)),
                          Math.round(exercise.metrics.targetBendDeg ?? 12),
                        )
                      : exercise.exerciseId === "neck-tilt"
                        ? m.neckTiltDeg(
                            Math.round(Math.max(0, exercise.metrics.towardTargetRoll ?? 0)),
                            Math.round(exercise.metrics.targetRollDeg ?? 15),
                          )
                        : m.progressPct(pct);

  ctx.fillStyle = "rgba(226, 232, 240, 0.82)";
  ctx.font = `600 ${w < 115 ? 9.5 : 10}px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(caption, x + w / 2, y + h - 9);

  ctx.restore();
}

function drawVirtualShrugFigure(
  ctx: CanvasRenderingContext2D,
  cx: number,
  stageY: number,
  stageW: number,
  stageH: number,
  exercise: ExerciseOverlayContext,
  tone: VisualTone,
  palette: TonePalette,
  pulse: number,
  nowMs: number,
): void {
  const headR = Math.min(stageW, stageH) * 0.14;
  const headY = stageY + stageH * 0.24;
  const restShoulderY = stageY + stageH * 0.58;
  const peakShoulderY = stageY + stageH * 0.42;
  const shoulderHalfW = stageW * 0.27;
  const torsoBottomY = stageY + stageH * 0.9;

  const liveLift =
    exercise.phase === "framing" || exercise.phase === "calibrating"
      ? 0
      : clamp(exercise.metrics.shrinkRatio ?? exercise.progress, 0, 1.15);
  const liveShoulderY = restShoulderY - (restShoulderY - peakShoulderY) * Math.min(1.08, liveLift);

  const wantsDown =
    (exercise.phase === "up" && (exercise.metrics.qualified ?? 0) >= 1) ||
    exercise.phase === "down";
  const ghostShoulderY =
    exercise.phase === "calibrating" || exercise.phase === "framing" || wantsDown
      ? restShoulderY
      : peakShoulderY;
  const ghostColor = wantsDown
    ? "#22D3EE"
    : exercise.phase === "calibrating"
      ? "#38BDF8"
      : "#2EE6A6";

  // 1. Dashed target silhouette ("虚线目标姿势").
  ctx.save();
  ctx.setLineDash([3.5, 3]);
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = ghostColor;
  ctx.globalAlpha = 0.65 + pulse * 0.25;
  ctx.beginPath();
  ctx.moveTo(cx - shoulderHalfW - 4, ghostShoulderY);
  ctx.lineTo(cx + shoulderHalfW + 4, ghostShoulderY);
  ctx.stroke();

  // Ghost upper arms along target.
  ctx.beginPath();
  ctx.moveTo(cx - shoulderHalfW, ghostShoulderY);
  ctx.lineTo(cx - shoulderHalfW - 4, torsoBottomY);
  ctx.moveTo(cx + shoulderHalfW, ghostShoulderY);
  ctx.lineTo(cx + shoulderHalfW + 4, torsoBottomY);
  ctx.stroke();
  ctx.restore();

  // 2. Solid live virtual person ("实线当前姿势").
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = palette.stroke;
  ctx.fillStyle = palette.softFill;

  // Head
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.arc(cx, headY, headR, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // Neck
  ctx.beginPath();
  ctx.moveTo(cx, headY + headR);
  ctx.lineTo(cx, liveShoulderY);
  ctx.stroke();

  // Live shoulder bar (highlighted)
  ctx.lineWidth = 3.4;
  ctx.beginPath();
  ctx.moveTo(cx - shoulderHalfW, liveShoulderY);
  ctx.lineTo(cx + shoulderHalfW, liveShoulderY);
  ctx.stroke();

  // Arms hanging down (or angled up in red when relax-arms triggers)
  ctx.lineWidth = 2.2;
  const armsRaisedWarn = exercise.guidance === "relax-arms";
  ctx.beginPath();
  ctx.moveTo(cx - shoulderHalfW, liveShoulderY);
  ctx.lineTo(
    cx - shoulderHalfW - (armsRaisedWarn ? 10 : 3),
    armsRaisedWarn ? headY + 4 : torsoBottomY,
  );
  ctx.moveTo(cx + shoulderHalfW, liveShoulderY);
  ctx.lineTo(
    cx + shoulderHalfW + (armsRaisedWarn ? 10 : 3),
    armsRaisedWarn ? headY + 4 : torsoBottomY,
  );
  ctx.stroke();

  // Torso core
  ctx.beginPath();
  ctx.moveTo(cx - shoulderHalfW * 0.55, liveShoulderY + 2);
  ctx.lineTo(cx - shoulderHalfW * 0.45, torsoBottomY);
  ctx.moveTo(cx + shoulderHalfW * 0.55, liveShoulderY + 2);
  ctx.lineTo(cx + shoulderHalfW * 0.45, torsoBottomY);
  ctx.stroke();

  // Shoulder joint dots
  for (const sx of [cx - shoulderHalfW, cx + shoulderHalfW]) {
    ctx.beginPath();
    ctx.arc(sx, liveShoulderY, 3.2, 0, Math.PI * 2);
    ctx.fillStyle = "#F8FAFC";
    ctx.fill();
  }

  // Animated directional cue arrows next to virtual shoulders
  const bob = Math.sin(nowMs / 180) * 2.5;
  if (exercise.phase === "ready") {
    drawMiniArrow(ctx, cx - shoulderHalfW - 8, liveShoulderY - 4 - bob, "up", palette.stroke);
    drawMiniArrow(ctx, cx + shoulderHalfW + 8, liveShoulderY - 4 - bob, "up", palette.stroke);
  } else if (wantsDown) {
    drawMiniArrow(ctx, cx - shoulderHalfW - 8, liveShoulderY + 6 + bob, "down", "#22D3EE");
    drawMiniArrow(ctx, cx + shoulderHalfW + 8, liveShoulderY + 6 + bob, "down", "#22D3EE");
  } else if (tone === "success") {
    ctx.fillStyle = "#2EE6A6";
    ctx.font = '800 13px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("✓", cx, liveShoulderY + (torsoBottomY - liveShoulderY) * 0.45);
  }

  ctx.restore();
}

function drawVirtualReachFigure(
  ctx: CanvasRenderingContext2D,
  cx: number,
  stageY: number,
  stageW: number,
  stageH: number,
  exercise: ExerciseOverlayContext,
  palette: TonePalette,
  nowMs: number,
): void {
  const headR = Math.min(stageW, stageH) * 0.125;
  const headY = stageY + stageH * 0.34;
  const shoulderY = stageY + stageH * 0.56;
  const shoulderHalfW = stageW * 0.22;
  const torsoBottomY = stageY + stageH * 0.9;
  const raiseFrac =
    exercise.phase === "holding"
      ? 1
      : exercise.phase === "lowering" && (exercise.metrics.qualified ?? 0) >= 1
        ? 0.55
        : exercise.phase === "raising"
          ? 0.55 + 0.15 * Math.sin(nowMs / 240)
          : 0.1;

  // Ghost target raised arms
  ctx.save();
  ctx.setLineDash([3.5, 3]);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "rgba(46, 230, 166, 0.55)";
  ctx.beginPath();
  ctx.moveTo(cx - shoulderHalfW, shoulderY);
  ctx.lineTo(cx - shoulderHalfW - 6, stageY + stageH * 0.14);
  ctx.moveTo(cx + shoulderHalfW, shoulderY);
  ctx.lineTo(cx + shoulderHalfW + 6, stageY + stageH * 0.14);
  ctx.stroke();
  ctx.restore();

  const handY =
    torsoBottomY - (torsoBottomY - (stageY + stageH * 0.14)) * raiseFrac;
  ctx.save();
  ctx.lineCap = "round";
  ctx.strokeStyle = palette.stroke;
  ctx.fillStyle = palette.softFill;
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.arc(cx, headY, headR, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(cx, headY + headR);
  ctx.lineTo(cx, torsoBottomY);
  ctx.moveTo(cx - shoulderHalfW, shoulderY);
  ctx.lineTo(cx + shoulderHalfW, shoulderY);
  ctx.moveTo(cx - shoulderHalfW, shoulderY);
  ctx.lineTo(cx - shoulderHalfW - 6, handY);
  ctx.moveTo(cx + shoulderHalfW, shoulderY);
  ctx.lineTo(cx + shoulderHalfW + 6, handY);
  ctx.stroke();
  ctx.restore();
}

function drawVirtualChestOpenFigure(
  ctx: CanvasRenderingContext2D,
  cx: number,
  stageY: number,
  stageW: number,
  stageH: number,
  exercise: ExerciseOverlayContext,
  tone: VisualTone,
  palette: TonePalette,
  pulse: number,
  nowMs: number,
): void {
  const headR = Math.min(stageW, stageH) * 0.13;
  const headY = stageY + stageH * 0.22;
  const shoulderY = stageY + stageH * 0.48;
  const shoulderHalfW = stageW * 0.2;
  const torsoBottomY = stageY + stageH * 0.9;

  const openFrac =
    exercise.phase === "framing" || exercise.phase === "awaiting-close"
      ? 0
      : clamp(exercise.metrics.openRatio ?? exercise.progress, 0, 1.08);
  const wantsClose =
    exercise.phase === "awaiting-close" ||
    exercise.phase === "closing" ||
    (exercise.phase === "open" && (exercise.metrics.qualified ?? 0) >= 1);
  const ghostFrac = wantsClose ? 0 : 1;
  const ghostColor = wantsClose ? "#22D3EE" : "#2EE6A6";

  const computeArm = (frac: number, side: -1 | 1) => {
    const elbowX = cx + side * (shoulderHalfW * (0.65 + 1.05 * frac));
    const elbowY = shoulderY + stageH * (0.24 - 0.1 * frac);
    const wristX = cx + side * (shoulderHalfW * (0.32 + 1.65 * frac));
    const wristY = shoulderY - stageH * (0.04 + 0.16 * frac);
    return { elbowX, elbowY, wristX, wristY };
  };

  // 1. Dashed target W / closed arms silhouette.
  ctx.save();
  ctx.setLineDash([3.5, 3]);
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = ghostColor;
  ctx.globalAlpha = 0.65 + pulse * 0.25;
  for (const side of [-1, 1] as const) {
    const g = computeArm(ghostFrac, side);
    ctx.beginPath();
    ctx.moveTo(cx + side * shoulderHalfW, shoulderY);
    ctx.lineTo(g.elbowX, g.elbowY);
    ctx.lineTo(g.wristX, g.wristY);
    ctx.stroke();
  }
  ctx.restore();

  // 2. Solid live upper body + arms.
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = palette.stroke;
  ctx.fillStyle = palette.softFill;
  ctx.lineWidth = 2.2;

  ctx.beginPath();
  ctx.arc(cx, headY, headR, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(cx, headY + headR);
  ctx.lineTo(cx, torsoBottomY);
  ctx.moveTo(cx - shoulderHalfW, shoulderY);
  ctx.lineTo(cx + shoulderHalfW, shoulderY);
  ctx.stroke();

  ctx.lineWidth = 2.8;
  for (const side of [-1, 1] as const) {
    const arm = computeArm(openFrac, side);
    ctx.beginPath();
    ctx.moveTo(cx + side * shoulderHalfW, shoulderY);
    ctx.lineTo(arm.elbowX, arm.elbowY);
    ctx.lineTo(arm.wristX, arm.wristY);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(arm.wristX, arm.wristY, 2.8, 0, Math.PI * 2);
    ctx.fillStyle = "#F8FAFC";
    ctx.fill();
  }

  const bob = Math.sin(nowMs / 180) * 2.5;
  if (exercise.phase === "ready" || exercise.phase === "opening") {
    drawHorizontalMiniArrow(ctx, cx - stageW * 0.34 - bob, shoulderY - 4, "left", palette.stroke);
    drawHorizontalMiniArrow(ctx, cx + stageW * 0.34 + bob, shoulderY - 4, "right", palette.stroke);
  } else if (wantsClose && exercise.phase !== "awaiting-close") {
    drawHorizontalMiniArrow(ctx, cx - stageW * 0.32 + bob, shoulderY - 4, "right", "#22D3EE");
    drawHorizontalMiniArrow(ctx, cx + stageW * 0.32 - bob, shoulderY - 4, "left", "#22D3EE");
  } else if (tone === "success") {
    ctx.fillStyle = "#2EE6A6";
    ctx.font = "800 13px -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("✓", cx, shoulderY + stageH * 0.2);
  }

  ctx.restore();
}

function drawVirtualSideBendFigure(
  ctx: CanvasRenderingContext2D,
  cx: number,
  stageY: number,
  stageW: number,
  stageH: number,
  exercise: ExerciseOverlayContext,
  tone: VisualTone,
  palette: TonePalette,
  pulse: number,
  nowMs: number,
): void {
  const headR = Math.min(stageW, stageH) * 0.12;
  const hipY = stageY + stageH * 0.86;
  const torsoLen = stageH * 0.36;
  const shoulderHalfW = stageW * 0.18;
  const targetDir = (exercise.metrics.targetSide ?? -1) < 0 ? -1 : 1;

  const isReturning =
    exercise.phase === "returning" ||
    (exercise.phase === "holding" && (exercise.metrics.qualified ?? 0) >= 1);
  const ghostAngleRad =
    exercise.phase === "calibrating" || exercise.phase === "framing" || isReturning
      ? 0
      : (targetDir * 24 * Math.PI) / 180;
  const liveDeg =
    exercise.phase === "calibrating" || exercise.phase === "framing"
      ? 0
      : clamp(exercise.metrics.bendDeg ?? 0, -32, 32);
  const liveAngleRad = (liveDeg * Math.PI) / 180;

  const drawFigurePose = (angleRad: number, outerRaised: boolean, isGhost: boolean) => {
    const sx = cx + Math.sin(angleRad) * torsoLen;
    const sy = hipY - Math.cos(angleRad) * torsoLen;
    const headX = sx + Math.sin(angleRad) * (headR + 8);
    const headY = sy - Math.cos(angleRad) * (headR + 8);
    const ux = Math.cos(angleRad);
    const uy = Math.sin(angleRad);
    const lsx = sx - ux * shoulderHalfW;
    const lsy = sy - uy * shoulderHalfW;
    const rsx = sx + ux * shoulderHalfW;
    const rsy = sy + uy * shoulderHalfW;

    ctx.beginPath();
    ctx.arc(headX, headY, headR, 0, Math.PI * 2);
    if (!isGhost) {
      ctx.fill();
    }
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(cx, hipY);
    ctx.lineTo(sx, sy);
    ctx.moveTo(lsx, lsy);
    ctx.lineTo(rsx, rsy);

    // Outer arm overhead on opposite side of targetDir.
    const outerSide = targetDir < 0 ? 1 : -1;
    const outerX = outerSide > 0 ? rsx : lsx;
    const outerY = outerSide > 0 ? rsy : lsy;
    const innerX = outerSide > 0 ? lsx : rsx;
    const innerY = outerSide > 0 ? lsy : rsy;

    // Inner arm rests downward.
    ctx.moveTo(innerX, innerY);
    ctx.lineTo(innerX + outerSide * -4, innerY + stageH * 0.24);

    if (outerRaised) {
      const handX = headX + targetDir * headR * 0.4;
      const handY = headY - headR * 1.45;
      const elbowX = outerX + outerSide * 8;
      const elbowY = outerY - stageH * 0.18;
      ctx.moveTo(outerX, outerY);
      ctx.lineTo(elbowX, elbowY);
      ctx.lineTo(handX, handY);
    } else {
      ctx.moveTo(outerX, outerY);
      ctx.lineTo(outerX + outerSide * 4, outerY + stageH * 0.24);
    }
    ctx.stroke();
  };

  // 1. Dashed target silhouette.
  ctx.save();
  ctx.setLineDash([3.5, 3]);
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = isReturning
    ? "#22D3EE"
    : exercise.phase === "calibrating"
      ? "#38BDF8"
      : "#2EE6A6";
  ctx.globalAlpha = 0.65 + pulse * 0.25;
  drawFigurePose(ghostAngleRad, !isReturning && exercise.phase !== "calibrating", true);
  ctx.restore();

  // 2. Solid live silhouette.
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = palette.stroke;
  ctx.fillStyle = palette.softFill;
  ctx.lineWidth = 2.2;
  drawFigurePose(liveAngleRad, (exercise.metrics.armRaised ?? 0) >= 1, false);

  const bob = Math.sin(nowMs / 180) * 2.5;
  if (exercise.phase === "ready" || exercise.phase === "bending") {
    drawHorizontalMiniArrow(
      ctx,
      cx + targetDir * (stageW * 0.28 + bob),
      stageY + stageH * 0.28,
      targetDir < 0 ? "left" : "right",
      palette.stroke,
    );
  } else if (tone === "success") {
    ctx.fillStyle = "#2EE6A6";
    ctx.font = "800 13px -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("✓", cx, hipY - stageH * 0.14);
  }

  ctx.restore();
}

function drawVirtualNeckTiltFigure(
  ctx: CanvasRenderingContext2D,
  cx: number,
  stageY: number,
  stageW: number,
  stageH: number,
  exercise: ExerciseOverlayContext,
  tone: VisualTone,
  palette: TonePalette,
  pulse: number,
  nowMs: number,
): void {
  const headR = Math.min(stageW, stageH) * 0.17;
  const shoulderY = stageY + stageH * 0.72;
  const shoulderHalfW = stageW * 0.3;
  const neckLen = stageH * 0.32;
  const targetDir = (exercise.metrics.targetSide ?? -1) < 0 ? -1 : 1;

  const isReturning =
    exercise.phase === "returning" ||
    (exercise.phase === "holding" && (exercise.metrics.qualified ?? 0) >= 1);
  const ghostAngleRad =
    exercise.phase === "calibrating" || exercise.phase === "framing" || isReturning
      ? 0
      : (targetDir * 24 * Math.PI) / 180;
  const liveDeg =
    exercise.phase === "calibrating" || exercise.phase === "framing"
      ? 0
      : clamp(exercise.metrics.neckRollDeg ?? 0, -32, 32);
  const liveAngleRad = (liveDeg * Math.PI) / 180;

  const headCenter = (angleRad: number) => ({
    x: cx + Math.sin(angleRad) * neckLen,
    y: shoulderY - Math.cos(angleRad) * neckLen,
  });

  // 1. Dashed target tilted head.
  const ghostHead = headCenter(ghostAngleRad);
  ctx.save();
  ctx.setLineDash([3.5, 3]);
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = isReturning
    ? "#22D3EE"
    : exercise.phase === "calibrating"
      ? "#38BDF8"
      : "#2EE6A6";
  ctx.globalAlpha = 0.65 + pulse * 0.25;
  ctx.beginPath();
  ctx.moveTo(cx, shoulderY);
  ctx.lineTo(ghostHead.x, ghostHead.y);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(ghostHead.x, ghostHead.y, headR, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // 2. Solid live head + neck + flat shoulder bar.
  const liveHead = headCenter(liveAngleRad);
  ctx.save();
  ctx.lineCap = "round";
  ctx.strokeStyle = palette.stroke;
  ctx.fillStyle = palette.softFill;

  // Flat shoulders (coral when keep-shoulders triggers).
  ctx.lineWidth = 3.2;
  ctx.beginPath();
  ctx.moveTo(cx - shoulderHalfW, shoulderY);
  ctx.lineTo(cx + shoulderHalfW, shoulderY);
  ctx.stroke();

  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.moveTo(cx, shoulderY);
  ctx.lineTo(liveHead.x, liveHead.y);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(liveHead.x, liveHead.y, headR, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  const bob = Math.sin(nowMs / 180) * 2.5;
  if (exercise.phase === "ready" || exercise.phase === "tilting") {
    drawHorizontalMiniArrow(
      ctx,
      cx + targetDir * (headR + 12 + bob),
      liveHead.y,
      targetDir < 0 ? "left" : "right",
      palette.stroke,
    );
  } else if (tone === "success") {
    ctx.fillStyle = "#2EE6A6";
    ctx.font = "800 13px -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("✓", cx, shoulderY + 13);
  }

  ctx.restore();
}

function drawHorizontalMiniArrow(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  direction: "left" | "right",
  color: string,
): void {
  const sign = direction === "right" ? 1 : -1;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.8;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(x - sign * 5, y);
  ctx.lineTo(x + sign * 5, y);
  ctx.moveTo(x + sign * 1.5, y - 3.5);
  ctx.lineTo(x + sign * 5, y);
  ctx.lineTo(x + sign * 1.5, y + 3.5);
  ctx.stroke();
  ctx.restore();
}

function drawVirtualPunchBagFigure(
  ctx: CanvasRenderingContext2D,
  cx: number,
  stageY: number,
  stageW: number,
  stageH: number,
  exercise: ExerciseOverlayContext,
  tone: VisualTone,
  palette: TonePalette,
  pulse: number,
  nowMs: number,
): void {
  const boxerX = cx - stageW * 0.2;
  const bagPivotX = cx + stageW * 0.22;
  const bagPivotY = stageY + stageH * 0.08;
  const headR = Math.min(stageW, stageH) * 0.11;
  const headY = stageY + stageH * 0.28;
  const shoulderY = headY + headR + 6;
  const hipY = stageY + stageH * 0.88;

  const punchFrac =
    exercise.phase === "framing" || exercise.phase === "awaiting-guard"
      ? 0
      : exercise.phase === "retracting"
        ? 0.1
        : Math.max(
            clamp(exercise.metrics.punchProgress ?? exercise.progress, 0, 1),
            0.35 + 0.35 * Math.sin(nowMs / 210),
          );

  const targetLeft = (exercise.metrics.targetHand ?? -1) < 0;
  const bagTilt = punchFrac > 0.72 ? (punchFrac - 0.72) * 0.65 : 0;

  // 1. Mini hanging heavy bag on right side of card.
  ctx.save();
  ctx.translate(bagPivotX, bagPivotY);
  ctx.rotate(bagTilt);
  ctx.strokeStyle = "rgba(148, 163, 184, 0.7)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(0, stageH * 0.14);
  ctx.stroke();

  const miniBagW = stageW * 0.22;
  const miniBagH = stageH * 0.46;
  drawRoundedRectPath(ctx, -miniBagW / 2, stageH * 0.14, miniBagW, miniBagH, 6);
  ctx.fillStyle = "rgba(30, 41, 59, 0.9)";
  ctx.fill();
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = punchFrac > 0.72 ? "#2EE6A6" : "#FF6B4A";
  ctx.stroke();

  // Mini bullseye on bag
  ctx.beginPath();
  ctx.arc(-miniBagW * 0.15, stageH * 0.36, 3.2, 0, Math.PI * 2);
  ctx.fillStyle = punchFrac > 0.72 ? "#2EE6A6" : "#FFB84D";
  ctx.fill();
  ctx.restore();

  // 2. Dashed target straight punch trajectory.
  const bagImpactX = bagPivotX - stageW * 0.11;
  const bagImpactY = bagPivotY + stageH * 0.36;
  ctx.save();
  ctx.setLineDash([3, 3]);
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = targetLeft ? "#FF6B4A" : "#FFB84D";
  ctx.globalAlpha = 0.65 + pulse * 0.25;
  ctx.beginPath();
  ctx.moveTo(boxerX + 6, shoulderY + 2);
  ctx.lineTo(bagImpactX, bagImpactY);
  ctx.stroke();
  ctx.restore();

  // 3. Mini boxer silhouette in guard + active punching glove.
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = palette.stroke;
  ctx.fillStyle = palette.softFill;
  ctx.lineWidth = 2.1;

  ctx.beginPath();
  ctx.arc(boxerX, headY, headR, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(boxerX, headY + headR);
  ctx.lineTo(boxerX - 2, hipY);
  ctx.stroke();

  // Off-hand guard fist tucked by chin.
  const guardX = boxerX + 9;
  const guardY = shoulderY - 2;
  ctx.beginPath();
  ctx.moveTo(boxerX + 3, shoulderY + 3);
  ctx.lineTo(guardX, guardY);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(guardX, guardY, 3, 0, Math.PI * 2);
  ctx.fillStyle = "#38BDF8";
  ctx.fill();

  // Active punching fist reaching toward bag.
  const punchX = boxerX + 10 + (bagImpactX - (boxerX + 10)) * punchFrac;
  const punchY = shoulderY + 4 + (bagImpactY - (shoulderY + 4)) * punchFrac;
  ctx.beginPath();
  ctx.moveTo(boxerX - 3, shoulderY + 3);
  ctx.lineTo(punchX, punchY);
  ctx.lineWidth = 2.6;
  ctx.strokeStyle = "#FF6B4A";
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(punchX, punchY, 4.2, 0, Math.PI * 2);
  ctx.fillStyle = tone === "success" ? "#2EE6A6" : "#FFB84D";
  ctx.fill();
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = "#0D1018";
  ctx.stroke();

  ctx.restore();
}

function drawVirtualSquatFigure(
  ctx: CanvasRenderingContext2D,
  cx: number,
  stageY: number,
  stageW: number,
  stageH: number,
  exercise: ExerciseOverlayContext,
  tone: VisualTone,
  palette: TonePalette,
  pulse: number,
  nowMs: number,
): void {
  const headR = Math.min(stageW, stageH) * 0.11;
  const footY = stageY + stageH * 0.9;
  const footSpread = stageW * 0.16;
  const shoulderHalfW = stageW * 0.18;

  const computeSquatPose = (depthVal: number) => {
    const drop = stageH * 0.22 * depthVal;
    const headY = stageY + stageH * 0.18 + drop;
    const shoulderY = headY + headR + 6;
    const hipY = shoulderY + stageH * 0.22;
    const kneeY = hipY + (footY - hipY) * 0.52;
    const kneeSpread = stageW * (0.13 + 0.11 * depthVal);
    return { headY, shoulderY, hipY, kneeY, kneeSpread };
  };

  const liveDepth =
    exercise.phase === "framing" || exercise.phase === "calibrating"
      ? 0
      : clamp(exercise.metrics.depthRatio ?? exercise.progress, 0, 1.05);
  const livePose = computeSquatPose(liveDepth);

  const wantsUp =
    exercise.phase === "bottom" ||
    (exercise.phase === "ascending" &&
      (exercise.metrics.reachedBottom ?? 0) >= 1);
  const ghostDepth =
    exercise.phase === "calibrating" || exercise.phase === "framing" || wantsUp
      ? 0
      : 1;
  const ghostPose = computeSquatPose(ghostDepth);
  const ghostColor = wantsUp
    ? "#22D3EE"
    : exercise.phase === "calibrating"
      ? "#38BDF8"
      : "#2EE6A6";

  // 1. Dashed target squat/stand silhouette.
  ctx.save();
  ctx.setLineDash([3.5, 3]);
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = ghostColor;
  ctx.globalAlpha = 0.6 + pulse * 0.25;
  ctx.beginPath();
  ctx.arc(cx, ghostPose.headY, headR, 0, Math.PI * 2);
  ctx.moveTo(cx, ghostPose.headY + headR);
  ctx.lineTo(cx, ghostPose.hipY);
  ctx.moveTo(cx - shoulderHalfW, ghostPose.shoulderY);
  ctx.lineTo(cx + shoulderHalfW, ghostPose.shoulderY);
  ctx.moveTo(cx, ghostPose.hipY);
  ctx.lineTo(cx - ghostPose.kneeSpread, ghostPose.kneeY);
  ctx.lineTo(cx - footSpread, footY);
  ctx.moveTo(cx, ghostPose.hipY);
  ctx.lineTo(cx + ghostPose.kneeSpread, ghostPose.kneeY);
  ctx.lineTo(cx + footSpread, footY);
  ctx.stroke();
  ctx.restore();

  // 2. Solid live virtual figure.
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = palette.stroke;
  ctx.fillStyle = palette.softFill;
  ctx.lineWidth = 2.2;

  ctx.beginPath();
  ctx.arc(cx, livePose.headY, headR, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(cx, livePose.headY + headR);
  ctx.lineTo(cx, livePose.hipY);
  ctx.moveTo(cx - shoulderHalfW, livePose.shoulderY);
  ctx.lineTo(cx + shoulderHalfW, livePose.shoulderY);
  ctx.moveTo(cx, livePose.hipY);
  ctx.lineTo(cx - livePose.kneeSpread, livePose.kneeY);
  ctx.lineTo(cx - footSpread, footY);
  ctx.moveTo(cx, livePose.hipY);
  ctx.lineTo(cx + livePose.kneeSpread, livePose.kneeY);
  ctx.lineTo(cx + footSpread, footY);
  ctx.stroke();

  // Highlight hip center dot so user matches live hip target cue.
  ctx.beginPath();
  ctx.arc(cx, livePose.hipY, 3.2, 0, Math.PI * 2);
  ctx.fillStyle = "#F8FAFC";
  ctx.fill();

  const bob = Math.sin(nowMs / 180) * 2.5;
  if (exercise.phase === "standing" || exercise.phase === "descending") {
    drawMiniArrow(
      ctx,
      cx - stageW * 0.26,
      livePose.hipY + bob,
      "down",
      palette.stroke,
    );
    drawMiniArrow(
      ctx,
      cx + stageW * 0.26,
      livePose.hipY + bob,
      "down",
      palette.stroke,
    );
  } else if (wantsUp && tone === "return") {
    drawMiniArrow(ctx, cx - stageW * 0.26, livePose.hipY - bob, "up", "#22D3EE");
    drawMiniArrow(ctx, cx + stageW * 0.26, livePose.hipY - bob, "up", "#22D3EE");
  } else if (tone === "success") {
    ctx.fillStyle = "#2EE6A6";
    ctx.font = "800 13px -apple-system, BlinkMacSystemFont, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("✓", cx, livePose.hipY + (footY - livePose.hipY) * 0.35);
  }

  ctx.restore();
}

function drawMiniArrow(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  direction: "up" | "down",
  color: string,
): void {
  const sign = direction === "up" ? 1 : -1;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.8;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(x, y + sign * 5);
  ctx.lineTo(x, y - sign * 5);
  ctx.moveTo(x - 3.5, y - sign * 1.5);
  ctx.lineTo(x, y - sign * 5);
  ctx.lineTo(x + 3.5, y - sign * 1.5);
  ctx.stroke();
  ctx.restore();
}

function drawCenterFramingGuide(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  exerciseId: ExerciseId,
  color: string,
  nowMs: number,
): void {
  const cx = width * 0.5;
  const cy = height * 0.52;
  const boxW = Math.min(width * 0.44, 240);
  const boxH = Math.min(height * 0.62, 260);
  const pulse = 0.5 + 0.5 * Math.sin(nowMs / 240);

  ctx.save();
  drawRoundedRectPath(ctx, cx - boxW / 2, cy - boxH / 2, boxW, boxH, 18);
  ctx.fillStyle = "rgba(13, 16, 24, 0.25)";
  ctx.fill();
  ctx.setLineDash([7, 6]);
  ctx.lineWidth = 2;
  ctx.strokeStyle = color;
  ctx.globalAlpha = 0.55 + pulse * 0.3;
  ctx.stroke();
  ctx.setLineDash([]);

  // Simple dashed human contour inside guide box
  ctx.beginPath();
  ctx.arc(cx, cy - boxH * 0.24, boxW * 0.14, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy + boxH * 0.16, boxW * 0.34, Math.PI * 1.15, Math.PI * 1.85);
  ctx.stroke();

  ctx.globalAlpha = 0.92;
  ctx.fillStyle = color;
  ctx.font = '700 12px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const ocAlign = getOverlayCopy();
  ctx.fillText(
    exerciseId === "squat" ? ocAlign.alignSquatFrame : ocAlign.alignUpperFrame,
    cx,
    cy + boxH * 0.38,
  );
  ctx.restore();
}
