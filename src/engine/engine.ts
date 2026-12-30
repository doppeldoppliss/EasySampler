// The sound engine: a polyphonic "material synth" (素材シンセ, design.md 4–5).
// Plain TypeScript with no DOM or Web Audio, so the same code runs in the
// AudioWorklet, in a Worker for benchmarks and exports, and in the tests.
//
// Each voice plays the material by TD-PSOLA: grains of one or two glottal
// periods, cut around the pitch marks found when the material was loaded,
// are laid down at the spacing of the target pitch. The material's own
// waveform — its formants, its voice — rides along in every grain; only the
// pulse rate changes. Per grain the target is
//
//   offset = (note − root) + wobble − flatten × (f0 − root)   [semitones]
//   spacing = P × 2^(−offset/12)
//
// with P the material's own local period, so the natural period-to-period
// irregularity survives every setting (flatten = 1 lands each grain on the
// note, but no two periods come out identical).
//
// The material plays in three parts (synthesis markers):
//   head    – from the range start to the sustain, once, at its own speed
//   sustain – held as long as the note is: by default a random walk over a
//             pool of steady periods (no fixed loop to hear), or a loop, or
//             ("stretch") the whole region slowed so it fills the note's
//             length (a song's note; the keyboard's hold length otherwise) —
//             its natural change kept, as a VocalShifter time-stretch would —
//             and the pool from its end on
//   after the sustain – played by a one-shot (no sustain held) on to the
//             material's end, at the sustain's speed
// With the sustain switched off, the note ends with the head, however long
// the key is held.
// "Resample" mode uses the same grains with their time and pitch scaled
// together, which is exactly playback at a different speed.
//
// Nothing here allocates while rendering.

import { normalizeRemoved, playedParts } from "../instrument/layout";
import { DECAY_CHOICES, DECAY_RELEASE_SEC, DECAY_TO_SILENCE, fadeSec, type AmpOver, type InstrumentParams, type Markers, type NoteFades } from "../instrument/types";
import { ForceState, vocoderBands } from "./force";
import { bodyPitch, drumizeAt, DrumHit, measureCut, type DrumCut, type Drumize, type DrumizeKnobs } from "./drumize";

export interface PreparedSource {
  /** The engine's sample rate (the material was resampled to it). */
  sampleRate: number;
  /** One or two channels. */
  channels: Float32Array[];
  /** Pitch marks (sample positions) and per mark: voiced? and the material's pitch there (MIDI, NaN if unvoiced). */
  marks: Float64Array;
  voiced: Uint8Array;
  f0: Float32Array;
}

const MAX_GRAINS = 16;

/**
 * 長い音にビブラート (a song track's, design.md 54): notes written at least `minSec` long; the depth (cents) and rate;
 * and (数値, design.md 56) how much of the note it stays straight for and how much it then takes to grow, as shares
 * of the note (absent: 0.3 and 0.4).
 */
export interface LongVibrato {
  minSec: number;
  depthCents: number;
  rateHz: number;
  startShare?: number;
  growShare?: number;
}
export const VIBRATO_START_SHARE = 0.3;
export const VIBRATO_GROW_SHARE = 0.4;

/**
 * How a singer's vibrato comes into a held note: straight first (a third of the note, 0.15–0.5 s), then growing over
 * about two fifths of it (0.3–1.2 s), smoothly, to its full depth, which it keeps to the end. A long note grows it
 * slowly; a shorter one ends while it is still shallow. Another share scales all of it (bounds too): at 0 it starts,
 * or grows, at once.
 */
export const longVibratoDelay = (lengthSec: number, share = VIBRATO_START_SHARE) => (share / VIBRATO_START_SHARE) * Math.min(0.5, Math.max(0.15, VIBRATO_START_SHARE * lengthSec));
export const longVibratoRamp = (lengthSec: number, share = VIBRATO_GROW_SHARE) => (share / VIBRATO_GROW_SHARE) * Math.min(1.2, Math.max(0.3, VIBRATO_GROW_SHARE * lengthSec));
/**
 * しゃくり・フォール (a song track's, design.md 55): how far below the note a phrase's first note (or a long one) starts
 * and slides up from, and how far a phrase's last note drops at its end (semitones; 0 = none); and (数値, design.md 56)
 * how long each takes at most and the shortest note a fall goes on (absent: 0.12 s, 0.3 s, 0.25 s).
 */
export interface NoteBends {
  scoopSemis: number;
  fallSemis: number;
  scoopSec?: number;
  fallSec?: number;
  fallMinSec?: number;
  /**
   * 音程のつなぎ (design.md 57): a note whose pitch steps from the one before inside a phrase starts this share of
   * the step back toward it, goes `linkOver` of the step past its own pitch, and settles; reaching the far side
   * takes `linkSec` (0 / absent: none).
   */
  linkStart?: number;
  linkOver?: number;
  linkSec?: number;
  /** 跳躍だけポルタメント (design.md 58): a step of `leapMin` semitones or more slides all the way from the note before, over `leapSec` (0 / absent: none). */
  leapSec?: number;
  leapMin?: number;
  /** こぶし: a note at least `kobushiMinSec` long turns up `kobushi` semitones and back (a little under after), `kobushiAt` of the way in, over `kobushiSec`. */
  kobushi?: number;
  kobushiSec?: number;
  kobushiAt?: number;
  kobushiMinSec?: number;
  /** 抑揚's 抜き: a note at least FADE_MIN_SEC long comes down `fadeDb` over its last 40%. */
  fadeDb?: number;
  /** ブレス: the breath before a phrase, its loudness against the sound's held part (0 / absent: none). */
  breath?: number;
}

/**
 * What a song's note-on carries besides its pitch and length (design.md 55–58): where it sits in its phrase
 * (SeqNote.phrase), its step from the note before (fromSemis), and a level of its own (dB: 抑揚, 揺らぎ).
 */
export interface NoteExpr {
  phrase: number;
  fromSemis: number;
  gainDb: number;
}
export const NO_EXPR: NoteExpr = { phrase: 0, fromSemis: 0, gainDb: 0 };

/** 抜き: only notes held this long; over the last share of them. */
export const FADE_MIN_SEC = 0.5;
const FADE_SHARE = 0.4;
/** こぶし: the turn up (this share of its time), then the little dip under. */
const KOBUSHI_UP = 0.6;
const KOBUSHI_DIP = 0.4;
/** こぶし's bend (semitones) at `u` (0–1) through it: up `depth` and back, smoothly, then a dip of KOBUSHI_DIP × it. */
export function kobushiBend(u: number, depth: number): number {
  if (u <= 0 || u >= 1) return 0;
  if (u < KOBUSHI_UP) return depth * Math.sin((Math.PI * u) / KOBUSHI_UP) ** 2;
  return -KOBUSHI_DIP * depth * Math.sin((Math.PI * (u - KOBUSHI_UP)) / (1 - KOBUSHI_UP)) ** 2;
}
/** ブレス's loudness over `u` (0–1) of it: drawn in slowly, cut short as the note comes. */
export function breathEnvelope(u: number): number {
  if (u <= 0 || u >= 1) return 0;
  return u < 0.85 ? (u / 0.85) ** 1.5 : (1 - u) / 0.15;
}
/** 音程のつなぎ: at most this far back toward the note before, and this far past (semitones), however wide the step. */
export const LINK_START_MOST = 3;
export const LINK_OVER_MOST = 1;
/** Settling back from past the pitch takes this times as long as getting there. */
const LINK_SETTLE = 1.5;
/**
 * The step's bend (semitones) at time `t` into the note: from `from` (toward the note before) smoothly over to
 * `past` (beyond its pitch) in `toSec`, then smoothly back onto it in LINK_SETTLE × as long.
 */
export function linkBend(t: number, from: number, past: number, toSec: number): number {
  if (t < 0) return from;
  if (t < toSec) return from + (past - from) * (1 - Math.cos((Math.PI * t) / toSec)) / 2;
  const back = toSec * LINK_SETTLE;
  if (t < toSec + back) return (past * (1 + Math.cos((Math.PI * (t - toSec)) / back))) / 2;
  return 0;
}
/**
 * しゃくり: notes held at least this long get it besides a phrase's first (at 0.4 s every quarter note at 120 got it,
 * the whole melody sliding); it takes `most` (or a third of a short note).
 */
export const SCOOP_LONG_SEC = 1;
export const SCOOP_SEC = 0.12;
export const scoopSec = (lengthSec: number, most = SCOOP_SEC) => Math.min(most, lengthSec / 3);
/** フォール: on a phrase's last note at least FALL_MIN_SEC long, over its last part (`most` at most, or 35% of it). */
export const FALL_MIN_SEC = 0.25;
export const FALL_SEC = 0.3;
export const fallSec = (lengthSec: number, most = FALL_SEC) => Math.min(most, 0.35 * lengthSec);
/** The bend (semitones, ≤ 0) at voice time `t` since the note began: rising fast then settling; dropping slowly then fast. */
export function noteBend(t: number, scoop: number, scoopDur: number, fall: number, fallFrom: number, fallDur: number): number {
  let s = 0;
  if (scoop > 0 && t < scoopDur) s -= scoop * (1 - t / scoopDur) ** 2;
  if (fall > 0 && t > fallFrom) s -= fall * Math.min(1, ((t - fallFrom) / fallDur) ** 2);
  return s;
}

