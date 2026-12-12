// The plain drums (簡易ドラム) made ahead of time, one hit per GM key (design.md 63): the same noise and swept
// sines as the backing synth's drums — at the default settings a kick, a snare, a hat, a tom or a cymbal comes out
// sample for sample as that synth plays it — with a few knobs per kind (how far the kick's pitch falls, its click,
// the snare's share of noise, the metal in a hat) and a pitch and a length for all, and with sounds of their own
// for the clap, the rim and the cowbell (which the backing synth plays as a snare or a click).
// A snare is two sounds, the shell and the wires under it (design.md 69): the shell's overtones and how long they
// ring, the wires' length and band, and the shell's pitch falling into the note have a knob each.
// Not in the audio thread: a hit is rendered once when its settings change and played as a sample.

const DRUM_LEVEL = 0.35;
/** Where the noise starts to fall away (Hz), as in the backing synth. */
const NOISE_TOP_HZ = 14000;
const TAU = 2 * Math.PI;

export type DrumKind = "kick" | "snare" | "clap" | "rim" | "hat" | "openHat" | "cymbal" | "tom" | "cowbell" | "click";

export function drumKindOf(key: number): DrumKind {
  if (key === 35 || key === 36) return "kick";
  if (key === 39) return "clap";
  if (key === 37) return "rim";
  if (key === 38 || key === 40) return "snare";
  if (key === 42 || key === 44) return "hat";
  if (key === 46) return "openHat";
  if (key === 49 || key === 51 || key === 52 || key === 53 || key === 55 || key === 57 || key === 59) return "cymbal";
  if (key === 56) return "cowbell";
  if (key >= 41 && key <= 50) return "tom";
  return "click";
}

/** Seconds to about −60 dB. */
const DECAY: Record<DrumKind, number> = { kick: 0.35, snare: 0.18, clap: 0.22, rim: 0.05, hat: 0.05, openHat: 0.3, cymbal: 1.2, tom: 0.3, cowbell: 0.35, click: 0.06 };
const LEVEL: Record<DrumKind, number> = { kick: 1, snare: 1, clap: 0.9, rim: 0.8, hat: 0.5, openHat: 1, cymbal: 0.4, tom: 1, cowbell: 0.6, click: 0.5 };

/** A plain drum's own knobs (each 0–1 but `sweep`, 0–2); one left out is its kind's default. */
export interface DrumTone {
  /** Kick, tom: how far the pitch falls into the note (1 = as it was: a kick from 150 Hz to 45). */
  sweep?: number;
  /** Kick: a click of noise on the attack. */
  click?: number;
  /** Snare: the share of noise against the drum's body (0.7 as it was). */
  snap?: number;
  /** Hats, cymbals: metal (six square waves, as an 808's) in place of noise. */
  metal?: number;
  /** Snare: the shell's overtones (a drumhead's next two modes), ringing on after the note — a rimshot, a head not damped. */
  ring?: number;
  /** Snare: how long the wires (the noise) last against the shell (1 = as long, as it was). */
  wire?: number;
  /** Snare: the wires' lows taken off (0 = none, as it was), to a thin, crisp hiss. */
  crisp?: number;
  /** Snare: how far above its note the shell starts (it falls in over a few ms; 0 = it does not, as it was). */
  drop?: number;
}
export type ToneKnob = keyof DrumTone;

/** Each kind's knobs, in the order shown. */
export const TONE_KNOBS: Record<DrumKind, readonly ToneKnob[]> = {
  kick: ["sweep", "click"],
  tom: ["sweep"],
  snare: ["snap", "ring", "wire", "crisp", "drop"],
  hat: ["metal"],
  openHat: ["metal"],
  cymbal: ["metal"],
  clap: [],
  rim: [],
  cowbell: [],
  click: [],
};
export const TONE_RANGE: Record<ToneKnob, { min: number; max: number; label: string; title: string }> = {
  sweep: { min: 0, max: 2, label: "音程の落ち方", title: "叩いた瞬間の高さから、どれだけ下がって落ち着くか(100% が元の音。0% は下がらない)" },
  click: { min: 0, max: 1, label: "クリック", title: "アタックに雑音のクリックを足す" },
  snap: { min: 0, max: 1, label: "雑音の割合", title: "胴鳴り(低い音)と雑音(スナッピー)の割合。70% が元の音" },
  metal: { min: 0, max: 1, label: "金属感", title: "雑音の代わりに、金属的な倍音(矩形波 6 本)を混ぜる" },
  ring: { min: 0, max: 1, label: "胴の余韻", title: "胴の倍音を足して、余韻を長く残します(リムショットや、ミュートしていない皮の「カーン」)。0% が元の音" },
  wire: { min: 0.3, max: 3, label: "スナッピーの長さ", title: "雑音(スナッピー)が、胴鳴りに対してどれだけ長く残るか。100% が同じ長さ(元の音)" },
  crisp: { min: 0, max: 1, label: "スナッピーの細さ", title: "雑音の低いほうを削って、シャリッと細くします。0% が元の音" },
  drop: { min: 0, max: 1, label: "音程の落ち方", title: "叩いた瞬間だけ胴の音程を高くして、すぐ落とします(「パン」という当たり)。0% が元の音" },
};
const TONE_DEFAULT: Required<DrumTone> = { sweep: 1, click: 0, snap: 0.7, metal: 0, ring: 0, wire: 1, crisp: 0, drop: 0 };

