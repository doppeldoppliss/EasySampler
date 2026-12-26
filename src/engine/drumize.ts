// ドラム化 (design.md 116): a track's notes struck like a drum. Everything here is a knob of the track, worked out
// per note as it sounds — the cut (音源) and its recording are never changed, and with the track's ドラム化 off the
// sound is what it was, sample by sample.
//
// A struck note is three things together, then one more over them all:
//   声    – the cut itself: moved in pitch as a tape is (its colour goes with it), from where it gets loud,
//           roughened, high-passed and low-passed, its attack brought out, dying away in its own time — and as
//           loud in that time and through those as the cut is at its loudest (a hit is over before a voice has come
//           up, and a hat keeps little of a vowel: 声の大きさ means the same for all);
//   胴    – a low tone whose pitch falls onto its note: the body a voice does not have;
//   ざらつき – noise from a frequency up: a snare's wires, a hat's hiss;
//   歪み   – the three driven together, which is what makes them one sound.
// The body and the noise are as loud as the cut is (its peak), so a quiet recording gets quiet ones. A note's length
// does not cut a drum: it rings for its own time, as one does.
//
// `amount` goes from the cut as it is (0) to the knobs as they stand (1), each on its own scale.

/** Which drum the knobs were started from. */
export const DRUMIZE_KINDS = ["kick", "snare", "tom", "hat"] as const;
export type DrumizeKind = (typeof DRUMIZE_KINDS)[number];

export interface DrumizeKnobs {
  /** The voice's level (1 = as it is). */
  voice: number;
  /** Semitones the voice is moved by, its colour with it. */
  tune: number;
  /** Whether a hit starts where the cut first gets loud (its vowel), not at its start (a consonant, a breath in). */
  onset: boolean;
  /** Seconds left out after that. */
  skip: number;
  /** Seconds until the voice has died away (−60 dB). */
  length: number;
  /** The voice's first moment, dB (over about 10 ms). */
  attackDb: number;
  /** 声を荒らす, 0–1: the voice alone driven, before its filters — a vowel gets the highs a hat is made of. */
  grit: number;
  /** What is cut from the voice: below `hp` Hz (20 = nothing), above `lp` Hz (20000 = nothing). */
  hp: number;
  lp: number;
  /** Semitones the pitch starts above and falls from, and how fast (seconds to 1/e): the voice's and the body's. */
  drop: number;
  dropSec: number;
  /** The body: its level against the voice's peak, its note, whether the notes move it, seconds until it has died away. */
  body: number;
  bodyNote: number;
  bodyFollow: boolean;
  bodySec: number;
  /** The noise: its level, from which frequency up (Hz), seconds until it has died away. */
  noise: number;
  noiseHz: number;
  noiseSec: number;
  /** 歪み, 0–1. */
  drive: number;
}
export interface Drumize extends DrumizeKnobs {
  kind: DrumizeKind;
  amount: number;
}

export type DrumizeNumber = Exclude<keyof DrumizeKnobs, "bodyFollow" | "onset">;
export const DRUMIZE_RANGE: Record<DrumizeNumber | "amount", readonly [number, number]> = {
  amount: [0, 1],
  voice: [0, 2],
  tune: [-24, 24],
  skip: [0, 0.3],
  length: [0.02, 2],
  attackDb: [-12, 12],
  grit: [0, 1],
  hp: [20, 8000],
  lp: [200, 20000],
  drop: [0, 36],
  dropSec: [0.005, 0.2],
  body: [0, 2],
  bodyNote: [24, 84],
  bodySec: [0.03, 2],
  noise: [0, 2],
  noiseHz: [200, 10000],
  noiseSec: [0.02, 1],
  drive: [0, 1],
};

