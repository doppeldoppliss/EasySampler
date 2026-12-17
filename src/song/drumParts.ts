// What the plain drums are built from (design.md 99): filters, noise, and struck bodies. A body that rings — a
// cymbal's plate, a wood block, a drumhead — is a set of modes: damped sines, each with its own pitch, loudness and
// length. A plate has a great many of them at no simple ratios, which is what makes metal sound like metal and not
// like filtered noise. And the hand percussion of the GM kit, an instrument per key.
// Nothing here is drawn by chance: the same settings make the same sound every time.

const TAU = 2 * Math.PI;

/** A second-order filter (RBJ), a0 = 1. */
export class Filter {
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

/** White noise (−1…1) from a seed (xorshift). */
export function whiteNoise(seed: number): () => number {
  let x = seed >>> 0 || 0x1234567;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    return x / 2147483648 - 1;
  };
}

/** One damped sine of a struck body. */
export interface Mode {
  hz: number;
  level: number;
  /** Seconds to −60 dB. */
  t60: number;
  /** Where in its cycle it starts (0–1; 0: from nothing). */
  phase?: number;
}

/** Modes added to `out` from sample `at` on, at `gain`. Those past the band are left out. */
export function addModes(out: Float32Array, modes: readonly Mode[], gain: number, sampleRate: number, at = 0): void {
  for (const m of modes) {
    if (m.hz <= 0 || m.hz > 0.45 * sampleRate || m.level === 0) continue;
    const w = (TAU * m.hz) / sampleRate;
    const r = 10 ** (-3 / Math.max(1, m.t60 * sampleRate));
    const a1 = 2 * r * Math.cos(w);
    const a2 = -r * r;
    const p = TAU * (m.phase ?? 0);
    const g = gain * m.level;
    let y1 = g * Math.sin(p - w) / r;
    let y2 = (g * Math.sin(p - 2 * w)) / (r * r);
    const end = Math.min(out.length, at + Math.ceil(m.t60 * sampleRate));
    for (let i = at; i < end; i++) {
      const y = a1 * y1 + a2 * y2;
      y2 = y1;
      y1 = y;
      out[i] += y;
    }
  }
}

/** A short burst of noise above `hz`, dying away with time constant `tau` (seconds), added from `at` on. */
export function addBurst(out: Float32Array, noise: () => number, hz: number, tau: number, gain: number, sampleRate: number, at = 0): void {
  const f = new Filter("high", hz, Math.SQRT1_2, sampleRate);
  const mul = Math.exp(-1 / (tau * sampleRate));
  let e = gain;
  for (let i = at; i < out.length && e > gain * 1e-3; i++) {
    out[i] += f.tick(noise()) * e;
    e *= mul;
  }
}

/**
 * A cymbal's plate: modes spread over the band, closer together toward the top, none a multiple of another; the
 * high ones die first, as a plate's do. `take` moves how they start against each other, not where they are.
 */
export function plateModes(loHz: number, hiHz: number, count: number, t60: number, take: number, seed: number): Mode[] {
  const place = whiteNoise(seed);
  const start = whiteNoise(seed + 7919 * (take + 1));
  const modes: Mode[] = [];
  for (let k = 0; k < count; k++) {
    // (Evenly by the root of the pitch — between evenly by octave and evenly by Hz — each moved about its place.)
    const u = (k + 0.5 + 0.45 * place()) / count;
    const hz = (Math.sqrt(loHz) + (Math.sqrt(hiHz) - Math.sqrt(loHz)) * u) ** 2;
    const level = (0.35 + 0.65 * Math.abs(place())) * Math.min(1, (hz / loHz) ** 0.5 / 1.5);
    modes.push({ hz, level, t60: t60 * Math.min(1, Math.max(0.12, (loHz * 2.5) / hz) ** 0.7) * (0.8 + 0.4 * Math.abs(place())), phase: 0.5 + 0.5 * start() });
  }
  return modes;
}

// ---- The GM kit's hand percussion: an instrument per key.

/** What a percussion key is made as. */
type Body =
  /** A drumhead struck by hand: its modes, its pitch settling, the slap. */
  | { body: "head"; hz: number; slap: number; bend: number }
  /** Wood, a bell or a bar: modes at these ratios, the upper ones shorter by `damp`. */
  | { body: "bar"; hz: number; ratios: readonly number[]; damp: number; tick: number }
  /** Grains in a shell: noise about a band, with a swell before the hit and the grains falling after. */
  | { body: "grains"; hz: number; q: number; swell: number; jingle: number }
  /** Strokes in a row (a guiro's notches, a vibraslap's teeth): `rate` a second, going to `rateEnd`. */
  | { body: "strokes"; hz: number; q: number; rate: number; rateEnd: number; rise: boolean }
  /** A held tone (a whistle, a cuica): its pitch from → to, with a trill. */
  | { body: "tone"; from: number; to: number; trill: number; breath: number; overtones: number };
