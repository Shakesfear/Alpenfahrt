import type { RoadClearState, StructureType, SurfaceType } from '@swiss-cycling/shared';

export interface AudioFrameInput {
  speedMs: number;
  headwindMs: number;
  cadenceRpm: number;
  elevationM: number;
  nearestWaterDistM: number;
  daylight: number;
  surface: SurfaceType;
  structure: StructureType;
  wetness: number;
  rainMmH: number;
  snowDepthM?: number;
  snowfallCmH?: number;
  windSpeedMs?: number;
  roadClearState?: RoadClearState | undefined;
  lightningRate?: number | undefined;
  temperatureC?: number | undefined;
  seasonPhase?: 'spring' | 'summer' | 'autumn' | 'winter' | undefined;
  isUrban?: boolean | undefined;
}

/**
 * Procedural Web Audio API Cycling Soundscape:
 * - Apparent-airspeed wind rush (pitch & gain scale with v + headwind)
 * - Surface-reactive tire hum (asphalt hum, Tremola cobblestone rumble, gravel crunch, wet spray hiss)
 * - Alpine rain patter (occluded inside tunnels & avalanche galleries)
 * Starts cleanly on explicit user gesture to satisfy browser autoplay policies.
 */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private tireFilter: BiquadFilterNode | null = null;
  private tireGain: GainNode | null = null;
  private wetSprayGain: GainNode | null = null;
  private rainGain: GainNode | null = null;
  private streamGain: GainNode | null = null;
  private snowCrunchFilter: BiquadFilterNode | null = null;
  private snowCrunchGain: GainNode | null = null;
  private windHowlFilter: BiquadFilterNode | null = null;
  private windHowlGain: GainNode | null = null;
  private leafRustleFilter: BiquadFilterNode | null = null;
  private leafRustleGain: GainNode | null = null;
  private cricketGain: GainNode | null = null;
  private freehubOsc: OscillatorNode | null = null;
  private freehubGain: GainNode | null = null;

  private enabled = false;
  private nextCowbellTime = 0;
  private nextThunderTime = 0;
  private nextBirdTime = 0;
  private nextChurchBellTime = 0;
  private cueCtx: AudioContext | null = null;

  private ensureCueContext(): AudioContext | null {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return this.ctx;
    }
    if (!this.cueCtx && typeof window !== 'undefined') {
      const AudioCtx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        this.cueCtx = new AudioCtx();
      }
    }
    if (this.cueCtx?.state === 'suspended') void this.cueCtx.resume();
    return this.cueCtx;
  }

  /** Crisp 3-2-1 countdown pip before a workout section transition (plays even when ambient soundscape is muted). */
  public playWorkoutCountdownPip(secondsLeft: number): void {
    const ctx = this.ensureCueContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    const freq = secondsLeft <= 1 ? 880 : secondsLeft === 2 ? 740 : 620;
    osc.frequency.setValueAtTime(freq, now);

    gain.gain.setValueAtTime(0.0005, now);
    gain.gain.linearRampToValueAtTime(secondsLeft <= 1 ? 0.16 : 0.11, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0005, now + 0.13);

    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.15);
  }

  /** Distinct harmonic chime when a new workout section begins (rising triad for work, gentle resolution for recovery, fanfare on finish). */
  public playWorkoutSectionStart(zone: number, isRecovery: boolean, isComplete = false): void {
    const ctx = this.ensureCueContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const notes = isComplete
      ? [523.25, 659.25, 783.99, 1046.5] // C5-E5-G5-C6 fanfare
      : isRecovery
        ? [587.33, 440.0] // D5 -> A4 soft resolve
        : zone >= 5
          ? [659.25, 880.0, 1174.66] // E5-A5-D6 energetic surge
          : [523.25, 659.25, 783.99]; // C5-E5-G5 bright start

    notes.forEach((freq, idx) => {
      const t0 = now + idx * 0.085;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = isRecovery ? 'sine' : 'triangle';
      osc.frequency.setValueAtTime(freq, t0);

      gain.gain.setValueAtTime(0.0005, t0);
      gain.gain.linearRampToValueAtTime(isComplete ? 0.16 : 0.13, t0 + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0005, t0 + (isComplete ? 0.42 : 0.28));

      osc.connect(gain).connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + (isComplete ? 0.46 : 0.31));
    });
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (enabled) {
      this.ensureInitialized();
      if (this.ctx?.state === 'suspended') {
        void this.ctx.resume();
      }
      if (this.masterGain && this.ctx) {
        this.masterGain.gain.setTargetAtTime(0.65, this.ctx.currentTime, 0.12);
      }
    } else if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(0.0, this.ctx.currentTime, 0.12);
    }
  }

  private ensureInitialized(): void {
    if (this.ctx || typeof window === 'undefined') return;
    const AudioCtx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    this.ctx = ctx;
    if (this.cueCtx) {
      void this.cueCtx.close().catch(() => {});
      this.cueCtx = null;
    }

    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = 0;
    this.masterGain.connect(ctx.destination);

    // Generate a 4-second looping pink-noise buffer (Paul Kellet's filter)
    const sampleRate = ctx.sampleRate;
    const len = sampleRate * 4;
    const pinkBuf = ctx.createBuffer(1, len, sampleRate);
    const out = pinkBuf.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      out[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.08;
      b6 = white * 0.115926;
    }

    const makeLoopSource = () => {
      const src = ctx.createBufferSource();
      src.buffer = pinkBuf;
      src.loop = true;
      src.start();
      return src;
    };

    // 1. Apparent-airspeed wind rush
    const windSrc = makeLoopSource();
    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.frequency.value = 380;
    this.windFilter.Q.value = 0.9;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0;
    windSrc.connect(this.windFilter).connect(this.windGain).connect(this.masterGain);

    // 2. Surface-reactive tire hum / cobblestone rumble
    const tireSrc = makeLoopSource();
    this.tireFilter = ctx.createBiquadFilter();
    this.tireFilter.type = 'bandpass';
    this.tireFilter.frequency.value = 220;
    this.tireFilter.Q.value = 1.4;
    this.tireGain = ctx.createGain();
    this.tireGain.gain.value = 0;
    tireSrc.connect(this.tireFilter).connect(this.tireGain).connect(this.masterGain);

    // 3. Wet tire road-spray hiss
    const spraySrc = makeLoopSource();
    const sprayFilter = ctx.createBiquadFilter();
    sprayFilter.type = 'highpass';
    sprayFilter.frequency.value = 2400;
    this.wetSprayGain = ctx.createGain();
    this.wetSprayGain.gain.value = 0;
    spraySrc.connect(sprayFilter).connect(this.wetSprayGain).connect(this.masterGain);

    // 4. Rain patter ambience
    const rainSrc = makeLoopSource();
    const rainFilter = ctx.createBiquadFilter();
    rainFilter.type = 'highpass';
    rainFilter.frequency.value = 1600;
    this.rainGain = ctx.createGain();
    this.rainGain.gain.value = 0;
    rainSrc.connect(rainFilter).connect(this.rainGain).connect(this.masterGain);

    // 5. Spatial rushing Swiss glacial river / alpine stream ambience
    const streamSrc = makeLoopSource();
    const streamFilter = ctx.createBiquadFilter();
    streamFilter.type = 'bandpass';
    streamFilter.frequency.value = 680;
    streamFilter.Q.value = 0.7;
    this.streamGain = ctx.createGain();
    this.streamGain.gain.value = 0;
    streamSrc.connect(streamFilter).connect(this.streamGain).connect(this.masterGain);

    // 6. Authentic Swiss DT Swiss star-ratchet freehub buzz when coasting (cadence = 0)
    const hubOsc = ctx.createOscillator();
    hubOsc.type = 'sawtooth';
    hubOsc.frequency.value = 48;
    const hubFilter = ctx.createBiquadFilter();
    hubFilter.type = 'bandpass';
    hubFilter.frequency.value = 2650;
    hubFilter.Q.value = 3.2;
    this.freehubGain = ctx.createGain();
    this.freehubGain.gain.value = 0;
    hubOsc.connect(hubFilter).connect(this.freehubGain).connect(this.masterGain);
    hubOsc.start();
    this.freehubOsc = hubOsc;

    // 7. Winter packed-snow / slush tire crunch texture
    const crunchSrc = makeLoopSource();
    this.snowCrunchFilter = ctx.createBiquadFilter();
    this.snowCrunchFilter.type = 'bandpass';
    this.snowCrunchFilter.frequency.value = 980;
    this.snowCrunchFilter.Q.value = 1.9;
    this.snowCrunchGain = ctx.createGain();
    this.snowCrunchGain.gain.value = 0;
    crunchSrc.connect(this.snowCrunchFilter).connect(this.snowCrunchGain).connect(this.masterGain);

    // 8. Resonant Alpine pass wind howl (modulated bandpass sweeping in blizzard gusts)
    const howlSrc = makeLoopSource();
    this.windHowlFilter = ctx.createBiquadFilter();
    this.windHowlFilter.type = 'bandpass';
    this.windHowlFilter.frequency.value = 540;
    this.windHowlFilter.Q.value = 4.6;
    this.windHowlGain = ctx.createGain();
    this.windHowlGain.gain.value = 0;
    howlSrc.connect(this.windHowlFilter).connect(this.windHowlGain).connect(this.masterGain);

    // 9. Deciduous canopy wind-gust leaf rustle (non-winter windy stretches)
    const leafSrc = makeLoopSource();
    this.leafRustleFilter = ctx.createBiquadFilter();
    this.leafRustleFilter.type = 'bandpass';
    this.leafRustleFilter.frequency.value = 2350;
    this.leafRustleFilter.Q.value = 1.6;
    this.leafRustleGain = ctx.createGain();
    this.leafRustleGain.gain.value = 0;
    leafSrc.connect(this.leafRustleFilter).connect(this.leafRustleGain).connect(this.masterGain);

    // 10. Warm summer lowland meadow crickets / cicadas (amplitude-modulated high shimmer)
    const crkOsc = ctx.createOscillator();
    crkOsc.type = 'triangle';
    crkOsc.frequency.value = 4350;
    const crkLfo = ctx.createOscillator();
    crkLfo.type = 'sine';
    crkLfo.frequency.value = 16.5;
    const crkLfoGain = ctx.createGain();
    crkLfoGain.gain.value = 0.0045;
    const crkFilter = ctx.createBiquadFilter();
    crkFilter.type = 'bandpass';
    crkFilter.frequency.value = 4350;
    crkFilter.Q.value = 6.5;
    this.cricketGain = ctx.createGain();
    this.cricketGain.gain.value = 0;
    crkLfo.connect(crkLfoGain).connect(this.cricketGain.gain);
    crkOsc.connect(crkFilter).connect(this.cricketGain).connect(this.masterGain);
    crkOsc.start();
    crkLfo.start();

    this.nextCowbellTime = ctx.currentTime + 4.5;
    this.nextThunderTime = ctx.currentTime + 3.0;
    this.nextBirdTime = ctx.currentTime + 2.8;
    this.nextChurchBellTime = ctx.currentTime + 11.0;
  }

  /** Plays a crisp metallic derailleur / cassette mechanical shift click. */
  public triggerGearShift(direction: -1 | 1): void {
    if (!this.enabled || !this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    const baseFreq = direction > 0 ? 1550 : 1220;
    osc.frequency.setValueAtTime(baseFreq, now);
    osc.frequency.exponentialRampToValueAtTime(420, now + 0.042);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.18, now + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.048);

    osc.connect(gain).connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.055);
  }

  /** Synthesizes a rolling Alpine valley thunder crack + low-pass echo rumble. */
  public triggerThunder(distanceKm = 2.2): void {
    if (!this.enabled || !this.ctx || !this.masterGain) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const distClamped = Math.max(0.4, Math.min(8.0, distanceKm));
    const amp = Math.max(0.08, Math.min(0.42, 0.52 / (0.8 + distClamped * 0.45)));
    const dur = 2.6 + Math.min(2.8, distClamped * 0.45);

    const len = Math.floor(ctx.sampleRate * dur);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const t = i / ctx.sampleRate;
      const white = Math.random() * 2 - 1;
      last = last * 0.88 + white * 0.12;
      const crack = t < 0.22 ? Math.exp(-t * 14) * white * 0.85 : 0;
      const rumble = Math.exp(-t * (1.25 / Math.max(0.8, dur * 0.35))) * (0.72 + 0.28 * Math.sin(t * 7.5 + distClamped));
      data[i] = (crack + last * rumble * 2.2) * amp;
    }

    const src = ctx.createBufferSource();
    src.buffer = buf;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(Math.max(140, 720 - distClamped * 68), now);
    lp.frequency.exponentialRampToValueAtTime(85, now + dur * 0.9);
    src.connect(lp).connect(this.masterGain);
    src.start(now);
  }

  /** Synthesizes a gentle distant Swiss alpine cowbell (Kuhglocke) chime across rural pastures. */
  private playDistantCowbell(now: number): void {
    if (!this.ctx || !this.masterGain) return;
    const fundamental = 390 + Math.random() * 140;
    const partials = [1.0, 1.86, 2.74];
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1450;
    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0.0005, now);
    env.gain.linearRampToValueAtTime(0.036, now + 0.015);
    env.gain.exponentialRampToValueAtTime(0.0004, now + 0.85);
    lp.connect(env).connect(this.masterGain);

    for (let i = 0; i < partials.length; i++) {
      const osc = this.ctx.createOscillator();
      osc.type = i === 0 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(fundamental * partials[i]!, now);
      const pGain = this.ctx.createGain();
      pGain.gain.value = i === 0 ? 0.6 : i === 1 ? 0.28 : 0.12;
      osc.connect(pGain).connect(lp);
      osc.start(now);
      osc.stop(now + 0.9);
    }
  }

  /** Synthesizes melodic spring/summer Swiss woodland songbird chirps (2-3 note FM warble). */
  private playAlpineSongbird(now: number): void {
    if (!this.ctx || !this.masterGain) return;
    const notes = 2 + (Math.random() > 0.55 ? 1 : 0);
    const baseHz = 2400 + Math.random() * 1100;
    for (let i = 0; i < notes; i++) {
      const t0 = now + i * (0.11 + Math.random() * 0.05);
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      const f0 = baseHz * (0.92 + Math.random() * 0.24);
      const f1 = f0 * (Math.random() > 0.45 ? 1.24 : 0.82);
      osc.frequency.setValueAtTime(f0, t0);
      osc.frequency.exponentialRampToValueAtTime(f1, t0 + 0.085);
      gain.gain.setValueAtTime(0.0004, t0);
      gain.gain.linearRampToValueAtTime(0.022, t0 + 0.018);
      gain.gain.exponentialRampToValueAtTime(0.0004, t0 + 0.095);
      osc.connect(gain).connect(this.masterGain);
      osc.start(t0);
      osc.stop(t0 + 0.11);
    }
  }

  /** Synthesizes a distant warm resonant Swiss village church bell chime (bronze bell harmonics). */
  private playVillageChurchBell(now: number): void {
    if (!this.ctx || !this.masterGain) return;
    const strikeCount = Math.random() > 0.5 ? 2 : 1;
    const baseHz = Math.random() > 0.5 ? 349.23 : 293.66; // F4 or D4
    const partials = [0.5, 1.0, 1.19, 1.50, 2.0];
    for (let s = 0; s < strikeCount; s++) {
      const t0 = now + s * 1.85;
      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 1200;
      const env = this.ctx.createGain();
      env.gain.setValueAtTime(0.0004, t0);
      env.gain.linearRampToValueAtTime(0.028, t0 + 0.03);
      env.gain.exponentialRampToValueAtTime(0.0003, t0 + 2.6);
      lp.connect(env).connect(this.masterGain);
      for (let i = 0; i < partials.length; i++) {
        const osc = this.ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(baseHz * partials[i]!, t0);
        const pg = this.ctx.createGain();
        pg.gain.value = i === 1 ? 0.52 : i === 0 ? 0.25 : 0.14 / (i + 1);
        osc.connect(pg).connect(lp);
        osc.start(t0);
        osc.stop(t0 + 2.75);
      }
    }
  }

  public update(input: AudioFrameInput): void {
    if (!this.enabled || !this.ctx || !this.windFilter || !this.windGain || !this.tireFilter || !this.tireGain || !this.wetSprayGain || !this.rainGain) {
      return;
    }

    const now = this.ctx.currentTime;
    const inTunnel = input.structure === 'tunnel';
    const apparentAirMs = Math.max(0, input.speedMs + input.headwindMs);
    const speedFactor = Math.min(1, input.speedMs / 18);

    // Wind rush: scales non-linearly with apparent airspeed
    const windNorm = Math.min(1, apparentAirMs / 24);
    const windTargetGain = Math.pow(windNorm, 1.6) * (inTunnel ? 0.16 : 0.38);
    const windFreq = 220 + windNorm * (inTunnel ? 420 : 1150);
    this.windGain.gain.setTargetAtTime(windTargetGain, now, 0.1);
    this.windFilter.frequency.setTargetAtTime(windFreq, now, 0.1);

    // Tire hum / cobblestone rumble / tunnel acoustic boost
    let surfFreq = 230;
    let surfGainMult = 0.16;
    if (input.surface === 'cobblestone') {
      surfFreq = 115 + speedFactor * 95;
      surfGainMult = 0.42;
    } else if (input.surface === 'gravel') {
      surfFreq = 360 + speedFactor * 220;
      surfGainMult = 0.34;
    } else if (input.surface === 'wood') {
      surfFreq = 155;
      surfGainMult = 0.3;
    }
    if (inTunnel) surfGainMult *= 1.55;

    this.tireFilter.frequency.setTargetAtTime(surfFreq, now, 0.08);
    this.tireGain.gain.setTargetAtTime(speedFactor * surfGainMult, now, 0.08);

    // Wet tire spray hiss
    const sprayTarget = inTunnel ? 0 : speedFactor * input.wetness * 0.24;
    this.wetSprayGain.gain.setTargetAtTime(sprayTarget, now, 0.12);

    // Rain ambience (silenced cleanly inside tunnels/galleries)
    const rainTarget =
      inTunnel || input.structure === 'gallery'
        ? 0
        : Math.min(0.28, input.rainMmH * 0.025);
    this.rainGain.gain.setTargetAtTime(rainTarget, now, 0.18);

    // Spatial rushing Swiss glacial river / alpine stream proximity audio
    if (this.streamGain) {
      const waterProx =
        inTunnel || !Number.isFinite(input.nearestWaterDistM)
          ? 0
          : Math.max(0, 1 - input.nearestWaterDistM / 185);
      this.streamGain.gain.setTargetAtTime(waterProx * waterProx * 0.22, now, 0.25);
    }

    // Authentic freehub ratchet buzz when coasting at speed (cadence == 0)
    if (this.freehubOsc && this.freehubGain) {
      const coasting = input.cadenceRpm < 5 && input.speedMs > 2.2;
      const clickHz = Math.max(24, Math.min(115, input.speedMs * 6.8));
      this.freehubOsc.frequency.setTargetAtTime(clickHz, now, 0.06);
      this.freehubGain.gain.setTargetAtTime(coasting ? 0.048 * Math.min(1, input.speedMs / 10) : 0, now, 0.05);
    }

    const snowDepthM = Math.max(0, input.snowDepthM ?? 0);
    const snowfallCmH = Math.max(0, input.snowfallCmH ?? 0);
    const ambientWindMs = Math.max(0, input.windSpeedMs ?? 0);
    const clearState = input.roadClearState ?? 'dry';

    // Winter packed-snow crunch / slush hiss / icy tire whisper (silenced inside tunnels)
    if (this.snowCrunchGain && this.snowCrunchFilter) {
      let crunchFreq = 980;
      let crunchGain = 0;
      if (!inTunnel && speedFactor > 0.01) {
        if (clearState === 'packed_snow') {
          crunchFreq = 760 + speedFactor * 420 + Math.sin(now * 9.5) * 90;
          crunchGain = speedFactor * 0.24;
        } else if (clearState === 'slush') {
          crunchFreq = 1650 + speedFactor * 680;
          crunchGain = speedFactor * 0.19;
        } else if (clearState === 'black_ice') {
          crunchFreq = 2100 + speedFactor * 350;
          crunchGain = speedFactor * 0.09;
        } else if (clearState === 'damp_salt' && snowDepthM > 0.05) {
          crunchFreq = 1350 + speedFactor * 320;
          crunchGain = speedFactor * 0.08;
        }
      }
      this.snowCrunchFilter.frequency.setTargetAtTime(crunchFreq, now, 0.09);
      this.snowCrunchGain.gain.setTargetAtTime(crunchGain, now, 0.09);
    }

    // Resonant Alpine winter pass wind howl driven by ambient windSpeedMs & gust modulation
    if (this.windHowlGain && this.windHowlFilter) {
      const windIntensity = Math.max(0, Math.min(1, (ambientWindMs - 3.0) / 11.5));
      const gust = 0.72 + 0.28 * Math.sin(now * 0.55) * Math.cos(now * 0.23);
      const winterBoost = snowDepthM > 0.1 || snowfallCmH > 0.2 ? 1.0 : 0.45;
      const howlTarget = inTunnel ? 0 : Math.pow(windIntensity, 1.35) * gust * winterBoost * 0.24;
      const howlFreq = 440 + windIntensity * 340 + Math.sin(now * 0.42) * 115;
      this.windHowlFilter.frequency.setTargetAtTime(howlFreq, now, 0.25);
      this.windHowlGain.gain.setTargetAtTime(howlTarget, now, 0.22);
    }

    // Rolling Alpine thunderstorm distant thunder booms (silenced inside tunnels)
    const lightningRate = Math.max(0, Math.min(1, input.lightningRate ?? 0));
    if (!inTunnel && lightningRate > 0.08 && now >= this.nextThunderTime) {
      this.triggerThunder(1.1 + Math.random() * 3.8);
      this.nextThunderTime = now + (6.5 + Math.random() * 9.5) / Math.max(0.35, lightningRate);
    }

    // Gentle distant Swiss cowbells across daytime alpine pastures (silenced when livestock are sheltered in snow > 0.15m)
    if (
      !inTunnel &&
      snowDepthM <= 0.15 &&
      input.daylight > 0.35 &&
      input.elevationM >= 680 &&
      input.elevationM <= 2050 &&
      now >= this.nextCowbellTime
    ) {
      this.playDistantCowbell(now);
      if (Math.random() > 0.45) {
        this.playDistantCowbell(now + 0.48 + Math.random() * 0.32);
      }
      this.nextCowbellTime = now + 8.5 + Math.random() * 11.0;
    }

    const tempC = input.temperatureC ?? 15;
    const isWinterSeason = input.seasonPhase === 'winter' || snowDepthM > 0.12;

    // Deciduous canopy wind-gust leaf rustle in non-winter breezy rides
    if (this.leafRustleGain && this.leafRustleFilter) {
      const breeze = Math.max(0, Math.min(1, (ambientWindMs - 3.6) / 10.5));
      const gust = 0.65 + 0.35 * Math.sin(now * 0.72 + 1.1);
      const leafTarget =
        inTunnel || isWinterSeason || input.elevationM > 1680 ? 0 : breeze * gust * 0.11;
      this.leafRustleFilter.frequency.setTargetAtTime(1850 + breeze * 1150, now, 0.25);
      this.leafRustleGain.gain.setTargetAtTime(leafTarget, now, 0.25);
    }

    // Warm summer lowland meadow crickets / cicadas (> 16 deg C, < 1250 m, dry)
    if (this.cricketGain) {
      const warmMeadow =
        !inTunnel && !isWinterSeason && input.rainMmH < 0.4 && input.elevationM < 1250 && tempC >= 16 && input.daylight > 0.22;
      const cricketTarget = warmMeadow ? Math.min(0.016, (tempC - 15) * 0.0018) : 0;
      this.cricketGain.gain.setTargetAtTime(cricketTarget, now, 0.4);
    }

    // Spring & summer woodland Alpine songbirds
    if (
      !inTunnel &&
      !isWinterSeason &&
      input.rainMmH < 1.2 &&
      input.daylight > 0.30 &&
      input.elevationM < 1850 &&
      now >= this.nextBirdTime
    ) {
      this.playAlpineSongbird(now);
      this.nextBirdTime = now + 4.8 + Math.random() * 7.5;
    }

    // Distant Swiss village church bell chimes when passing through villages
    if (
      !inTunnel &&
      input.isUrban &&
      input.daylight > 0.15 &&
      now >= this.nextChurchBellTime
    ) {
      this.playVillageChurchBell(now);
      this.nextChurchBellTime = now + 26.0 + Math.random() * 20.0;
    }
  }

  public dispose(): void {
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    if (this.cueCtx) {
      void this.cueCtx.close();
      this.cueCtx = null;
    }
  }
}
