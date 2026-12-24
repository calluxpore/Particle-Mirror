import type { HandPoint, InstallationMode } from '../types/installation';

interface MusicalWorld {
  rootHz: number;
  fifthRatio: number;
  upperRatio: number;
  scaleSemitones: readonly number[];
  waveform: OscillatorType;
  chimeDecaySec: number;
  chimeHarmonic: number;
  padWarmth: number;
}

// 6 musical worlds aligned 1:1 with COLOR_SCENES
const MUSICAL_WORLDS: readonly MusicalWorld[] = [
  // 0: Bioluminescent Abyss — D Dorian crystal chimes
  {
    rootHz: 73.42,
    fifthRatio: 1.498,
    upperRatio: 2.378,
    scaleSemitones: [0, 2, 3, 5, 7, 9, 10, 12, 14, 15, 19],
    waveform: 'sine',
    chimeDecaySec: 2.4,
    chimeHarmonic: 2.0,
    padWarmth: 1.0,
  },
  // 1: Solar Corona — F Lydian warm swells
  {
    rootHz: 87.31,
    fifthRatio: 1.498,
    upperRatio: 2.52,
    scaleSemitones: [0, 2, 4, 6, 7, 9, 11, 12, 14, 16, 19],
    waveform: 'triangle',
    chimeDecaySec: 2.8,
    chimeHarmonic: 1.5,
    padWarmth: 1.15,
  },
  // 2: Aether Violet — C# Minor 9 glassy plucks
  {
    rootHz: 69.3,
    fifthRatio: 1.498,
    upperRatio: 2.245,
    scaleSemitones: [0, 2, 3, 7, 10, 12, 14, 15, 19, 22],
    waveform: 'sine',
    chimeDecaySec: 2.6,
    chimeHarmonic: 3.0,
    padWarmth: 0.92,
  },
  // 3: Emerald Sanctuary — G Major Pentatonic resonant marimba tones
  {
    rootHz: 98.0,
    fifthRatio: 1.498,
    upperRatio: 2.245,
    scaleSemitones: [0, 2, 4, 7, 9, 12, 14, 16, 19, 21],
    waveform: 'triangle',
    chimeDecaySec: 1.9,
    chimeHarmonic: 2.0,
    padWarmth: 1.08,
  },
  // 4: Sakura Dusk — A Hirajoshi delicate harp/koto plucks
  {
    rootHz: 110.0,
    fifthRatio: 1.498,
    upperRatio: 2.378,
    scaleSemitones: [0, 2, 3, 7, 8, 12, 14, 15, 19, 20],
    waveform: 'triangle',
    chimeDecaySec: 2.1,
    chimeHarmonic: 2.5,
    padWarmth: 0.96,
  },
  // 5: Celestial Silver — E Lydian shimmering glass harmonica
  {
    rootHz: 82.41,
    fifthRatio: 1.498,
    upperRatio: 2.52,
    scaleSemitones: [0, 2, 4, 6, 7, 11, 12, 14, 18, 19],
    waveform: 'sine',
    chimeDecaySec: 3.1,
    chimeHarmonic: 3.0,
    padWarmth: 0.88,
  },
];

export interface AudioFrameInput {
  mode: InstallationMode;
  presenceBlend: number;
  leftHand: HandPoint | null;
  rightHand: HandPoint | null;
  energyArcActive: boolean;
}

function semitoneToHz(baseHz: number, semitones: number): number {
  return baseHz * Math.pow(2, semitones / 12);
}

/**
 * Zero-dependency Web Audio API generative ambient music engine.
 * Reacts live to colour scenes, visitor presence, hand motion, two-hand arcs, and wave transitions.
 */
