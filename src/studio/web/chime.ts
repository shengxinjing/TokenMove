const STEP_SCALE_HZ: readonly number[] = [
  523.25, // C5
  587.33, // D5
  659.25, // E5
  698.46, // F5
  783.99, // G5
  880.0, // A5
  987.77, // B5
  1046.5, // C6
];

let sharedAudioCtx: AudioContext | null = null;

export function getSharedAudioContext(): AudioContext | null {
  const AudioCtx = window.AudioContext;
  if (!AudioCtx) {
    return null;
  }
  if (!sharedAudioCtx || sharedAudioCtx.state === "closed") {
    sharedAudioCtx = new AudioCtx();
  }
  if (sharedAudioCtx.state === "suspended") {
    void sharedAudioCtx.resume().catch(() => {
      // Ignore resume failures; chimes are best-effort.
    });
  }
  return sharedAudioCtx;
}

function scheduleTone(
  ctx: AudioContext,
  freq: number,
  startOffset: number,
  duration: number,
  peakGain: number,
): void {
  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(freq, now + startOffset);

  gain.gain.setValueAtTime(0.0001, now + startOffset);
  gain.gain.exponentialRampToValueAtTime(peakGain, now + startOffset + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + duration);

  osc.connect(gain);
  gain.connect(ctx.destination);

  osc.start(now + startOffset);
  osc.stop(now + startOffset + duration + 0.02);
}

export function playStepChime(
  kind: "step" | "stroke" | "rep",
  stepIndex = 1,
): void {
  try {
    const ctx = getSharedAudioContext();
    if (!ctx) {
      return;
    }

    if (kind === "step") {
      const idx = Math.max(0, Math.min(STEP_SCALE_HZ.length - 1, stepIndex - 1));
      const freq = STEP_SCALE_HZ[idx] ?? 587.33;
      scheduleTone(ctx, freq, 0, 0.085, 0.075);
      return;
    }

    if (kind === "stroke") {
      scheduleTone(ctx, 659.25, 0, 0.09, 0.09);
      scheduleTone(ctx, 880.0, 0.07, 0.13, 0.095);
      return;
    }

    scheduleTone(ctx, 587.33, 0, 0.1, 0.1);
    scheduleTone(ctx, 783.99, 0.08, 0.12, 0.11);
    scheduleTone(ctx, 1046.5, 0.16, 0.18, 0.11);
  } catch {
    // WebAudio chime is best-effort and must never interrupt tracking.
  }
}

export function playCompletionChime(): void {
  try {
    const ctx = getSharedAudioContext();
    if (!ctx) {
      return;
    }
    scheduleTone(ctx, 523.25, 0, 0.16, 0.14);
    scheduleTone(ctx, 659.25, 0.14, 0.24, 0.14);
  } catch {
    // WebAudio chime is best-effort and must never interrupt completion.
  }
}
