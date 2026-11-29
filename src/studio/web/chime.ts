export function playCompletionChime(): void {
  try {
    const AudioCtx = window.AudioContext;
    if (!AudioCtx) {
      return;
    }

    const ctx = new AudioCtx();
    if (ctx.state === "suspended") {
      void ctx.resume().catch(() => {
        // Ignore resume failures; the chime is best-effort.
      });
    }
    const now = ctx.currentTime;

    const scheduleNote = (freq: number, startOffset: number, duration: number) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + startOffset);

      gain.gain.setValueAtTime(0.0001, now + startOffset);
      gain.gain.exponentialRampToValueAtTime(0.14, now + startOffset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + duration);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start(now + startOffset);
      osc.stop(now + startOffset + duration + 0.02);
    };

    scheduleNote(523.25, 0, 0.16);
    scheduleNote(659.25, 0.14, 0.24);

    window.setTimeout(() => {
      void ctx.close().catch(() => {
        // Ignore AudioContext close error.
      });
    }, 650);
  } catch {
    // WebAudio chime is best-effort and must never interrupt completion.
  }
}