/** The depth's share (0–1) at `x` of the way through the growing (a smoothstep: no corner where it starts or ends). */
export function longVibratoDepth(x: number): number {
  const u = Math.max(0, Math.min(1, x));
  return u * u * (3 - 2 * u);
}

// 波形合わせ (pitchMode "wsola", design.md 42): grains of a fixed length read at the shift's rate, each taken from where
// the material best continues the one before (WSOLA). Nothing of it needs the material's periods, so what the analysis
// finds no pitch in — chords, a synthesiser, a voice over music — moves as cleanly as a plain voice.
/** Half a grain, in output seconds; four overlap. */
const WS_HALF_SEC = 0.022;
/** How far from the read position a grain may be taken (source seconds, to either side): half the longest period it must align. */
const WS_REACH_SEC = 0.012;
/** The stretch compared (source samples), every WS_SKIP-th sample, at candidates WS_STEP apart. */
const WS_COMPARE = 1536;
const WS_SKIP = 6;
const WS_STEP = 3;
const FORCE_OFF: InstrumentParams["force"] = { mode: "off", scope: "unvoiced", amount: 0 };
const BLOCK = 128;
/** Longest half-grain (seconds): bridges gaps without smearing across them. */
const MAX_HALF_GRAIN_SEC = 0.025;
/** Pool of steady periods for the sustain. */
const MAX_POOL = 48;
const MIN_POOL = 3;
/** Voices beyond the polyphony limit, so a stolen voice can fade instead of clicking. */
const SPARE_VOICES = 4;
const STEAL_FADE_SEC = 0.006;
const END_FADE_SEC = 0.01;
/** Micro irregularity: period jitter (share) and level shimmer (share). */
const JITTER = 0.004;
const SHIMMER = 0.03;
/** Formants follow this power of the pitch ratio, beyond ±7 semitones. */
const FORMANT_FOLLOW_FROM = 7;
const FORMANT_FOLLOW_POWER = 0.4;

/** A gap in the pitch this short (seconds) between two voiced stretches, and at least this loud against the voice, is bridged. */
const GAP_MAX_SEC = 0.15;
const GAP_LEVEL = 0.3;

/** How long the sustain's pitch shaping takes to come in as the head ends (持続部だけシンセ化, 伸ばす(移調)'s drift fix), so the head runs on into it smoothly. */
const SHAPE_IN_SEC = 0.15;

const Phase = {
  Head: 0,
  Sustain: 1,
  Run: 2, // a one-shot playing straight on to the end
  Done: 3,
} as const;
type Phase = (typeof Phase)[keyof typeof Phase];

const Env = { Attack: 0, Decay: 1, Sustain: 2, Release: 3, Off: 4 } as const;
type Env = (typeof Env)[keyof typeof Env];

interface Grain {
  active: boolean;
  /** Source position of the grain's centre (samples). */
  mark: number;
  /** Output position of the centre (samples, voice clock). */
  center: number;
  left: number; // half-widths in output samples
  right: number;
  /** Source samples per output sample (formant / resample scaling). */
  alpha: number;
  reverse: boolean;
  gain: number;
  /** A grain of the material's pitchless part (a consonant, breath): what 強制シンセ化 takes when it is for those only. */
  noise: boolean;
}

class Voice {
  active = false;
  note = 60;
  velocityGain = 1;
  released = false;
  startOrder = 0;

  phase: Phase = Phase.Head;
  /** Read position in the source (samples) for head / loop / run. */
  srcTime = 0;
  /** 波形合わせ: where the last grain was taken from (source samples), −1 before the first. */
  wsPrev = -1;
  /** Output clock of this voice (samples since note on). */
  clock = 0;
  nextCenter = 0;
  /** Wavetable sustain: which of the cycled periods comes next. */
  cycleIndex = 0;
  /** Left half-width of the last grain placed: how early the next one may start. */
  lastLeft = 0;
  poolIndex = 0;
  previousPoolIndex = -1;
  reverseNext = false;

  env: Env = Env.Off;
  level = 0;
  /** Extra fade (stolen voice / end of material): per-sample decrement of fadeGain. */
  fadeGain = 1;
  fadeStep = 0;
  /** "stretch": the slowed pass through the sustain reached its end; the pool carries on. */
  stretchDone = false;
  /** "stretch": the read speed through the sustain for this note's length (1 / the stretch factor). */
  stretchSpeed = 1;
  /** Voice seconds at which the note was let go (for the vibrato's release). */
  releasedAt = Infinity;
  /** 長い音にビブラート: this note's depth (cents; 0 = a short note, none), and from when (voice seconds) it counts its delay. */
  longVibCents = 0;
  longVibFrom = 0;
  longVibDelay = 0;
  longVibRamp = 1;
  /** しゃくり・フォール for this note: depths (semitones), and when (voice seconds) the note began and its fall starts. */
  scoopSemis = 0;
  scoopDur = 0;
  fallSemis = 0;
  fallFrom = 0;
  fallDur = 0;
  bendFrom = 0;
  /** 音程のつなぎ for this note: where it starts and how far past it goes (semitones, signed), and how fast (0 = none). */
  linkFrom = 0;
  linkPast = 0;
  linkDur = 0;
  /** こぶし: from when (seconds into the note), how long, how deep (0 = none). */
  kobFrom = 0;
  kobDur = 0;
  kobDepth = 0;
  /** This note's own level (抑揚, 揺らぎ; linear), and its 抜き: from when, how long, how far (dB; 0 = none). */
  exprGain = 1;
  fadeFrom = 0;
  fadeDur = 0;
  fadeDb = 0;
  /** The pitch correction as it has glided in so far (semitones), for tune.retuneSec. */
  retuneCorr = 0;
  /** How far the sustain's pitch shaping has come in (0 in the head, up to 1 over SHAPE_IN_SEC after it). */
  shapeIn = 0;
  /** The last grain's spacing (samples): the time step the glide advances by. */
  lastStep = 0;
  /** Portamento: semitones still to slide (added to the note, moving to 0), and how much it moves per output sample. */
  bend = 0;
  bendPerSample = 0;
  driftValue = 0;
  driftTarget = 0;
  driftCountdown = 0;

  readonly grains: Grain[] = Array.from({ length: MAX_GRAINS }, () => ({ active: false, mark: 0, center: 0, left: 1, right: 1, alpha: 1, reverse: false, gain: 0, noise: false }));
  /** 強制シンセ化: its state (made at the first note that needs it), and the part of the block that goes through it. */
  force: ForceState | null = null;
  readonly forced = new Float32Array(BLOCK);
  readonly bufL = new Float32Array(BLOCK);
  readonly bufR = new Float32Array(BLOCK);
  /** ドラム化 (design.md 116): whether this note is struck, and its state (made at the first note that is). */
  struck = false;
  hit: DrumHit | null = null;
}

