// The effect rack (FX): the kinds of plug-ins 音MAD makers reach
// for — stutter, transient shaper, compressor, EQ, saturation, air, LFO
// filter, bit crusher, chorus, gate, delay, reverb, a width for mono sounds, mid/side width, auto-pan,
// limiter —
// written for this app. One
// chain, fixed order, stereo in place; the same code runs in the AudioWorklet
// (after the voices) and in the file render, so what is heard is what is
// written. Every effect that is off costs nothing.

import { DEFAULT_FX, PATTERN_STEPS, type FxBeats, type FxSettings } from "../instrument/types";
import { softClip } from "./clip";

const TAU = 2 * Math.PI;
const dbToGain = (db: number) => 10 ** (db / 20);
/** exp(dB × this) = the gain of −dB. */
const NEG_DB_LN = -Math.LN10 / 20;

/**
 * Effect settings in the one shape DEFAULT_FX has — its groups and their fields in its order, nothing else (an
 * `auto` mark dropped), arrays copied — so every chain's per-sample reads see the same hidden classes.
 */
export function canonicalFx(fx: FxSettings): FxSettings {
  const out: Record<string, Record<string, unknown>> = {};
  for (const [group, defaults] of Object.entries(DEFAULT_FX) as [keyof FxSettings, Record<string, unknown>][]) {
    const given = (fx[group] ?? {}) as Record<string, unknown>;
    const shaped: Record<string, unknown> = {};
    for (const [key, d] of Object.entries(defaults)) {
      const v = given[key] ?? d;
      shaped[key] = Array.isArray(v) ? [...v] : v;
    }
    out[group] = shaped;
  }
  return out as unknown as FxSettings;
}

// ------------------------------------------------------------ biquad (RBJ cookbook)

/**
 * What the EQ (FxSettings.eq, as the chain runs it) does to a sine at `hz` (dB): its five filters' responses
 * added up (the parts left at 0 dB or out of range skipped, as the chain skips them).
 */
export function eqResponseDb(e: FxSettings["eq"], sampleRate: number, hz: number): number {
  const b = new Biquad();
  let db = 0;
  if (e.lowCutHz > 0) {
    b.set("highpass", Math.max(10, e.lowCutHz), 0.707, 0, sampleRate);
    db += b.responseDb(hz, sampleRate);
  }
  if (e.lowDb !== 0) {
    b.set("lowshelf", e.lowHz, 0.707, e.lowDb, sampleRate);
    db += b.responseDb(hz, sampleRate);
  }
  if (e.midDb !== 0) {
    b.set("peaking", e.midHz, e.midQ, e.midDb, sampleRate);
    db += b.responseDb(hz, sampleRate);
  }
  if ((e.mid2Db ?? 0) !== 0) {
    b.set("peaking", e.mid2Hz ?? 300, e.mid2Q ?? 1, e.mid2Db ?? 0, sampleRate);
    db += b.responseDb(hz, sampleRate);
  }
  if (e.highDb !== 0) {
    b.set("highshelf", e.highHz, 0.707, e.highDb, sampleRate);
    db += b.responseDb(hz, sampleRate);
  }
  if (e.highCutHz < 20000) {
    b.set("lowpass", Math.min(e.highCutHz, sampleRate * 0.45), 0.707, 0, sampleRate);
    db += b.responseDb(hz, sampleRate);
  }
  return db;
}

type BiquadKind = "lowpass" | "highpass" | "lowshelf" | "highshelf" | "peaking";

class Biquad {
  private b0 = 1;
  private b1 = 0;
  private b2 = 0;
  private a1 = 0;
  private a2 = 0;
  // Direct form I state, per channel (plain fields: this runs for every sample of every EQ band).
  private x1L = 0;
  private x2L = 0;
  private y1L = 0;
  private y2L = 0;
  private x1R = 0;
  private x2R = 0;
  private y1R = 0;
  private y2R = 0;

  set(kind: BiquadKind, freq: number, q: number, gainDb: number, sampleRate: number): void {
    const f = Math.min(freq, sampleRate * 0.45);
    const w = (TAU * f) / sampleRate;
    const cos = Math.cos(w);
    const sin = Math.sin(w);
    const A = 10 ** (gainDb / 40);
    const alpha = sin / (2 * q);
    let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
    switch (kind) {
      case "lowpass":
        b0 = (1 - cos) / 2;
        b1 = 1 - cos;
        b2 = b0;
        a0 = 1 + alpha;
        a1 = -2 * cos;
        a2 = 1 - alpha;
        break;
      case "highpass":
        b0 = (1 + cos) / 2;
        b1 = -(1 + cos);
        b2 = b0;
        a0 = 1 + alpha;
        a1 = -2 * cos;
        a2 = 1 - alpha;
        break;
      case "peaking":
        b0 = 1 + alpha * A;
        b1 = -2 * cos;
        b2 = 1 - alpha * A;
        a0 = 1 + alpha / A;
        a1 = -2 * cos;
        a2 = 1 - alpha / A;
        break;
      case "lowshelf": {
        const s = 2 * Math.sqrt(A) * alpha;
        b0 = A * (A + 1 - (A - 1) * cos + s);
        b1 = 2 * A * (A - 1 - (A + 1) * cos);
        b2 = A * (A + 1 - (A - 1) * cos - s);
        a0 = A + 1 + (A - 1) * cos + s;
        a1 = -2 * (A - 1 + (A + 1) * cos);
        a2 = A + 1 + (A - 1) * cos - s;
        break;
      }
      case "highshelf": {
        const s = 2 * Math.sqrt(A) * alpha;
        b0 = A * (A + 1 + (A - 1) * cos + s);
        b1 = -2 * A * (A - 1 + (A + 1) * cos);
        b2 = A * (A + 1 + (A - 1) * cos - s);
        a0 = A + 1 - (A - 1) * cos + s;
        a1 = 2 * (A - 1 - (A + 1) * cos);
        a2 = A + 1 - (A - 1) * cos - s;
        break;
      }
    }
    this.b0 = b0 / a0;
    this.b1 = b1 / a0;
    this.b2 = b2 / a0;
    this.a1 = a1 / a0;
    this.a2 = a2 / a0;
  }