/** What each kind sets the knobs to (tuned by measurement on recorded voices, then judged right by ear: design.md 116). */
export const DRUMIZE_START: Record<DrumizeKind, DrumizeKnobs> = {
  kick: { voice: 0.5, tune: -12, onset: true, skip: 0, length: 0.22, attackDb: 3, grit: 0, hp: 20, lp: 3500, drop: 18, dropSec: 0.02, body: 0.8, bodyNote: 33, bodyFollow: false, bodySec: 0.4, noise: 0, noiseHz: 3000, noiseSec: 0.03, drive: 0.15 },
  snare: { voice: 0.7, tune: 0, onset: true, skip: 0, length: 0.25, attackDb: 4, grit: 0, hp: 150, lp: 20000, drop: 7, dropSec: 0.015, body: 0.4, bodyNote: 55, bodyFollow: false, bodySec: 0.15, noise: 0.6, noiseHz: 1800, noiseSec: 0.25, drive: 0.2 },
  tom: { voice: 0.5, tune: 0, onset: true, skip: 0, length: 0.35, attackDb: 3, grit: 0, hp: 20, lp: 5000, drop: 7, dropSec: 0.05, body: 0.7, bodyNote: 45, bodyFollow: true, bodySec: 0.5, noise: 0, noiseHz: 3000, noiseSec: 0.05, drive: 0.1 },
  hat: { voice: 0.5, tune: 12, onset: true, skip: 0, length: 0.12, attackDb: 3, grit: 0.4, hp: 4000, lp: 20000, drop: 0, dropSec: 0.02, body: 0, bodyNote: 69, bodyFollow: false, bodySec: 0.05, noise: 0.25, noiseHz: 7000, noiseSec: 0.1, drive: 0.1 },
};

export const drumizeOf = (kind: DrumizeKind): Drumize => ({ kind, amount: 1, ...DRUMIZE_START[kind] });
/** Whether the knobs still stand where their kind put them (the amount apart). */
export const drumizeAsKind = (d: Drumize): boolean => (Object.keys(DRUMIZE_START[d.kind]) as (keyof DrumizeKnobs)[]).every((k) => d[k] === DRUMIZE_START[d.kind][k]);

/** A saved ドラム化 read back: null for none (or one of no known kind); a knob missing or no number is its kind's. */
export function sanitizeDrumize(raw: unknown): Drumize | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const kind = DRUMIZE_KINDS.find((k) => k === r.kind);
  if (!kind) return null;
  const out = drumizeOf(kind);
  for (const [key, [min, max]] of Object.entries(DRUMIZE_RANGE) as [DrumizeNumber | "amount", readonly [number, number]][]) {
    const v = r[key];
    if (typeof v === "number" && Number.isFinite(v)) out[key] = Math.min(max, Math.max(min, v));
  }
  if (typeof r.bodyFollow === "boolean") out.bodyFollow = r.bodyFollow;
  if (typeof r.onset === "boolean") out.onset = r.onset;
  return out;
}

/** The knobs as they work at their amount: from the cut as it is to where they stand. */
export function drumizeAt(d: Drumize): DrumizeKnobs {
  const a = Math.min(1, Math.max(0, d.amount));
  // (Times and frequencies move by ratio; levels, dB and semitones, by difference.)
  const ratio = (from: number, to: number) => from * (to / from) ** a;
  return {
    ...d,
    voice: 1 + (d.voice - 1) * a,
    tune: d.tune * a,
    length: ratio(DRUMIZE_RANGE.length[1], d.length),
    attackDb: d.attackDb * a,
    grit: d.grit * a,
    hp: ratio(DRUMIZE_RANGE.hp[0], d.hp),
    lp: ratio(DRUMIZE_RANGE.lp[1], d.lp),
    drop: d.drop * a,
    body: d.body * a,
    noise: d.noise * a,
    drive: d.drive * a,
  };
}

/** The body's pitch (MIDI) for a note: its own, or moved with the notes — by whole octaves from the cut's pitch to nearest its own, so it stays in tune with the voice. */
export const bodyPitch = (k: DrumizeKnobs, note: number, root: number): number => (k.bodyFollow ? note + 12 * Math.round((k.bodyNote - root) / 12) : k.bodyNote);

/** A biquad (RBJ high- or low-pass, Q 0.71), two channels. */
class Pass {
  private b0 = 1;
  private b1 = 0;
  private b2 = 0;
  private a1 = 0;
  private a2 = 0;
  private readonly z = new Float64Array(4);
  set(kind: "high" | "low", hz: number, sampleRate: number): void {
    const w = (2 * Math.PI * Math.min(hz, 0.45 * sampleRate)) / sampleRate;
    const c = Math.cos(w);
    const alpha = Math.sin(w) / Math.SQRT2;
    const a0 = 1 + alpha;
    const edge = kind === "high" ? 1 + c : 1 - c;
    this.b0 = this.b2 = edge / 2 / a0;
    this.b1 = (kind === "high" ? -edge : edge) / a0;
    this.a1 = (-2 * c) / a0;
    this.a2 = (1 - alpha) / a0;
  }
  reset(): void {
    this.z.fill(0);
  }
  run(x: number, channel: 0 | 1): number {
    const z = this.z;
    const i = channel * 2;
    const y = this.b0 * x + z[i];
    z[i] = this.b1 * x - this.a1 * y + z[i + 1];
    z[i + 1] = this.b2 * x - this.a2 * y;
    return y;
  }
}