/** A drumhead's second and third modes against its first (an ideal membrane's), and how loud a snare's 胴の余韻 makes each. */
const RING_MODES: readonly { ratio: number; level: number }[] = [
  { ratio: 1.593, level: 0.55 },
  { ratio: 2.136, level: 0.35 },
];
/** A snare's 音程の落ち方: the shell's pitch comes down to its note with this time constant (seconds). */
const DROP_SEC = 0.012;

export function toneOf(tone: DrumTone | undefined, knob: ToneKnob): number {
  const v = tone?.[knob];
  const r = TONE_RANGE[knob];
  return typeof v === "number" && Number.isFinite(v) ? Math.max(r.min, Math.min(r.max, v)) : TONE_DEFAULT[knob];
}

/** A stored tone, repaired: only the known knobs, inside their ranges, the defaults left out. */
export function sanitizeTone(raw: unknown): DrumTone {
  const out: DrumTone = {};
  if (!raw || typeof raw !== "object") return out;
  for (const knob of Object.keys(TONE_RANGE) as ToneKnob[]) {
    const v = (raw as Record<string, unknown>)[knob];
    if (typeof v !== "number" || !Number.isFinite(v)) continue;
    const r = TONE_RANGE[knob];
    const clamped = Math.max(r.min, Math.min(r.max, v));
    if (clamped !== TONE_DEFAULT[knob]) out[knob] = clamped;
  }
  return out;
}

export interface DrumOptions {
  tone?: DrumTone;
  /** Semitones: the drum's pitches (and where its noise falls away) move, its length stays. */
  tune?: number;
  /** Its length, as a multiple of the kind's own (1). */
  decay?: number;
  /** Another take (design.md 68): its noise is other noise. 0, or none: the backing synth's own. */
  take?: number;
}

