// Where the sounds of a spoken line begin (design.md 97), for putting a line onto the beat: not where a consonant
// starts but where the sound proper (its vowel) sets in — that is what is heard on the beat; an "s" before it sticks
// out ahead. Found as the rises of the bands a vowel is strong in, each sound once; a guess, to be put right by hand.

export interface SoundHead {
  /** Where the sound proper sets in (seconds into the recording). */
  at: number;
  /** Where to cut before it: the quietest place between it and the sound before, its consonant left whole. */
  cut: number;
}

/** How finely: the least a rise must come to (dB, over the bands). */
export const FINENESS = { few: 20, usual: 13, many: 8 } as const;
export type Fineness = keyof typeof FINENESS;

const STEP_SEC = 0.005;
/** The bands looked at (Hz); the first LOW of them are where a vowel is strong and a hiss is not. */
const BANDS = [250, 500, 900, 1700, 2900];
const LOW = 3;
/** A rise is measured across this long to either side. */
const SIDE = 4;
/** Two sounds are at least this far apart (a fast speaker's syllables are 90 ms). */
const APART_SEC = 0.07;
/** A sound's vowel is no further below the line's loudest than this (dB). */
const FLOOR_DB = 32;
/** What a change of colour counts against a rise in level. */
const TURN = 2.2;
/** A consonant is no longer than this. */
const CONSONANT_SEC = 0.17;

