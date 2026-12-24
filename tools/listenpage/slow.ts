// A trial, not in the app (design.md 103): a line slowed by its vowels. Noise and quick changes — the consonants —
// go by at the recording's own speed, what holds still is slowed by that much more, and every sound's vowel begins
// when it would have at an even speed. Heard on the 聴き比べ page before anything of it is built into the app.

import { StretchReader } from "../../src/song/stretch";

const STEP_SEC = 0.0025;
const WINDOW_SEC = 0.02;
/** A place slower than this against the recording is not asked for: what is missing is spread over the consonants too. */
const SLOWEST = 0.25;

/** How much each step of the recording may be slowed: 1 = as much as it takes (a vowel, silence), 0 = not at all (noise). And where voices begin. */
export function givesWay(x: Float32Array, sr: number): { step: number; share: number[]; begins: number[] } {
  const step = Math.round(STEP_SEC * sr), win = Math.round(WINDOW_SEC * sr), n = Math.floor(x.length / step);
  const level: number[] = [], tone: number[] = [], shape: number[][] = [];
  // (Three bands' levels, from differences: enough to see the sound change.)
  for (let k = 0; k < n; k++) {
    const a = k * step - (win >> 1);
    let e = 0;
    for (let i = 0; i < win; i++) e += (x[a + i] ?? 0) ** 2;
    level.push(e / win);
    let best = 0;
    for (let lag = Math.round(0.0022 * sr); lag <= 0.0125 * sr; lag += 3) {
      let d = 0, p = 1e-7, q = 1e-7;
      for (let i = 0; i < win; i += 3) { const u = x[a + i] ?? 0, v = x[a + i + lag] ?? 0; d += u * v; p += u * u; q += v * v; }
      best = Math.max(best, d / Math.sqrt(p * q));
    }
    tone.push(best);
    let d1 = 0, d4 = 0;
    for (let i = 0; i < win; i++) { const u = x[a + i] ?? 0; d1 += (u - (x[a + i - 1] ?? 0)) ** 2; d4 += (u - (x[a + i - 8] ?? 0)) ** 2; }
    shape.push([e, d4, d1].map((v) => 10 * Math.log10(v / win + 1e-7)));
  }
  const top = Math.max(...level);
  const voiced = level.map((e, k) => e > top * 1e-3 && tone[k] > 0.7);
  const quiet = level.map((e) => e < top * 3e-5);
  const share = level.map((_, k) => {
    if (quiet[k]) return 1;
    if (!voiced[k]) return 0;
    const a = shape[Math.max(0, k - 4)], b = shape[Math.min(n - 1, k + 4)];
    const moved = Math.max(...a.map((v, i) => Math.abs(v - b[i]))); // dB in 20 ms
    return Math.max(0.1, Math.min(1, 1.25 - moved / 12));
  });
  const begins: number[] = [];
  for (let k = 1; k < n; k++) if (voiced[k] && !voiced[k - 1] && voiced.slice(k, k + 8).every(Boolean)) begins.push(k);
  return { step, share, begins };
}

/** The recording from a to b (seconds) at `rate`, its vowels giving way. */
export function slowed(x: Float32Array, sr: number, a: number, b: number, rate: number): Float32Array {
  const { step, share, begins } = givesWay(x, sr);
  const first = Math.round((a * sr) / step), last = Math.round((b * sr) / step);
  const edges = [first, ...begins.filter((k) => k > first + 8 && k < last - 8), last];
  const rates: number[] = [];
  for (let e = 0; e + 1 < edges.length; e++) {
    const part = share.slice(edges[e], edges[e + 1]);
    const extra = part.length * (1 / rate - 1);
    const most = 1 / SLOWEST - 1;
    // each step takes 1 + g·share of its time; none more than SLOWEST allows, the rest evenly
    let g = extra / Math.max(1e-6, part.reduce((s, v) => s + v, 0));
    g = Math.min(g, most);
    const rest = (extra - g * part.reduce((s, v) => s + v, 0)) / part.length;
    for (const v of part) rates.push(1 / (1 + g * v + Math.max(0, rest)));
  }
  const out = new Float32Array(Math.round(((last - first) * step) / rate));
  const reader = new StretchReader([x], sr, first * step, rates[0] === 1 ? 0.999 : rates[0], true);
  const side = new Float32Array(out.length);
  let at = 0;
  for (let k = 0, due = 0; k < rates.length; k++) {
    due += step / rates[k];
    const count = Math.min(out.length, Math.round(due)) - at;
    if (count <= 0) continue;
    reader.turn((first + k) * step, rates[k] === 1 ? 0.999 : rates[k]);
    reader.read(out.subarray(at, at + count), side, count);
    at += count;
  }
  return out;
}
