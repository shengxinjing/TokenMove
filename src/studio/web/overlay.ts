import type { NormalizedLandmark } from "@mediapipe/tasks-vision";
import { POSE_INDEX, getVisibility } from "./exercises/pose-math.js";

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

  if (!landmarks || landmarks.length === 0) {
    return;
  }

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
}