interface Percussion {
  t60: number;
  /** Its peak, against a kick's. */
  level: number;
  make: Body;
}

const WOOD = [1, 2.57, 4.2] as const;
const AGOGO = [1, 1.51, 2.62, 3.9, 5.1] as const;
const TRIANGLE = [1, 1.83, 2.77, 3.94, 5.27, 6.9] as const;
const PERCUSSION: Record<number, Percussion> = {
  54: { t60: 0.28, level: 0.25, make: { body: "grains", hz: 7500, q: 0.8, swell: 0, jingle: 1 } },
  58: { t60: 1.1, level: 0.43, make: { body: "strokes", hz: 2300, q: 5, rate: 42, rateEnd: 24, rise: false } },
  60: { t60: 0.16, level: 0.88, make: { body: "head", hz: 420, slap: 0.35, bend: 0.12 } },
  61: { t60: 0.22, level: 0.76, make: { body: "head", hz: 290, slap: 0.3, bend: 0.12 } },
  62: { t60: 0.09, level: 0.98, make: { body: "head", hz: 340, slap: 0.8, bend: 0.1 } },
  63: { t60: 0.35, level: 0.77, make: { body: "head", hz: 225, slap: 0.25, bend: 0.1 } },
  64: { t60: 0.42, level: 0.71, make: { body: "head", hz: 165, slap: 0.2, bend: 0.1 } },
  65: { t60: 0.4, level: 0.77, make: { body: "head", hz: 360, slap: 0.6, bend: 0.2 } },
  66: { t60: 0.5, level: 0.78, make: { body: "head", hz: 240, slap: 0.55, bend: 0.2 } },
  67: { t60: 0.5, level: 0.32, make: { body: "bar", hz: 930, ratios: AGOGO, damp: 0.6, tick: 0.2 } },
  68: { t60: 0.6, level: 0.33, make: { body: "bar", hz: 660, ratios: AGOGO, damp: 0.6, tick: 0.2 } },
  69: { t60: 0.1, level: 0.29, make: { body: "grains", hz: 8500, q: 1.1, swell: 0.02, jingle: 0 } },
  70: { t60: 0.07, level: 0.29, make: { body: "grains", hz: 6200, q: 1.4, swell: 0.012, jingle: 0 } },
  71: { t60: 0.16, level: 0.14, make: { body: "tone", from: 2350, to: 2350, trill: 28, breath: 0.25, overtones: 0 } },
  72: { t60: 0.55, level: 0.14, make: { body: "tone", from: 2350, to: 2300, trill: 28, breath: 0.25, overtones: 0 } },
  73: { t60: 0.1, level: 0.41, make: { body: "strokes", hz: 3000, q: 2.5, rate: 110, rateEnd: 140, rise: true } },
  74: { t60: 0.4, level: 0.51, make: { body: "strokes", hz: 2700, q: 2.5, rate: 65, rateEnd: 130, rise: true } },
  75: { t60: 0.1, level: 0.35, make: { body: "bar", hz: 2500, ratios: [1, 2.71], damp: 0.8, tick: 0.15 } },
  76: { t60: 0.09, level: 0.68, make: { body: "bar", hz: 1150, ratios: WOOD, damp: 0.7, tick: 0.3 } },
  77: { t60: 0.11, level: 0.65, make: { body: "bar", hz: 780, ratios: WOOD, damp: 0.7, tick: 0.3 } },
  78: { t60: 0.16, level: 0.21, make: { body: "tone", from: 560, to: 760, trill: 0, breath: 0.12, overtones: 0.6 } },
  79: { t60: 0.35, level: 0.21, make: { body: "tone", from: 420, to: 640, trill: 0, breath: 0.12, overtones: 0.6 } },
  80: { t60: 0.16, level: 0.23, make: { body: "bar", hz: 1620, ratios: TRIANGLE, damp: 0.15, tick: 0.2 } },
  81: { t60: 1.8, level: 0.14, make: { body: "bar", hz: 1620, ratios: TRIANGLE, damp: 0.15, tick: 0.2 } },
};

/** The percussion keys with an instrument of their own. */
export const PERCUSSION_KEYS: readonly number[] = Object.keys(PERCUSSION).map(Number);