/** A second-order filter (RBJ), a0 = 1. */
class Filter {
  private b0 = 1;
  private b1 = 0;
  private b2 = 0;
  private a1 = 0;
  private a2 = 0;
  private z1 = 0;
  private z2 = 0;
  constructor(kind: "low" | "high" | "band", hz: number, q: number, sampleRate: number) {
    const w = (TAU * Math.max(20, Math.min(hz, 0.45 * sampleRate))) / sampleRate;
    const alpha = Math.sin(w) / (2 * q);
    const cos = Math.cos(w);
    const a0 = 1 + alpha;
    if (kind === "low") {
      this.b0 = (1 - cos) / 2 / a0;
      this.b1 = (1 - cos) / a0;
      this.b2 = this.b0;
    } else if (kind === "high") {
      this.b0 = (1 + cos) / 2 / a0;
      this.b1 = -(1 + cos) / a0;
      this.b2 = this.b0;
    } else {
      this.b0 = alpha / a0;
      this.b1 = 0;
      this.b2 = -alpha / a0;
    }
    this.a1 = (-2 * cos) / a0;
    this.a2 = (1 - alpha) / a0;
  }
  tick(x: number): number {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
}

/** A square wave (±1) at `phase` (0–1), its steps smoothed over a sample each side (PolyBLEP). */
function square(phase: number, dt: number): number {
  const blep = (t: number) => {
    if (t < dt) {
      const x = t / dt;
      return x + x - x * x - 1;
    }
    if (t > 1 - dt) {
      const x = (t - 1) / dt;
      return x * x + x + x + 1;
    }
    return 0;
  };
  return (phase < 0.5 ? 1 : -1) + blep(phase) - blep((phase + 0.5) % 1);
}

/** The six square waves of an 808's cymbal (Hz). */
const METAL_HZ = [205.3, 304.4, 369.6, 522.7, 540, 800];

/**
 * One hit of the plain drum on `key` (mono, as loud as the backing synth plays it at full velocity), from its start
 * to where it has died away.
 */
export function renderDrum(key: number, sampleRate: number, options: DrumOptions = {}): Float32Array {
  const kind = drumKindOf(key);
  const sr = sampleRate;
  const ratio = 2 ** (Math.max(-24, Math.min(24, options.tune ?? 0)) / 12);
  const t60 = DECAY[kind] * Math.max(0.1, Math.min(4, options.decay ?? 1));
  const decay = Math.exp(Math.log(0.001) / (t60 * sr));
  const level = DRUM_LEVEL * LEVEL[kind];
  const tone = (knob: ToneKnob) => toneOf(options.tone, knob);

  // The noise: white (the backing synth's generator and seed), its top rounded off.
  let seed = (0x1234567 + Math.imul(Math.max(0, Math.round(options.take ?? 0)), 0x2545f491)) >>> 0 || 0x1234567;
  const white = () => {
    let x = seed;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    seed = x >>> 0;
    return seed / 2147483648 - 1;
  };
  const top = new Filter("low", Math.max(500, Math.min(NOISE_TOP_HZ * ratio, 0.42 * sr)), Math.SQRT1_2, sr);
  const noise = () => top.tick(white());

  // (A snare lasts as long as the longer of its two sounds: the wires, or the shell with its overtones ringing.)
  const longest = kind === "snare" ? Math.max(1, tone("wire"), 1 + tone("ring")) : 1;
  const length = Math.max(1, Math.floor((kind === "clap" ? CLAP_TAIL_AT + t60 : t60 * longest) * sr));
  const out = new Float32Array(length);
  let env = 1;

  switch (kind) {
    case "kick":
    case "tom": {
      const sweep = tone("sweep");
      // (The kick falls from 150 Hz to 45; a tom, by its key, to 0.6 of where it starts.)
      const endHz = (kind === "kick" ? 45 : (120 + (key - 41) * 12) * (1 - 0.4 * Math.min(1, sweep))) * ratio;
      const startHz = kind === "kick" ? endHz * (1 + (150 / 45 - 1) * sweep) : (120 + (key - 41) * 12) * ratio * (1 + 0.4 * Math.max(0, sweep - 1));
      const stepEnd = endHz / sr;
      let step = startHz / sr;
      let phase = 0;
      const sweepMul = Math.exp(Math.log(0.5) / (0.04 * sr));
      const click = kind === "kick" ? tone("click") : 0;
      const clickMul = Math.exp(-1 / (0.003 * sr));
      let clickEnv = 0.8 * click;
      for (let i = 0; i < length; i++) {
        env *= decay;
        let s = Math.sin(TAU * phase);
        phase += step;
        step = stepEnd + (step - stepEnd) * sweepMul;
        if (kind === "tom") s = 0.8 * s + 0.2 * noise();
        if (click > 0) {
          s += clickEnv * noise();
          clickEnv *= clickMul;
        }
        out[i] = s * env * level;
      }
      break;
    }
    case "snare": {
      const snap = tone("snap");
      const ring = tone("ring");
      const wire = tone("wire");
      const crisp = tone("crisp");
      const drop = tone("drop");
      let phase = 0;
      if (ring === 0 && wire === 1 && crisp === 0 && drop === 0) {
        // The snare as it was: one tone and the noise, dying away together.
        for (let i = 0; i < length; i++) {
          env *= decay;
          const s = snap * noise() + (1 - snap) * Math.sin(TAU * phase);
          phase += (190 * ratio) / sr;
          out[i] = s * env * level;
        }
        break;
      }
      // The shell and the wires apart: each its own length; the shell's overtones ring on past its first tone.
      const wireDecay = Math.exp(Math.log(0.001) / (t60 * wire * sr));
      const ringDecay = Math.exp(Math.log(0.001) / (t60 * (1 + ring) * sr));
      const thin = crisp > 0 ? [0, 1].map(() => new Filter("high", 300 * 20 ** crisp, Math.SQRT1_2, sr)) : [];
      const fall = Math.exp(-1 / (DROP_SEC * sr));
      const modes = RING_MODES.map(() => 0);
      let wireEnv = 1;
      let ringEnv = 1;
      let above = drop;
      for (let i = 0; i < length; i++) {
        env *= decay;
        wireEnv *= wireDecay;
        ringEnv *= ringDecay;
        let n = noise();
        for (const f of thin) n = f.tick(n);
        const step = (190 * ratio * (1 + above)) / sr;
        above *= fall;
        let shell = Math.sin(TAU * phase) * env;
        phase += step;
        if (ring > 0) {
          for (let k = 0; k < modes.length; k++) {
            shell += ring * RING_MODES[k].level * Math.sin(TAU * modes[k]) * ringEnv;
            modes[k] += step * RING_MODES[k].ratio;
          }
        }
        out[i] = (snap * n * wireEnv + (1 - snap) * shell) * level;
      }
      break;
    }
    case "hat":
    case "openHat":
    case "cymbal":
    case "click": {
      // The noise's first difference: tilted toward the highs.
      let last = 0;
      for (let i = 0; i < length; i++) {
        const n = noise();
        out[i] = (n - last) * 0.5;
        last = n;
      }
      const metal = kind === "click" ? 0 : tone("metal");
      if (metal > 0) {
        // Six squares through a high-pass (what is left is their upper harmonics), as loud as the noise they replace.
        const hp = [0, 1].map(() => new Filter("high", (kind === "cymbal" ? 3000 : 7000) * ratio, Math.SQRT1_2, sr));
        const phases = METAL_HZ.map((_, k) => (k * 0.37) % 1);
        const m = new Float32Array(length);
        let sumN = 0;
        let sumM = 0;
        for (let i = 0; i < length; i++) {
          let s = 0;
          for (let k = 0; k < METAL_HZ.length; k++) {
            const dt = (METAL_HZ[k] * ratio) / sr;
            s += square(phases[k], dt);
            phases[k] = (phases[k] + dt) % 1;
          }
          m[i] = hp[1].tick(hp[0].tick(s / METAL_HZ.length));
          sumN += out[i] * out[i];
          sumM += m[i] * m[i];
        }
        const match = sumM > 0 ? Math.sqrt(sumN / sumM) : 0;
        for (let i = 0; i < length; i++) out[i] = (1 - metal) * out[i] + metal * match * m[i];
      }
      for (let i = 0; i < length; i++) {
        env *= decay;
        out[i] = out[i] * env * level;
      }
      break;
    }
    case "clap": {
      // Hands not quite together: three short bursts of band-passed noise, then the room's tail.
      const band = new Filter("band", 1200 * ratio, 1.4, sr);
      const air = new Filter("high", 5000 * ratio, Math.SQRT1_2, sr);
      const burst = Math.exp(-1 / (0.0035 * sr));
      const gap = Math.round(CLAP_GAP * sr);
      const tailAt = Math.round(CLAP_TAIL_AT * sr);
      let e = 1;
      let peak = 0;
      for (let i = 0; i < length; i++) {
        if (i < tailAt) e = i % gap === 0 ? 1 : e * burst;
        else e = i === tailAt ? 1 : e * decay;
        const n = white();
        out[i] = (band.tick(n) + 0.12 * air.tick(n)) * e;
        peak = Math.max(peak, Math.abs(out[i]));
      }
      const g = peak > 0 ? level / peak : 0;
      for (let i = 0; i < length; i++) out[i] *= g;
      break;
    }
    case "rim": {
      // A stick on the rim: two short tones and a tick of noise.
      for (let i = 0; i < length; i++) {
        env *= decay;
        const t = i / sr;
        const s = 0.6 * Math.sin(TAU * 1700 * ratio * t) + 0.3 * Math.sin(TAU * 430 * ratio * t) + 0.25 * noise();
        out[i] = s * env * level;
      }
      break;
    }
    case "cowbell": {
      // Two squares a fifth-and-a-bit apart (an 808's), rounded off; a quick fall, then the ring.
      const round = new Filter("low", 5000 * ratio, Math.SQRT1_2, sr);
      const body = new Filter("high", 400 * ratio, Math.SQRT1_2, sr);
      const quick = Math.exp(-1 / (0.012 * sr));
      let fast = 1;
      let p1 = 0;
      let p2 = 0.37;
      const d1 = (540 * ratio) / sr;
      const d2 = (800 * ratio) / sr;
      for (let i = 0; i < length; i++) {
        env *= decay;
        fast *= quick;
        const s = body.tick(round.tick(0.5 * (square(p1, d1) + square(p2, d2))));
        p1 = (p1 + d1) % 1;
        p2 = (p2 + d2) % 1;
        out[i] = s * (0.65 * fast + 0.35 * env) * level;
      }
      break;
    }
  }
  // (It stops at −60 dB: the last few ms go to nothing, so the end is no step.)
  const fade = Math.min(length, Math.round(0.003 * sr));
  for (let i = 0; i < fade; i++) out[length - 1 - i] *= i / fade;
  return out;
}

/** A clap's bursts: how far apart, and where its tail begins (seconds). */
const CLAP_GAP = 0.011;
const CLAP_TAIL_AT = 0.033;