  /** The right channel's state from the left's (they ran as one while both carried the same sound). */
  mirror(): void {
    this.x1R = this.x1L;
    this.x2R = this.x2L;
    this.y1R = this.y1L;
    this.y2R = this.y2L;
  }

  reset(): void {
    this.x1L = this.x2L = this.y1L = this.y2L = 0;
    this.x1R = this.x2R = this.y1R = this.y2R = 0;
  }

  /** How much it lifts or cuts a sine at `hz` (dB). */
  responseDb(hz: number, sampleRate: number): number {
    const w = (TAU * hz) / sampleRate;
    const c1 = Math.cos(w);
    const s1 = Math.sin(w);
    const c2 = Math.cos(2 * w);
    const s2 = Math.sin(2 * w);
    const nr = this.b0 + this.b1 * c1 + this.b2 * c2;
    const ni = -(this.b1 * s1 + this.b2 * s2);
    const dr = 1 + this.a1 * c1 + this.a2 * c2;
    const di = -(this.a1 * s1 + this.a2 * s2);
    return 10 * Math.log10((nr * nr + ni * ni) / Math.max(1e-30, dr * dr + di * di));
  }

  tick(x: number, ch: number): number {
    if (ch === 0) {
      const y = this.b0 * x + this.b1 * this.x1L + this.b2 * this.x2L - this.a1 * this.y1L - this.a2 * this.y2L;
      this.x2L = this.x1L;
      this.x1L = x;
      this.y2L = this.y1L;
      this.y1L = y;
      return y;
    }
    const y = this.b0 * x + this.b1 * this.x1R + this.b2 * this.x2R - this.a1 * this.y1R - this.a2 * this.y2R;
    this.x2R = this.x1R;
    this.x1R = x;
    this.y2R = this.y1R;
    this.y1R = y;
    return y;
  }
}

// ------------------------------------------------------------ the chain

/** Output samples per LFO coefficient update for the filter. */
const FILTER_UPDATE = 16;
const LIMITER_LOOKAHEAD_SEC = 0.002;
const CHORUS_BASE_MS = 12;
const CHORUS_MAX_MS = 40;
/** モノラルを広げる: the longest its side may lag (ms). */
const SPREAD_MAX_MS = 30;
/** The reverb combs' mean loop time (Freeverb's tunings, at 44.1 kHz). */
const REVERB_LOOP_SEC = 1375 / 44100;
/** The longest an effect tail is waited for (a delay fed back near the top). */
const MAX_TAIL_SEC = 20;
/** What the stutter keeps of the input (seconds): a slice of half a beat at 30 BPM. */
const STUTTER_SEC = 1.2;
/** How long the beat-led ducking takes to go down (seconds). */
const DUCK_ATTACK_SEC = 0.008;
/** The stutter's crossfade at each repeat's ends and in and out of a run (seconds), against clicks. */
const STUTTER_FADE_SEC = 0.002;

export class FxChain {
  private readonly sampleRate: number;
  private fx: FxSettings | null = null;
  /** The reverb gives only the room, none of what came in (the song's shared room, fed by the tracks' sends). */
  reverbWetOnly = false;
  /** Both channels have carried the same sound since the last reset (see process). */
  private twin = true;
  private bpm = 120;
  /**
   * Where the song is, in beats (the gate and the stutter follow its bars). The player sets it every block; on
   * its own (the keyboard, nothing playing) it runs on from where it was.
   */
  private beat = 0;

  // stutter
  private stutterBuf: [Float32Array, Float32Array] | null = null;
  private stutterWrite = 0;
  /** The run under way: where its slice starts in the buffer, and how far into it the output is (samples); -1: none. */
  private stutterFrom = -1;
  private stutterPos = 0;
  /** Whether a run is under way (on its marked steps). */
  private stutterRunning = false;
  /** 0 = the input as it is … 1 = the repeats (moved smoothly). */
  private stutterMix = 0;

  // gate
  private gateLevel = 1;

  // sidechain: the key (another track's level, per sample of this block, from the player), and how far down it holds
  // the sound (0–1, following the key with a quick attack and the release)
  private duckKey: Float32Array | null = null;
  private duckEnv = 0;

  // transient shaper
  /** Peak-hold level (instant attack): the waveform's envelope, smooth enough to compare. */
  private envFast = 0;
  /** The same level followed slowly: it lags behind on an attack, and that lag is the transient. */
  private envSlow = 0;
  private readonly tFastRel: number;
  private readonly tSlowAtk: number;
  private readonly tSlowRel: number;

  // EQ
  private readonly eqLowCut = new Biquad();
  private readonly eqLow = new Biquad();
  private readonly eqMid = new Biquad();
  private readonly eqMid2 = new Biquad();
  private readonly eqHigh = new Biquad();
  private readonly eqHighCut = new Biquad();

  // saturation: DC blocker after the asymmetric curve
  private dcX = [0, 0];
  private dcY = [0, 0];
  private readonly dcR: number;
  /** ステレオ幅 from a frequency up: the side's lows (a one-pole low pass). */
  private widthLow = 0;
  /** モノラルを広げる: the mid's high pass (its state and the sample before), and the line the side is read from. */
  private spreadHp = 0;
  private spreadPrev = 0;
  private readonly spreadBuf: Float32Array;
  private spreadWrite = 0;

  // air
  private readonly airShelf = new Biquad();
  private readonly airBand = new Biquad();

