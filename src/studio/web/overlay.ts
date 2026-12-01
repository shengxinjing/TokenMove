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
  airShotAtMs: number;
  airShotStartX: number;
  airShotStartY: number;
  airShotStreak: number;
  shoulderBumpAtMs: number;
  shoulderBumpDir: -1 | 1;
  shoulderCombo: number;
  blastFiredAtMs: number;
  blastDir: -1 | 1;
  blastOriginX: number;
  blastOriginY: number;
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
    airShotAtMs: 0,
    airShotStartX: 0,
    airShotStartY: 0,
    airShotStreak: 0,
    shoulderBumpAtMs: 0,
    shoulderBumpDir: 1,
    shoulderCombo: 0,
    blastFiredAtMs: 0,
    blastDir: 1,
    blastOriginX: 0,
    blastOriginY: 0,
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
  state.airShotAtMs = 0;
  state.airShotStartX = 0;
  state.airShotStartY = 0;
  state.airShotStreak = 0;
  state.shoulderBumpAtMs = 0;
  state.shoulderBumpDir = 1;
  state.shoulderCombo = 0;
  state.blastFiredAtMs = 0;
  state.blastDir = 1;
  state.blastOriginX = 0;
  state.blastOriginY = 0;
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
    } else if (exercise.exerciseId === "air-shot") {
      const streak = Math.max(
        1,
        Math.round(exercise.metrics.streak ?? exercise.reps),
      );
      state.toastText = oc.airShotSwishToast(exercise.reps, streak);
      state.airShotAtMs = nowMs;
      state.airShotStreak = streak;
    } else if (exercise.exerciseId === "iron-shoulder") {
      const combo = Math.max(
        1,
        Math.round(exercise.metrics.combo ?? exercise.reps),
      );
      state.toastText = oc.ironShoulderToast(exercise.reps, combo);
      state.shoulderBumpAtMs = nowMs;
      state.shoulderBumpDir = 1;
      state.shoulderCombo = combo;
    } else if (exercise.exerciseId === "kamehameha") {
      state.toastText = oc.kamehamehaToast(exercise.reps);
      state.blastFiredAtMs = nowMs;
      state.blastDir = (exercise.metrics.lastBlastDir ?? 1) < 0 ? -1 : 1;
    } else if (exercise.exerciseId === "ultraman-beam") {
      state.toastText = oc.ultramanToast(exercise.reps);
      state.blastFiredAtMs = nowMs;
      state.blastDir = (exercise.metrics.lastVerticalSide ?? 1) < 0 ? -1 : 1;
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

    if (exercise?.repCompleted && exerciseVisual) {
      if (exercise.exerciseId === "air-shot") {
        const wx = exercise.metrics.activeWristX;
        const wy = exercise.metrics.activeWristY;
        if (typeof wx === "number" && typeof wy === "number") {
          const launchPt = projectPoint({ x: wx, y: wy, z: 0, visibility: 1 });
          exerciseVisual.airShotStartX = launchPt.x;
          exerciseVisual.airShotStartY = launchPt.y;
        } else {
          exerciseVisual.airShotStartX = rect.width * 0.56;
          exerciseVisual.airShotStartY = rect.height * 0.42;
        }
      } else if (exercise.exerciseId === "kamehameha") {
        const hx = exercise.metrics.handMidX;
        const hy = exercise.metrics.handMidY;
        if (typeof hx === "number" && typeof hy === "number") {
          const originPt = projectPoint({ x: hx, y: hy, z: 0, visibility: 1 });
          exerciseVisual.blastOriginX = originPt.x;
          exerciseVisual.blastOriginY = originPt.y;
        } else {
          exerciseVisual.blastOriginX = rect.width * 0.5;
          exerciseVisual.blastOriginY = rect.height * 0.52;
        }
        const rawDir: -1 | 1 = (exercise.metrics.lastBlastDir ?? 1) < 0 ? -1 : 1;
        exerciseVisual.blastDir = mirrored ? rawDir : rawDir < 0 ? 1 : -1;
      } else if (exercise.exerciseId === "ultraman-beam") {
        const bx = exercise.metrics.beamOriginX;
        const by = exercise.metrics.beamOriginY;
        if (typeof bx === "number" && typeof by === "number") {
          const originPt = projectPoint({ x: bx, y: by, z: 0, visibility: 1 });
          exerciseVisual.blastOriginX = originPt.x;
          exerciseVisual.blastOriginY = originPt.y;
        } else {
          exerciseVisual.blastOriginX = rect.width * 0.5;
          exerciseVisual.blastOriginY = rect.height * 0.46;
        }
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
          exercise?.exerciseId === "neck-tilt" ||
          exercise?.exerciseId === "iron-shoulder") &&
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
      const isFunForearm =
        (exercise?.exerciseId === "air-shot" ||
          exercise?.exerciseId === "kamehameha" ||
          exercise?.exerciseId === "ultraman-beam") &&
        ((startIdx === POSE_INDEX.LEFT_ELBOW && endIdx === POSE_INDEX.LEFT_WRIST) ||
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
        isFunForearm ||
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
          exercise?.exerciseId === "neck-tilt" ||
          exercise?.exerciseId === "iron-shoulder") &&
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

  if (exercise.exerciseId === "air-shot") {
    const ocShot = getOverlayCopy();
    const isCompact = height < 380 || width < 460;
    const shotElapsed =
      exerciseVisual && exerciseVisual.airShotAtMs > 0
        ? Math.max(0, nowMs - exerciseVisual.airShotAtMs)
        : -1;
    const shotDurationMs = 760;
    const isShotFlying = shotElapsed >= 0 && shotElapsed < shotDurationMs;
    const swishElapsed = shotElapsed - 420;
    const isSwishFlash = swishElapsed >= 0 && swishElapsed < 360;

    // 1. Subtle release height line & chest load pocket guide.
    const releaseLineY = exercise.metrics.releaseLineY;
    if (typeof releaseLineY === "number" && Number.isFinite(releaseLineY)) {
      const ry = clamp(projectY(releaseLineY), 54, height - 110);
      const hotRelease =
        isShotFlying || (exercise.metrics.shotProgress ?? 0) >= 0.85;
      ctx.save();
      ctx.setLineDash([7, 6]);
      ctx.lineWidth = hotRelease ? 2.2 : 1.4;
      ctx.strokeStyle = hotRelease
        ? "rgba(46, 230, 166, 0.85)"
        : "rgba(255, 184, 77, 0.52)";
      ctx.beginPath();
      ctx.moveTo(clamp(width * 0.28, 120, width - 160), ry);
      ctx.lineTo(clamp(width * 0.78, 180, width - 135), ry);
      ctx.stroke();
      ctx.restore();
      drawGuideLineTag(
        ctx,
        clamp(width * 0.28, 120, width - 160),
        ry - 12,
        ocShot.airShotReleaseLine,
        hotRelease ? "#2EE6A6" : "#FFB84D",
        width,
        "left",
      );
    }

    const loadLineY = exercise.metrics.loadLineY;
    if (
      (exercise.phase === "awaiting-load" || exercise.phase === "reloading") &&
      typeof loadLineY === "number" &&
      Number.isFinite(loadLineY)
    ) {
      const ly = clamp(projectY(loadLineY), 100, height - 46);
      ctx.save();
      ctx.setLineDash([5, 5]);
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = "rgba(56, 189, 248, 0.65)";
      ctx.beginPath();
      ctx.moveTo(width * 0.34, ly);
      ctx.lineTo(width * 0.66, ly);
      ctx.stroke();
      ctx.restore();
      drawGuideLineTag(
        ctx,
        width * 0.34,
        ly + 13,
        ocShot.airShotPocketLine,
        "#38BDF8",
        width,
        "left",
      );
    }

    // 2. Cartoon basketball backboard, rim, and animated swishing net in upper-left.
    const hoopX = clamp(width * 0.17, isCompact ? 56 : 74, isCompact ? 115 : 155);
    const hoopY = clamp(height * 0.28, isCompact ? 76 : 94, isCompact ? 124 : 150);
    const boardW = isCompact ? 62 : 78;
    const boardH = isCompact ? 42 : 52;
    const rimW = isCompact ? 38 : 48;
    const netH = isCompact ? 24 : 30;
    const netRipple = isSwishFlash
      ? Math.sin((swishElapsed / 360) * Math.PI * 2.5) *
        (1 - swishElapsed / 360) *
        7
      : 0;

    ctx.save();
    ctx.translate(hoopX, hoopY);

    // Backboard with cartoon bold outline and inner target box.
    drawRoundedRectPath(ctx, -boardW / 2, -boardH + 6, boardW, boardH, 9);
    ctx.fillStyle = isSwishFlash
      ? "rgba(236, 253, 245, 0.94)"
      : "rgba(255, 255, 255, 0.88)";
    ctx.fill();
    ctx.lineWidth = 2.6;
    ctx.strokeStyle = "#1A1D2E";
    ctx.stroke();

    // Inner shooter's square
    const sqW = boardW * 0.44;
    const sqH = boardH * 0.42;
    ctx.strokeStyle = isSwishFlash ? "#2EE6A6" : "#FF6B4A";
    ctx.lineWidth = 2.2;
    ctx.strokeRect(-sqW / 2, -sqH - 2, sqW, sqH);

    // Cross-hatched nylon net below rim
    const topHalf = rimW / 2;
    const botHalf = topHalf * 0.62;
    ctx.strokeStyle = isSwishFlash
      ? "rgba(46, 230, 166, 0.95)"
      : "rgba(248, 250, 252, 0.9)";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(-topHalf + 2, 2);
    ctx.quadraticCurveTo(-botHalf - netRipple, netH * 0.55, -botHalf + netRipple * 0.5, netH);
    ctx.moveTo(topHalf - 2, 2);
    ctx.quadraticCurveTo(botHalf + netRipple, netH * 0.55, botHalf + netRipple * 0.5, netH);
    const strands = 4;
    for (let i = 1; i < strands; i += 1) {
      const f = i / strands;
      const xTop = -topHalf + rimW * f;
      const xBot = -botHalf + botHalf * 2 * f + netRipple * 0.45;
      ctx.moveTo(xTop, 2);
      ctx.lineTo(xBot, netH);
    }
    ctx.moveTo(-topHalf * 0.84, netH * 0.45);
    ctx.lineTo(topHalf * 0.84 + netRipple * 0.35, netH * 0.45);
    ctx.moveTo(-botHalf * 1.06, netH * 0.82);
    ctx.lineTo(botHalf * 1.06 + netRipple * 0.45, netH * 0.82);
    ctx.stroke();

    // Orange rim ring
    ctx.beginPath();
    ctx.ellipse(0, 2, topHalf, 4.5, 0, 0, Math.PI * 2);
    ctx.strokeStyle = "#1A1D2E";
    ctx.lineWidth = 5;
    ctx.stroke();
    ctx.strokeStyle = "#FF5A36";
    ctx.lineWidth = 3;
    ctx.stroke();

    // Swish burst sparkles + floating label
    if (isSwishFlash) {
      const k = swishElapsed / 360;
      const alpha = Math.max(0, 1 - k);
      ctx.save();
      ctx.globalAlpha = alpha;
      for (let i = 0; i < 8; i += 1) {
        const ang = (i / 8) * Math.PI * 2 + k * 0.6;
        const r1 = 16 + k * 14;
        const r2 = 24 + k * 34;
        ctx.beginPath();
        ctx.moveTo(Math.cos(ang) * r1, Math.sin(ang) * r1 + 4);
        ctx.lineTo(Math.cos(ang) * r2, Math.sin(ang) * r2 + 4);
        ctx.strokeStyle = i % 2 === 0 ? "#2EE6A6" : "#FFB84D";
        ctx.lineWidth = 2.6 * (1 - k * 0.5);
        ctx.stroke();
      }
      ctx.font = `800 ${isCompact ? 11 : 12}px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif`;
      ctx.fillStyle = "#2EE6A6";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(ocShot.airShotHoopLabel, 0, -boardH - 8 - k * 12);
      ctx.restore();
    }
    ctx.restore();

    // 3. Flying basketball parabola OR held basketball at active shooting wrist.
    const ballR = isCompact ? 13 : 16;
    if (isShotFlying && exerciseVisual) {
      const u = shotElapsed / shotDurationMs;
      const startX =
        exerciseVisual.airShotStartX > 0
          ? exerciseVisual.airShotStartX
          : width * 0.56;
      const startY =
        exerciseVisual.airShotStartY > 0
          ? exerciseVisual.airShotStartY
          : height * 0.42;
      const rimX = hoopX;
      const rimY = hoopY + 2;

      if (u <= 0.62) {
        const tArc = u / 0.62;
        const ctrlX = (startX + rimX) * 0.5;
        const ctrlY = Math.min(startY, rimY) - Math.max(68, height * 0.22);
        const inv = 1 - tArc;
        const bx = inv * inv * startX + 2 * inv * tArc * ctrlX + tArc * tArc * rimX;
        const by = inv * inv * startY + 2 * inv * tArc * ctrlY + tArc * tArc * rimY;

        // Dotted arc preview trail
        ctx.save();
        ctx.setLineDash([4, 6]);
        ctx.strokeStyle = "rgba(255, 184, 77, 0.55)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(startX, startY);
        ctx.quadraticCurveTo(ctrlX, ctrlY, rimX, rimY);
        ctx.stroke();
        ctx.restore();

        drawCartoonBasketball(ctx, bx, by, ballR * (1 - tArc * 0.14), u * Math.PI * 5);
      } else {
        // Drop cleanly through the net and fade out
        const tDrop = (u - 0.62) / 0.38;
        ctx.save();
        ctx.globalAlpha = Math.max(0, 1 - tDrop);
        drawCartoonBasketball(
          ctx,
          rimX + Math.sin(tDrop * Math.PI) * 3,
          rimY + tDrop * (netH + 26),
          ballR * 0.84,
          u * Math.PI * 5,
        );
        ctx.restore();
      }
    } else if (
      exercise.gateOk &&
      exercise.phase !== "reloading" &&
      typeof exercise.metrics.activeWristX === "number" &&
      typeof exercise.metrics.activeWristY === "number"
    ) {
      const handPt = projectPoint({
        x: exercise.metrics.activeWristX,
        y: exercise.metrics.activeWristY,
        z: 0,
        visibility: 1,
      });
      const heldY = handPt.y - ballR * 0.65;
      const shotProg = clamp(exercise.metrics.shotProgress ?? 0, 0, 1);
      ctx.save();
      ctx.beginPath();
      ctx.arc(handPt.x, heldY, ballR + 5 + pulse * 4, 0, Math.PI * 2);
      ctx.fillStyle =
        shotProg >= 0.7
          ? "rgba(46, 230, 166, 0.22)"
          : "rgba(255, 184, 77, 0.2)";
      ctx.fill();
      ctx.restore();
      drawCartoonBasketball(ctx, handPt.x, heldY, ballR, nowMs / 520);
    }

    return;
  }

  if (exercise.exerciseId === "iron-shoulder") {
    const leftShoulder = landmarks[POSE_INDEX.LEFT_SHOULDER];
    const rightShoulder = landmarks[POSE_INDEX.RIGHT_SHOULDER];
    if (!leftShoulder || !rightShoulder) {
      return;
    }
    const ocIron = getOverlayCopy();
    const isCompact = height < 380 || width < 460;
    const shoulderMid = midpoint(leftShoulder, rightShoulder);
    const scale = Math.max(
      0.12,
      exercise.metrics.effectiveScale ??
        exercise.metrics.shoulderScale ??
        aspectDistance(leftShoulder, rightShoulder, aspectRatio),
    );

    const p0x = projectPoint({ x: 0, y: 0, z: 0, visibility: 1 }).x;
    const p1x = projectPoint({ x: 1, y: 0, z: 0, visibility: 1 }).x;
    const frameLeftX = Math.min(p0x, p1x);
    const frameSpanW = Math.max(1, Math.abs(p1x - p0x));
    const projectScreenX = (screenNormX: number): number =>
      frameLeftX + screenNormX * frameSpanW;

    const lsPt = projectPoint(leftShoulder);
    const rsPt = projectPoint(rightShoulder);
    const screenLeftPt = lsPt.x <= rsPt.x ? lsPt : rsPt;
    const screenRightPt = lsPt.x <= rsPt.x ? rsPt : lsPt;
    const liveMidX = (lsPt.x + rsPt.x) * 0.5;
    const shoulderPxW = Math.max(64, Math.abs(lsPt.x - rsPt.x));

    const baselineMidY = exercise.metrics.baselineMidY ?? shoulderMid.y;
    const upTargetNormY =
      exercise.metrics.upTargetY ?? baselineMidY - 0.085 * scale;
    const baseY = clamp(projectY(baselineMidY), 76, height - 76);
    const rawUpY = projectY(upTargetNormY);
    const minUpGap = isCompact ? 14 : 18;
    const upY = clamp(Math.min(rawUpY, baseY - minUpGap), 52, height - 108);

    const baseMidX =
      typeof exercise.metrics.baselineMidScreenNormX === "number"
        ? projectScreenX(exercise.metrics.baselineMidScreenNormX)
        : liveMidX;
    const baseRightEdgeX =
      typeof exercise.metrics.baselineRightEdgeNormX === "number"
        ? projectScreenX(exercise.metrics.baselineRightEdgeNormX)
        : screenRightPt.x;
    const rawRightTargetX =
      typeof exercise.metrics.rightTargetScreenNormX === "number"
        ? projectScreenX(exercise.metrics.rightTargetScreenNormX)
        : baseRightEdgeX + Math.max(22, shoulderPxW * 0.24);

    const barW = clamp(shoulderPxW * 1.25, 106, Math.min(width * 0.52, 240));
    const barCenterX = clamp(
      baseMidX,
      barW / 2 + 16,
      Math.max(barW / 2 + 16, width - barW / 2 - 64),
    );
    const barLeft = barCenterX - barW / 2;
    const barH = isCompact ? 10 : 12;

    const padW = isCompact ? 12 : 14;
    const padH = clamp(shoulderPxW * 0.62, isCompact ? 58 : 70, 118);
    const minRightOffset = isCompact ? 14 : 18;
    const padX = clamp(
      Math.max(rawRightTargetX, baseRightEdgeX + minRightOffset),
      Math.min(width - 42, barCenterX + shoulderPxW * 0.45),
      width - 26,
    );
    const padCenterY = clamp(baseY + padH * 0.12, 76 + padH * 0.5, height - 52 - padH * 0.5);
    const padTop = padCenterY - padH / 2;

    const bumpElapsed =
      exerciseVisual && exerciseVisual.shoulderBumpAtMs > 0
        ? Math.max(0, nowMs - exerciseVisual.shoulderBumpAtMs)
        : -1;
    const isBumpFlash = bumpElapsed >= 0 && bumpElapsed < 440;
    const hitK = isBumpFlash ? bumpElapsed / 440 : 0;
    const isCalibrating = exercise.phase === "calibrating";
    const wantsRight = exercise.phase === "strike-right";
    const isWrongLeft =
      exercise.guidance === "iron-shoulder-wrong-side" ||
      (exercise.metrics.wrongSide ?? 0) >= 1;

    // 1. Calibrated shoulder baseline crosshair (horizontal height + subtle center anchor).
    ctx.save();
    ctx.setLineDash([5, 5]);
    ctx.lineWidth = isCalibrating ? 2.2 : 1.3;
    ctx.strokeStyle = isCalibrating
      ? "rgba(56, 189, 248, 0.9)"
      : "rgba(226, 232, 240, 0.32)";
    ctx.beginPath();
    ctx.moveTo(barLeft - 6, baseY);
    ctx.lineTo(Math.min(padX - 8, barLeft + barW + 8), baseY);
    ctx.moveTo(barCenterX, upY + barH * 0.5 + 4);
    ctx.lineTo(barCenterX, Math.min(height - 46, baseY + padH * 0.45));
    ctx.stroke();
    ctx.restore();

    // 2. Upper target bar ("↑ 往上顶"): active amber in Stage 1, mint check once popped up.
    const upActive = !isCalibrating && !wantsRight;
    const upReached = !isCalibrating && wantsRight;
    ctx.save();
    const upStroke = upReached
      ? "#2EE6A6"
      : upActive
        ? "#FFB84D"
        : "rgba(148, 163, 184, 0.45)";
    if (upActive) {
      ctx.shadowColor = "rgba(255, 184, 77, 0.72)";
      ctx.shadowBlur = 10 + pulse * 6;
    }
    drawRoundedRectPath(ctx, barLeft, upY - barH / 2, barW, barH, 999);
    ctx.fillStyle = upReached
      ? "rgba(46, 230, 166, 0.34)"
      : upActive
        ? "rgba(255, 184, 77, 0.28)"
        : "rgba(15, 23, 42, 0.52)";
    ctx.fill();
    ctx.lineWidth = upActive || upReached ? 2.2 : 1.5;
    ctx.strokeStyle = upStroke;
    ctx.stroke();
    ctx.restore();

    if (!isCalibrating) {
      drawGuideLineTag(
        ctx,
        barLeft,
        upY - barH / 2 - 12,
        ocIron.ironShoulderPadUp,
        upReached ? "#2EE6A6" : "#FFB84D",
        width,
        "left",
      );
    }

    // 3. Right-side Iron Shoulder impact pad ("→ 往右顶"): standby in Stage 1, glowing target in Stage 2 + rightward recoil on hit!
    const rightRecoil = isBumpFlash ? Math.sin(hitK * Math.PI) * 12 : 0;
    const drawPadX = Math.min(width - padW - 6, padX + rightRecoil);
    const padCenterX = drawPadX + padW * 0.5;
    const rightActive = !isCalibrating && wantsRight;
    ctx.save();
    const padStroke = isBumpFlash
      ? "#2EE6A6"
      : rightActive
        ? "#38BDF8"
        : "rgba(148, 163, 184, 0.42)";
    if (rightActive || isWrongLeft) {
      ctx.shadowColor = isWrongLeft
        ? "rgba(255, 107, 74, 0.8)"
        : "rgba(56, 189, 248, 0.82)";
      ctx.shadowBlur = 12 + pulse * 7;
    }
    drawRoundedRectPath(ctx, drawPadX, padTop, padW, padH, 999);
    ctx.fillStyle = isBumpFlash
      ? "rgba(46, 230, 166, 0.46)"
      : rightActive
        ? "rgba(56, 189, 248, 0.3)"
        : "rgba(15, 23, 42, 0.52)";
    ctx.fill();
    ctx.lineWidth = isBumpFlash ? 3 : rightActive ? 2.4 : 1.5;
    ctx.strokeStyle = padStroke;
    ctx.stroke();

    // Rightward impact shockwave + sparks + launching basketball on hit!
    if (isBumpFlash) {
      const alpha = Math.max(0, 1 - hitK);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      ctx.arc(padCenterX, padCenterY, 16 + hitK * 48, 0, Math.PI * 2);
      ctx.lineWidth = 3.5 * (1 - hitK * 0.6);
      ctx.strokeStyle = "#FFB84D";
      ctx.stroke();

      for (let i = 0; i < 8; i += 1) {
        const ang = -Math.PI * 0.65 + (i / 7) * Math.PI * 1.3;
        const r1 = 12 + hitK * 14;
        const r2 = 24 + hitK * 42;
        ctx.beginPath();
        ctx.moveTo(
          padCenterX + Math.cos(ang) * r1,
          padCenterY + Math.sin(ang) * r1,
        );
        ctx.lineTo(
          padCenterX + Math.cos(ang) * r2,
          padCenterY + Math.sin(ang) * r2,
        );
        ctx.strokeStyle = i % 2 === 0 ? "#2EE6A6" : "#FF6B4A";
        ctx.lineWidth = 2.4;
        ctx.stroke();
      }

      drawCartoonBasketball(
        ctx,
        Math.min(width - 14, padCenterX + 12 + hitK * 28),
        padCenterY - 18 - Math.sin(hitK * Math.PI) * 30,
        10,
        hitK * Math.PI * 4,
      );
      ctx.restore();
    }
    ctx.restore();

    if (!isCalibrating) {
      drawGuideLineTag(
        ctx,
        drawPadX + padW,
        padTop - 12,
        ocIron.ironShoulderPadRight,
        isBumpFlash
          ? "#2EE6A6"
          : rightActive
            ? "#38BDF8"
            : "rgba(226, 232, 240, 0.72)",
        width,
        "right",
      );

      if (wantsRight) {
        // Right-down arrow guiding the user's right shoulder straight into the right impact pad.
        const arrowStartX = clamp(
          (screenRightPt.x + drawPadX) * 0.5 + pulse * 4,
          barCenterX + 18,
          drawPadX - 10,
        );
        const arrowStartY = clamp(
          (screenRightPt.y + padCenterY) * 0.5 + pulse * 2,
          upY + 18,
          padTop + padH - 12,
        );
        drawMiniArrow(
          ctx,
          arrowStartX,
          arrowStartY,
          "down-right",
          isWrongLeft ? "#FF6B4A" : "#38BDF8",
        );
      } else {
        // Upward cue arrow beside the top bar during Stage 1.
        const arrowX = clamp(barLeft + barW + 16, 22, drawPadX - 12);
        const arrowY = (baseY + upY) * 0.5 - pulse * 4;
        drawMiniArrow(ctx, arrowX, arrowY, "up", "#FFB84D");
      }

      // Highlight wrong-way leftward shift with a clear right-pointing cue.
      if (isWrongLeft) {
        drawGuideLineTag(
          ctx,
          clamp(screenLeftPt.x - 10, 14, width * 0.52),
          clamp(screenLeftPt.y - 24, 58, height - 60),
          ocIron.ironShoulderWrongLeft,
          "#FF6B4A",
          width,
          "left",
        );
      }
    }

    return;
  }

  if (exercise.exerciseId === "kamehameha") {
    const ocKame = getOverlayCopy();
    const isCompact = height < 380 || width < 460;
    const blastElapsed =
      exerciseVisual && exerciseVisual.blastFiredAtMs > 0
        ? Math.max(0, nowMs - exerciseVisual.blastFiredAtMs)
        : -1;
    const isBlasting = blastElapsed >= 0 && blastElapsed < 720;

    // 1. Glowing plasma orb cupped between both hands during charging / charged.
    if (
      (exercise.phase === "charging" || exercise.phase === "charged") &&
      typeof exercise.metrics.handMidX === "number" &&
      typeof exercise.metrics.handMidY === "number"
    ) {
      const orbPt = projectPoint({
        x: exercise.metrics.handMidX,
        y: exercise.metrics.handMidY,
        z: 0,
        visibility: 1,
      });
      const chargeProg = clamp(exercise.metrics.chargeProgress ?? 0.3, 0, 1);
      const isFull = exercise.phase === "charged";
      const orbR = (isCompact ? 14 : 18) + chargeProg * (isCompact ? 16 : 22) + (isFull ? pulse * 6 : 0);

      ctx.save();
      const aura = ctx.createRadialGradient(
        orbPt.x,
        orbPt.y,
        orbR * 0.12,
        orbPt.x,
        orbPt.y,
        orbR * 1.9,
      );
      aura.addColorStop(0, "rgba(255, 255, 255, 0.98)");
      aura.addColorStop(0.35, "rgba(125, 211, 252, 0.92)");
      aura.addColorStop(0.68, "rgba(14, 165, 233, 0.52)");
      aura.addColorStop(1, "rgba(14, 165, 233, 0)");
      ctx.fillStyle = aura;
      ctx.beginPath();
      ctx.arc(orbPt.x, orbPt.y, orbR * 1.9, 0, Math.PI * 2);
      ctx.fill();

      // Crackling electric lightning arcs around energy sphere
      const boltCount = isFull ? 6 : 4;
      ctx.strokeStyle = isFull ? "#E0F2FE" : "#7DD3FC";
      ctx.lineWidth = isFull ? 2.2 : 1.6;
      for (let i = 0; i < boltCount; i += 1) {
        const baseAng = (i / boltCount) * Math.PI * 2 + nowMs / 180;
        const rInner = orbR * 0.72;
        const rMid = orbR * 1.18;
        const rOut = orbR * 1.55;
        ctx.beginPath();
        ctx.moveTo(
          orbPt.x + Math.cos(baseAng) * rInner,
          orbPt.y + Math.sin(baseAng) * rInner,
        );
        ctx.lineTo(
          orbPt.x + Math.cos(baseAng + 0.16) * rMid,
          orbPt.y + Math.sin(baseAng + 0.16) * rMid,
        );
        ctx.lineTo(
          orbPt.x + Math.cos(baseAng - 0.08) * rOut,
          orbPt.y + Math.sin(baseAng - 0.08) * rOut,
        );
        ctx.stroke();
      }
      ctx.restore();

      drawGuideLineTag(
        ctx,
        orbPt.x,
        clamp(orbPt.y - orbR - 18, 56, height - 80),
        isFull ? ocKame.kamehamehaBlastNow : ocKame.kamehamehaChargeOrb,
        isFull ? "#2EE6A6" : "#38BDF8",
        width,
        orbPt.x > width * 0.55 ? "right" : "left",
      );
    }

    // 2. Massive anime Kamehameha energy beam across the screen on blast!
    if (isBlasting && exerciseVisual) {
      const k = blastElapsed / 720;
      const env = k < 0.18 ? k / 0.18 : Math.max(0, 1 - (k - 0.18) / 0.82);
      const originX =
        exerciseVisual.blastOriginX > 0
          ? exerciseVisual.blastOriginX
          : width * 0.5;
      const originY =
        exerciseVisual.blastOriginY > 0
          ? exerciseVisual.blastOriginY
          : height * 0.52;
      const dir = exerciseVisual.blastDir;
      const endX = dir > 0 ? width + 40 : -40;
      const reachX = originX + (endX - originX) * clamp(k * 4.5, 0.2, 1);
      const beamHalfH = (isCompact ? 26 : 36) * (0.55 + env * 0.65);

      ctx.save();
      ctx.globalAlpha = clamp(env * 1.25, 0, 1);

      // Outer sky aura beam
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(originX, originY);
      ctx.lineTo(reachX, originY);
      ctx.strokeStyle = "rgba(14, 165, 233, 0.55)";
      ctx.lineWidth = beamHalfH * 2.5;
      ctx.stroke();

      // Electric cyan mid core
      ctx.strokeStyle = "rgba(125, 211, 252, 0.9)";
      ctx.lineWidth = beamHalfH * 1.45;
      ctx.stroke();

      // Blinding white inner beam
      ctx.strokeStyle = "#FFFFFF";
      ctx.lineWidth = beamHalfH * 0.68;
      ctx.stroke();

      // Muzzle flare sphere at hands
      const flareR = beamHalfH * 1.45;
      const flareGrad = ctx.createRadialGradient(
        originX,
        originY,
        4,
        originX,
        originY,
        flareR,
      );
      flareGrad.addColorStop(0, "#FFFFFF");
      flareGrad.addColorStop(0.5, "rgba(125, 211, 252, 0.9)");
      flareGrad.addColorStop(1, "rgba(14, 165, 233, 0)");
      ctx.fillStyle = flareGrad;
      ctx.beginPath();
      ctx.arc(originX, originY, flareR, 0, Math.PI * 2);
      ctx.fill();

      // Expanding energy shock rings along beam
      for (let i = 0; i < 3; i += 1) {
        const ringT = ((k * 2.4 + i * 0.33) % 1);
        const rx = originX + (reachX - originX) * ringT;
        ctx.beginPath();
        ctx.ellipse(rx, originY, 8, beamHalfH * (1.1 + ringT * 0.5), 0, 0, Math.PI * 2);
        ctx.strokeStyle = "rgba(224, 242, 254, 0.85)";
        ctx.lineWidth = 2.4;
        ctx.stroke();
      }
      ctx.restore();
    }

    return;
  }

  if (exercise.exerciseId === "ultraman-beam") {
    const ocUltra = getOverlayCopy();
    const isCompact = height < 380 || width < 460;
    const leftShoulder = landmarks[POSE_INDEX.LEFT_SHOULDER];
    const rightShoulder = landmarks[POSE_INDEX.RIGHT_SHOULDER];
    const blastElapsed =
      exerciseVisual && exerciseVisual.blastFiredAtMs > 0
        ? Math.max(0, nowMs - exerciseVisual.blastFiredAtMs)
        : -1;
    const isBlasting = blastElapsed >= 0 && blastElapsed < 720;

    // 1. Chest Color Timer jewel + spread / cross guidance reticle.
    if (leftShoulder && rightShoulder) {
      const shoulderMid = midpoint(leftShoulder, rightShoulder);
      const scale = Math.max(
        0.05,
        exercise.metrics.shoulderScale ??
          aspectDistance(leftShoulder, rightShoulder, aspectRatio),
      );
      const chestPt = projectPoint({
        x: shoulderMid.x,
        y: shoulderMid.y + scale * 0.42,
        z: 0,
        visibility: 1,
      });

      const isCharged =
        exercise.phase === "charged" ||
        exercise.phase === "crossing" ||
        exercise.phase === "firing" ||
        isBlasting;
      const isCharging = exercise.phase === "charging";
      const timerR = isCompact ? 11 : 14;
      const timerColor = isCharged
        ? "#38BDF8"
        : isCharging
          ? "#2EE6A6"
          : "#FF5A36";

      ctx.save();
      // Metallic silver housing ring
      ctx.beginPath();
      ctx.arc(chestPt.x, chestPt.y, timerR + 3.5, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(15, 23, 42, 0.86)";
      ctx.fill();
      ctx.lineWidth = 2.4;
      ctx.strokeStyle = "#E2E8F0";
      ctx.stroke();

      // Glowing Color Timer core
      ctx.shadowColor = timerColor;
      ctx.shadowBlur = isCharged ? 16 : 8 + pulse * 8;
      ctx.beginPath();
      ctx.arc(chestPt.x, chestPt.y, timerR * 0.78, 0, Math.PI * 2);
      ctx.fillStyle = timerColor;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(chestPt.x - timerR * 0.22, chestPt.y - timerR * 0.22, timerR * 0.26, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(255, 255, 255, 0.85)";
      ctx.fill();
      ctx.restore();

      // Phase cues: spread arms wide OR form "+" cross in front of chest.
      if (exercise.phase === "ready" || exercise.phase === "charging") {
        const offset = (isCompact ? 42 : 56) + pulse * 10;
        drawHorizontalMiniArrow(ctx, chestPt.x - offset, chestPt.y, "left", "#FFB84D");
        drawHorizontalMiniArrow(ctx, chestPt.x + offset, chestPt.y, "right", "#FFB84D");
        drawGuideLineTag(
          ctx,
          chestPt.x - 48,
          clamp(chestPt.y - timerR - 22, 56, height - 72),
          ocUltra.ultramanSpreadCue,
          isCharging ? "#2EE6A6" : "#FFB84D",
          width,
          "left",
        );
      } else if (exercise.phase === "charged" || exercise.phase === "crossing") {
        const crossPt =
          typeof exercise.metrics.beamOriginX === "number" &&
          typeof exercise.metrics.beamOriginY === "number" &&
          exercise.phase === "crossing"
            ? projectPoint({
                x: exercise.metrics.beamOriginX,
                y: exercise.metrics.beamOriginY,
                z: 0,
                visibility: 1,
              })
            : chestPt;
        const armLen = isCompact ? 26 : 34;
        const holdP = clamp(exercise.metrics.holdProgress ?? 0, 0, 1);
        const crossColor = exercise.phase === "crossing" ? "#2EE6A6" : "#38BDF8";

        ctx.save();
        ctx.strokeStyle = crossColor;
        ctx.lineWidth = exercise.phase === "crossing" ? 4.5 : 3;
        ctx.lineCap = "round";
        ctx.setLineDash(exercise.phase === "crossing" ? [] : [5, 5]);
        if (exercise.phase === "crossing") {
          ctx.shadowColor = "rgba(56, 189, 248, 0.9)";
          ctx.shadowBlur = 14 + holdP * 10;
        }
        ctx.beginPath();
        ctx.moveTo(crossPt.x, crossPt.y - armLen);
        ctx.lineTo(crossPt.x, crossPt.y + armLen * 0.55);
        ctx.moveTo(crossPt.x - armLen * 0.9, crossPt.y);
        ctx.lineTo(crossPt.x + armLen * 0.45, crossPt.y);
        ctx.stroke();
        ctx.restore();

        drawGuideLineTag(
          ctx,
          crossPt.x - 46,
          clamp(crossPt.y - armLen - 16, 56, height - 72),
          ocUltra.ultramanCrossCue,
          crossColor,
          width,
          "left",
        );
      }
    }

    // 2. Dazzling Spacium Beam burst from crossed wrists!
    if (isBlasting && exerciseVisual) {
      const k = blastElapsed / 720;
      const env = k < 0.16 ? k / 0.16 : Math.max(0, 1 - (k - 0.16) / 0.84);
      const originX =
        exerciseVisual.blastOriginX > 0
          ? exerciseVisual.blastOriginX
          : width * 0.5;
      const originY =
        exerciseVisual.blastOriginY > 0
          ? exerciseVisual.blastOriginY
          : height * 0.46;
      const dir = exerciseVisual.blastDir;
      const endX = dir > 0 ? width + 40 : -40;
      const reachX = originX + (endX - originX) * clamp(k * 5, 0.25, 1);
      const beamH = (isCompact ? 22 : 30) * (0.55 + env * 0.65);

      ctx.save();
      ctx.globalAlpha = clamp(env * 1.25, 0, 1);
      ctx.lineCap = "round";

      // Electric cyan-violet outer aura
      ctx.beginPath();
      ctx.moveTo(originX, originY);
      ctx.lineTo(reachX, originY);
      ctx.strokeStyle = "rgba(56, 189, 248, 0.62)";
      ctx.lineWidth = beamH * 2.4;
      ctx.stroke();

      // Golden-white shimmer stripes
      ctx.strokeStyle = "rgba(254, 240, 138, 0.85)";
      ctx.lineWidth = beamH * 1.25;
      ctx.stroke();

      // Brilliant pure-white core
      ctx.strokeStyle = "#FFFFFF";
      ctx.lineWidth = beamH * 0.6;
      ctx.stroke();

      // Iconic "+" cross star-flare at the wrists
      const starR = beamH * 1.65;
      ctx.strokeStyle = "#FFFFFF";
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(originX, originY - starR);
      ctx.lineTo(originX, originY + starR);
      ctx.moveTo(originX - starR, originY);
      ctx.lineTo(originX + starR, originY);
      ctx.stroke();

      // Sparkle diamonds traveling down the beam
      for (let i = 0; i < 6; i += 1) {
        const sT = ((k * 3 + i * 0.17) % 1);
        const sx = originX + (reachX - originX) * sT;
        const sy = originY + Math.sin(i * 2.7 + k * 14) * beamH * 0.9;
        ctx.fillStyle = i % 2 === 0 ? "#FFFFFF" : "#FDE047";
        ctx.beginPath();
        ctx.arc(sx, sy, 3.2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    return;
  }
}

function drawCartoonBasketball(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  rotRad: number,
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rotRad);

  const grad = ctx.createRadialGradient(-r * 0.3, -r * 0.35, r * 0.15, 0, 0, r);
  grad.addColorStop(0, "#FDBA74");
  grad.addColorStop(0.55, "#F97316");
  grad.addColorStop(1, "#C2410C");

  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.lineWidth = Math.max(1.5, r * 0.14);
  ctx.strokeStyle = "#1A1D2E";
  ctx.stroke();

  // Clip basketball seam ribs inside circle
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, r - 0.5, 0, Math.PI * 2);
  ctx.clip();
  ctx.strokeStyle = "#1A1D2E";
  ctx.lineWidth = Math.max(1, r * 0.09);
  ctx.beginPath();
  ctx.moveTo(-r, 0);
  ctx.lineTo(r, 0);
  ctx.moveTo(0, -r);
  ctx.lineTo(0, r);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(-r * 0.85, 0, r * 0.85, -Math.PI * 0.45, Math.PI * 0.45);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(r * 0.85, 0, r * 0.85, Math.PI * 0.55, Math.PI * 1.45);
  ctx.stroke();
  ctx.restore();

  // Cartoon specular dot
  ctx.beginPath();
  ctx.arc(-r * 0.34, -r * 0.36, Math.max(1.8, r * 0.18), 0, Math.PI * 2);
  ctx.fillStyle = "rgba(255, 255, 255, 0.55)";
  ctx.fill();

  ctx.restore();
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

  if (exercise.exerciseId === "air-shot") {
    const labels = oc.stepLabels.airShot;
    if (exercise.phase === "framing") {
      return { labels, activeIndex: -1, badgeText: b.adjustFrame };
    }
    if (exercise.phase === "awaiting-load") {
      return { labels, activeIndex: 0, badgeText: b.airShotLoad };
    }
    if (exercise.phase === "reloading") {
      return { labels, activeIndex: 2, badgeText: b.airShotReload };
    }
    if (
      exercise.phase === "shooting" &&
      (exercise.metrics.shotProgress ?? 0) >= 0.85
    ) {
      return { labels, activeIndex: 1, badgeText: b.airShotFollow };
    }
    return { labels, activeIndex: 1, badgeText: b.airShotShoot };
  }

  if (exercise.exerciseId === "iron-shoulder") {
    const labels = oc.stepLabels.ironShoulder;
    if (exercise.phase === "framing") {
      return { labels, activeIndex: -1, badgeText: b.adjustFrame };
    }
    if (exercise.phase === "calibrating") {
      return { labels, activeIndex: 0, badgeText: b.sitCalibrate };
    }
    if (
      exercise.guidance === "iron-shoulder-wrong-side" ||
      (exercise.metrics.wrongSide ?? 0) >= 1
    ) {
      return {
        labels,
        activeIndex: exercise.phase === "strike-right" ? 2 : 1,
        badgeText: b.ironShoulderWrongSide,
      };
    }
    if (exercise.phase === "strike-right") {
      return { labels, activeIndex: 2, badgeText: b.ironShoulderRight };
    }
    return {
      labels,
      activeIndex: 1,
      badgeText: b.ironShoulderUp,
    };
  }

  if (exercise.exerciseId === "kamehameha") {
    const labels = oc.stepLabels.kamehameha;
    if (exercise.phase === "framing") {
      return { labels, activeIndex: -1, badgeText: b.adjustFrame };
    }
    if (exercise.phase === "charging") {
      return { labels, activeIndex: 1, badgeText: b.kamehamehaCharging };
    }
    if (exercise.phase === "charged") {
      return { labels, activeIndex: 2, badgeText: b.kamehamehaBlast };
    }
    if (exercise.phase === "firing" || exercise.phase === "cooldown") {
      return { labels, activeIndex: 2, badgeText: b.kamehamehaFired };
    }
    return { labels, activeIndex: 0, badgeText: b.kamehamehaCharge };
  }

  if (exercise.exerciseId === "ultraman-beam") {
    const labels = oc.stepLabels.ultraman;
    if (exercise.phase === "framing") {
      return { labels, activeIndex: -1, badgeText: b.adjustFrame };
    }
    if (exercise.phase === "charging") {
      return { labels, activeIndex: 0, badgeText: b.ultramanCharging };
    }
    if (exercise.phase === "charged" || exercise.phase === "crossing") {
      return { labels, activeIndex: 1, badgeText: b.ultramanCross };
    }
    if (exercise.phase === "firing" || exercise.phase === "cooldown") {
      return { labels, activeIndex: 2, badgeText: b.ultramanFired };
    }
    return { labels, activeIndex: 0, badgeText: b.ultramanSpread };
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
  } else if (exercise.exerciseId === "air-shot") {
    drawVirtualAirShotFigure(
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
  } else if (exercise.exerciseId === "iron-shoulder") {
    drawVirtualIronShoulderFigure(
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
  } else if (exercise.exerciseId === "kamehameha") {
    drawVirtualKamehamehaFigure(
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
  } else if (exercise.exerciseId === "ultraman-beam") {
    drawVirtualUltramanFigure(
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
    exercise.phase === "awaiting-guard" ||
    exercise.phase === "awaiting-load"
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
                      : exercise.exerciseId === "air-shot"
                        ? (exercise.metrics.shotProgress ?? exercise.progress)
                        : exercise.exerciseId === "iron-shoulder"
                          ? (exercise.metrics.bumpProgress ?? exercise.progress)
                          : exercise.exerciseId === "kamehameha"
                            ? exercise.phase === "charged"
                              ? (exercise.metrics.blastProgress ?? 1)
                              : (exercise.metrics.chargeProgress ?? exercise.progress)
                            : exercise.exerciseId === "ultraman-beam"
                              ? exercise.phase === "charged"
                                ? (exercise.metrics.crossProgress ?? 0.5)
                                : exercise.phase === "crossing"
                                  ? (exercise.metrics.holdProgress ?? 0.7)
                                  : (exercise.metrics.chargeProgress ?? exercise.progress)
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
  const shotStreak = Math.round(exercise.metrics.streak ?? 0);
  const pct = Math.round(meterValue * 100);
  const caption =
    exercise.phase === "calibrating"
      ? m.calibrating(pct)
      : exercise.phase === "awaiting-close"
        ? m.chestClose(pct)
        : exercise.phase === "awaiting-guard"
          ? m.activateBag(pct)
          : exercise.phase === "awaiting-load"
            ? m.airShotLoadPct(pct)
            : exercise.phase === "framing"
              ? m.alignBox
              : exercise.exerciseId === "punch-bag"
                ? exercise.phase === "retracting"
                  ? ocMeter.punchRetract
                  : punchCombo >= 2
                    ? m.punchComboReps(punchCombo, exercise.reps, exercise.targetReps)
                    : m.punchEitherReps(exercise.reps, exercise.targetReps)
                : exercise.exerciseId === "air-shot"
                  ? shotStreak >= 2
                    ? m.airShotStreakReps(shotStreak, exercise.reps, exercise.targetReps)
                    : m.airShotReps(exercise.reps, exercise.targetReps)
                  : exercise.exerciseId === "iron-shoulder"
                    ? punchCombo >= 2
                      ? m.ironShoulderComboReps(punchCombo, exercise.reps, exercise.targetReps)
                      : m.ironShoulderReps(exercise.reps, exercise.targetReps)
                    : exercise.exerciseId === "kamehameha"
                      ? exercise.phase === "charged"
                        ? m.fireReady
                        : m.chargePct(pct)
                      : exercise.exerciseId === "ultraman-beam"
                        ? exercise.phase === "charged" || exercise.phase === "crossing"
                          ? m.crossPct(pct)
                          : m.chargePct(pct)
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

function drawVirtualAirShotFigure(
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
  const shooterX = cx + stageW * 0.12;
  const hoopX = cx - stageW * 0.28;
  const hoopY = stageY + stageH * 0.24;
  const headR = Math.min(stageW, stageH) * 0.1;
  const headY = stageY + stageH * 0.42;
  const shoulderY = headY + headR + 5;
  const hipY = stageY + stageH * 0.88;

  const cycle = ((nowMs % 1500) / 1500);
  const shootFrac =
    exercise.phase === "awaiting-load" || exercise.phase === "reloading"
      ? 0.15
      : Math.max(
          clamp(exercise.metrics.shotProgress ?? 0, 0, 1),
          cycle < 0.5 ? cycle * 2 : Math.max(0, 1 - (cycle - 0.5) * 2),
        );

  // 1. Mini backboard & orange rim on left side of card.
  ctx.save();
  ctx.fillStyle = "rgba(255, 255, 255, 0.85)";
  ctx.fillRect(hoopX - 9, hoopY - 12, 18, 12);
  ctx.strokeStyle = "#FF5A36";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(hoopX - 7, hoopY + 2);
  ctx.lineTo(hoopX + 7, hoopY + 2);
  ctx.stroke();
  ctx.strokeStyle = "rgba(248, 250, 252, 0.7)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(hoopX - 6, hoopY + 2);
  ctx.lineTo(hoopX - 4, hoopY + 11);
  ctx.moveTo(hoopX + 6, hoopY + 2);
  ctx.lineTo(hoopX + 4, hoopY + 11);
  ctx.stroke();

  // Dashed arc line
  ctx.setLineDash([2.5, 3]);
  ctx.strokeStyle = "rgba(255, 184, 77, 0.65)";
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(shooterX - 6, headY - 10);
  ctx.quadraticCurveTo(cx - 4, stageY + 4, hoopX, hoopY + 2);
  ctx.stroke();
  ctx.setLineDash([]);

  // 2. Mini shooter silhouette
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = palette.stroke;
  ctx.fillStyle = palette.softFill;
  ctx.lineWidth = 2.1;

  ctx.beginPath();
  ctx.arc(shooterX, headY, headR, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(shooterX, headY + headR);
  ctx.lineTo(shooterX, hipY);
  ctx.stroke();

  // Shooting arm rising from chest pocket to overhead gooseneck follow-through
  const handX = shooterX - 6 - shootFrac * 4;
  const handY = shoulderY + 6 - shootFrac * (stageH * 0.36);
  const elbowX = shooterX - 8;
  const elbowY = shoulderY + 4 - shootFrac * (stageH * 0.16);
  ctx.beginPath();
  ctx.moveTo(shooterX, shoulderY);
  ctx.lineTo(elbowX, elbowY);
  ctx.lineTo(handX, handY);
  ctx.strokeStyle = tone === "success" ? "#2EE6A6" : "#FFB84D";
  ctx.lineWidth = 2.4;
  ctx.stroke();

  // Mini basketball riding hand or arcing toward hoop
  const ballT = cycle > 0.45 && cycle < 0.9 ? (cycle - 0.45) / 0.45 : 0;
  const bx =
    ballT > 0
      ? (1 - ballT) * (1 - ballT) * handX +
        2 * (1 - ballT) * ballT * (cx - 4) +
        ballT * ballT * hoopX
      : handX - 2;
  const by =
    ballT > 0
      ? (1 - ballT) * (1 - ballT) * (handY - 4) +
        2 * (1 - ballT) * ballT * (stageY + 5) +
        ballT * ballT * (hoopY + 2)
      : handY - 5;
  drawCartoonBasketball(ctx, bx, by, 5.2 + pulse * 0.4, nowMs / 350);
  ctx.restore();
}

function drawVirtualIronShoulderFigure(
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
  const figCx = cx - stageW * 0.06;
  const headR = Math.min(stageW, stageH) * 0.11;
  const baseHeadY = stageY + stageH * 0.24;
  const baseShoulderY = baseHeadY + headR + 10;
  const hipY = stageY + stageH * 0.86;
  const shoulderHalfW = stageW * 0.22;
  const upBarY = baseShoulderY - 9;
  const padX = figCx + shoulderHalfW + 12;
  const padTop = baseShoulderY - 8;
  const padH = 26;

  const isCalibrating =
    exercise.phase === "calibrating" || exercise.phase === "framing";
  const wantsRight = exercise.phase === "strike-right";
  const isWrongLeft =
    exercise.guidance === "iron-shoulder-wrong-side" ||
    (exercise.metrics.wrongSide ?? 0) >= 1;

  const liveMidLift = clamp(exercise.metrics.midLift ?? 0, -0.18, 0.24);
  const liveRightShift = clamp(exercise.metrics.rightShift ?? 0, -0.22, 0.28);
  const liveRightTilt = clamp(exercise.metrics.rightTilt ?? 0, -0.22, 0.28);

  // Demo cycle: 0..0.38 pop UP, 0.38..0.82 lean clockwise & strike RIGHT, 0.82..1.0 recover
  const cycle = ((nowMs % 1500) / 1500);
  const demoUp =
    cycle < 0.38 ? Math.sin((cycle / 0.38) * Math.PI) : 0;
  const demoRight =
    cycle >= 0.34 && cycle < 0.86
      ? Math.sin(((cycle - 0.34) / 0.52) * Math.PI)
      : 0;

  const hasLiveMotion =
    Math.abs(liveMidLift) > 0.03 ||
    Math.abs(liveRightShift) > 0.03 ||
    Math.abs(liveRightTilt) > 0.03;

  const verticalOffsetPx = isCalibrating
    ? 0
    : hasLiveMotion
      ? -liveMidLift * 46
      : -demoUp * 7.5 + demoRight * 1.5;
  const shiftRightPx = isCalibrating
    ? 0
    : hasLiveMotion
      ? liveRightShift * 34
      : demoRight * 9.5;
  // Positive tiltPx pushes screen-right shoulder lower and screen-left higher (clockwise lean)
  const tiltPx = isCalibrating
    ? 0
    : hasLiveMotion
      ? liveRightTilt * 20
      : demoRight * 5.2;

  const shoulderY = clamp(baseShoulderY + verticalOffsetPx, upBarY - 2, baseShoulderY + 8);
  const torsoTopX = figCx + shiftRightPx;
  const headX = figCx + shiftRightPx * 1.05;
  const headY = baseHeadY + verticalOffsetPx * 0.45 + Math.max(0, tiltPx) * 0.2;

  ctx.save();
  // 1. Mini horizontal UP bar above shoulders.
  const barHalfW = stageW * 0.28;
  drawRoundedRectPath(ctx, figCx - barHalfW, upBarY - 2, barHalfW * 2, 4, 2);
  ctx.fillStyle = wantsRight
    ? "rgba(46, 230, 166, 0.48)"
    : !isCalibrating
      ? "rgba(255, 184, 77, 0.48)"
      : "rgba(148, 163, 184, 0.25)";
  ctx.fill();

  // 2. Mini vertical RIGHT impact pad on screen-right.
  drawRoundedRectPath(ctx, padX, padTop, 5, padH, 2.5);
  ctx.fillStyle = isWrongLeft
    ? "rgba(255, 107, 74, 0.65)"
    : wantsRight
      ? "rgba(56, 189, 248, 0.62)"
      : "rgba(148, 163, 184, 0.28)";
  ctx.fill();

  // 3. Stick figure popping UP then driving right shoulder RIGHT into the blue pad.
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = palette.stroke;
  ctx.fillStyle = palette.softFill;
  ctx.lineWidth = 2.1;

  ctx.beginPath();
  ctx.arc(headX, headY, headR, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(torsoTopX, headY + headR);
  ctx.lineTo(figCx, hipY);
  ctx.stroke();

  // Bold shoulder bar: left end lifts slightly, right end thrusts RIGHT & down-right.
  ctx.beginPath();
  ctx.moveTo(torsoTopX - shoulderHalfW, shoulderY - tiltPx * 0.85);
  ctx.lineTo(torsoTopX + shoulderHalfW, shoulderY + tiltPx);
  ctx.lineWidth = 3.6;
  ctx.strokeStyle = isWrongLeft
    ? "#FF6B4A"
    : tone === "success"
      ? "#2EE6A6"
      : wantsRight
        ? "#38BDF8"
        : "#FFB84D";
  ctx.stroke();

  // Directional arrow cue: up in Stage 1, down-right into the right pad in Stage 2.
  if (!isCalibrating) {
    if (wantsRight) {
      drawMiniArrow(
        ctx,
        padX - 5 + pulse * 2,
        baseShoulderY + 4 + pulse,
        "down-right",
        isWrongLeft ? "#FF6B4A" : "#38BDF8",
      );
    } else {
      drawMiniArrow(
        ctx,
        figCx + barHalfW + 6,
        upBarY - pulse * 2,
        "up",
        "#FFB84D",
      );
    }
  }
  ctx.restore();
}

function drawVirtualKamehamehaFigure(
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
  const headR = Math.min(stageW, stageH) * 0.1;
  const headY = stageY + stageH * 0.24;
  const shoulderY = headY + headR + 6;
  const hipY = stageY + stageH * 0.86;
  const bodyX = cx - stageW * 0.08;

  const isBlasting =
    exercise.phase === "charged" ||
    exercise.phase === "firing" ||
    exercise.phase === "cooldown";
  const animT = (nowMs % 1800) / 1800;
  const thrust = isBlasting ? 1 : animT > 0.62 ? (animT - 0.62) / 0.38 : 0;

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = palette.stroke;
  ctx.fillStyle = palette.softFill;
  ctx.lineWidth = 2.1;

  // Head & torso
  ctx.beginPath();
  ctx.arc(bodyX, headY, headR, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(bodyX, headY + headR);
  ctx.lineTo(bodyX, hipY);
  ctx.stroke();

  // Both arms cupped at left side -> thrusting to right!
  const handX = bodyX - stageW * 0.22 + thrust * stageW * 0.44;
  const handY = shoulderY + 12 - thrust * 5;
  ctx.beginPath();
  ctx.moveTo(bodyX - 5, shoulderY + 2);
  ctx.lineTo(handX, handY - 2);
  ctx.moveTo(bodyX + 5, shoulderY + 2);
  ctx.lineTo(handX, handY + 2);
  ctx.lineWidth = 2.2;
  ctx.stroke();

  // Glowing cyan energy sphere or beam
  if (thrust >= 0.7) {
    ctx.beginPath();
    ctx.moveTo(handX + 4, handY);
    ctx.lineTo(cx + stageW * 0.46, handY);
    ctx.strokeStyle = "rgba(56, 189, 248, 0.7)";
    ctx.lineWidth = 9;
    ctx.stroke();
    ctx.strokeStyle = "#FFFFFF";
    ctx.lineWidth = 3.5;
    ctx.stroke();
  }

  const orbR = 5 + pulse * 2.5 + (isBlasting ? 2 : 0);
  ctx.beginPath();
  ctx.arc(handX, handY, orbR, 0, Math.PI * 2);
  ctx.fillStyle = "#38BDF8";
  ctx.fill();
  ctx.beginPath();
  ctx.arc(handX, handY, orbR * 0.5, 0, Math.PI * 2);
  ctx.fillStyle = tone === "success" ? "#FFFFFF" : "#E0F2FE";
  ctx.fill();
  ctx.restore();
}

function drawVirtualUltramanFigure(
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
  const headR = Math.min(stageW, stageH) * 0.1;
  const headY = stageY + stageH * 0.22;
  const shoulderY = headY + headR + 6;
  const chestY = shoulderY + 11;
  const hipY = stageY + stageH * 0.88;

  const isCrossStep =
    exercise.phase === "charged" ||
    exercise.phase === "crossing" ||
    exercise.phase === "firing" ||
    (exercise.phase === "ready" && (nowMs % 2000) > 1050);

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = palette.stroke;
  ctx.fillStyle = palette.softFill;
  ctx.lineWidth = 2.1;

  // Head & torso
  ctx.beginPath();
  ctx.arc(cx, headY, headR, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx, headY + headR);
  ctx.lineTo(cx, hipY);
  ctx.stroke();

  // Chest Color Timer dot
  ctx.beginPath();
  ctx.arc(cx, chestY, 3.4, 0, Math.PI * 2);
  ctx.fillStyle = isCrossStep ? "#38BDF8" : "#FF5A36";
  ctx.fill();

  if (isCrossStep) {
    // Classic "+" Spacium cross pose!
    ctx.strokeStyle = tone === "success" ? "#2EE6A6" : "#38BDF8";
    ctx.lineWidth = 2.6;
    // Vertical right forearm
    ctx.beginPath();
    ctx.moveTo(cx + 6, shoulderY + 14);
    ctx.lineTo(cx + 6, shoulderY - 12);
    // Horizontal left forearm crossing vertical wrist
    ctx.moveTo(cx - 16, shoulderY + 5);
    ctx.lineTo(cx + 12, shoulderY + 5);
    ctx.stroke();

    // Mini beam sparkle from cross center
    ctx.beginPath();
    ctx.arc(cx + 6, shoulderY + 5, 3 + pulse * 2.5, 0, Math.PI * 2);
    ctx.fillStyle = "#FFFFFF";
    ctx.fill();
  } else {
    // Wide arm-spread charging pose!
    const spreadX = stageW * 0.34 + pulse * 4;
    ctx.strokeStyle = "#FFB84D";
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(cx - spreadX, shoulderY + 2);
    ctx.lineTo(cx + spreadX, shoulderY + 2);
    ctx.stroke();
    drawHorizontalMiniArrow(ctx, cx - spreadX - 5, shoulderY - 8, "left", "#FFB84D");
    drawHorizontalMiniArrow(ctx, cx + spreadX + 5, shoulderY - 8, "right", "#FFB84D");
  }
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
  direction: "up" | "down" | "right" | "down-right",
  color: string,
): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.8;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  if (direction === "right") {
    ctx.moveTo(x - 5, y);
    ctx.lineTo(x + 5, y);
    ctx.moveTo(x + 1.5, y - 3.5);
    ctx.lineTo(x + 5, y);
    ctx.lineTo(x + 1.5, y + 3.5);
  } else if (direction === "down-right") {
    ctx.moveTo(x - 4, y - 3.5);
    ctx.lineTo(x + 4.5, y + 3.5);
    ctx.moveTo(x + 0.5, y + 4);
    ctx.lineTo(x + 4.5, y + 3.5);
    ctx.lineTo(x + 4, y - 0.5);
  } else {
    const sign = direction === "up" ? 1 : -1;
    ctx.moveTo(x, y + sign * 5);
    ctx.lineTo(x, y - sign * 5);
    ctx.moveTo(x - 3.5, y - sign * 1.5);
    ctx.lineTo(x, y - sign * 5);
    ctx.lineTo(x + 3.5, y - sign * 1.5);
  }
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