/** The instrument of a percussion key, its peak at its level (1 = a kick's); null for a key that is none. */
export function renderPercussion(key: number, sampleRate: number, ratio: number, length: number, take: number): Float32Array | null {
  const p = PERCUSSION[key];
  if (!p) return null;
  const sr = sampleRate;
  const t60 = p.t60 * length;
  const noise = whiteNoise(0x2f6e2b1 + key * 7919 + take * 104729);
  const m = p.make;
  const swell = m.body === "grains" ? m.swell : 0;
  const out = new Float32Array(Math.max(1, Math.round((t60 + swell) * sr)));
  const fall = 10 ** (-3 / (t60 * sr));
  switch (m.body) {
    case "head": {
      const hz = m.hz * ratio;
      // The first mode bends down into its note; the ones above it are gone sooner.
      const settle = Math.exp(-1 / (0.012 * sr));
      const heads = [1, 1.593, 2.136, 2.653].map((r, k) => ({ r, level: [1, 0.5, 0.28, 0.16][k], mul: 10 ** (-3 / (t60 * [1, 0.6, 0.42, 0.32][k] * sr)), e: 1, phase: 0 }));
      let bend = m.bend;
      for (let i = 0; i < out.length; i++) {
        let s = 0;
        for (const h of heads) {
          s += h.level * h.e * Math.sin(TAU * h.phase);
          h.phase += (hz * h.r * (1 + bend)) / sr;
          h.e *= h.mul;
        }
        bend *= settle;
        out[i] = s;
      }
      addBurst(out, noise, 1200 * ratio, 0.004, 1.2 * m.slap, sr);
      break;
    }
    case "bar":
      addModes(out, m.ratios.map((r, k) => ({ hz: m.hz * ratio * r, level: 1 / (1 + 0.8 * k), t60: t60 / (1 + m.damp * k) })), 1, sr);
      addBurst(out, noise, 3000 * ratio, 0.0015, m.tick, sr);
      break;
    case "grains": {
      const band = new Filter("band", m.hz * ratio, m.q, sr);
      const rise = Math.round(swell * sr);
      let e = 1;
      for (let i = 0; i < out.length; i++) {
        const env = i < rise ? 0.35 * (i / rise) ** 2 : e;
        if (i >= rise) e *= fall;
        // (Grains, not hiss: most samples carry little, a few a lot.)
        const n = noise();
        out[i] = band.tick(n * Math.abs(n) * 1.7) * env;
      }
      if (m.jingle > 0) {
        // Small discs meeting again and again, each time weaker: two sounds in one shake.
        const jingles = plateModes(4200 * ratio, 13000 * ratio, 26, t60, take, 0x51ed27);
        for (const [at, g] of [[0, 1], [0.021, 0.55], [0.047, 0.35]] as const) addModes(out, jingles, 0.05 * m.jingle * g, sr, Math.round(at * sr));
      }
      break;
    }
    case "strokes": {
      const band = new Filter("band", m.hz * ratio, m.q, sr);
      const body = new Filter("band", m.hz * ratio * 1.9, m.q, sr);
      const tau = Math.exp(-1 / (0.0016 * sr));
      let e = 0;
      let next = 0;
      for (let i = 0; i < out.length; i++) {
        const u = i / out.length;
        if (i >= next) {
          e = m.rise ? (0.35 + 0.65 * Math.sin(Math.PI * Math.min(1, u * 1.1 + 0.1))) * (0.85 + 0.15 * noise()) : 10 ** (-1.6 * u) * (0.85 + 0.15 * noise());
          next = i + sr / (m.rate + (m.rateEnd - m.rate) * u);
        }
        const x = noise() * e;
        out[i] = band.tick(x) + 0.5 * body.tick(x);
        e *= tau;
      }
      break;
    }
    case "tone": {
      const breath = new Filter("band", m.from * ratio, 2, sr);
      const edge = Math.max(1, Math.round(0.006 * sr));
      let phase = 0;
      for (let i = 0; i < out.length; i++) {
        const u = i / out.length;
        const t = i / sr;
        const trill = m.trill ? Math.sin(TAU * m.trill * t) : 0;
        phase += ((m.from + (m.to - m.from) * Math.sin(0.5 * Math.PI * u)) * ratio * (1 + 0.025 * trill)) / sr;
        const env = Math.min(1, i / edge) * Math.min(1, (out.length - i) / (0.25 * out.length)) * (1 - 0.35 * (0.5 + 0.5 * trill) * (m.trill ? 1 : 0));
        out[i] = (Math.sin(TAU * phase + m.overtones * Math.sin(TAU * phase)) + m.breath * 2 * breath.tick(noise())) * env;
      }
      break;
    }
  }
  let peak = 0;
  for (let i = 0; i < out.length; i++) peak = Math.max(peak, Math.abs(out[i]));
  const g = peak > 0 ? p.level / peak : 0;
  for (let i = 0; i < out.length; i++) out[i] *= g;
  return out;
}
