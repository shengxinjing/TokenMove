import {
  getSharedAudioContext,
  unlockSharedAudioContext,
} from "./chime.js";
import type { ExerciseId } from "./exercises/types.js";
import { LOCALE_SPEECH_LANG, type Locale, getLocale } from "./i18n.js";
import {
  type VoiceClipId,
  getLocalizedVoiceScript,
  getPreloadClipsForExercise,
  getStartClipId,
  pickCompletionClip,
  pickRepCheerClip,
  resolveVersionedVoiceClipUrl,
} from "./voice-clips.js";

const BGM_STORAGE_KEY = "tokenmove.audio.bgm";
const VOICE_STORAGE_KEY = "tokenmove.audio.voice";

const BPM = 104;
const EIGHTH_SEC = 60 / BPM / 2;
const SCHEDULER_INTERVAL_MS = 100;
const SCHEDULE_AHEAD_SEC = 0.28;

const BGM_NORMAL_GAIN = 0.22;
const BGM_DUCKED_GAIN = 0.065;
const VOICE_GAIN = 0.96;

// Warm, uplifting 4-bar chord loop: Fmaj7 -> G6 -> Em7 -> Am7
const CHORD_PROGRESSION: readonly (readonly number[])[] = [
  [174.61, 220.0, 261.63, 329.63],
  [196.0, 246.94, 293.66, 329.63],
  [164.81, 246.94, 293.66, 392.0],
  [220.0, 261.63, 329.63, 392.0],
];

// Gentle pentatonic kalimba plucks per bar (8 eighth-note slots; null = rest)
const MELODY_PATTERN: readonly (readonly (number | null)[])[] = [
  [523.25, null, 659.25, null, 587.33, null, 659.25, 783.99],
  [587.33, null, 659.25, null, 783.99, null, 659.25, null],
  [493.88, null, 587.33, null, 659.25, null, 783.99, 659.25],
  [523.25, null, 659.25, 587.33, 523.25, null, 440.0, null],
];

function readBooleanPreference(key: string, fallback: boolean): boolean {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === "0" || raw === "false") {
      return false;
    }
    if (raw === "1" || raw === "true") {
      return true;
    }
  } catch {
    // Ignore storage access failures in strict browser contexts.
  }
  return fallback;
}

function writeBooleanPreference(key: string, value: boolean): void {
  try {
    window.localStorage.setItem(key, value ? "1" : "0");
  } catch {
    // Ignore storage write failures.
  }
}

export class StudioAudioCoach {
  private bgmEnabled: boolean;
  private voiceEnabled: boolean;

  private bgmRunning = false;
  private bgmTimerId: number | null = null;
  private bgmStep = 0;
  private bgmNextNoteTime = 0;
  private bgmMasterGain: GainNode | null = null;
  private bgmFilter: BiquadFilterNode | null = null;
  private hatNoiseBuffer: AudioBuffer | null = null;

  private voiceGainNode: GainNode | null = null;
  private activeVoiceSource: AudioBufferSourceNode | null = null;
  private activeSpeechUtterance: SpeechSynthesisUtterance | null = null;
  private speechFallbackTimer: number | null = null;
  private voicePlaySeq = 0;
  private completionCounter = 0;

  private readonly rawCache = new Map<`${Locale}:${VoiceClipId}`, ArrayBuffer>();
  private readonly pendingRawLoads = new Map<
    `${Locale}:${VoiceClipId}`,
    Promise<ArrayBuffer | null>
  >();
  private readonly decodedCache = new Map<`${Locale}:${VoiceClipId}`, AudioBuffer>();
  private readonly pendingLoads = new Map<
    `${Locale}:${VoiceClipId}`,
    Promise<AudioBuffer | null>
  >();

  constructor() {
    this.bgmEnabled = readBooleanPreference(BGM_STORAGE_KEY, true);
    this.voiceEnabled = readBooleanPreference(VOICE_STORAGE_KEY, true);
  }

  private isVoicePlaying(): boolean {
    return this.activeVoiceSource !== null || this.activeSpeechUtterance !== null;
  }

  isBgmEnabled(): boolean {
    return this.bgmEnabled;
  }

  isVoiceEnabled(): boolean {
    return this.voiceEnabled;
  }

  setBgmEnabled(enabled: boolean, sessionActive: boolean): void {
    this.bgmEnabled = enabled;
    writeBooleanPreference(BGM_STORAGE_KEY, enabled);
    if (!enabled) {
      this.stopBgm();
    } else if (sessionActive) {
      this.unlock();
      this.startBgm();
    }
  }