  // filter (TPT state-variable filter)
  private svfIc1 = [0, 0];
  private svfIc2 = [0, 0];
  private filterPhase = 0;
  private filterCountdown = 0;
  private svfG = 0;
  private svfK = 1;

  // crusher
  private crushHold = [0, 0];
  private crushCount = 0;

  // chorus
  private readonly chorusBuf: [Float32Array, Float32Array];
  private chorusWrite = 0;
  private chorusPhase = 0;

  // auto-pan
  private panPhase = 0;

  // compressor (the gain reduction in dB, smoothed)
  private compGr = 0;

  // delay (allocated when first turned on)
  private delayBuf: [Float32Array, Float32Array] | null = null;
  private delayWrite = 0;
  private delayLp = [0, 0];

  // reverb (Freeverb: 8 parallel combs and 4 allpasses per side; allocated when first turned on)
  private revCombs: { buf: Float32Array; at: number; store: number }[][] | null = null;
  private revAll: { buf: Float32Array; at: number }[][] | null = null;
  private revPre: [Float32Array, Float32Array] | null = null;
  private revPreAt = 0;

  // limiter
  private readonly limDelay: [Float32Array, Float32Array];
  private readonly limLookahead: number;
  private limWrite = 0;
  private limGain = 1;
  /** Required gain per delayed sample, and a monotonic deque of its window minimum. */
  private readonly limReq: Float32Array;
  private readonly dequeIdx: Int32Array;
  private dqHead = 0;
  private dqTail = 0;
  private limCount = 0;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    const coef = (sec: number) => Math.exp(-1 / Math.max(1, sec * sampleRate));
    this.tFastRel = coef(0.02);
    this.tSlowAtk = coef(0.025);
    this.tSlowRel = coef(0.06);
    this.dcR = coef(1 / (TAU * 10)); // ≈ 10 Hz high-pass
    const chorusLength = Math.ceil((CHORUS_MAX_MS / 1000) * sampleRate) + 4;
    this.chorusBuf = [new Float32Array(chorusLength), new Float32Array(chorusLength)];
    this.spreadBuf = new Float32Array(Math.ceil((SPREAD_MAX_MS / 1000) * sampleRate) + 2);
    this.limLookahead = Math.max(1, Math.round(LIMITER_LOOKAHEAD_SEC * sampleRate));
    this.limDelay = [new Float32Array(this.limLookahead + 1), new Float32Array(this.limLookahead + 1)];
    this.limReq = new Float32Array(this.limLookahead + 1).fill(1);
    this.dequeIdx = new Int32Array(this.limLookahead + 2);
  }

  /** Samples of delay the chain adds (the limiter's look-ahead), so a render can line itself up. */
  get latency(): number {
    return this.fx?.limiter.on ? this.limLookahead : 0;
  }

  /** Whether anything is on (nothing to do otherwise). */
  get active(): boolean {
    const fx = this.fx;
    if (!fx) return false;
    return fx.stutter.on || fx.gate.on || fx.duck.on || fx.transient.on || fx.compressor.on || fx.eq.on || fx.saturation.on || fx.air.on || fx.filter.on || fx.crush.on || fx.chorus.on || fx.delay.on || fx.reverb.on || fx.spread.on || fx.width.on || fx.pan.on || fx.clip.on || fx.limiter.on;
  }

  /**
   * How long the chain may go on sounding after its input falls silent (seconds): the delay's repeats
   * down to -60 dB, the reverb's tail. A render (and the mixer) waits that long before stopping.
   */
  static tailSec(fx: FxSettings | null, bpm: number): number {
    if (!fx) return 0;
    let tail = 0;
    if (fx.delay.on && fx.delay.mix > 0) {
      const step = (fx.delay.beats * 60) / Math.max(1, bpm);
      const repeats = fx.delay.feedback > 0.01 ? Math.log(0.001) / Math.log(fx.delay.feedback) : 1;
      tail = Math.max(tail, step * (repeats + 1));
    }
    if (fx.reverb.on && fx.reverb.mix > 0) {
      // The combs (about 30 ms around) keep `feedback` of the sound each pass: -60 dB after
      // ln(0.001) / ln(feedback) passes; the allpasses smear it a little longer.
      const feedback = 0.7 + 0.28 * fx.reverb.size;
      tail = Math.max(tail, 1.3 * REVERB_LOOP_SEC * (Math.log(0.001) / Math.log(feedback)) + fx.reverb.preDelayMs / 1000 + 0.2);
    }
    return Math.min(MAX_TAIL_SEC, tail);
  }

  /** Whether the chain turns mono into stereo (a mono material then needs two channels). */
  static makesStereo(fx: FxSettings): boolean {
    return (fx.chorus.on && fx.chorus.mix > 0) || (fx.spread.on && fx.spread.amount > 0) || (fx.pan.on && fx.pan.depth > 0) || (fx.reverb.on && fx.reverb.mix > 0) || (fx.delay.on && fx.delay.pingPong && fx.delay.mix > 0);
  }

  /** The delay's buffers (4 s: two beats at 30 BPM), made when the delay is first turned on. */
  private ensureDelay(): [Float32Array, Float32Array] {
    if (!this.delayBuf) {
      const n = Math.ceil(4 * this.sampleRate) + 4;
      this.delayBuf = [new Float32Array(n), new Float32Array(n)];
    }
    return this.delayBuf;
  }

  /** The reverb's combs and allpasses (Freeverb's tunings, scaled to the rate; the right side a little longer). */
  private ensureReverb(): void {
    if (this.revCombs) return;
    const scale = this.sampleRate / 44100;
    const combs = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
    const alls = [556, 441, 341, 225];
    const spread = 23;
    this.revCombs = [0, 1].map((side) => combs.map((n) => ({ buf: new Float32Array(Math.round((n + side * spread) * scale)), at: 0, store: 0 })));
    this.revAll = [0, 1].map((side) => alls.map((n) => ({ buf: new Float32Array(Math.round((n + side * spread) * scale)), at: 0 })));
    const pre = Math.ceil(0.2 * this.sampleRate) + 2;
    this.revPre = [new Float32Array(pre), new Float32Array(pre)];
  }

  private clearEchoes(): void {
    if (this.delayBuf) for (const b of this.delayBuf) b.fill(0);
    this.delayLp.fill(0);
    if (this.revCombs) for (const side of this.revCombs) for (const c of side) {
      c.buf.fill(0);
      c.store = 0;
    }
    if (this.revAll) for (const side of this.revAll) for (const a of side) a.buf.fill(0);
    if (this.revPre) for (const b of this.revPre) b.fill(0);
    this.compGr = 0;
  }

  setTempo(bpm: number): void {
    if (Number.isFinite(bpm) && bpm > 0) this.bpm = bpm;
  }

  /** The sidechain's key for the next block: another track's level per sample (null: it is silent, or gone). */
  setKey(key: Float32Array | null): void {
    this.duckKey = key;
  }

  /** Where the song is (beats) at the start of the next block: the gate and the stutter keep to its bars. */
  setBeat(beat: number): void {
    if (Number.isFinite(beat)) this.beat = beat;
  }

  set(settings: FxSettings): void {
    const was = this.fx;
    // (One shape for every chain: process() reads these per sample, and settings of many shapes — an `auto` mark on
    // some, keys in another order on others — made those reads megamorphic: a whole song rendered 20× slower.)
    const fx = canonicalFx(settings);
    this.fx = fx;
    const sr = this.sampleRate;
    const e = fx.eq;
    this.eqLowCut.set("highpass", Math.max(10, e.lowCutHz), 0.707, 0, sr);
    this.eqLow.set("lowshelf", e.lowHz, 0.707, e.lowDb, sr);
    this.eqMid.set("peaking", e.midHz, e.midQ, e.midDb, sr);
    this.eqMid2.set("peaking", e.mid2Hz ?? 300, e.mid2Q ?? 1, e.mid2Db ?? 0, sr);
    this.eqHigh.set("highshelf", e.highHz, 0.707, e.highDb, sr);
    this.eqHighCut.set("lowpass", Math.min(e.highCutHz, sr * 0.45), 0.707, 0, sr);
    this.airShelf.set("highshelf", 9000, 0.707, fx.air.amount * 8, sr);
    this.airBand.set("highpass", 5000, 0.707, 0, sr);
    // Effects switched on start clean.
    if (!was || (!was.filter.on && fx.filter.on)) {
      this.svfIc1.fill(0);
      this.svfIc2.fill(0);
    }
    if (!was || (!was.chorus.on && fx.chorus.on)) for (const b of this.chorusBuf) b.fill(0);
    if (!was || (!was.spread.on && fx.spread.on)) this.clearSpread();
    if (!was || (!was.limiter.on && fx.limiter.on)) this.resetLimiter();
    if (fx.delay.on) this.ensureDelay();
    if (fx.reverb.on) this.ensureReverb();
    // Echoes switched on start clean.
    if (was && ((!was.delay.on && fx.delay.on) || (!was.reverb.on && fx.reverb.on))) this.clearEchoes();
    this.filterCountdown = 0;
  }

  /** Back to silence (a new note in a render, a song starting). The LFOs restart at their beginning. */
  reset(): void {
    this.twin = true;
    this.envFast = this.envSlow = 0;
    for (const b of [this.eqLowCut, this.eqLow, this.eqMid, this.eqMid2, this.eqHigh, this.eqHighCut, this.airShelf, this.airBand]) b.reset();
    this.dcX.fill(0);
    this.dcY.fill(0);
    this.svfIc1.fill(0);
    this.svfIc2.fill(0);
    this.filterPhase = 0;
    this.filterCountdown = 0;
    this.crushHold.fill(0);
    this.crushCount = 0;
    for (const b of this.chorusBuf) b.fill(0);
    this.chorusWrite = 0;
    this.chorusPhase = 0;
    this.clearSpread();
    this.panPhase = 0;
    this.clearEchoes();
    this.resetLimiter();
    this.beat = 0;
    if (this.stutterBuf) for (const b of this.stutterBuf) b.fill(0);
    this.stutterFrom = -1;
    this.stutterRunning = false;
    this.stutterMix = 0;
    this.gateLevel = 1;
    this.duckEnv = 0;
  }

  private resetLimiter(): void {
    for (const b of this.limDelay) b.fill(0);
    this.limReq.fill(1);
    this.limWrite = 0;
    this.limGain = 1;
    this.dqHead = this.dqTail = 0;
    this.limCount = 0;
  }

  private clearSpread(): void {
    this.spreadBuf.fill(0);
    this.spreadHp = 0;
    this.spreadPrev = 0;
    this.spreadWrite = 0;
  }

  /** Processes `frames` samples in place. `right` may be the same array as `left` (mono: the stereo effects then fold back to mono). */
  process(left: Float32Array, right: Float32Array, frames: number): void {
    const fx = this.fx;
    if (!fx || !this.active) return;
    const mono = left === right;
    // A mono sound on two channels (most materials): the per-channel effects (EQ, saturation, air, filter — all
    // before anything widens it) run once and serve both. Exact while the two sides have always been the same
    // since the last reset; the first block that differs gives the right side its own state back.
    let twin = this.twin && !mono;
    if (twin) {
      for (let i = 0; i < frames; i++) {
        if (left[i] !== right[i]) {
          twin = false;
          break;
        }
      }
      if (!twin) {
        this.twin = false;
        for (const b of [this.eqLowCut, this.eqLow, this.eqMid, this.eqMid2, this.eqHigh, this.eqHighCut, this.airShelf, this.airBand]) b.mirror();
        this.dcX[1] = this.dcX[0];
        this.dcY[1] = this.dcY[0];
        this.svfIc1[1] = this.svfIc1[0];
        this.svfIc2[1] = this.svfIc2[0];
      }
    }
    const chans = mono || twin ? 1 : 2;
    const sr = this.sampleRate;
    const beatHz = (beats: FxBeats) => this.bpm / 60 / beats;

    // Per-block constants.
    const tAtk = dbToGain(fx.transient.attackDb);
    const tSus = dbToGain(fx.transient.sustainDb);
    const tAtkLn = Math.log(tAtk);
    const tSusLn = Math.log(tSus);
    const drive = 1 + fx.saturation.drive * 14;
    const bias = 0.2 * fx.saturation.drive;
    const satNorm = 1 / Math.tanh(drive);
    const tanhBias = Math.tanh(bias);
    const airExcite = fx.air.amount * 0.25;
    const crushLevels = 2 ** (fx.crush.bits - 1);
    const chorusDepth = (fx.chorus.depthMs / 1000) * sr;
    const chorusBase = (CHORUS_BASE_MS / 1000) * sr;
    const chorusStep = fx.chorus.rateHz / sr;
    const chorusLen = this.chorusBuf[0].length;
    // (A one-pole high pass on the mid: at 0 Hz its coefficient is 1 and it passes everything.)
    const spreadA = 1 / (1 + (TAU * fx.spread.fromHz) / sr);
    const spreadLen = this.spreadBuf.length;
    const spreadDelay = Math.max(1, Math.min(spreadLen - 1, Math.round((fx.spread.ms / 1000) * sr)));
    const spreadGain = fx.spread.amount;
    const sideGain = fx.width.side;
    const widthK = fx.width.fromHz > 0 ? 1 - Math.exp((-TAU * fx.width.fromHz) / sr) : 0;
    const midGain = dbToGain(fx.width.midDb);
    const panStep = beatHz(fx.pan.beats) / sr;
    const filterStep = beatHz(fx.filter.lfoBeats) / sr;
    const compAtk = Math.exp(-1 / Math.max(1, (fx.compressor.attackMs / 1000) * sr));
    const compRel = Math.exp(-1 / Math.max(1, (fx.compressor.releaseMs / 1000) * sr));
    const compSlope = 1 - 1 / Math.max(1, fx.compressor.ratio);
    const compMakeup = dbToGain(fx.compressor.makeupDb);
    const compThreshold = dbToGain(fx.compressor.thresholdDb);
    const delayBuf = fx.delay.on ? this.ensureDelay() : null;
    const delayLen = delayBuf ? delayBuf[0].length : 1;
    const delaySamples = Math.min(delayLen - 2, Math.max(1, ((fx.delay.beats * 60) / this.bpm) * sr));
    const delayLpA = Math.exp((-TAU * Math.min(fx.delay.highCutHz, sr * 0.45)) / sr);
    if (fx.reverb.on) this.ensureReverb();
    const revFeedback = 0.7 + 0.28 * fx.reverb.size;
    const revDamp = fx.reverb.damping * 0.4;
    const revKeep = 1 - revDamp;
    const reverbOn = fx.reverb.on;
    const wetOnly = this.reverbWetOnly;
    const revCombs = this.revCombs;
    const revAll = this.revAll;
    const revPreSamples = Math.min((this.revPre?.[0].length ?? 2) - 1, Math.round((fx.reverb.preDelayMs / 1000) * sr));
    const clipKnee = dbToGain(fx.clip.thresholdDb);
    const limIn = dbToGain(fx.limiter.gainDb);
    const ceiling = dbToGain(fx.limiter.ceilingDb);
    const limRelease = Math.exp(-1 / Math.max(1, (fx.limiter.releaseMs / 1000) * sr));
    const limAttack = Math.exp(-1 / Math.max(1, this.limLookahead / 3));
    // The song's beats, sample by sample (the gate and the stutter).
    const beatStep = this.bpm / 60 / sr;
    let beat = this.beat;
    const stutter = fx.stutter;
    if (stutter.on && !this.stutterBuf) this.stutterBuf = [new Float32Array(Math.ceil(STUTTER_SEC * sr)), new Float32Array(Math.ceil(STUTTER_SEC * sr))];
    const stutBuf = this.stutterBuf;
    const stutLen = stutBuf ? stutBuf[0].length : 1;
    const slice = Math.max(16, Math.min(stutLen - 2, Math.round(((stutter.sliceBeats * 60) / this.bpm) * sr)));
    const stutFade = Math.max(1, Math.round(STUTTER_FADE_SEC * sr));
    const stutMixStep = 1 / stutFade;
    const stutKeep = 1 - stutter.fade;
    const gate = fx.gate;
    const gateCoef = Math.exp(-1 / Math.max(1, (gate.smoothMs / 1000) * sr));
    const duck = fx.duck;
    const duckByBeat = duck.source === "beat";
    const duckKey = this.duckKey;
    const duckAtt = Math.exp(-1 / Math.max(1, 0.001 * sr));
    const duckRel = Math.exp(-1 / Math.max(1, (duck.releaseMs / 1000) * sr));
    const duckThr = dbToGain(duck.thresholdDb);
    const duckReleaseSec = duck.releaseMs / 1000;
    // (The gain at full depth as a natural log: exp(ln × amount) is the dB scaled by the amount.)
    const duckLn = (duck.depthDb / 20) * Math.LN10;
    const secPerBeat = 60 / this.bpm;

    for (let i = 0; i < frames; i++) {
      let l = left[i];
      let r = mono ? l : right[i];

      if (stutter.on && stutBuf) {
        // The input is always kept; on a marked step the output turns to the slice that began the run, over and over.
        const w = this.stutterWrite;
        stutBuf[0][w] = l;
        stutBuf[1][w] = r;
        this.stutterWrite = (w + 1) % stutLen;
        const step = Math.floor(beat / stutter.stepBeats + 1e-9);
        const marked = stutter.steps[((step % PATTERN_STEPS) + PATTERN_STEPS) % PATTERN_STEPS];
        // A run starts on a marked step (its slice is what comes in from now on: the first repeat is heard as it is
        // written) and goes on over the marked steps that follow; after it, the repeats fade out into the input.
        if (marked && !this.stutterRunning) {
          this.stutterRunning = true;
          this.stutterFrom = w;
          this.stutterPos = 0;
        } else if (!marked) this.stutterRunning = false;
        this.stutterMix += Math.max(-stutMixStep, Math.min(stutMixStep, (this.stutterRunning ? 1 : 0) - this.stutterMix));
        if (this.stutterMix > 0 && this.stutterFrom >= 0) {
          const pos = this.stutterPos++;
          const inSlice = pos % slice;
          const repeat = Math.floor(pos / slice);
          const at = (this.stutterFrom + inSlice) % stutLen;
          // Each repeat after the first faded in and out at its ends, and quieter by `fade` than the one before.
          const g = (repeat === 0 ? 1 : Math.min(1, (inSlice + 1) / stutFade, (slice - inSlice) / stutFade)) * stutKeep ** repeat;
          const m = this.stutterMix;
          l = l * (1 - m) + stutBuf[0][at] * g * m;
          r = r * (1 - m) + stutBuf[1][at] * g * m;
        } else if (!this.stutterRunning) this.stutterFrom = -1;
      }

      if (fx.transient.on) {
        const level = Math.max(Math.abs(l), Math.abs(r));
        this.envFast = Math.max(level, this.tFastRel * this.envFast);
        const e = this.envFast;
        this.envSlow = e > this.envSlow ? this.tSlowAtk * this.envSlow + (1 - this.tSlowAtk) * e : this.tSlowRel * this.envSlow + (1 - this.tSlowRel) * e;
        // How much of the level right now is attack (the fast follower running ahead of the slow one).
        const t = this.envFast > 1e-6 ? Math.max(0, Math.min(1, (this.envFast - this.envSlow) / this.envFast)) : 0;
        // (tAtk^t × tSus^(1−t), as one exponential.)
        const g = Math.exp(tAtkLn * t + tSusLn * (1 - t));
        l *= g;
        r *= g;
      }

      if (fx.compressor.on) {
        // Linked stereo: the louder side sets the gain; the reduction (dB) follows with its attack / release.
        const level = Math.max(Math.abs(l), Math.abs(r));
        // (Under the threshold nothing is wanted: no logarithm for it; and no power once the reduction has let go.)
        const want = level > compThreshold ? (20 * Math.log10(level) - fx.compressor.thresholdDb) * compSlope : 0;
        this.compGr = want > this.compGr ? compAtk * this.compGr + (1 - compAtk) * want : compRel * this.compGr + (1 - compRel) * want;
        const g = (this.compGr > 1e-4 ? Math.exp(this.compGr * NEG_DB_LN) : 1) * compMakeup;
        l *= g;
        r *= g;
      }

      if (fx.eq.on) {
        const e = fx.eq;
        for (let ch = 0; ch < chans; ch++) {
          let x = ch === 0 ? l : r;
          if (e.lowCutHz > 0) x = this.eqLowCut.tick(x, ch);
          if (e.lowDb !== 0) x = this.eqLow.tick(x, ch);
          if (e.midDb !== 0) x = this.eqMid.tick(x, ch);
          if (e.mid2Db !== 0) x = this.eqMid2.tick(x, ch);
          if (e.highDb !== 0) x = this.eqHigh.tick(x, ch);
          if (e.highCutHz < 20000) x = this.eqHighCut.tick(x, ch);
          if (ch === 0) l = x;
          else r = x;
        }
        if (chans === 1) r = l;
      }

      if (fx.saturation.on) {
        for (let ch = 0; ch < chans; ch++) {
          const x = ch === 0 ? l : r;
          // Asymmetric soft curve (even harmonics, like a triode), then the DC it leaves is taken out.
          const wet = (Math.tanh(drive * x + bias) - tanhBias) * satNorm;
          const y = wet - this.dcX[ch] + this.dcR * this.dcY[ch];
          this.dcX[ch] = wet;
          this.dcY[ch] = y;
          const out = x + (y - x) * fx.saturation.mix;
          if (ch === 0) l = out;
          else r = out;
        }
        if (chans === 1) r = l;
      }

      if (fx.air.on) {
        for (let ch = 0; ch < chans; ch++) {
          const x = ch === 0 ? l : r;
          const top = this.airBand.tick(x, ch);
          const out = this.airShelf.tick(x, ch) + Math.tanh(top * 3) * airExcite;
          if (ch === 0) l = out;
          else r = out;
        }
        if (chans === 1) r = l;
      }

      if (fx.filter.on) {
        const f = fx.filter;
        if (this.filterCountdown-- <= 0) {
          this.filterCountdown = FILTER_UPDATE - 1;
          const lfo = f.lfoOctaves > 0 ? Math.sin(TAU * this.filterPhase) : 0;
          const cutoff = Math.min(sr * 0.45, Math.max(20, f.cutoffHz * 2 ** (f.lfoOctaves * lfo)));
          this.svfG = Math.tan((Math.PI * cutoff) / sr);
          this.svfK = 2 - 1.9 * f.resonance; // 1/Q: 2 (none) … 0.1 (ringing)
        }
        this.filterPhase += filterStep;
        if (this.filterPhase >= 1) this.filterPhase -= 1;
        const g = this.svfG;
        const k = this.svfK;
        const a1 = 1 / (1 + g * (g + k));
        const a2 = g * a1;
        const a3 = g * a2;
        for (let ch = 0; ch < chans; ch++) {
          const x = ch === 0 ? l : r;
          const v3 = x - this.svfIc2[ch];
          const v1 = a1 * this.svfIc1[ch] + a2 * v3;
          const v2 = this.svfIc2[ch] + a2 * this.svfIc1[ch] + a3 * v3;
          this.svfIc1[ch] = 2 * v1 - this.svfIc1[ch];
          this.svfIc2[ch] = 2 * v2 - this.svfIc2[ch];
          const out = f.type === "lowpass" ? v2 : f.type === "bandpass" ? v1 * k : x - k * v1 - v2;
          if (ch === 0) l = out;
          else r = out;
        }
        if (chans === 1) r = l;
      }

      if (fx.crush.on) {
        if (this.crushCount-- <= 0) {
          this.crushCount = fx.crush.downsample - 1;
          this.crushHold[0] = Math.round(l * crushLevels) / crushLevels;
          this.crushHold[1] = Math.round(r * crushLevels) / crushLevels;
        }
        l += (this.crushHold[0] - l) * fx.crush.mix;
        r += (this.crushHold[1] - r) * fx.crush.mix;
      }

      if (fx.chorus.on) {
        const w = this.chorusWrite;
        this.chorusBuf[0][w] = l;
        this.chorusBuf[1][w] = mono ? l : r;
        this.chorusWrite = (w + 1) % chorusLen;
        // Two voices per side, LFOs a quarter cycle apart; the right side runs opposite to the left.
        let wetL = 0;
        let wetR = 0;
        // (sin(φ + ½) = −sin φ and a quarter on is the cosine: one sine and one cosine serve all four.)
        const sn = Math.sin(TAU * this.chorusPhase);
        const cs = Math.cos(TAU * this.chorusPhase);
        for (let v = 0; v < 2; v++) {
          const s = v === 0 ? sn : cs;
          const dl = chorusBase * (1 + 0.3 * v) + chorusDepth * (0.5 + 0.5 * s);
          const dr = chorusBase * (1 + 0.3 * v) + chorusDepth * (0.5 - 0.5 * s);
          wetL += readDelay(this.chorusBuf[0], w, dl, chorusLen);
          wetR += readDelay(this.chorusBuf[1], w, dr, chorusLen);
        }
        this.chorusPhase += chorusStep;
        if (this.chorusPhase >= 1) this.chorusPhase -= 1;
        const m = fx.chorus.mix;
        l = l * (1 - m * 0.5) + wetL * 0.5 * m;
        r = r * (1 - m * 0.5) + wetR * 0.5 * m;
      }

      if (gate.on) {
        // The pattern step under this sample: open (1) or down by the depth, the edges smoothed.
        const step = Math.floor(beat / gate.stepBeats + 1e-9);
        const open = gate.steps[((step % PATTERN_STEPS) + PATTERN_STEPS) % PATTERN_STEPS];
        const target = open ? 1 : 1 - gate.depth;
        this.gateLevel = target + (this.gateLevel - target) * gateCoef;
        l *= this.gateLevel;
        r *= this.gateLevel;
      }

      if (fx.delay.on && delayBuf) {
        const d = fx.delay;
        const w = this.delayWrite;
        const echoL = readDelay(delayBuf[0], w, delaySamples, delayLen);
        const echoR = readDelay(delayBuf[1], w, delaySamples, delayLen);
        // The repeats get darker (a one-pole low-pass in the loop).
        this.delayLp[0] = echoL + (this.delayLp[0] - echoL) * delayLpA;
        this.delayLp[1] = echoR + (this.delayLp[1] - echoR) * delayLpA;
        const inL = mono ? (l + r) / 2 : l;
        const inR = mono ? inL : r;
        if (d.pingPong) {
          // The input enters on the left; each repeat crosses to the other side.
          delayBuf[0][w] = (inL + inR) / 2 + this.delayLp[1] * d.feedback;
          delayBuf[1][w] = this.delayLp[0] * d.feedback;
        } else {
          delayBuf[0][w] = inL + this.delayLp[0] * d.feedback;
          delayBuf[1][w] = inR + this.delayLp[1] * d.feedback;
        }
        this.delayWrite = (w + 1) % delayLen;
        l += echoL * d.mix;
        r += echoR * d.mix;
      }

      if (reverbOn && revCombs && revAll && this.revPre) {
        const v = fx.reverb;
        // Pre-delay, then 8 damped combs in parallel and 4 allpasses in series, per side (Freeverb).
        const pre = this.revPre;
        const pw = this.revPreAt;
        pre[0][pw] = (l + r) * 0.5 * 0.015 * 2;
        pre[1][pw] = pre[0][pw];
        const pr = (pw - revPreSamples + pre[0].length) % pre[0].length;
        this.revPreAt = (pw + 1) % pre[0].length;
        let outL = 0;
        let outR = 0;
        for (let side = 0; side < 2; side++) {
          const input = pre[side][pr];
          let acc = 0;
          // (Indexed loops, the buffer and its place in locals, a wrap by comparison: this is the chain's hottest loop.)
          const combs = revCombs[side];
          for (let c = 0; c < combs.length; c++) {
            const comb = combs[c];
            const buf = comb.buf;
            const at = comb.at;
            const y = buf[at];
            const store = y * revKeep + comb.store * revDamp;
            comb.store = store;
            buf[at] = input + store * revFeedback;
            comb.at = at + 1 === buf.length ? 0 : at + 1;
            acc += y;
          }
          const alls = revAll[side];
          for (let c = 0; c < alls.length; c++) {
            const ap = alls[c];
            const buf = ap.buf;
            const at = ap.at;
            const b = buf[at];
            buf[at] = acc + b * 0.5;
            acc = b - acc;
            ap.at = at + 1 === buf.length ? 0 : at + 1;
          }
          if (side === 0) outL = acc;
          else outR = acc;
        }
        if (wetOnly) {
          // (The shared room: what comes in is what the tracks sent; only the room goes out.)
          l = outL * v.mix * 3;
          r = outR * v.mix * 3;
        } else {
          l = l * (1 - v.mix * 0.5) + outL * v.mix * 3;
          r = r * (1 - v.mix * 0.5) + outR * v.mix * 3;
        }
      }

      if (fx.spread.on) {
        // The mid, high-passed and late, as a side: + on the left, − on the right — summed, the two give the input.
        const m = (l + r) / 2;
        this.spreadHp = spreadA * (this.spreadHp + m - this.spreadPrev);
        this.spreadPrev = m;
        const w = this.spreadWrite;
        this.spreadBuf[w] = this.spreadHp;
        const s = this.spreadBuf[w >= spreadDelay ? w - spreadDelay : w - spreadDelay + spreadLen] * spreadGain;
        this.spreadWrite = w + 1 === spreadLen ? 0 : w + 1;
        l += s;
        r -= s;
      }

      if (fx.width.on) {
        const mid = ((l + r) / 2) * midGain;
        // (From a frequency up: the side under it — a one-pole low pass — stays as it is, the rest takes the gain.)
        const raw = (l - r) / 2;
        this.widthLow += widthK * (raw - this.widthLow);
        const side = widthK > 0 ? this.widthLow + (raw - this.widthLow) * sideGain : raw * sideGain;
        l = mid + side;
        r = mid - side;
      }

      if (fx.pan.on) {
        // Equal-power pan swinging with the LFO.
        const pos = fx.pan.depth * Math.sin(TAU * this.panPhase); // −1 … 1
        const angle = ((pos + 1) * Math.PI) / 4;
        const gl = Math.cos(angle) * Math.SQRT2;
        const gr = Math.sin(angle) * Math.SQRT2;
        l *= gl;
        r *= gr;
        this.panPhase += panStep;
        if (this.panPhase >= 1) this.panPhase -= 1;
      }

      if (fx.clip.on) {
        l = softClip(l, clipKnee);
        r = softClip(r, clipKnee);
      }

      if (duck.on) {
        // How far down, 0–1: on the beat, a quick dip that recovers over the release (the curve of a pump);
        // from a key, all the way while the key is past the threshold (in within 1 ms), letting go over the release
        // once it falls under it — so the release is the release, however loud the key was.
        let amount: number;
        if (duckByBeat) {
          const since = (((beat % duck.beats) + duck.beats) % duck.beats) * secPerBeat;
          // (In over 8 ms on an S-curve: a deep dip taken straight in 3 ms clicked.)
          const into = Math.min(1, since / DUCK_ATTACK_SEC);
          amount = into * into * (3 - 2 * into) * Math.max(0, 1 - since / duckReleaseSec) ** 2;
        } else {
          const over = duckKey !== null && duckKey[i] >= duckThr ? 1 : 0;
          this.duckEnv = over > this.duckEnv ? duckAtt * this.duckEnv + (1 - duckAtt) * over : duckRel * this.duckEnv + (1 - duckRel) * over;
          amount = this.duckEnv;
        }
        if (amount > 0) {
          const g = Math.exp(duckLn * amount);
          l *= g;
          r *= g;
        }
      }

      if (fx.limiter.on) {
        l *= limIn;
        r *= limIn;
        const n = this.limLookahead + 1;
        const w = this.limWrite;
        const peak = Math.max(Math.abs(l), Math.abs(r));
        // The gain this sample will need when it comes out, and the smallest needed over the look-ahead window.
        const count = this.limCount++;
        this.limReq[w] = peak > ceiling ? ceiling / peak : 1;
        while (this.dqTail > this.dqHead && this.limReq[this.dequeIdx[(this.dqTail - 1) % this.dequeIdx.length] % n] >= this.limReq[w]) this.dqTail--;
        this.dequeIdx[this.dqTail % this.dequeIdx.length] = count;
        this.dqTail++;
        while (this.dequeIdx[this.dqHead % this.dequeIdx.length] <= count - n) this.dqHead++;
        const target = this.limReq[this.dequeIdx[this.dqHead % this.dequeIdx.length] % n];
        this.limGain = target < this.limGain ? limAttack * this.limGain + (1 - limAttack) * target : limRelease * this.limGain + (1 - limRelease) * target;
        // Out comes the sample from the start of the window.
        const rd = (w + 1) % n;
        const dl = this.limDelay[0][rd];
        const dr = this.limDelay[1][rd];
        this.limDelay[0][w] = l;
        this.limDelay[1][w] = r;
        this.limWrite = rd;
        const g = Math.min(this.limGain, target);
        // A last safety: nothing past the ceiling.
        l = Math.max(-ceiling, Math.min(ceiling, dl * g));
        r = Math.max(-ceiling, Math.min(ceiling, dr * g));
      }

      left[i] = mono ? (l + r) / 2 : l;
      if (!mono) right[i] = r;
      beat += beatStep;
    }
    this.beat = beat;
  }
}

/** A fractional delay read (linear interpolation) `delay` samples behind write position `w`. */
function readDelay(buf: Float32Array, w: number, delay: number, length: number): number {
  let pos = w - delay;
  while (pos < 0) pos += length;
  const i = Math.floor(pos);
  const frac = pos - i;
  const a = buf[i % length];
  const b = buf[(i + 1) % length];
  return a + (b - a) * frac;
}