/** A cut as ドラム化 takes it: how loud it is (its peak), where a hit starts (samples), and how much the voice is brought up there. */
export interface DrumCut {
  peak: number;
  from: number;
  lift: number;
}
/** A cut has got loud at this share of its peak; a hit starts this long before (seconds). */
const LOUD = 0.35;
const LOUD_BEFORE_SEC = 0.004;
/** The voice is brought up by no more than this (+24 dB): a silence stays one. */
const LIFT_MOST = 16;
/** What a cut is measured over (seconds): the start of it, as a hit uses no more. */
const CUT_SEC = 1;

/** How the cut `x` (played from `start` to `end`, samples) is struck with these knobs. */
export function measureCut(channels: readonly Float32Array[], start: number, end: number, k: DrumizeKnobs, amount: number, sampleRate: number): DrumCut {
  const first = Math.max(0, Math.floor(start));
  const stop = Math.min(channels[0].length, Math.ceil(end));
  const to = Math.min(stop, first + CUT_SEC * sampleRate);
  const at = (i: number) => (channels.length > 1 ? Math.max(Math.abs(channels[0][i]), Math.abs(channels[1][i])) : Math.abs(channels[0][i]));
  let peak = 0;
  for (let i = first; i < to; i++) peak = Math.max(peak, at(i));
  let from = first;
  if (k.onset && peak > 0) {
    while (from < to && at(from) < LOUD * peak) from++;
    from = Math.max(first, from - Math.round(LOUD_BEFORE_SEC * sampleRate));
  }
  from = Math.min(from + Math.round(k.skip * sampleRate), Math.max(first, stop - Math.round(0.02 * sampleRate)));
  // (How loud it gets as it dies away in its time, roughened and through its filters — which, the voice being moved
  // like a tape, stand that much lower or higher in the recording.)
  const tape = 2 ** (k.tune / 12);
  const high = k.hp > DRUMIZE_RANGE.hp[0] * 1.001 ? [new Pass(), new Pass()] : [];
  for (const p of high) p.set("high", k.hp / tape, sampleRate);
  const low = k.lp < DRUMIZE_RANGE.lp[1] * 0.999 ? new Pass() : null;
  low?.set("low", k.lp / tape, sampleRate);
  const grit = GRIT_MOST * k.grit;
  let heard = 0;
  const fall = Math.exp((-Math.LN10 * 3) / (k.length * sampleRate * tape));
  let env = 1;
  for (let i = from; i < stop && env > 1e-2; i++, env *= fall) {
    let y = channels[0][i];
    if (channels.length > 1 && Math.abs(channels[1][i]) > Math.abs(y)) y = channels[1][i];
    if (grit > 1e-3 && peak > 0) y = bend(y, grit / peak, peak / Math.tanh(grit));
    for (const p of high) y = p.run(y, 0);
    if (low) y = low.run(y, 0);
    heard = Math.max(heard, Math.abs(y) * env);
  }
  return { peak, from, lift: heard > 0 ? Math.min(LIFT_MOST, Math.max(1, peak / heard)) ** amount : 1 };
}

/** The voice's attack: how long its first moment is (seconds to 1/e). */
const ATTACK_SEC = 0.01;
/** Below this (−80 dB) a part has died away. */
const SILENT = 1e-4;
/** 歪み 1 drives this hard into the curve, 声を荒らす 1 this hard. */
const DRIVE_MOST = 8;
const GRIT_MOST = 24;
/** The curve: tanh, `peak` staying itself. */
const bend = (x: number, into: number, curve: number) => curve * Math.tanh(into * x);
/** The falling pitch is worked out anew this often (samples). */
const PITCH_EVERY = 8;

