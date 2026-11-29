import type { NormalizedLandmark } from "@mediapipe/tasks-vision";
import { NECK_STROKES } from "./exercises/neck-write.js";
import { POSE_INDEX, getVisibility } from "./exercises/pose-math.js";
import type {
  NeckSector,
  NeckStrokeId,
  NeckWriteVisualState,
} from "./exercises/types.js";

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

const SECTOR_SHORT_LABELS: Readonly<Record<NeckSector, string>> = {
  L: "左",
  R: "右",
  U: "上",
  D: "下",
  UL: "左上",
  UR: "右上",
  DL: "左下",
  DR: "右下",
};

const STROKE_LABELS: Readonly<Record<NeckStrokeId, string>> = {
  heng: "横",
  shu: "竖",
  pie: "撇",
  na: "捺",
};

const MAX_TRAIL_POINTS = 14;
const SECTOR_FLASH_DURATION_MS = 750;
const TOAST_DURATION_MS = 1100;

export interface NeckWriteOverlayVisualState {
  trail: Array<{ x: number; y: number }>;
  sectorFlashAtMs: Partial<Record<NeckSector, number>>;
  toastText: string | null;
  toastAtMs: number;
  lastPhase: NeckWriteVisualState["phase"] | null;
}

export interface DrawPoseOverlayOptions {
  neckWrite?: NeckWriteVisualState;
  neckVisual?: NeckWriteOverlayVisualState;
  nowMs?: number;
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
    state.lastPhase !== neckWrite.phase &&
    (neckWrite.phase === "calibrating" ||
      (state.lastPhase === "centering" && neckWrite.phase === "writing"))
  ) {
    state.trail.length = 0;
    state.sectorFlashAtMs = {};
  }
  state.lastPhase = neckWrite.phase;

  if (neckWrite.cursorValid && neckWrite.phase === "writing") {
    state.trail.push({ x: neckWrite.cursorX, y: neckWrite.cursorY });
    if (state.trail.length > MAX_TRAIL_POINTS) {
      state.trail.shift();
    }
  } else if (!neckWrite.cursorValid) {
    state.trail.length = 0;
  }

  if (neckWrite.newlyRecognizedSector) {
    state.sectorFlashAtMs[neckWrite.newlyRecognizedSector] = nowMs;
  }

  if (repCompleted) {
    state.toastText = "完成一个「米」!";
    state.toastAtMs = nowMs;
  } else if (neckWrite.newlyCompletedStroke) {
    const label = STROKE_LABELS[neckWrite.newlyCompletedStroke];
    state.toastText = `已识别「${label}」✓`;
    state.toastAtMs = nowMs;
  } else if (neckWrite.newlyRecognizedSector) {
    const dir = SECTOR_SHORT_LABELS[neckWrite.newlyRecognizedSector];
    state.toastText = `已识别「${dir}」(${neckWrite.visitedSectors.length}/8)`;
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

  if (landmarks && landmarks.length > 0) {
    const videoWidth = video.videoWidth > 0 ? video.videoWidth : rect.width;
    const videoHeight = video.videoHeight > 0 ? video.videoHeight : rect.height;

    // Match CSS `object-fit: cover` and mirrored `scaleX(-1)` video display.
    const coverScale = Math.max(rect.width / videoWidth, rect.height / videoHeight);
    const renderedWidth = videoWidth * coverScale;
    const renderedHeight = videoHeight * coverScale;
    const offsetX = (rect.width - renderedWidth) / 2;
    const offsetY = (rect.height - renderedHeight) / 2;

    const projectPoint = (lm: NormalizedLandmark): { x: number; y: number } => ({
      x: offsetX + (1 - lm.x) * renderedWidth,
      y: offsetY + lm.y * renderedHeight,
    });

    ctx.save();
    if (neckWrite) {
      // Keep the skeleton subtle behind the on-screen "米" calligraphy guide.
      ctx.globalAlpha = 0.28;
    }

    ctx.lineWidth = 3;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = LINE_COLOR;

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
      ctx.beginPath();
      ctx.moveTo(start.x, start.y);
      ctx.lineTo(end.x, end.y);
      ctx.stroke();
    }

    for (const idx of CURATED_JOINTS) {
      const lm = landmarks[idx];
      if (!lm || getVisibility(lm) <= MIN_DRAW_VISIBILITY) {
        continue;
      }
      const point = projectPoint(lm);
      ctx.beginPath();
      ctx.arc(point.x, point.y, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = JOINT_COLOR;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = JOINT_BORDER_COLOR;
      ctx.stroke();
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
      options?.nowMs ?? performance.now(),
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
    const text = isComplete
      ? `${stroke.label} ✓`
      : doneCount === 1
        ? `${stroke.label} ½`
        : stroke.label;
    ctx.fillText(text, x + chipW / 2, chipY + chipH / 2 + 0.5);

    x += chipW + chipGap;
  }

  const countLabel =
    neckWrite.phase === "calibrating"
      ? "校准中"
      : neckWrite.phase === "centering"
        ? "回正中"
        : neckWrite.phase === "framing"
          ? "待入镜"
          : `${neckWrite.visitedSectors.length}/8 步`;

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
    const label = SECTOR_SHORT_LABELS[sector];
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

    const label = neckWrite.phase === "centering" ? "回正" : "校准";
    const badgeW = radius < 80 ? 36 : 44;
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
