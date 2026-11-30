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

function getAudioContextConstructor(): typeof AudioContext | null {
  if (typeof window === "undefined") {
    return null;
  }
  const win = window as Window &
    typeof globalThis & { webkitAudioContext?: typeof AudioContext };
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

export function getSharedAudioContext(): AudioContext | null {
  const AudioCtx = getAudioContextConstructor();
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

export function unlockSharedAudioContext(): AudioContext | null {
  try {
    const ctx = getSharedAudioContext();
    if (!ctx) {
      return null;
    }
    if (ctx.state === "suspended") {
      void ctx.resume().catch(() => {
        // Ignore resume failures; chimes are best-effort.
      });
    }
    // iOS Safari requires playing a silent buffer synchronously inside the user gesture.
    const buffer = ctx.createBuffer(1, 1, 22050);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    source.start(0);
    return ctx;
  } catch {
    return null;
  }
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
  kind: "tick" | "step" | "stroke" | "rep",
  stepIndex = 1,
): void {
  try {
    const ctx = getSharedAudioContext();
    if (!ctx) {
      return;
    }

    if (kind === "tick") {
      // Crisp, lightweight per-rep confirmation ping so rapid reps stay pleasant.
      scheduleTone(ctx, 783.99, 0, 0.09, 0.085);
      scheduleTone(ctx, 1046.5, 0.035, 0.1, 0.065);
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

export function playPunchImpact(): void {
  try {
    const ctx = getSharedAudioContext();
    if (!ctx) {
      return;
    }

    const now = ctx.currentTime;

    // Low-end punch thump: 160Hz -> 48Hz sine/triangle body impact.
    const thumpOsc = ctx.createOscillator();
    const thumpGain = ctx.createGain();
    thumpOsc.type = "triangle";
    thumpOsc.frequency.setValueAtTime(160, now);
    thumpOsc.frequency.exponentialRampToValueAtTime(48, now + 0.11);

    thumpGain.gain.setValueAtTime(0.0001, now);
    thumpGain.gain.exponentialRampToValueAtTime(0.24, now + 0.008);
    thumpGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.13);

    thumpOsc.connect(thumpGain);
    thumpGain.connect(ctx.destination);
    thumpOsc.start(now);
    thumpOsc.stop(now + 0.15);

    // Brief bandpassed noise smack for crisp leather bag contact.
    const noiseLength = Math.max(1, Math.floor(ctx.sampleRate * 0.075));
    const noiseBuffer = ctx.createBuffer(1, noiseLength, ctx.sampleRate);
    const channelData = noiseBuffer.getChannelData(0);
    for (let i = 0; i < noiseLength; i += 1) {
      channelData[i] = (Math.random() * 2 - 1) * (1 - i / noiseLength);
    }

    const noiseSource = ctx.createBufferSource();
    noiseSource.buffer = noiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.setValueAtTime(920, now);
    filter.Q.setValueAtTime(1.3, now);

    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.18, now);
    noiseGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.07);

    noiseSource.connect(filter);
    filter.connect(noiseGain);
    noiseGain.connect(ctx.destination);
    noiseSource.start(now);
    noiseSource.stop(now + 0.08);
  } catch {
    // WebAudio punch impact is best-effort and must never interrupt tracking.
  }
}

export function playSwishSound(): void {
  try {
    const ctx = getSharedAudioContext();
    if (!ctx) {
      return;
    }

    const now = ctx.currentTime;

    // Crisp net swish: high-passed noise envelope sweeping downward like nylon mesh.
    const noiseLength = Math.max(1, Math.floor(ctx.sampleRate * 0.16));
    const noiseBuffer = ctx.createBuffer(1, noiseLength, ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < noiseLength; i += 1) {
      const k = i / noiseLength;
      const env = Math.sin(k * Math.PI) * (1 - k * 0.45);
      data[i] = (Math.random() * 2 - 1) * env;
    }

    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.setValueAtTime(3400, now);
    filter.frequency.exponentialRampToValueAtTime(1150, now + 0.15);
    filter.Q.setValueAtTime(1.6, now);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.19, now + 0.025);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    src.start(now);
    src.stop(now + 0.17);

    // Bright bucket-made sparkle chord.
    scheduleTone(ctx, 880, 0.03, 0.09, 0.08);
    scheduleTone(ctx, 1318.5, 0.075, 0.12, 0.075);
  } catch {
    // WebAudio swish is best-effort and must never interrupt tracking.
  }
}

export function playEnergyBlast(): void {
  try {
    const ctx = getSharedAudioContext();
    if (!ctx) {
      return;
    }

    const now = ctx.currentTime;

    // Rising sci-fi plasma laser sweep + sub punch.
    const beamOsc = ctx.createOscillator();
    const beamGain = ctx.createGain();
    beamOsc.type = "sawtooth";
    beamOsc.frequency.setValueAtTime(220, now);
    beamOsc.frequency.exponentialRampToValueAtTime(980, now + 0.09);
    beamOsc.frequency.exponentialRampToValueAtTime(340, now + 0.28);

    const lowpass = ctx.createBiquadFilter();
    lowpass.type = "lowpass";
    lowpass.frequency.setValueAtTime(2600, now);
    lowpass.frequency.exponentialRampToValueAtTime(900, now + 0.28);

    beamGain.gain.setValueAtTime(0.0001, now);
    beamGain.gain.exponentialRampToValueAtTime(0.14, now + 0.025);
    beamGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.29);

    beamOsc.connect(lowpass);
    lowpass.connect(beamGain);
    beamGain.connect(ctx.destination);
    beamOsc.start(now);
    beamOsc.stop(now + 0.31);

    // Harmonic shimmer chime on top.
    scheduleTone(ctx, 659.25, 0.02, 0.14, 0.08);
    scheduleTone(ctx, 1046.5, 0.06, 0.18, 0.085);
  } catch {
    // WebAudio blast is best-effort and must never interrupt tracking.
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