export class Engine {
  readonly sampleRate: number;
  private source: PreparedSource | null = null;
  private params: InstrumentParams | null = null;
  // Markers and derived tables, in samples.
  private rangeStart = 0;
  private rangeEnd = 0;
  private sustainStart = 0;
  private sustainEnd = 0;
  private removedStart = new Float64Array(0);
  private removedEnd = new Float64Array(0);
  private left = new Float32Array(0);
  private right = new Float32Array(0);
  private period = new Float32Array(0);
  /** The material's pitch per mark as the engine uses it: as detected, or averaged over smoothSec (平滑化). */
  private f0: Float32Array = new Float32Array(0);
  /**
   * A pitch for the marks the analysis found none for inside a short gap between voiced stretches, loud like a
   * vowel (a fast slide, a voice breaking between two pitches): drawn between the pitches either side. NaN elsewhere
   * (silence, a consonant, a long breath). These are moved to the note like their neighbours instead of slipping
   * through at the recorded pitch.
   */
  private gapPitch: Float32Array = new Float32Array(0);
  /** The slow part of the pitch per mark (a 0.2 s mean): the drift; what is left is the modulation. */
  private f0slow: Float32Array = new Float32Array(0);
  private pool = new Int32Array(0);
  /** RMS of the material around each mark (one grain's worth), and the sustain's median of it. */
  private markRms = new Float32Array(0);
  private sustainLevel = 0;
  private voices: Voice[] = [];
  /** 強制シンセ化: the vocoder's band filters for this rate, and a scratch block for the mix. */
  private readonly vocoderBands: Float64Array;
  private readonly forceDry = new Float32Array(BLOCK);
  private order = 0;
  private seed = 0x2545f491;
  /** The note length (seconds) a "stretch" sustain fills when the note's own is not known (the keyboard). */
  private hold = 1;
  /** Portamento (a song track's setting, seconds; 0 = off): a note that starts while another is held slides from it. */
  private glideSec = 0;
  /** The tempo the fades set in beats are counted in. */
  private bpm = 120;
  /** The track's own fades, in place of the instrument's (null: the instrument's). */
  private fades: NoteFades | null = null;
  /** The track's own 離したら止める, in place of the instrument's (null: the instrument's). */
  private stopOver: boolean | null = null;
  /** The track's own 強弱の効き方 and 音の消え方, in place of the instrument's (null: the instrument's). */
  private ampOver: AmpOver | null = null;
  /** The track's ドラム化 as it works at its amount (null: none), that amount, and the cut as it takes it (null: not worked out yet). */
  private drum: DrumizeKnobs | null = null;
  private drumAmount = 1;
  private drumCut: DrumCut | null = null;
  private readonly drumGain = new Float32Array(BLOCK);
  private readonly next = () => this.random();
  /** 長い音にビブラート (a song track's setting; null = off): notes written at least `minSec` long get it. */
  private longVibrato: LongVibrato | null = null;
  /** しゃくり・フォール (a song track's setting; null = off). */
  private bends: NoteBends | null = null;
  /** ブレス: its loudness against the held part (0 = none), and the one sounding: samples left of how many, its filters' states. */
  private breathAmount = 0;
  private breathLeft = 0;
  private breathLength = 0;
  private breathHp = 0;
  private breathHpIn = 0;
  private breathLp = 0;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.vocoderBands = vocoderBands(sampleRate);
    this.ensureVoices(24);
  }

  setSource(source: PreparedSource | null): void {
    this.allOff(true);
    this.source = source;
    this.drumCut = null;
    const count = source?.marks.length ?? 0;
    this.left = new Float32Array(count);
    this.right = new Float32Array(count);
    this.period = new Float32Array(count);
    if (source) {
      const cap = MAX_HALF_GRAIN_SEC * source.sampleRate;
      const m = source.marks;
      for (let k = 0; k < count; k++) {
        const toPrevious = k > 0 ? m[k] - m[k - 1] : k + 1 < count ? m[k + 1] - m[k] : cap;
        const toNext = k + 1 < count ? m[k + 1] - m[k] : toPrevious;
        this.left[k] = Math.min(cap, toPrevious);
        this.right[k] = Math.min(cap, toNext);
        this.period[k] = (this.left[k] + this.right[k]) / 2;
      }
      // The level at each mark, for evening out the sustain.
      this.markRms = new Float32Array(count);
      const x = source.channels[0];
      for (let k = 0; k < count; k++) {
        const from = Math.max(0, Math.floor(m[k] - this.left[k]));
        const to = Math.min(x.length, Math.ceil(m[k] + this.right[k]));
        let s = 0;
        for (let i = from; i < to; i++) s += x[i] * x[i];
        this.markRms[k] = to > from ? Math.sqrt(s / (to - from)) : 0;
      }
    } else this.markRms = new Float32Array(0);
    this.rebuildPool();
    this.rebuildF0();
  }

  /** The per-mark pitch, smoothed over wobble.smoothSec when asked (a mean over the voiced marks around each). */
  private rebuildF0(): void {
    const source = this.source;
    if (!source) {
      this.f0 = new Float32Array(0);
      return;
    }
    const n = source.marks.length;
    const raw = Float32Array.from({ length: n }, (_, k) => source.f0[k]);
    this.f0 = raw;
    const window = this.params?.wobble.smoothSec ?? 0;
    if (window > 0) this.f0 = this.meanOverWindow(raw, window);
    this.f0slow = this.meanOverWindow(this.f0, 0.2);
    this.gapPitch = this.findGapPitch();
  }

  /** The pitches across short voiced-sounding gaps (gapPitch). */
  private findGapPitch(): Float32Array {
    const source = this.source!;
    const n = source.marks.length;
    const out = new Float32Array(n).fill(Number.NaN);
    const hasPitch = (k: number) => source.voiced[k] === 1 && Number.isFinite(this.f0[k]);
    // How loud the voice is: the median level over the marks with a pitch.
    const levels: number[] = [];
    for (let k = 0; k < n; k++) if (hasPitch(k) && this.markRms[k] > 0) levels.push(this.markRms[k]);
    if (!levels.length) return out;
    levels.sort((a, b) => a - b);
    const loud = GAP_LEVEL * levels[levels.length >> 1];
    const longest = GAP_MAX_SEC * source.sampleRate;
    let k = 0;
    while (k < n) {
      if (hasPitch(k)) {
        k++;
        continue;
      }
      const from = k - 1;
      let to = k;
      while (to < n && !hasPitch(to)) to++;
      if (from >= 0 && to < n && source.marks[to] - source.marks[from] <= longest) {
        const a = this.f0[from];
        const b = this.f0[to];
        const span = source.marks[to] - source.marks[from];
        for (let j = k; j < to; j++) if (this.markRms[j] >= loud) out[j] = a + ((b - a) * (source.marks[j] - source.marks[from])) / span;
      }
      k = to;
    }
    return out;
  }

  /** Each voiced mark's pitch replaced by the mean over the voiced marks within ±window/2 around it. */
  private meanOverWindow(raw: Float32Array, window: number): Float32Array {
    const source = this.source!;
    const n = raw.length;
    const half = (window / 2) * source.sampleRate;
    const out = new Float32Array(n);
    let lo = 0;
    for (let k = 0; k < n; k++) {
      out[k] = raw[k];
      if (!source.voiced[k] || !Number.isFinite(raw[k])) continue;
      const at = source.marks[k];
      while (lo < n && source.marks[lo] < at - half) lo++;
      let sum = 0;
      let count = 0;
      for (let j = lo; j < n && source.marks[j] <= at + half; j++) {
        if (source.voiced[j] && Number.isFinite(raw[j])) {
          sum += raw[j];
          count++;
        }
      }
      if (count > 0) out[k] = sum / count;
    }
    return out;
  }

  setInstrument(markers: Markers, params: InstrumentParams): void {
    const sr = this.sampleRate;
    this.rangeStart = markers.rangeStart * sr;
    this.rangeEnd = markers.rangeEnd * sr;
    this.sustainStart = markers.sustainStart * sr;
    this.sustainEnd = markers.sustainEnd * sr;
    const removed = normalizeRemoved(markers.removed, markers.rangeStart, markers.rangeEnd);
    this.removedStart = Float64Array.from(removed, (r) => r.start * sr);
    this.removedEnd = Float64Array.from(removed, (r) => r.end * sr);
    const smoothChanged = this.params?.wobble.smoothSec !== params.wobble.smoothSec;
    this.params = params;
    this.drumCut = null;
    this.ensureVoices(params.maxVoices);
    this.rebuildPool();
    if (smoothChanged) this.rebuildF0();
  }

  /** The note length a "stretch" sustain fills when a note comes without one (the keyboard; seconds of output). */
  setHold(sec: number): void {
    if (Number.isFinite(sec) && sec > 0) this.hold = sec;
  }

  /** The stretch mode's read speed for a note this long: the sustain's material over what the note leaves after the head. */
  private stretchSpeedFor(lengthSec: number): number {
    const params = this.params!;
    const sr = this.sampleRate;
    const sustainSrc = this.playedBetween(this.sustainStart, this.sustainEnd) / sr;
    const headSec = (this.playedBetween(this.rangeStart, this.sustainStart) / sr) * Math.max(0.05, params.stretch.head);
    const fill = Math.max(0.05, lengthSec - headSec);
    const factor = sustainSrc > 0 ? Math.max(0.25, Math.min(64, fill / sustainSrc)) : 1;
    return 1 / factor;
  }

  /**
   * Portamento: with a time set, the engine plays one note at a time, and a note
   * that starts while the last one is still held slides to its pitch over this
   * long. A cut that holds (a sustain) carries the same voice on, without a new
   * attack (legato); one that plays through once starts again from its top,
   * sliding from where the last note was.
   */
  setGlide(sec: number): void {
    this.glideSec = Number.isFinite(sec) && sec > 0 ? Math.min(2, sec) : 0;
  }

  /** The tempo: a fade set in beats (入り・終わりのフェード, the release) is as long as it makes it, from the next block on. */
  setTempo(bpm: number): void {
    if (Number.isFinite(bpm) && bpm > 0) this.bpm = bpm;
  }

  /**
   * The track's own fades (design.md 75): where a note starts and after it ends, in place of the instrument's
   * attack and release. null (or a side of it null): the instrument's own.
   */
  setFades(fades: NoteFades | null): void {
    this.fades = fades && (fades.in || fades.out) ? { in: fades.in, out: fades.out } : null;
  }

  /**
   * The track's own 離したら止める (design.md 76), for an instrument that holds nothing (a one-shot): true = a note
   * ends where it is let go, false = the recording plays out; null = the instrument's own. An instrument that
   * holds always ends there. From the next note let go.
   */
  setStop(stop: boolean | null): void {
    this.stopOver = stop;
  }

  /**
   * The track's own 強弱の効き方 and 音の消え方 (design.md 78), in place of the instrument's; null (or a side of it
   * null): the instrument's own. The velocity from the next note; the decay from the next block.
   */
  setAmp(over: AmpOver | null): void {
    this.ampOver = over && (over.velocitySens !== null || over.decay !== null) ? { velocitySens: over.velocitySens, decay: over.decay } : null;
  }

  /**
   * ドラム化 (design.md 116): the notes struck like a drum, by the track's knobs; null (or an amount of 0): as the cut
   * is. A note sounding goes on with the knobs as they are moved; turned on, it is the next note's.
   */
  setDrumize(d: Drumize | null): void {
    this.drum = d && d.amount > 0 ? drumizeAt(d) : null;
    this.drumAmount = d?.amount ?? 1;
    this.drumCut = null;
    for (const v of this.voices) {
      if (!v.active || !v.struck) continue;
      if (this.drum) v.hit!.start(this.drum, true);
      else this.fadeOut(v, STEAL_FADE_SEC); // (A struck note does not wait for its end: nothing else would stop it.)
    }
  }

  private cutStruck(knobs: DrumizeKnobs): DrumCut {
    // (頭部だけ: what comes after the head is never heard, so it is not looked for the place to begin at either.)
    return (this.drumCut ??= measureCut(this.source!.channels, this.rangeStart, this.params!.sustainEnabled ? this.rangeEnd : this.sustainStart, knobs, this.drumAmount, this.sampleRate));
  }

  /**
   * 長い音にビブラート: a song note written at least `minSec` long gets a vibrato of its own (on top of the cut's),
   * coming in after a part of the note — as a singer holds a note and then lets it shake. Shorter notes, and notes
   * with no length (the keyboard), get none.
   */
  setLongVibrato(v: LongVibrato | null): void {
    this.longVibrato = v && v.depthCents > 0 && v.minSec > 0 ? { ...v } : null;
  }

  /**
   * しゃくり・フォール: a song note that starts a phrase (or is long) slides up into its pitch from under it; one that
   * ends a phrase drops off at its end. Notes with no length (the keyboard) get neither.
   */
  setNoteBends(b: NoteBends | null): void {
    this.bends = b ? { ...b } : null;
    this.breathAmount = b?.breath && b.breath > 0 ? b.breath : 0;
  }

  /** A note's しゃくり・フォール・音程のつなぎ・跳躍だけポルタメント・こぶし・抜き, as it starts at voice time `from` (seconds). */
  private markBends(v: Voice, lengthSec: number | undefined, phrase: number, from: number, fromSemis = 0): void {
    const b = this.bends;
    v.scoopSemis = 0;
    v.fallSemis = 0;
    v.linkDur = 0;
    v.kobDepth = 0;
    v.fadeDb = 0;
    if (!b || lengthSec === undefined || !(lengthSec > 0)) return;
    v.bendFrom = from;
    const step = Math.abs(fromSemis);
    const toward = Math.sign(fromSemis);
    // A leap: all the way from the note before (and past its own pitch as 音程のつなぎ has it), within 60% of the note.
    const leap = !!b.leapSec && b.leapSec > 0 && step > 0 && step >= (b.leapMin ?? 5);
    // A step from the note before: from toward it, past its own pitch, back (all of it within 60% of a short note).
    const linked = !leap && !!b.linkSec && b.linkSec > 0 && step > 0 && ((b.linkStart ?? 0) > 0 || (b.linkOver ?? 0) > 0);
    if (leap) {
      v.linkFrom = fromSemis;
      v.linkPast = b.linkSec && b.linkSec > 0 ? -toward * Math.min(LINK_OVER_MOST, step * (b.linkOver ?? 0)) : 0;
      v.linkDur = Math.min(b.leapSec!, (0.6 * lengthSec) / (1 + LINK_SETTLE));
    } else if (linked) {
      v.linkFrom = toward * Math.min(LINK_START_MOST, step * (b.linkStart ?? 0));
      v.linkPast = -toward * Math.min(LINK_OVER_MOST, step * (b.linkOver ?? 0));
      v.linkDur = Math.min(b.linkSec!, (0.6 * lengthSec) / (1 + LINK_SETTLE));
    }
    // こぶし: on a long note, a turn up and back part of the way in (no longer than 40% of the note).
    if (b.kobushi && b.kobushi > 0 && lengthSec >= (b.kobushiMinSec ?? 0.8)) {
      v.kobDepth = b.kobushi;
      v.kobDur = Math.min(b.kobushiSec ?? 0.16, 0.4 * lengthSec);
      v.kobFrom = Math.min((b.kobushiAt ?? 0.35) * lengthSec, lengthSec - v.kobDur);
    }
    // 抜き: a long note comes down over its last part.
    if (b.fadeDb && b.fadeDb > 0 && lengthSec >= FADE_MIN_SEC) {
      v.fadeDb = b.fadeDb;
      v.fadeDur = FADE_SHARE * lengthSec;
      v.fadeFrom = lengthSec - v.fadeDur;
    }
    const linkedAny = leap || linked;
    // (A long note that steps in gets the step's way in, not a scoop as well.)
    if (b.scoopSemis > 0 && !linkedAny && (phrase & 1 || lengthSec >= SCOOP_LONG_SEC)) {
      v.scoopSemis = b.scoopSemis;
      v.scoopDur = Math.max(0.005, scoopSec(lengthSec, b.scoopSec));
    }
    if (b.fallSemis > 0 && phrase & 2 && lengthSec >= (b.fallMinSec ?? FALL_MIN_SEC)) {
      v.fallSemis = b.fallSemis;
      v.fallDur = Math.max(0.005, fallSec(lengthSec, b.fallSec));
      v.fallFrom = lengthSec - v.fallDur;
    }
  }

  /** A note's long-note vibrato, as it starts at voice time `from` (seconds). */
  private markLongVibrato(v: Voice, lengthSec: number | undefined, from: number): void {
    const lv = this.longVibrato;
    if (!lv || lengthSec === undefined || lengthSec < lv.minSec) {
      v.longVibCents = 0;
      return;
    }
    v.longVibCents = lv.depthCents;
    v.longVibFrom = from;
    v.longVibDelay = longVibratoDelay(lengthSec, lv.startShare);
    // (A ramp of 0 — full depth at once — is a hair long instead: the depth is read as how far through it is.)
    v.longVibRamp = Math.max(1e-3, longVibratoRamp(lengthSec, lv.growShare));
  }

  /** The read position moved past any removed stretch it has landed in. */
  private skipRemoved(position: number): number {
    for (let i = 0; i < this.removedStart.length; i++) {
      if (position >= this.removedStart[i] && position < this.removedEnd[i]) position = this.removedEnd[i];
    }
    return position;
  }

  private isRemoved(position: number): boolean {
    for (let i = 0; i < this.removedStart.length; i++) {
      if (position >= this.removedStart[i] && position < this.removedEnd[i]) return true;
    }
    return false;
  }

  /** Semitones a voice is moved from the recording: its key (and slide) from the root. */
  private shiftOf(note: number, bend = 0): number {
    const params = this.params!;
    return note + bend - params.root;
  }

  /**
   * How fast the read position moves through the material here: the head at 1 ÷ its stretch factor, the rest at
   * the recording's pace (a "stretch" sustain at the note's). 録音の終わりまで plays the whole range at its own pace.
   */
  private speedAt(v: Voice, position: number): number {
    const params = this.params!;
    if (params.sustainMode === "stretch" && position >= this.sustainStart && position < this.sustainEnd) return v.stretchSpeed;
    if (position >= this.sustainStart || playedParts(params).tail) return 1;
    return 1 / Math.max(0.05, params.stretch.head);
  }

  /**
   * A note on. `lengthSec` (a song's note) is how long the note is written:
   * a "stretch" sustain is paced to fill it. Without it (the keyboard, a
   * preview) the hold length stands in.
   */
  noteOn(note: number, velocity = 0.8, lengthSec?: number, expr: NoteExpr = NO_EXPR): void {
    if (!this.source || !this.params) return;
    const params = this.params;
    const { phrase, fromSemis } = expr;
    const exprGain = expr.gainDb ? 10 ** (expr.gainDb / 20) : 1;
    // (A struck note is always a new one: nothing slides into it.)
    if (this.glideSec > 0 && !this.drum) {
      // The note still held, if any: the new one slides from its pitch (as it is just now, mid-slide or not).
      let held: Voice | null = null;
      for (const v of this.voices) if (v.active && !v.released && v.fadeStep === 0 && v.phase !== Phase.Done && (!held || v.startOrder > held.startOrder)) held = v;
      if (held) {
        const from = held.note + held.bend;
        const holds = params.sustainEnabled && params.sustainMode !== "none" && (held.phase === Phase.Head || held.phase === Phase.Sustain);
        if (holds) {
          held.note = note;
          this.glide(held, from - note);
          // (Legato: the same voice goes on; the new note's vibrato counts from now.)
          this.markLongVibrato(held, lengthSec, held.nextCenter / this.sampleRate);
          this.markBends(held, lengthSec, phrase, held.nextCenter / this.sampleRate, 0);
          held.exprGain = exprGain;
          return;
        }
        this.fadeOut(held, STEAL_FADE_SEC);
        const voice = this.voices.find((v) => !v.active) ?? this.voices.reduce((a, b) => (b.startOrder < a.startOrder ? b : a));
        this.start(voice, note, velocity);
        this.glide(voice, from - note);
        voice.stretchSpeed = this.stretchSpeedFor(lengthSec ?? this.hold);
        this.markLongVibrato(voice, lengthSec, 0);
        this.markBends(voice, lengthSec, phrase, 0, 0);
        voice.exprGain = exprGain;
        return;
      }
    }
    // Over the polyphony limit: the oldest sounding voice fades out quickly.
    const sounding = this.voices.filter((v) => v.active && v.fadeStep === 0);
    if (sounding.length >= params.maxVoices) {
      const oldest = sounding.reduce((a, b) => (b.startOrder < a.startOrder ? b : a));
      this.fadeOut(oldest, STEAL_FADE_SEC);
    }
    const voice = this.voices.find((v) => !v.active) ?? this.voices.reduce((a, b) => (b.startOrder < a.startOrder ? b : a));
    this.start(voice, note, velocity);
    voice.stretchSpeed = this.stretchSpeedFor(lengthSec !== undefined && lengthSec > 0 ? lengthSec : this.hold);
    this.markLongVibrato(voice, lengthSec, 0);
    this.markBends(voice, lengthSec, phrase, 0, fromSemis);
    voice.exprGain = exprGain;
  }

  /**
   * ブレス: a breath drawn in over `lengthSec`, ending as a phrase's first note comes (a song's track: the player
   * starts it that long before the note). Noise between about 700 Hz and 5 kHz, as loud as the setting against the
   * cut's held part.
   */
  breath(lengthSec: number): void {
    if (this.breathAmount <= 0 || !(lengthSec > 0)) return;
    this.breathLength = Math.max(1, Math.round(lengthSec * this.sampleRate));
    this.breathLeft = this.breathLength;
  }

  private glide(v: Voice, semitones: number): void {
    v.bend = semitones;
    v.bendPerSample = Math.abs(semitones) / Math.max(1, this.glideSec * this.sampleRate);
  }

  noteOff(note: number): void {
    for (const v of this.voices) {
      if (v.active && !v.released && v.note === note) this.release(v);
    }
  }

  allOff(immediately = false): void {
    for (const v of this.voices) {
      if (!v.active) continue;
      if (immediately) v.active = false;
      else this.fadeOut(v, STEAL_FADE_SEC);
    }
  }

  activeVoices(): number {
    let n = 0;
    for (const v of this.voices) if (v.active) n++;
    return n;
  }

  /** Renders `frames` (≤ 128) samples, overwriting the outputs. */
  render(outL: Float32Array, outR: Float32Array, frames = outL.length): void {
    outL.fill(0, 0, frames);
    outR.fill(0, 0, frames);
    if (!this.source || !this.params) return;
    if (this.breathLeft > 0) this.renderBreath(outL, outR, frames);
    for (const v of this.voices) {
      if (!v.active) continue;
      this.renderVoice(v, frames);
      for (let i = 0; i < frames; i++) {
        outL[i] += v.bufL[i];
        outR[i] += v.bufR[i];
      }
    }
  }

  // ------------------------------------------------------------- voices

  private ensureVoices(maxVoices: number): void {
    while (this.voices.length < maxVoices + SPARE_VOICES) this.voices.push(new Voice());
  }

  private random(): number {
    // xorshift32 → [0, 1)
    let x = this.seed;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.seed = x >>> 0;
    return this.seed / 4294967296;
  }

  /** ブレス: the breath's next samples into the outputs (both alike): noise, high-passed at 700 Hz and low-passed at 5 kHz. */
  private renderBreath(outL: Float32Array, outR: Float32Array, frames: number): void {
    const sr = this.sampleRate;
    const hp = Math.exp((-2 * Math.PI * 700) / sr);
    const lp = 1 - Math.exp((-2 * Math.PI * 5000) / sr);
    // (As loud as the setting against the held part: white noise through these keeps about a third of its level.)
    const level = this.breathAmount * (this.sustainLevel > 0 ? this.sustainLevel : 0.05) * 3;
    for (let i = 0; i < frames && this.breathLeft > 0; i++, this.breathLeft--) {
      const x = this.random() * 2 - 1;
      this.breathHp = hp * (this.breathHp + x - this.breathHpIn);
      this.breathHpIn = x;
      this.breathLp += lp * (this.breathHp - this.breathLp);
      const y = this.breathLp * level * breathEnvelope(1 - this.breathLeft / this.breathLength);
      outL[i] += y;
      outR[i] += y;
    }
  }

  /** The steady voiced periods of the sustain region, centred if there are too many. */
  private rebuildPool(): void {
    const source = this.source;
    if (!source) {
      this.pool = new Int32Array(0);
      return;
    }
    const inside: number[] = [];
    for (let k = 0; k < source.marks.length; k++) {
      const at = source.marks[k];
      if (at >= this.sustainStart && at < this.sustainEnd && source.voiced[k] && !this.isRemoved(at)) inside.push(k);
    }
    const skip = Math.max(0, Math.floor((inside.length - MAX_POOL) / 2));
    this.pool = Int32Array.from(inside.slice(skip, skip + MAX_POOL));
    // The sustain's typical loudness: the median over its voiced marks.
    const levels = inside.map((k) => this.markRms[k]).filter((v) => v > 0).sort((a, b) => a - b);
    this.sustainLevel = levels.length ? levels[levels.length >> 1] : 0;
  }

  private start(v: Voice, note: number, velocity: number): void {
    const params = this.params!;
    v.active = true;
    v.note = note;
    // (How much the velocity counts: the track's own where it has one — design.md 78.)
    const sens = this.ampOver?.velocitySens ?? params.amp.velocitySens;
    v.velocityGain = 1 - sens + sens * Math.max(0, Math.min(1, velocity));
    v.released = false;
    v.releasedAt = Infinity;
    v.retuneCorr = 0;
    v.shapeIn = 0;
    v.lastStep = 0;
    v.bend = 0;
    v.bendPerSample = 0;
    v.startOrder = this.order++;
    v.phase = Phase.Head;
    v.cycleIndex = 0;
    v.srcTime = this.skipRemoved(this.rangeStart);
    v.struck = this.drum !== null;
    if (this.drum) {
      v.hit ??= new DrumHit(this.sampleRate);
      v.hit.start(this.drum);
      if (this.drum.onset || this.drum.skip > 0) v.srcTime = this.skipRemoved(this.cutStruck(this.drum).from);
    }
    v.wsPrev = -1;
    v.clock = 0;
    v.poolIndex = Math.floor(this.pool.length / 2);
    v.previousPoolIndex = -1;
    v.reverseNext = false;
    v.env = Env.Attack;
    v.level = 0;
    v.fadeGain = 1;
    v.fadeStep = 0;
    v.stretchDone = false;
    v.stretchSpeed = 1;
    v.driftValue = 0;
    v.driftTarget = 0;
    v.driftCountdown = 0;
    v.longVibCents = 0;
    v.scoopSemis = 0;
    v.fallSemis = 0;
    v.linkDur = 0;
    v.kobDepth = 0;
    v.fadeDb = 0;
    v.exprGain = 1;
    for (const g of v.grains) g.active = false;
    // (`force` may be missing from settings kept before it existed: then it is off.)
    if (params.force && params.force.mode !== "off") {
      v.force ??= new ForceState(this.sampleRate);
      v.force.reset();
    }
    v.nextCenter = 0;
    this.enterPhaseIfDue(v);
    // The first grain starts at the very beginning of the output.
    const k = this.nearestMark(v.srcTime);
    v.nextCenter = this.left[k] ?? 0;
    v.lastLeft = v.nextCenter;
  }

  private release(v: Voice): void {
    v.released = true;
    v.releasedAt = v.clock / this.sampleRate;
    const params = this.params!;
    // ドラム化: a struck note rings for its own time, unless the track says 止める.
    if (v.struck) {
      const over = this.fades?.out;
      if (this.stopOver === true) this.fadeOut(v, Math.max(STEAL_FADE_SEC, over ? fadeSec(over.sec, over.beats, this.bpm) : fadeSec(params.amp.release, params.amp.releaseBeats, this.bpm)));
      return;
    }
    // Sustain off: the head plays out whatever the key does. A one-shot (伸ばさない) plays through the same way.
    // With 離したら止める, it ends where the key is let go instead (over the release).
    if (!params.sustainEnabled || params.sustainMode === "none") {
      if (this.stopOver ?? params.stopOnRelease) v.env = Env.Release;
      return;
    }
    v.env = Env.Release;
  }

  private fadeOut(v: Voice, seconds: number): void {
    const step = 1 / Math.max(1, seconds * this.sampleRate);
    v.fadeStep = Math.max(v.fadeStep, step);
  }

  /** Moves the voice from head to sustain / run once its read position gets there. */
  private enterPhaseIfDue(v: Voice): void {
    if (v.phase !== Phase.Head || v.srcTime < this.sustainStart) return;
    const params = this.params!;
    if (!params.sustainEnabled) {
      v.phase = Phase.Done;
    } else if (params.sustainMode === "none") {
      v.phase = Phase.Run;
    } else {
      v.phase = Phase.Sustain;
      if (params.sustainMode === "loop" || params.sustainMode === "stretch" || this.pool.length < MIN_POOL) v.srcTime = Math.max(v.srcTime, this.sustainStart);
    }
  }

  private nearestMark(position: number): number {
    const marks = this.source!.marks;
    let lo = 0;
    let hi = marks.length - 1;
    if (hi < 0) return 0;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (marks[mid] < position) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0 && position - marks[lo - 1] < marks[lo] - position) lo--;
    return lo;
  }

  /** The next period from the sustain pool: a step to either side, mostly one period (a jump over
   *  several periods of a moving voice reads as jitter), never straight back. */
  private nextPoolMark(v: Voice): number {
    const n = this.pool.length;
    let next = v.poolIndex;
    for (let tries = 0; tries < 6; tries++) {
      const stepSize = this.random() < 0.75 ? 1 : 2;
      const candidate = v.poolIndex + (this.random() < 0.5 ? -stepSize : stepSize);
      if (candidate < 0 || candidate >= n || candidate === v.previousPoolIndex) continue;
      next = candidate;
      break;
    }
    if (next === v.poolIndex) next = Math.min(n - 1, Math.max(0, v.poolIndex + (v.poolIndex + 1 < n ? 1 : -1)));
    v.previousPoolIndex = v.poolIndex;
    v.poolIndex = next;
    return this.pool[next];
  }

  /** Wavetable sustain: the same one (or few consecutive) steady periods from the middle of the pool, over and over. */
  private nextCycleMark(v: Voice): number {
    const n = this.pool.length;
    const cycles = Math.max(1, Math.min(n, Math.round(this.params!.wavetableCycles)));
    const first = Math.max(0, Math.min(n - cycles, Math.floor(n / 2) - Math.floor(cycles / 2)));
    const k = this.pool[first + (v.cycleIndex % cycles)];
    v.cycleIndex++;
    return k;
  }

  /** Whether the sustain is drawn from the pool of periods (rather than read through). */
  /** Whether this voice's sustain comes from the pool (the random walk / wavetable), rather than a read through the region. */
  private fromPool(v: Voice): boolean {
    const mode = this.params!.sustainMode;
    return (mode === "pool" || mode === "wavetable" || (mode === "stretch" && v.stretchDone)) && this.pool.length >= MIN_POOL;
  }

  /** Wobble (semitones) at a voice time: vibrato fading in after its delay, plus the slow drift. */
  private wobbleAt(v: Voice, seconds: number): number {
    const w = this.params!.wobble;
    let cents = 0;
    if (w.vibratoCents > 0) {
      cents += w.vibratoCents * this.vibratoEnvelope(v, seconds) * Math.sin(2 * Math.PI * (w.vibratoHz * seconds + w.vibratoPhase));
    }
    if (v.longVibCents > 0 && this.longVibrato) {
      // (From where it comes in, at phase 0: no jump as it starts.)
      const t = seconds - v.longVibFrom - v.longVibDelay;
      if (t > 0) cents += v.longVibCents * longVibratoDepth(t / v.longVibRamp) * Math.sin(2 * Math.PI * this.longVibrato.rateHz * t);
    }
    if (w.driftCents > 0) {
      if (v.driftCountdown <= 0) {
        v.driftTarget = (this.random() * 2 - 1) * w.driftCents;
        v.driftCountdown = 0.4 + this.random() * 0.8; // a new aim every 0.4–1.2 s
      }
      v.driftValue += (v.driftTarget - v.driftValue) * 0.02;
    }
    let bend = v.scoopSemis > 0 || v.fallSemis > 0 ? noteBend(seconds - v.bendFrom, v.scoopSemis, v.scoopDur, v.fallSemis, v.fallFrom, v.fallDur) : 0;
    if (v.linkDur > 0) bend += linkBend(seconds - v.bendFrom, v.linkFrom, v.linkPast, v.linkDur);
    if (v.kobDepth > 0) bend += kobushiBend((seconds - v.bendFrom - v.kobFrom) / v.kobDur, v.kobDepth);
    return (cents + v.driftValue) / 100 + bend;
  }

  /** 0–1: the vibrato (and tremolo) coming in after its delay over its attack, and going out after the release. */
  private vibratoEnvelope(v: Voice, seconds: number): number {
    const w = this.params!.wobble;
    let env = Math.max(0, Math.min(1, (seconds - w.vibratoDelaySec) / Math.max(0.001, w.vibratoAttackSec)));
    if (w.vibratoReleaseSec > 0 && seconds > v.releasedAt) env *= Math.max(0, 1 - (seconds - v.releasedAt) / w.vibratoReleaseSec);
    return env;
  }

  /** Places the voice's next grain; false when the material has run out. */
  private scheduleGrain(v: Voice): boolean {
    const source = this.source!;
    const params = this.params!;
    const resample = params.pitchMode === "resample";
    this.enterPhaseIfDue(v);
    // The head ended with nothing after it (the sustain off: 頭部だけ).
    if (v.phase === Phase.Done) return false;
    if (params.pitchMode === "wsola") return this.scheduleAligned(v);

    // "stretch": the slowed pass reached the end of the region with the note still held — the pool takes over from there.
    if (v.phase === Phase.Sustain && params.sustainMode === "stretch" && !v.stretchDone && v.srcTime >= this.sustainEnd && this.pool.length >= MIN_POOL) {
      v.stretchDone = true;
      v.poolIndex = this.pool.length - 1;
      v.previousPoolIndex = -1;
    }
    let k: number;
    if (v.phase === Phase.Sustain && this.fromPool(v)) {
      k = params.sustainMode === "wavetable" ? this.nextCycleMark(v) : this.nextPoolMark(v);
    } else {
      if (v.phase === Phase.Sustain && v.srcTime >= this.sustainEnd) {
        v.srcTime = this.skipRemoved(v.srcTime - Math.max(1, this.sustainEnd - this.sustainStart)); // loop
      }
      if ((v.phase === Phase.Run || v.phase === Phase.Head) && v.srcTime >= this.rangeEnd) {
        v.phase = Phase.Done;
        return false;
      }
      k = this.nearestMark(v.srcTime);
      // A nearest mark just inside a removed stretch would play a sliver of what was cut: take the next one.
      if (this.removedStart.length && this.isRemoved(source.marks[k]) && k + 1 < source.marks.length) k++;
    }

    const seconds = v.nextCenter / this.sampleRate;
    const shift = this.shiftOf(v.note, v.bend);
    const wobble = this.wobbleAt(v, seconds);
    // (ドラム化: 高さ and the fall move the whole sound, its colour with it, as a tape does.)
    const struck = v.struck ? v.hit!.shift(seconds) : 0;
    const tape = struck !== 0 ? 2 ** (struck / 12) : 1;
    const period = this.period[k];
    const voiced = source.voiced[k] === 1;
    let spacing: number;
    let alpha: number;
    let gain = 1;
    let reverse = false;

    if (resample) {
      alpha = 2 ** ((shift + wobble) / 12) * tape;
      spacing = period / alpha;
    } else if (voiced) {
      const f0 = this.f0[k];
      let correction = 0;
      let tau = params.tune.retuneSec;
      const headKept = params.keepHeadContour && params.sustainEnabled && params.sustainMode !== "none";
      // (移調: the contour is left as recorded; only the shift moves it. 伸ばす(移調): past the head, the slow drift
      // is brought onto the root, the vibrato and the fast movement kept. It fades in once, as the head ends, and then
      // follows the read position at once: a loop or the pool jumping back finds its correction there.)
      if (Number.isFinite(f0) && params.transposeOnly) {
        tau = 0;
        const slow = this.f0slow[k];
        if (params.driftFix && params.sustainMode !== "none" && v.phase !== Phase.Head && Number.isFinite(slow)) {
          v.shapeIn = Math.min(1, v.shapeIn + v.lastStep / this.sampleRate / SHAPE_IN_SEC);
          correction = v.shapeIn * (params.root - slow);
        }
      } else if (Number.isFinite(f0)) {
        // The target in the material's own pitch space: the root (the one detected note).
        const target = params.root;
        // What is kept of the material's movement: the slow drift and the fast modulation, each by its own amount; 平坦化 scales both.
        const slow = Number.isFinite(this.f0slow[k]) ? this.f0slow[k] : f0;
        const kept = params.wobble.keepDrift * (slow - target) + params.wobble.keepModulation * (f0 - slow);
        correction = target + (1 - params.flatten) * kept - f0;
        // 持続部だけシンセ化 (伸ばす): the head keeps its contour, the shaping fades in once it ends.
        if (headKept) {
          if (v.phase === Phase.Head) correction = 0;
          else v.shapeIn = Math.min(1, v.shapeIn + v.lastStep / this.sampleRate / SHAPE_IN_SEC);
          correction *= v.shapeIn;
        }
      }
      // The correction glides in over the retune time (Auto-Tune's Retune Speed); 0 = at once.
      if (tau > 0) {
        const a = 1 - Math.exp(-(v.lastStep / this.sampleRate) / tau);
        v.retuneCorr += (correction - v.retuneCorr) * a;
        correction = v.retuneCorr;
      } else v.retuneCorr = correction;
      const offset = shift + wobble + correction + struck;
      // The output period comes from the pitch itself where it is known, not from the mark spacing:
      // the two disagree by some cents per period on a real voice, and the pool's jumps between
      // periods would turn that into jitter. Without a pitch, the mark spacing stands in for it.
      spacing = Number.isFinite(f0) ? this.sampleRate / (440 * 2 ** ((f0 + offset - 69) / 12)) : period * 2 ** (-offset / 12);
      alpha = this.formantAlpha(shift) * tape;
      gain = Math.sqrt((spacing * alpha) / period);
      if (params.wobble.micro && !params.transposeOnly && !(headKept && v.phase === Phase.Head)) {
        spacing *= 1 + (this.random() * 2 - 1) * JITTER;
        gain *= 1 + (this.random() * 2 - 1) * SHIMMER;
      }
    } else {
      const bridged = this.gapPitch[k];
      if (Number.isFinite(bridged)) {
        // A voiced sound the analysis lost the pitch of, between two that have one: moved like them — by the key,
        // and (not 移調, not the head kept as recorded) onto the note — read faster or slower, as the noise is.
        const headKept = params.keepHeadContour && params.sustainEnabled && params.sustainMode !== "none" && v.phase === Phase.Head;
        const correction = params.transposeOnly || headKept ? 0 : (params.root - bridged) * params.flatten;
        alpha = 2 ** ((shift + wobble + correction) / 12) * tape;
        spacing = period / alpha;
      } else {
        // No pitch here. Optionally the grains are read at the shift's rate (and laid down as densely),
        // so the noise's colour follows the note while the length stays: a 音MAD-style "s" that goes up.
        alpha = (params.unvoicedFollow ? 2 ** (shift / 12) : 1) * tape;
        spacing = period / alpha;
        gain = params.unvoicedGainDb <= -60 ? 0 : 10 ** (params.unvoicedGainDb / 20);
      }
      // Repeated noise grains sound metallic (and read as a pitch); alternating their direction hides it.
      // That happens in the sustain, and wherever a slowed-down part reuses its grains.
      if (v.phase === Phase.Sustain || this.speedAt(v, v.srcTime) < 1) {
        reverse = v.reverseNext;
        v.reverseNext = !v.reverseNext;
      }
    }

    // Evening out the sustain: a quiet period is brought up toward the sustain's median (capped), a loud one down.
    let even = 1;
    if (v.phase === Phase.Sustain && params.levelEven > 0 && this.sustainLevel > 0) {
      const local = this.markRms[k];
      if (local > 1e-5) even = Math.min(4, this.sustainLevel / local) ** params.levelEven;
    }
    gain *= even;

    const grain = freeGrain(v.grains);
    grain.active = true;
    grain.mark = source.marks[k];
    grain.center = v.nextCenter;
    grain.left = this.left[k] / alpha;
    grain.right = this.right[k] / alpha;
    grain.alpha = alpha;
    grain.reverse = reverse;
    grain.gain = gain;
    // (For 強制シンセ化: every grain without a period of its own — the bridged gaps too, which are read at the note's rate
    // but stay the noise they are.)
    grain.noise = !voiced;

    const step = Math.max(1, spacing);
    v.nextCenter += step;
    v.lastStep = step;
    if (v.bend !== 0) {
      const left = Math.abs(v.bend) - step * v.bendPerSample;
      v.bend = left > 0 ? Math.sign(v.bend) * left : 0;
    }
    v.lastLeft = grain.left;
    v.driftCountdown -= step / this.sampleRate;
    // The read position moves with real time (or faster/slower when resampling), at the part's own speed, past anything cut out.
    if (!(v.phase === Phase.Sustain && this.fromPool(v))) {
      v.srcTime = this.skipRemoved(v.srcTime + step * (resample ? alpha : 1) * this.speedAt(v, v.srcTime));
    }
    return true;
  }

  /**
   * 波形合わせ: the next grain, taken from near the read position where the material best goes on from the last grain,
   * read at the shift's rate. A held sustain reads its region round and round (the alignment finds the seam).
   */
  private scheduleAligned(v: Voice): boolean {
    const x = this.source!.channels[0];
    if (v.phase === Phase.Sustain && v.srcTime >= this.sustainEnd) {
      v.srcTime = this.skipRemoved(v.srcTime - Math.max(1, this.sustainEnd - this.sustainStart));
    }
    if ((v.phase === Phase.Run || v.phase === Phase.Head) && v.srcTime >= this.rangeEnd) {
      v.phase = Phase.Done;
      return false;
    }
    const seconds = v.nextCenter / this.sampleRate;
    const alpha = 2 ** ((this.shiftOf(v.note, v.bend) + this.wobbleAt(v, seconds) + (v.struck ? v.hit!.shift(seconds) : 0)) / 12);
    const half = Math.round(WS_HALF_SEC * this.sampleRate);
    const hop = half >> 1;
    const ideal = v.srcTime;
    let mark = ideal;
    if (v.wsPrev >= 0) {
      // Where the last grain would go on by itself, one hop later.
      const natural = v.wsPrev + hop * alpha;
      const reach = Math.round(WS_REACH_SEC * this.sampleRate);
      if (Math.abs(natural - ideal) <= reach && !this.isRemoved(natural)) {
        // Still near the read position: it simply goes on (the material itself, unbroken).
        mark = natural;
      } else {
        const n0 = Math.floor(natural) - (WS_COMPARE >> 1);
        let best = -Infinity;
        for (let d = -reach; d <= reach; d += WS_STEP) {
          const c0 = Math.floor(ideal) + d - (WS_COMPARE >> 1);
          if (c0 < 0 || c0 + WS_COMPARE >= x.length || n0 < 0 || n0 + WS_COMPARE >= x.length) continue;
          let dot = 0;
          let energy = 1e-9;
          for (let i = 0; i < WS_COMPARE; i += WS_SKIP) {
            const a = x[c0 + i];
            dot += a * x[n0 + i];
            energy += a * a;
          }
          const score = dot / Math.sqrt(energy);
          if (score > best) {
            best = score;
            mark = Math.floor(ideal) + d;
          }
        }
      }
    }
    v.wsPrev = mark;

    const grain = freeGrain(v.grains);
    grain.active = true;
    grain.mark = mark;
    grain.center = v.nextCenter;
    grain.left = half;
    grain.right = half;
    grain.alpha = alpha;
    grain.reverse = false;
    // (Four raised cosines overlapping add up to 2.)
    grain.gain = 0.5;
    grain.noise = false;

    v.nextCenter += hop;
    v.lastStep = hop;
    if (v.bend !== 0) {
      const left = Math.abs(v.bend) - hop * v.bendPerSample;
      v.bend = left > 0 ? Math.sign(v.bend) * left : 0;
    }
    v.lastLeft = half;
    v.driftCountdown -= hop / this.sampleRate;
    v.srcTime = this.skipRemoved(v.srcTime + hop * this.speedAt(v, v.srcTime));
    return true;
  }

  /** Source samples in [from, to) that play (the removed stretches taken out). */
  private playedBetween(from: number, to: number): number {
    if (to <= from) return 0;
    let n = to - from;
    for (let i = 0; i < this.removedStart.length; i++) {
      const a = Math.max(from, this.removedStart[i]);
      const b = Math.min(to, this.removedEnd[i]);
      if (b > a) n -= b - a;
    }
    return n;
  }

  /**
   * Output samples left until the voice runs out of material, or Infinity
   * while it may go on (an elastic sustain still held). What is left is
   * walked part by part at each part's own speed; in resample mode the
   * pitch shift speeds it all up or slows it down.
   */
  private playoutRemaining(v: Voice): number {
    const params = this.params!;
    // 録音の終わりまで plays the whole range at the recording's pace; 頭部だけ, the head at its own.
    const after = (from: number) => this.playedBetween(Math.max(from, this.sustainStart), this.rangeEnd);
    let out: number;
    if (v.phase === Phase.Head) {
      const head = this.playedBetween(v.srcTime, this.sustainStart) * (playedParts(params).tail ? 1 : Math.max(0.05, params.stretch.head));
      if (!params.sustainEnabled) out = head;
      else if (params.sustainMode === "none") out = head + after(this.sustainStart);
      else return Infinity;
    } else if (v.phase === Phase.Run) {
      out = after(v.srcTime);
    } else if (v.phase === Phase.Done) {
      out = 0;
    } else {
      return Infinity;
    }
    if (params.pitchMode === "resample") out /= 2 ** ((this.shiftOf(v.note, v.bend) + (v.struck ? v.hit!.knobs.tune : 0)) / 12);
    return out;
  }

  private formantAlpha(shift: number): number {
    const params = this.params!;
    let semitones = params.formantSemitones;
    if (params.formantFollow > 0 && Math.abs(shift) > FORMANT_FOLLOW_FROM) {
      semitones += Math.sign(shift) * (Math.abs(shift) - FORMANT_FOLLOW_FROM) * FORMANT_FOLLOW_POWER * 2 * params.formantFollow;
    }
    return 2 ** (semitones / 12);
  }

  private renderVoice(v: Voice, frames: number): void {
    const source = this.source!;
    const params = this.params!;
    const bufL = v.bufL;
    const bufR = v.bufR;
    bufL.fill(0, 0, frames);
    bufR.fill(0, 0, frames);
    const blockStart = v.clock;
    const blockEnd = v.clock + frames;

    // (A struck note whose voice has died away needs no more of it.)
    if (v.struck && v.hit!.voiceDone) v.phase = Phase.Done;
    // Schedule every grain that starts before the end of this block (the next
    // grain's width is not known yet: the last one's, doubled, is a safe guess).
    while (v.phase !== Phase.Done && v.nextCenter - 2 * v.lastLeft < blockEnd) {
      if (!this.scheduleGrain(v)) break;
    }

    const left = source.channels[0];
    const right = source.channels[1] ?? left;
    // 強制シンセ化: what goes through it (the pitchless grains, or all of them) is gathered apart, in mono.
    const fp = params.force ?? FORCE_OFF;
    const force = fp.mode !== "off" && fp.amount > 0 ? v.force : null;
    const forced = v.forced;
    if (force) forced.fill(0, 0, frames);
    const forceAll = fp.scope === "all";
    let anyGrain = false;
    for (const g of v.grains) {
      if (!g.active) continue;
      const from = Math.max(blockStart, Math.ceil(g.center - g.left));
      const to = Math.min(blockEnd, Math.floor(g.center + g.right) + 1);
      const apart = force !== null && (forceAll || g.noise);
      // The window (a raised cosine, each half its own width) by recurrence — cos(θ + δ) = 2 cos δ · cos θ − cos(θ − δ)
      // — instead of a cosine per sample: the two halves are two runs, each started with two real cosines.
      const split = Math.max(from, Math.min(to, Math.ceil(g.center)));
      for (let half = 0; half < 2; half++) {
        const a = half === 0 ? from : split;
        const b = half === 0 ? split : to;
        if (a >= b) continue;
        const delta = Math.PI / (half === 0 ? g.left : g.right);
        const k = 2 * Math.cos(delta);
        let c0 = Math.cos((a - g.center) * delta);
        let c1 = Math.cos((a + 1 - g.center) * delta);
        const step = g.reverse ? -g.alpha : g.alpha;
        for (let t = a; t < b; t++) {
          const position = g.mark + (t - g.center) * step;
          const i = t - blockStart;
          const amount = (0.5 + 0.5 * c0) * g.gain;
          const next = k * c1 - c0;
          c0 = c1;
          c1 = next;
          if (apart) {
            forced[i] += amount * (right !== left ? 0.5 * (cubic(left, position) + cubic(right, position)) : cubic(left, position));
            continue;
          }
          bufL[i] += amount * cubic(left, position);
          if (right !== left) bufR[i] += amount * cubic(right, position);
        }
      }
      if (g.center + g.right < blockEnd) g.active = false;
      else anyGrain = true;
    }
    if (right === left) bufR.set(bufL.subarray(0, frames));
    if (force) {
      // At the note as it sounds now (a slide included), mixed with the sound as it was by the amount.
      const hz = 440 * 2 ** ((v.note + v.bend - 69) / 12);
      const wet = fp.amount;
      const dry = this.forceDry;
      if (wet < 1) dry.set(forced.subarray(0, frames));
      if (fp.mode === "comb") force.comb(forced, frames, hz);
      else force.vocoder(forced, frames, hz, this.vocoderBands);
      for (let i = 0; i < frames; i++) {
        const y = wet * forced[i] + (wet < 1 ? (1 - wet) * dry[i] : 0);
        bufL[i] += y;
        bufR[i] += y;
      }
    }

    // Envelope, velocity, fades.
    const sr = this.sampleRate;
    const amp = params.amp;
    // (A fade set in beats is as long as the tempo makes it now.)
    const fadeOutSec = fadeSec(amp.fadeOut, amp.fadeOutBeats, this.bpm);
    // (The track's own, where it has them — design.md 75.)
    const over = this.fades;
    const attackStep = 1 / Math.max(1, (over?.in ? fadeSec(over.in.sec, over.in.beats, this.bpm) : fadeSec(amp.attack, amp.attackBeats, this.bpm)) * sr);
    // 音の消え方: the track's own where it has one — 消えない holds the level, a ready choice dies away to nothing in its time.
    const decayOver = this.ampOver?.decay ?? null;
    const sustain = decayOver === null ? amp.sustain : decayOver === "none" ? 1 : 0;
    const decayCoef = Math.exp(-1 / Math.max(1, (decayOver === null || decayOver === "none" ? amp.decay : DECAY_CHOICES[decayOver] / DECAY_TO_SILENCE) * sr));
    // Letting go fades over the release, or the 終わりのフェード when that is longer.
    // (A decaying sound of the track's choosing stops as a damper does, as that choice sets on a cut.)
    const damper = decayOver !== null && decayOver !== "none" ? DECAY_RELEASE_SEC : 0;
    const releaseStep = 1 / Math.max(1, (over?.out ? fadeSec(over.out.sec, over.out.beats, this.bpm) : Math.max(fadeSec(amp.release, amp.releaseBeats, this.bpm), fadeOutSec, damper)) * sr);
    // 終わりのフェード: over the last `fadeOut` seconds before the material runs out (when that is known).
    const fadeOutSamples = fadeOutSec * sr;
    const remaining = fadeOutSamples > 0 ? this.playoutRemaining(v) : Infinity;
    const w = params.wobble;
    const tremolo = w.tremoloDepth;
    // This note's own level, and its 抜き at the block's two ends (in between, a straight line).
    const fadeAt = (s: number) => {
      const t = s / sr - v.bendFrom - v.fadeFrom;
      return t <= 0 ? 1 : 10 ** ((-v.fadeDb * Math.min(1, t / v.fadeDur)) / 20);
    };
    const g0 = v.exprGain * (v.fadeDb > 0 ? fadeAt(blockStart) : 1);
    const gStep = (v.exprGain * (v.fadeDb > 0 ? fadeAt(blockEnd) : 1) - g0) / Math.max(1, frames);
    for (let i = 0; i < frames; i++) {
      switch (v.env) {
        case Env.Attack:
          v.level += attackStep;
          if (v.level >= 1) {
            v.level = 1;
            v.env = Env.Decay;
          }
          break;
        case Env.Decay:
          v.level = sustain + (v.level - sustain) * decayCoef;
          // Decaying to nothing (sustain 0: a struck, piano-like note): once it is below -80 dB the note is over.
          if (sustain <= 1e-4 && v.level < 1e-4) {
            v.level = 0;
            v.env = Env.Off;
          } else if (Math.abs(v.level - sustain) < 1e-4) v.env = Env.Sustain;
          break;
        case Env.Release:
          v.level -= releaseStep;
          if (v.level <= 0) {
            v.level = 0;
            v.env = Env.Off;
          }
          break;
        default:
          break;
      }
      if (v.fadeStep > 0) v.fadeGain = Math.max(0, v.fadeGain - v.fadeStep);
      let gain = v.level * v.fadeGain * v.velocityGain * (g0 + gStep * i);
      if (v.struck) {
        // (A struck note: its voice is shaped here, and how loud the note is comes after its body and its noise.)
        this.drumGain[i] = v.fadeGain * v.velocityGain * (g0 + gStep * i);
        gain = v.level;
      }
      if (remaining !== Infinity) gain *= Math.max(0, Math.min(1, (remaining - i) / fadeOutSamples));
      if (tremolo > 0) {
        // Amplitude vibrato at the vibrato's rate and envelope (VocalShifter's DYN ビブラート).
        const t = (blockStart + i) / sr;
        gain *= 1 - tremolo * this.vibratoEnvelope(v, t) * 0.5 * (1 - Math.sin(2 * Math.PI * (w.vibratoHz * t + w.vibratoPhase)));
      }
      bufL[i] *= gain;
      bufR[i] *= gain;
    }

    v.clock = blockEnd;
    if (v.struck) {
      const hit = v.hit!;
      const hz = 440 * 2 ** ((bodyPitch(hit.knobs, v.note + v.bend, params.root) - 69) / 12);
      hit.run(bufL, bufR, frames, right === left, this.cutStruck(hit.knobs), hz, this.next);
      for (let i = 0; i < frames; i++) {
        bufL[i] *= this.drumGain[i];
        bufR[i] *= this.drumGain[i];
      }
      if (v.fadeGain <= 0 || (hit.restDone && (hit.voiceDone || v.env === Env.Off || (v.phase === Phase.Done && !anyGrain)))) v.active = false;
      return;
    }
    // Out of material: fade the last grains briefly (they've all been placed).
    if (v.phase === Phase.Done && v.fadeStep === 0) this.fadeOut(v, END_FADE_SEC);
    if (v.env === Env.Off || v.fadeGain <= 0 || (v.phase === Phase.Done && !anyGrain)) v.active = false;
  }
}

/** A grain slot that is free, or else the one that started earliest. */
function freeGrain(grains: Grain[]): Grain {
  let earliest = grains[0];
  for (const g of grains) {
    if (!g.active) return g;
    if (g.center < earliest.center) earliest = g;
  }
  return earliest;
}

/** x at a fractional position, cubic Hermite; zero outside. */
function cubic(x: Float32Array, position: number): number {
  const i = Math.floor(position);
  const f = position - i;
  let y0: number;
  let y1: number;
  let y2: number;
  let y3: number;
  if (i >= 1 && i + 2 < x.length) {
    // (Inside the recording, as nearly always: straight reads.)
    y0 = x[i - 1];
    y1 = x[i];
    y2 = x[i + 1];
    y3 = x[i + 2];
  } else {
    const at = (k: number) => (k >= 0 && k < x.length ? x[k] : 0);
    y0 = at(i - 1);
    y1 = at(i);
    y2 = at(i + 1);
    y3 = at(i + 2);
  }
  const c1 = 0.5 * (y2 - y0);
  const c2 = y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3;
  const c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
  return ((c3 * f + c2) * f + c1) * f + y1;
}