/** One note's ドラム化 as it sounds. */
export class DrumHit {
  private k: DrumizeKnobs = drumizeOf("kick");
  get knobs(): DrumizeKnobs {
    return this.k;
  }
  private readonly sampleRate: number;
  private readonly high = [new Pass(), new Pass()];
  private readonly low = new Pass();
  private readonly hiss = new Pass();
  private highOn = false;
  private lowOn = false;
  private at = 0;
  private phase = 0;
  private step = 0;
  private voiceEnv = 1;
  private attackEnv = 1;
  private bodyEnv = 1;
  private noiseEnv = 1;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
  }

  /** The note begins (or, `again`, the knobs were moved while it sounds: it goes on with the new ones). */
  start(knobs: DrumizeKnobs, again = false): void {
    this.k = knobs;
    this.highOn = knobs.hp > DRUMIZE_RANGE.hp[0] * 1.001;
    this.lowOn = knobs.lp < DRUMIZE_RANGE.lp[1] * 0.999;
    for (const p of this.high) p.set("high", knobs.hp, this.sampleRate);
    this.low.set("low", knobs.lp, this.sampleRate);
    this.hiss.set("high", knobs.noiseHz, this.sampleRate);
    if (again) return;
    for (const p of [...this.high, this.low, this.hiss]) p.reset();
    this.at = 0;
    this.phase = 0;
    this.voiceEnv = this.attackEnv = this.bodyEnv = this.noiseEnv = 1;
  }

  /** Semitones the voice is moved by at this moment of the note (seconds): 高さ and the fall. */
  shift(sec: number): number {
    return this.k.tune + (this.k.drop > 0 ? this.k.drop * Math.exp(-sec / this.k.dropSec) : 0);
  }
  get voiceDone(): boolean {
    return this.voiceEnv < SILENT;
  }
  /** The body and the noise have died away. */
  get restDone(): boolean {
    return (this.k.body <= 0 || this.bodyEnv < SILENT) && (this.k.noise <= 0 || this.noiseEnv < SILENT);
  }

  /**
   * The voice's block made the drum's, in place. `cut`: how loud the cut is; `bodyHz`: the body's pitch;
   * `mono`: the two channels are alike.
   */
  run(left: Float32Array, right: Float32Array, frames: number, mono: boolean, cut: DrumCut, bodyHz: number, random: () => number): void {
    const k = this.k;
    const { peak } = cut;
    const voice = k.voice * cut.lift;
    const sr = this.sampleRate;
    const fall = (sec: number) => Math.exp(-Math.LN10 * 3 / (sec * sr)); // −60 dB in `sec`
    const voiceFall = fall(k.length);
    const bodyFall = fall(k.bodySec);
    const noiseFall = fall(k.noiseSec);
    const attackFall = Math.exp(-1 / (ATTACK_SEC * sr));
    const attack = (k.attackDb * Math.LN10) / 20;
    const body = k.body * peak;
    const noise = k.noise * peak;
    const drive = DRIVE_MOST * k.drive;
    const driven = drive > 1e-3 && peak > 0;
    const curve = driven ? peak / Math.tanh(drive) : 0;
    const into = driven ? drive / peak : 0;
    const grit = peak > 0 ? GRIT_MOST * k.grit : 0;
    const gritCurve = grit > 1e-3 ? peak / Math.tanh(grit) : 0;
    for (let i = 0; i < frames; i++, this.at++) {
      let l = left[i];
      let r = mono ? l : right[i];
      if (gritCurve > 0) {
        l = bend(l, grit / peak, gritCurve);
        r = mono ? l : bend(r, grit / peak, gritCurve);
      }
      if (this.highOn) {
        l = this.high[1].run(this.high[0].run(l, 0), 0);
        r = mono ? l : this.high[1].run(this.high[0].run(r, 1), 1);
      }
      if (this.lowOn) {
        l = this.low.run(l, 0);
        r = mono ? l : this.low.run(r, 1);
      }
      let g = voice * this.voiceEnv;
      if (attack !== 0 && this.attackEnv > 1e-3) g *= Math.exp(attack * this.attackEnv);
      this.voiceEnv *= voiceFall;
      this.attackEnv *= attackFall;
      let rest = 0;
      if (body > 0 && this.bodyEnv >= SILENT) {
        if (this.at % PITCH_EVERY === 0 || i === 0) this.step = (2 * Math.PI * Math.min(0.2 * sr, bodyHz * 2 ** ((k.drop > 0 ? k.drop * Math.exp(-this.at / (k.dropSec * sr)) : 0) / 12))) / sr;
        rest += body * this.bodyEnv * Math.sin(this.phase);
        this.phase += this.step;
        this.bodyEnv *= bodyFall;
      }
      if (noise > 0 && this.noiseEnv >= SILENT) {
        rest += noise * this.noiseEnv * this.hiss.run(random() * 2 - 1, 0);
        this.noiseEnv *= noiseFall;
      }
      l = l * g + rest;
      r = mono ? l : r * g + rest;
      if (driven) {
        l = bend(l, into, curve);
        r = mono ? l : bend(r, into, curve);
      }
      left[i] = l;
      right[i] = r;
    }
    if (this.phase > 1e4) this.phase %= 2 * Math.PI;
  }
}