  setVoiceEnabled(enabled: boolean): void {
    this.voiceEnabled = enabled;
    writeBooleanPreference(VOICE_STORAGE_KEY, enabled);
    if (!enabled) {
      this.stopVoice();
    }
  }

  /**
   * Must be invoked synchronously inside a user click gesture so the browser
   * unlocks WebAudio for both procedural BGM and Doubao voice playback.
   */
  unlock(): void {
    try {
      unlockSharedAudioContext();
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.getVoices();
      }
    } catch {
      // Audio is strictly best-effort.
    }
  }

  /**
   * Prefetch raw MP3 bytes without constructing an AudioContext, safe to run
   * during initial page load before any user click gesture.
   */
  async prefetchExerciseAudio(
    exerciseId: ExerciseId,
    targetReps: number,
  ): Promise<void> {
    if (!this.voiceEnabled) {
      return;
    }
    const locale = getLocale();
    const clips = getPreloadClipsForExercise(exerciseId, targetReps);
    await Promise.allSettled(
      clips.map((id) => {
        const cacheKey = `${locale}:${id}` as const;
        if (this.decodedCache.has(cacheKey) || this.rawCache.has(cacheKey)) {
          return Promise.resolve();
        }
        return this.fetchVoiceBytes(id, locale);
      }),
    );
  }

  async preloadExercise(
    exerciseId: ExerciseId,
    targetReps: number,
  ): Promise<void> {
    if (!this.voiceEnabled) {
      return;
    }
    const locale = getLocale();
    const clips = getPreloadClipsForExercise(exerciseId, targetReps);
    await Promise.allSettled(
      clips.map((id) => this.loadVoiceBuffer(id, locale)),
    );
  }

  startBgm(): void {
    if (!this.bgmEnabled || this.bgmRunning) {
      return;
    }
    try {
      const ctx = getSharedAudioContext();
      if (!ctx) {
        return;
      }

      this.ensureBgmBus(ctx);
      if (!this.bgmMasterGain) {
        return;
      }

      this.bgmRunning = true;
      this.bgmStep = 0;
      this.bgmNextNoteTime = ctx.currentTime + 0.06;

      const targetGain = this.isVoicePlaying() ? BGM_DUCKED_GAIN : BGM_NORMAL_GAIN;
      const now = ctx.currentTime;
      this.bgmMasterGain.gain.cancelScheduledValues(now);
      this.bgmMasterGain.gain.setValueAtTime(0.0001, now);
      this.bgmMasterGain.gain.exponentialRampToValueAtTime(targetGain, now + 0.45);

      this.scheduleBgmWindow(ctx);
      this.bgmTimerId = window.setInterval(() => {
        if (!this.bgmRunning) {
          return;
        }
        const activeCtx = getSharedAudioContext();
        if (activeCtx) {
          this.scheduleBgmWindow(activeCtx);
        }
      }, SCHEDULER_INTERVAL_MS);
    } catch {
      this.bgmRunning = false;
    }
  }

  stopBgm(): void {
    if (this.bgmTimerId !== null) {
      window.clearInterval(this.bgmTimerId);
      this.bgmTimerId = null;
    }
    this.bgmRunning = false;

    try {
      const ctx = getSharedAudioContext();
      if (ctx && this.bgmMasterGain) {
        const now = ctx.currentTime;
        const currentValue = Math.max(0.0001, this.bgmMasterGain.gain.value);
        this.bgmMasterGain.gain.cancelScheduledValues(now);
        this.bgmMasterGain.gain.setValueAtTime(currentValue, now);
        this.bgmMasterGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.2);
      }
    } catch {
      // Ignore fade-out errors on teardown.
    }
  }

  playExerciseStart(exerciseId: ExerciseId): void {
    if (!this.voiceEnabled) {
      return;
    }
    void this.playClip(getStartClipId(exerciseId));
  }

  playRepCheer(exerciseId: ExerciseId, reps: number, targetReps: number): void {
    if (!this.voiceEnabled) {
      return;
    }
    const clipId = pickRepCheerClip(exerciseId, reps, targetReps);
    if (!clipId) {
      return;
    }
    void this.playClip(clipId);
  }

  playComplete(): void {
    if (!this.voiceEnabled) {
      return;
    }
    const clipId = pickCompletionClip(this.completionCounter);
    this.completionCounter += 1;
    void this.playClip(clipId);
  }

  stopVoice(): void {
    this.voicePlaySeq += 1;
    if (this.speechFallbackTimer !== null) {
      window.clearTimeout(this.speechFallbackTimer);
      this.speechFallbackTimer = null;
    }
    if (this.activeSpeechUtterance) {
      this.activeSpeechUtterance.onend = null;
      this.activeSpeechUtterance.onerror = null;
      this.activeSpeechUtterance = null;
      try {
        if (typeof window !== "undefined" && "speechSynthesis" in window) {
          window.speechSynthesis.cancel();
        }
      } catch {
        // Ignore speech cancel errors.
      }
    }
    if (this.activeVoiceSource) {
      const src = this.activeVoiceSource;
      this.activeVoiceSource = null;
      src.onended = null;
      try {
        src.stop();
      } catch {
        // Already stopped.
      }
      try {
        src.disconnect();
      } catch {
        // Already disconnected.
      }
    }
    this.updateBgmDucking(false);
  }

  stopAll(): void {
    this.stopBgm();
    this.stopVoice();
  }

  private pickLocalSpeechVoice(
    voices: readonly SpeechSynthesisVoice[],
    locale: Locale,
  ): SpeechSynthesisVoice | null {
    const desiredLang = LOCALE_SPEECH_LANG[locale].toLowerCase();
    const localMatches = voices.filter(
      (voice) =>
        voice.localService === true &&
        voice.lang.toLowerCase().startsWith(locale),
    );
    if (localMatches.length === 0) {
      return null;
    }
    const exact = localMatches.find(
      (voice) => voice.lang.toLowerCase() === desiredLang,
    );
    return exact ?? localMatches[0] ?? null;
  }

  private speakLocally(clipId: VoiceClipId, locale: Locale, seq: number): void {
    if (
      typeof window === "undefined" ||
      !("speechSynthesis" in window) ||
      typeof SpeechSynthesisUtterance === "undefined"
    ) {
      return;
    }
    const text = getLocalizedVoiceScript(clipId, locale);
    if (!text) {
      return;
    }

    try {
      const synth = window.speechSynthesis;
      const voices = synth.getVoices();
      const localVoice = this.pickLocalSpeechVoice(voices, locale);
      // When the browser exposes a voice list, only use on-device localService voices
      // so audio never calls cloud TTS endpoints.
      if (voices.length > 0 && !localVoice) {
        return;
      }

      this.stopActiveMp3Source();
      if (this.speechFallbackTimer !== null) {
        window.clearTimeout(this.speechFallbackTimer);
        this.speechFallbackTimer = null;
      }
      if (this.activeSpeechUtterance) {
        this.activeSpeechUtterance.onend = null;
        this.activeSpeechUtterance.onerror = null;
        this.activeSpeechUtterance = null;
      }
      synth.cancel();

      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = LOCALE_SPEECH_LANG[locale];
      if (localVoice) {
        utterance.voice = localVoice;
      }
      utterance.rate = 1.04;
      utterance.volume = 0.96;

      const finish = () => {
        if (this.speechFallbackTimer !== null) {
          window.clearTimeout(this.speechFallbackTimer);
          this.speechFallbackTimer = null;
        }
        if (this.activeSpeechUtterance === utterance) {
          this.activeSpeechUtterance = null;
          this.updateBgmDucking(false);
        }
      };

      utterance.onend = finish;
      utterance.onerror = finish;

      if (seq !== this.voicePlaySeq || !this.voiceEnabled) {
        return;
      }
      this.activeSpeechUtterance = utterance;
      this.updateBgmDucking(true);
      this.speechFallbackTimer = window.setTimeout(finish, 10_000);
      synth.speak(utterance);
    } catch {
      this.updateBgmDucking(false);
    }
  }

  private stopActiveMp3Source(): void {
    if (!this.activeVoiceSource) {
      return;
    }
    const previous = this.activeVoiceSource;
    this.activeVoiceSource = null;
    previous.onended = null;
    try {
      previous.stop();
      previous.disconnect();
    } catch {
      // Ignore cleanup errors on superseded source.
    }
  }

  private async playClip(clipId: VoiceClipId): Promise<void> {
    if (!this.voiceEnabled) {
      return;
    }
    this.voicePlaySeq += 1;
    const seq = this.voicePlaySeq;
    const locale = getLocale();

    const buffer = await this.loadVoiceBuffer(clipId, locale);
    if (
      seq !== this.voicePlaySeq ||
      !this.voiceEnabled ||
      getLocale() !== locale
    ) {
      return;
    }
    if (!buffer) {
      this.speakLocally(clipId, locale, seq);
      return;
    }

    try {
      const ctx = getSharedAudioContext();
      if (!ctx) {
        return;
      }

      if (this.activeSpeechUtterance) {
        this.activeSpeechUtterance.onend = null;
        this.activeSpeechUtterance.onerror = null;
        this.activeSpeechUtterance = null;
        try {
          if (typeof window !== "undefined" && "speechSynthesis" in window) {
            window.speechSynthesis.cancel();
          }
        } catch {
          // Ignore speech cancel errors.
        }
      }
      this.stopActiveMp3Source();

      if (!this.voiceGainNode || this.voiceGainNode.context !== ctx) {
        const gain = ctx.createGain();
        gain.gain.value = VOICE_GAIN;
        gain.connect(ctx.destination);
        this.voiceGainNode = gain;
      }

      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(this.voiceGainNode);
      this.activeVoiceSource = source;
      this.updateBgmDucking(true);

      source.onended = () => {
        if (this.activeVoiceSource === source) {
          this.activeVoiceSource = null;
          this.updateBgmDucking(false);
        }
        try {
          source.disconnect();
        } catch {
          // Ignore disconnect errors.
        }
      };

      source.start(ctx.currentTime + 0.01);
    } catch {
      this.updateBgmDucking(false);
    }
  }

  private fetchVoiceBytes(
    clipId: VoiceClipId,
    locale: Locale,
  ): Promise<ArrayBuffer | null> {
    const cacheKey = `${locale}:${clipId}` as const;
    const cached = this.rawCache.get(cacheKey);
    if (cached) {
      return Promise.resolve(cached);
    }
    const pending = this.pendingRawLoads.get(cacheKey);
    if (pending) {
      return pending;
    }

    const fetchPromise = (async (): Promise<ArrayBuffer | null> => {
      try {
        const response = await fetch(
          resolveVersionedVoiceClipUrl(clipId, import.meta.url, locale),
          {
            cache: "force-cache",
          },
        );
        if (!response.ok) {
          return null;
        }
        const arrayBuf = await response.arrayBuffer();
        if (!this.decodedCache.has(cacheKey)) {
          this.rawCache.set(cacheKey, arrayBuf);
        }
        return arrayBuf;
      } catch {
        return null;
      } finally {
        this.pendingRawLoads.delete(cacheKey);
      }
    })();

    this.pendingRawLoads.set(cacheKey, fetchPromise);
    return fetchPromise;
  }

  private loadVoiceBuffer(
    clipId: VoiceClipId,
    locale: Locale,
  ): Promise<AudioBuffer | null> {
    const cacheKey = `${locale}:${clipId}` as const;
    const cached = this.decodedCache.get(cacheKey);
    if (cached) {
      return Promise.resolve(cached);
    }
    const pending = this.pendingLoads.get(cacheKey);
    if (pending) {
      return pending;
    }

    const loadPromise = (async (): Promise<AudioBuffer | null> => {
      try {
        const ctx = getSharedAudioContext();
        if (!ctx) {
          return null;
        }
        const arrayBuf = await this.fetchVoiceBytes(clipId, locale);
        if (!arrayBuf) {
          return null;
        }
        const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
        this.decodedCache.set(cacheKey, decoded);
        this.rawCache.delete(cacheKey);
        return decoded;
      } catch {
        return null;
      } finally {
        this.pendingLoads.delete(cacheKey);
      }
    })();

    this.pendingLoads.set(cacheKey, loadPromise);
    return loadPromise;
  }

  private ensureBgmBus(ctx: AudioContext): void {
    if (
      this.bgmMasterGain &&
      this.bgmFilter &&
      this.bgmMasterGain.context === ctx
    ) {
      return;
    }
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 2600;
    filter.Q.value = 0.7;

    const masterGain = ctx.createGain();
    masterGain.gain.value = 0.0001;

    filter.connect(masterGain);
    masterGain.connect(ctx.destination);

    this.bgmFilter = filter;
    this.bgmMasterGain = masterGain;
    this.hatNoiseBuffer = this.createHatNoiseBuffer(ctx);
  }

  private createHatNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const length = Math.max(1, Math.floor(ctx.sampleRate * 0.032));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < length; i += 1) {
      const decay = 1 - i / length;
      channel[i] = (Math.random() * 2 - 1) * decay * decay;
    }
    return buffer;
  }

  private updateBgmDucking(ducked: boolean): void {
    if (!this.bgmRunning || !this.bgmMasterGain) {
      return;
    }
    try {
      const ctx = getSharedAudioContext();
      if (!ctx) {
        return;
      }
      const target = ducked ? BGM_DUCKED_GAIN : BGM_NORMAL_GAIN;
      const tau = ducked ? 0.08 : 0.22;
      this.bgmMasterGain.gain.setTargetAtTime(target, ctx.currentTime, tau);
    } catch {
      // Ignore ducking errors.
    }
  }

  private scheduleBgmWindow(ctx: AudioContext): void {
    const horizon = ctx.currentTime + SCHEDULE_AHEAD_SEC;
    while (this.bgmNextNoteTime < horizon) {
      this.scheduleBgmStep(ctx, this.bgmStep, this.bgmNextNoteTime);
      this.bgmNextNoteTime += EIGHTH_SEC;
      this.bgmStep = (this.bgmStep + 1) % 32;
    }
  }

  private scheduleBgmStep(
    ctx: AudioContext,
    step: number,
    startTime: number,
  ): void {
    const dest = this.bgmFilter;
    if (!dest) {
      return;
    }

    const bar = Math.floor(step / 8);
    const beatEighth = step % 8;

    // 1. Warm chord pad on the downbeat of each bar
    if (beatEighth === 0) {
      const chord = CHORD_PROGRESSION[bar] ?? CHORD_PROGRESSION[0]!;
      const padDuration = EIGHTH_SEC * 7.8;
      for (const freq of chord) {
        this.schedulePadVoice(ctx, dest, freq, startTime, padDuration, 0.085);
      }
    }

    // 2. Light pentatonic kalimba pluck
    const melodyBar = MELODY_PATTERN[bar];
    const pluckFreq = melodyBar ? melodyBar[beatEighth] : null;
    if (typeof pluckFreq === "number") {
      this.schedulePluck(ctx, dest, pluckFreq, startTime, 0.34, 0.11);
    }

    // 3. Soft warm pulse kick on beats 1 and 3 (plus gentle bar-end pickup)
    if (beatEighth === 0 || beatEighth === 4 || (bar % 2 === 1 && beatEighth === 6)) {
      const kickGain = beatEighth === 6 ? 0.11 : 0.18;
      this.scheduleSoftKick(ctx, dest, startTime, kickGain);
    }

    // 4. Airy offbeat brushed shaker
    if (beatEighth % 2 === 1) {
      this.scheduleSoftHat(ctx, dest, startTime, 0.03);
    }
  }

  private schedulePadVoice(
    ctx: AudioContext,
    dest: AudioNode,
    freq: number,
    startTime: number,
    duration: number,
    peakGain: number,
  ): void {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(freq, startTime);

    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.exponentialRampToValueAtTime(peakGain, startTime + 0.18);
    gain.gain.setValueAtTime(peakGain * 0.85, startTime + duration * 0.65);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    osc.connect(gain);
    gain.connect(dest);
    osc.start(startTime);
    osc.stop(startTime + duration + 0.03);
  }

  private schedulePluck(
    ctx: AudioContext,
    dest: AudioNode,
    freq: number,
    startTime: number,
    duration: number,
    peakGain: number,
  ): void {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(freq, startTime);

    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.exponentialRampToValueAtTime(peakGain, startTime + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    osc.connect(gain);
    gain.connect(dest);
    osc.start(startTime);
    osc.stop(startTime + duration + 0.02);
  }

  private scheduleSoftKick(
    ctx: AudioContext,
    dest: AudioNode,
    startTime: number,
    peakGain: number,
  ): void {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(108, startTime);
    osc.frequency.exponentialRampToValueAtTime(46, startTime + 0.11);

    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.exponentialRampToValueAtTime(peakGain, startTime + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.16);

    osc.connect(gain);
    gain.connect(dest);
    osc.start(startTime);
    osc.stop(startTime + 0.18);
  }

  private scheduleSoftHat(
    ctx: AudioContext,
    dest: AudioNode,
    startTime: number,
    peakGain: number,
  ): void {
    if (!this.hatNoiseBuffer) {
      return;
    }
    const noise = ctx.createBufferSource();
    noise.buffer = this.hatNoiseBuffer;

    const hp = ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.setValueAtTime(5200, startTime);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(peakGain, startTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.032);

    noise.connect(hp);
    hp.connect(gain);
    gain.connect(dest);
    noise.start(startTime);
    noise.stop(startTime + 0.04);
  }
}