/** The sounds that set in between two places of a recording (seconds). */
export function soundHeads(channels: readonly Float32Array[], sampleRate: number, from: number, to: number, fineness: Fineness = "usual"): SoundHead[] {
  const x = channels[0];
  if (!x) return [];
  const step = Math.max(1, Math.round(STEP_SEC * sampleRate));
  // (A little before the stretch too: a sound at its very start is a rise only against what was there.)
  const lead = Math.max(0, Math.floor(from * sampleRate) - step * 20);
  const end = Math.min(x.length, Math.ceil(to * sampleRate));
  const count = Math.floor((end - lead) / step);
  if (count < SIDE * 2 + 2) return [];
  const bands = BANDS.map((hz) => bandLevels(channels, lead, step, count, hz, sampleRate));
  const whole = new Float32Array(count);
  for (let k = 0; k < count; k++) {
    let e = 1e-12;
    for (const y of channels) for (let i = lead + k * step; i < lead + (k + 1) * step; i++) e += y[i] ** 2;
    whole[k] = 10 * Math.log10(e / step);
  }
  const low = new Float32Array(count);
  for (let k = 0; k < count; k++) {
    let e = 0;
    for (let b = 0; b < LOW; b++) e += 10 ** (bands[b][k] / 10);
    low[k] = 10 * Math.log10(e + 1e-12);
  }
  let top = -120;
  for (const v of low) if (v > top) top = v;
  if (top < -70) return [];
  const floor = top - FLOOR_DB;
  // (Nothing under the floor counts: the rise from silence is the rise from there.)
  const at = (y: Float32Array, k: number) => Math.max(floor - 6, y[Math.max(0, Math.min(count - 1, k))]);
  const after = (k: number) => Math.max(at(low, k + 2), at(low, k + 4), at(low, k + 6));
  // How much the sound's colour changes there (its bands against one another, whatever its level): an "n" or "m" opening
  // into its vowel, one vowel going over into another.
  const turn = new Float32Array(count);
  for (let k = SIDE + 2; k < count - SIDE - 2; k++) {
    if (low[k] < floor + 8) continue;
    const a = BANDS.map((_, b) => (at(bands[b], k - SIDE - 2) + at(bands[b], k - SIDE) + at(bands[b], k - SIDE + 2)) / 3);
    const c = BANDS.map((_, b) => (at(bands[b], k + SIDE - 2) + at(bands[b], k + SIDE) + at(bands[b], k + SIDE + 2)) / 3);
    const ma = a.reduce((s, v) => s + v, 0) / a.length;
    const mc = c.reduce((s, v) => s + v, 0) / c.length;
    // (Getting duller is a sound closing, not one setting in: it counts for less.)
    turn[k] = a.reduce((s, v, b) => s + Math.abs(c[b] - mc - (v - ma)), 0) / a.length + Math.max(0, mc - ma) - 0.5 * Math.max(0, ma - mc);
  }
  const rise = new Float32Array(count);
  for (let k = 0; k < count; k++) {
    if (after(k) < floor + 4) continue;
    let r = 0;
    // The low bands together (a sound setting in), and each band on its own (one vowel going over into another).
    for (let b = 0; b < BANDS.length; b++) r += Math.max(0, at(bands[b], k + SIDE) - at(bands[b], k - SIDE)) / BANDS.length;
    rise[k] = Math.max(0, at(low, k + SIDE) - at(low, k - SIDE)) * 0.6 + r * 0.8 + turn[k] * TURN;
  }
  const least = FINENESS[fineness];
  const apart = Math.round(APART_SEC / STEP_SEC);
  const peaks: number[] = [];
  for (let k = 1; k < count - 1; k++) if (rise[k] >= least && rise[k] >= rise[k - 1] && rise[k] > rise[k + 1]) peaks.push(k);
  // Of two too near each other, the one that leads to the stronger sound (a "k" and its vowel: the vowel).
  peaks.sort((a, b) => after(b) + rise[b] * 0.5 - (after(a) + rise[a] * 0.5));
  const kept: number[] = [];
  for (const p of peaks) if (kept.every((q) => Math.abs(q - p) >= apart)) kept.push(p);
  kept.sort((a, b) => a - b);
  const sec = (k: number) => (lead + k * step) / sampleRate;
  const heads: SoundHead[] = [];
  let previous = 0;
  for (const p of kept) {
    // The sound proper: where its level has come half the way up.
    const half = (at(low, p - SIDE) + at(low, p + SIDE)) / 2;
    let k = p - SIDE;
    while (k < p + SIDE && at(low, k) < half) k++;
    // The cut: where the sound before it has died away — its vowel's bands, so that a hiss or a burst stays whole with
    // the sound it belongs to; after a silence, just before the consonant.
    const start = Math.max(previous, p - Math.round(CONSONANT_SEC / STEP_SEC), 0);
    let valley = k;
    for (let j = k; j >= start; j--) if (low[j] < low[valley]) valley = j;
    let cut = valley;
    while (cut > start && at(low, cut - 1) < Math.max(at(low, valley) + 6, floor)) cut--;
    while (cut < k - 1 && whole[cut] < top - 55) cut++;
    const head = { at: sec(k), cut: sec(Math.min(cut, k)) };
    if (head.at >= from && head.at < to) heads.push({ at: head.at, cut: Math.max(from, head.cut) });
    previous = p + SIDE;
  }
  return heads;
}

/** A band's level (dB) step by step. */
function bandLevels(channels: readonly Float32Array[], lead: number, step: number, count: number, hz: number, sampleRate: number): Float32Array {
  const w = (2 * Math.PI * Math.min(hz, sampleRate * 0.45)) / sampleRate;
  const alpha = Math.sin(w) / 2;
  const b0 = alpha / (1 + alpha);
  const a1 = (-2 * Math.cos(w)) / (1 + alpha);
  const a2 = (1 - alpha) / (1 + alpha);
  const out = new Float32Array(count);
  for (const x of channels) {
    let x1 = 0;
    let x2 = 0;
    let y1 = 0;
    let y2 = 0;
    for (let k = 0; k < count; k++) {
      let e = 0;
      for (let i = lead + k * step; i < lead + (k + 1) * step; i++) {
        const y = b0 * (x[i] - x2) - a1 * y1 - a2 * y2;
        x2 = x1;
        x1 = x[i];
        y2 = y1;
        y1 = y;
        e += y * y;
      }
      out[k] += e / step;
    }
  }
  for (let k = 0; k < count; k++) out[k] = 10 * Math.log10(out[k] + 1e-12);
  return out;
}