export class AmbientAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private freqData: Uint8Array<ArrayBuffer> | null = null;

  private padFilter: BiquadFilterNode | null = null;
  private padOscs: OscillatorNode[] = [];
  private padSubGain: GainNode | null = null;
  private lfoOsc: OscillatorNode | null = null;
  private reverbInput: AudioNode | null = null;
  private delayInput: AudioNode | null = null;

  private playing = false;
  private userMuted = false;
  private sceneIndex = 0;
  private smoothedEnergy = 0;

  private idleNoteTimer = 1.6;
  private leftChimeCooldown = 0;
  private rightChimeCooldown = 0;
  private arcCooldown = 0;

  private noiseBuffer: AudioBuffer | null = null;

  public get isPlaying(): boolean {
    return this.playing;
  }

  public get hasUserMuted(): boolean {
    return this.userMuted;
  }

  public async start(): Promise<boolean> {
    if (this.ctx === null) {
      const ok = this.buildAudioGraph();
      if (!ok) return false;
    }

    const ctx = this.ctx!;
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        return false;
      }
    }

    if (this.masterGain) {
      const now = ctx.currentTime;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setValueAtTime(this.masterGain.gain.value, now);
      this.masterGain.gain.linearRampToValueAtTime(0.42, now + 0.9);
    }

    this.playing = true;
    this.userMuted = false;
    return true;
  }

  public async setEnabled(enabled: boolean): Promise<boolean> {
    if (enabled) {
      return this.start();
    }

    this.userMuted = true;
    this.playing = false;

    if (this.ctx && this.masterGain) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setValueAtTime(this.masterGain.gain.value, now);
      this.masterGain.gain.linearRampToValueAtTime(0.0001, now + 0.35);
    }
    return false;
  }

  public async toggle(): Promise<boolean> {
    return this.setEnabled(!this.playing);
  }

  public setScene(index: number, withTransition: boolean): void {
    const safeIdx = ((index % MUSICAL_WORLDS.length) + MUSICAL_WORLDS.length) % MUSICAL_WORLDS.length;
    this.sceneIndex = safeIdx;

    if (!this.ctx || !this.playing) return;
    const world = MUSICAL_WORLDS[safeIdx];
    const now = this.ctx.currentTime;

    // Smoothly glide the 4-voice drone pad to the new scene's chord
    const ratios = [0.5, 1.0, world.fifthRatio, world.upperRatio];
    for (let i = 0; i < this.padOscs.length; i++) {
      const targetHz = world.rootHz * (ratios[i] ?? 1.0);
      this.padOscs[i].frequency.cancelScheduledValues(now);
      this.padOscs[i].frequency.setValueAtTime(this.padOscs[i].frequency.value, now);
      this.padOscs[i].frequency.exponentialRampToValueAtTime(
        Math.max(25, targetHz),
        now + 1.4
      );
    }

    if (withTransition) {
      this.playTransitionShimmer(world);
    }
  }

  public update(dtSec: number, state: AudioFrameInput): void {
    if (!this.ctx || !this.playing) {
      this.smoothedEnergy *= Math.exp(-5.0 * dtSec);
      return;
    }

    const now = this.ctx.currentTime;
    const world = MUSICAL_WORLDS[this.sceneIndex];

    // Smoothly open pad low-pass filter with visitor presence
    if (this.padFilter) {
      const targetFreq = (300 + state.presenceBlend * 1350) * world.padWarmth;
      this.padFilter.frequency.setTargetAtTime(targetFreq, now, 0.35);
    }

    // Subtle lift on pad sub presence while active
    if (this.padSubGain) {
      const targetGain = 0.24 + state.presenceBlend * 0.14;
      this.padSubGain.gain.setTargetAtTime(targetGain, now, 0.4);
    }

    // Advance cooldown timers
    this.leftChimeCooldown = Math.max(0, this.leftChimeCooldown - dtSec);
    this.rightChimeCooldown = Math.max(0, this.rightChimeCooldown - dtSec);
    this.arcCooldown = Math.max(0, this.arcCooldown - dtSec);

    // Generative ambient melody when idle or softly layered when active
    this.idleNoteTimer -= dtSec;
    if (this.idleNoteTimer <= 0) {
      const intervalMin = state.mode === 'ACTIVE' ? 1.5 : 1.8;
      const intervalSpan = state.mode === 'ACTIVE' ? 2.0 : 2.1;
      this.idleNoteTimer = intervalMin + Math.random() * intervalSpan;

      const scale = world.scaleSemitones;
      const degree = Math.floor(Math.random() * scale.length);
      const octaveBoost = Math.random() > 0.65 ? 24 : 12;
      const hz = semitoneToHz(world.rootHz, scale[degree] + octaveBoost);
      const pan = (Math.random() - 0.5) * 1.1;
      const gain = state.mode === 'ACTIVE' ? 0.055 : 0.075;
      this.playChime(hz, pan, gain, world.chimeDecaySec, world.waveform, world.chimeHarmonic);
    }

    // Hand motion chimes mapped to hand height (pitch) and X (stereo pan)
    if (state.leftHand && state.leftHand.active && state.leftHand.speed > 0.25) {
      if (this.leftChimeCooldown <= 0) {
        this.leftChimeCooldown = Math.max(0.19, 0.29 - Math.min(state.leftHand.speed, 2.5) * 0.04);
        this.playHandChime(state.leftHand, world);
      }
    }

    if (state.rightHand && state.rightHand.active && state.rightHand.speed > 0.25) {
      if (this.rightChimeCooldown <= 0) {
        this.rightChimeCooldown = Math.max(0.19, 0.29 - Math.min(state.rightHand.speed, 2.5) * 0.04);
        this.playHandChime(state.rightHand, world);
      }
    }

    // Two-hand harmonic resonance sparkle chord
    if (state.energyArcActive && this.arcCooldown <= 0) {
      this.arcCooldown = 0.46;
      const scale = world.scaleSemitones;
      const baseIdx = Math.floor(Math.random() * Math.max(1, scale.length - 4));
      const notes = [scale[baseIdx], scale[baseIdx + 2], scale[baseIdx + 4]];
      notes.forEach((semi, idx) => {
        const hz = semitoneToHz(world.rootHz, semi + 24);
        this.playChime(
          hz,
          (idx - 1) * 0.55,
          0.042,
          world.chimeDecaySec * 0.9,
          'sine',
          2.0,
          idx * 0.05
        );
      });
    }

    this.sampleAudioEnergy(dtSec);
  }

  /** Returns smoothed 0..1 audio energy using pre-allocated buffers (zero GC). */
  public getAudioEnergy(): number {
    return this.smoothedEnergy;
  }

  public dispose(): void {
    this.playing = false;
    try {
      for (const osc of this.padOscs) {
        osc.stop();
        osc.disconnect();
      }
      this.padOscs.length = 0;
      if (this.lfoOsc) {
        this.lfoOsc.stop();
        this.lfoOsc.disconnect();
        this.lfoOsc = null;
      }
      if (this.ctx) {
        void this.ctx.close();
        this.ctx = null;
      }
    } catch {
      // Ignore teardown errors
    }
    this.masterGain = null;
    this.analyser = null;
    this.freqData = null;
    this.padFilter = null;
    this.padSubGain = null;
    this.reverbInput = null;
    this.delayInput = null;
    this.noiseBuffer = null;
  }

  private buildAudioGraph(): boolean {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return false;

    try {
      const ctx = new AudioCtx();
      this.ctx = ctx;

      // Output chain: Compressor -> Master Gain -> Analyser -> Destination
      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -16;
      compressor.knee.value = 18;
      compressor.ratio.value = 4;
      compressor.attack.value = 0.015;
      compressor.release.value = 0.25;

      const masterGain = ctx.createGain();
      masterGain.gain.value = 0.0001;

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.8;
      this.freqData = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));

      compressor.connect(masterGain);
      masterGain.connect(analyser);
      analyser.connect(ctx.destination);

      this.masterGain = masterGain;
      this.analyser = analyser;

      // Synthesized ~3.2s warm cathedral/hall reverb impulse response
      const convolver = ctx.createConvolver();
      convolver.buffer = this.createHallImpulse(ctx, 3.2);
      const reverbWet = ctx.createGain();
      reverbWet.gain.value = 0.62;
      convolver.connect(reverbWet);
      reverbWet.connect(compressor);
      this.reverbInput = convolver;

      // Stereo ping-pong delay (0.36s L / 0.51s R) with damped low-pass feedback
      const delayL = ctx.createDelay(1.0);
      const delayR = ctx.createDelay(1.0);
      delayL.delayTime.value = 0.36;
      delayR.delayTime.value = 0.51;

      const fbL = ctx.createGain();
      const fbR = ctx.createGain();
      fbL.gain.value = 0.34;
      fbR.gain.value = 0.34;

      const dampL = ctx.createBiquadFilter();
      const dampR = ctx.createBiquadFilter();
      dampL.type = 'lowpass';
      dampR.type = 'lowpass';
      dampL.frequency.value = 2100;
      dampR.frequency.value = 1900;

      const panL = ctx.createStereoPanner();
      const panR = ctx.createStereoPanner();
      panL.pan.value = -0.62;
      panR.pan.value = 0.62;

      const delaySend = ctx.createGain();
      delaySend.gain.value = 0.42;

      const delayOut = ctx.createGain();
      delayOut.gain.value = 0.48;

      delaySend.connect(delayL);
      delayL.connect(dampL);
      dampL.connect(fbL);
      fbL.connect(delayR);

      delayR.connect(dampR);
      dampR.connect(fbR);
      fbR.connect(delayL);

      dampL.connect(panL);
      dampR.connect(panR);
      panL.connect(delayOut);
      panR.connect(delayOut);
      delayOut.connect(compressor);
      delayOut.connect(convolver);

      this.delayInput = delaySend;

      // 4-voice continuous living drone pad
      const padFilter = ctx.createBiquadFilter();
      padFilter.type = 'lowpass';
      padFilter.frequency.value = 340;
      padFilter.Q.value = 1.4;

      const padGain = ctx.createGain();
      padGain.gain.value = 0.24;

      padFilter.connect(padGain);
      padGain.connect(compressor);
      padGain.connect(convolver);

      this.padFilter = padFilter;
      this.padSubGain = padGain;

      const world = MUSICAL_WORLDS[this.sceneIndex];
      const voiceSpecs: ReadonlyArray<{ ratio: number; type: OscillatorType; detune: number; gain: number }> = [
        { ratio: 0.5, type: 'sine', detune: -3, gain: 0.36 },
        { ratio: 1.0, type: 'triangle', detune: 4, gain: 0.28 },
        { ratio: world.fifthRatio, type: 'sine', detune: -5, gain: 0.2 },
        { ratio: world.upperRatio, type: 'triangle', detune: 7, gain: 0.12 },
      ];

      for (const spec of voiceSpecs) {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = spec.type;
        osc.frequency.value = world.rootHz * spec.ratio;
        osc.detune.value = spec.detune;
        g.gain.value = spec.gain;
        osc.connect(g);
        g.connect(padFilter);
        osc.start();
        this.padOscs.push(osc);
      }

      // Slow breathing LFO modulating the drone filter cutoff
      const lfo = ctx.createOscillator();
      const lfoDepth = ctx.createGain();
      lfo.type = 'sine';
      lfo.frequency.value = 0.08;
      lfoDepth.gain.value = 95;
      lfo.connect(lfoDepth);
      lfoDepth.connect(padFilter.frequency);
      lfo.start();
      this.lfoOsc = lfo;

      // Pre-generate 2s filtered-noise buffer for scene transition shimmers
      this.noiseBuffer = this.createNoiseBuffer(ctx, 2.0);

      return true;
    } catch {
      return false;
    }
  }

  private createHallImpulse(ctx: AudioContext, durationSec: number): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * durationSec);
    const buffer = ctx.createBuffer(2, length, ctx.sampleRate);

    for (let ch = 0; ch < 2; ch++) {
      const data = buffer.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < length; i++) {
        const t = i / length;
        const env = Math.pow(1 - t, 2.65) * Math.min(1, i / 1200);
        const white = Math.random() * 2 - 1;
        // Gentle low-pass smoothing for warm hall acoustics
        lp = lp * 0.72 + white * 0.28;
        data[i] = lp * env * 0.85;
      }
    }

    return buffer;
  }

  private createNoiseBuffer(ctx: AudioContext, durationSec: number): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * durationSec);
    const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buffer.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        data[i] = Math.random() * 2 - 1;
      }
    }
    return buffer;
  }

  private playHandChime(hand: HandPoint, world: MusicalWorld): void {
    const scale = world.scaleSemitones;
    const heightNorm = Math.max(0, Math.min(1, 1 - hand.y));
    const idx = Math.min(scale.length - 1, Math.floor(heightNorm * scale.length));
    const hz = semitoneToHz(world.rootHz, scale[idx] + 12);
    const pan = Math.max(-0.85, Math.min(0.85, (hand.x - 0.5) * 1.4));
    const speedFactor = Math.min(1, (hand.speed - 0.2) / 1.8);
    const gain = 0.045 + speedFactor * 0.055;

    this.playChime(hz, pan, gain, world.chimeDecaySec * 0.85, world.waveform, world.chimeHarmonic);
  }

  private playChime(
    hz: number,
    pan: number,
    volume: number,
    decaySec: number,
    waveform: OscillatorType,
    harmonicRatio: number,
    delayOffsetSec = 0
  ): void {
    if (!this.ctx || !this.reverbInput || !this.delayInput) return;
    const ctx = this.ctx;
    const startTime = ctx.currentTime + delayOffsetSec;

    const osc = ctx.createOscillator();
    const overtone = ctx.createOscillator();
    const overtoneGain = ctx.createGain();
    const env = ctx.createGain();
    const panner = ctx.createStereoPanner();

    osc.type = waveform;
    osc.frequency.setValueAtTime(hz, startTime);

    overtone.type = 'sine';
    overtone.frequency.setValueAtTime(hz * harmonicRatio, startTime);
    overtoneGain.gain.setValueAtTime(0.22, startTime);

    env.gain.setValueAtTime(0.0001, startTime);
    env.gain.linearRampToValueAtTime(volume, startTime + 0.025);
    env.gain.exponentialRampToValueAtTime(0.0001, startTime + decaySec);

    panner.pan.setValueAtTime(pan, startTime);

    osc.connect(env);
    overtone.connect(overtoneGain);
    overtoneGain.connect(env);
    env.connect(panner);
    panner.connect(this.reverbInput);
    panner.connect(this.delayInput);

    osc.start(startTime);
    overtone.start(startTime);
    const stopTime = startTime + decaySec + 0.08;
    osc.stop(stopTime);
    overtone.stop(stopTime);

    osc.onended = () => {
      osc.disconnect();
      overtone.disconnect();
      overtoneGain.disconnect();
      env.disconnect();
      panner.disconnect();
    };
  }

  private playTransitionShimmer(world: MusicalWorld): void {
    if (!this.ctx || !this.reverbInput) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    // Lush band-passed air shimmer sweep
    if (this.noiseBuffer) {
      const noise = ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;

      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.Q.value = 3.2;
      filter.frequency.setValueAtTime(280, now);
      filter.frequency.exponentialRampToValueAtTime(2400, now + 0.85);
      filter.frequency.exponentialRampToValueAtTime(520, now + 1.8);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(0.085, now + 0.45);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 1.85);

      noise.connect(filter);
      filter.connect(env);
      env.connect(this.reverbInput);

      noise.start(now);
      noise.stop(now + 1.9);
      noise.onended = () => {
        noise.disconnect();
        filter.disconnect();
        env.disconnect();
      };
    }

    // 4-note ascending modal arpeggio in the new colour world's key
    const scale = world.scaleSemitones;
    const arpIndices = [0, 2, 4, 7];
    arpIndices.forEach((deg, idx) => {
      const semi = scale[Math.min(deg, scale.length - 1)] + 12;
      const hz = semitoneToHz(world.rootHz, semi);
      this.playChime(
        hz,
        (idx - 1.5) * 0.45,
        0.068,
        world.chimeDecaySec * 1.15,
        world.waveform,
        world.chimeHarmonic,
        idx * 0.11
      );
    });
  }

  private sampleAudioEnergy(dtSec: number): void {
    if (!this.analyser || !this.freqData) return;
    this.analyser.getByteFrequencyData(this.freqData);

    // Focus on lower/mid musical bins where drone & chimes carry energy
    const binCount = Math.min(48, this.freqData.length);
    let sum = 0;
    for (let i = 0; i < binCount; i++) {
      sum += this.freqData[i];
    }
    const raw = sum / (binCount * 255);
    const normalized = Math.min(1, raw * 2.1);
    const rate = 1 - Math.exp(-8.5 * dtSec);
    this.smoothedEnergy += (normalized - this.smoothedEnergy) * rate;
  }
}
