import type { StructureType, SurfaceType } from '@swiss-cycling/shared';

export interface AudioFrameInput {
  speedMs: number;
  headwindMs: number;
  surface: SurfaceType;
  structure: StructureType;
  wetness: number;
  rainMmH: number;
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

  private enabled = false;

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
  }

  public dispose(): void {
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}
