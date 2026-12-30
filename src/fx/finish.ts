// マスターを仕上げる (design.md 119): the master's トランジェント, コンプレッサー, サチュレーション and リミッター
// set from the song itself. Each is a taste more than a repair, so how much is asked for is the song's own setting
// (仕上げ: 控えめ / 強め); what the measuring does is turn that into knobs that do the same to a quiet mix and to
// a loud one — a threshold is a height in dBFS, and the saturation bends a loud mix many times as much as a quiet
// one at the same drive. A song that has a thing already (it hits, it is even) is not given more of it.
//
// Worked out where the song was rendered (the render worker), in one go: the song without its master goes in, and
// the chain is run over it as far as each step needs.

import type { FxSettings } from "../instrument/types";
import { DEFAULT_FX } from "../instrument/types";
import { integratedLoudness, truePeak } from "../audio/loudness";
import { lowPunchDb } from "../audio/punch";
import { FxChain } from "./chain";

/** How much is asked for. */
export type FinishLevel = "light" | "strong";
export const FINISH: Record<FinishLevel, { attackDb: number; reductionDb: number; distortionDb: number; limitDb: number; plrDb: number; punchLossDb: number }> = {
  light: { attackDb: 1.5, reductionDb: 1, distortionDb: -34, limitDb: 2, plrDb: 11, punchLossDb: 0.7 },
  strong: { attackDb: 3, reductionDb: 2, distortionDb: -28, limitDb: 3.5, plrDb: 9.5, punchLossDb: 1.5 },
};

/** The groups of the master this sets before the EQ's end of the chain, in the chain's order; the limiter comes last of all. */
export const SHAPERS = ["transient", "compressor", "saturation"] as const;
export type Shaper = (typeof SHAPERS)[number];

/** A song whose attacks stand this far out (attackDbOf) hits already; one less than this apart loud to soft (evenDbOf) is even already. */
export const HITS_DB = 8;
export const EVEN_DB = 1.5;
/** The compressor may leave the peak this much further over the loudness than it was (dB), no more. */
const PLR_WORSE_DB = 0.6;
/** The saturation's drive: enough for its even harmonics; how much is heard is the mix. */
const SAT_DRIVE = 0.15;
const SAT_MOST = 0.35;
/** The limiter's ceiling (dBFS): the wave between the samples stands up to half a dB over them, and that is to stay under −1. */
export const LIMIT_CEILING_DB = -1.5;

/** The limiter never takes the kick's punch (lowPunchDb) under this: the diagnosis calls less than 7 dB weak. */
const PUNCH_FLOOR_DB = 7.2;

type Sides = [Float32Array, Float32Array];

export interface ShapeResult {
  transient: { settings: FxSettings["transient"]; from: number; to: number } | null;
  compressor: { settings: FxSettings["compressor"]; from: number; to: number; reductionDb: number } | null;
  saturation: { settings: FxSettings["saturation"]; distortionDb: number } | null;
  /** What the song had before anything was put on: how far its attacks stand out, how uneven it is (dB). */
  attackDb: number;
  evenDb: number;
}

export interface LimitResult {
  settings: FxSettings["limiter"];
  /** How far the highest peaks are held down (dB), and the peak over the loudness before and after. */
  reductionDb: number;
  beforePlr: number;
  afterPlr: number;
}

const dB = (x: number) => 20 * Math.log10(Math.max(1e-12, x));
const powerDb = (x: number) => 10 * Math.log10(Math.max(1e-20, x));
const half = (x: number) => Math.round(x * 2) / 2;

/** Whether a group stays as it is when nothing is found for it: the user's own, but for the compressor (it spreads the peaks 密度を上げる brings in). */
export const keptOwn = (fx: FxSettings, g: Shaper | "limiter"): boolean => g !== "compressor" && fx[g].on && !fx[g].auto;

/** The song through these groups of the master alone. */
function through(song: Sides, sampleRate: number, fx: FxSettings, groups: readonly (keyof FxSettings)[]): Sides {
  const only = structuredClone(DEFAULT_FX);
  for (const g of groups) (only as unknown as Record<string, unknown>)[g] = structuredClone(fx[g]);
  if (!groups.some((g) => only[g].on)) return song;
  const chain = new FxChain(sampleRate);
  chain.set(only);
  chain.reset();
  const out: Sides = [song[0].slice(), song[1].slice()];
  for (let i = 0; i < out[0].length; i += 1024) {
    const n = Math.min(1024, out[0].length - i);
    chain.process(out[0].subarray(i, i + n), out[1].subarray(i, i + n), n);
  }
  return out;
}

/** The mean power of each stretch of `sec` seconds. */
function powers([l, r]: Sides, sampleRate: number, sec: number): number[] {
  const n = Math.max(1, Math.round(sec * sampleRate));
  const out: number[] = [];
  for (let i = 0; i + n <= l.length; i += n) {
    let e = 0;
    for (let j = i; j < i + n; j++) e += l[j] * l[j] + r[j] * r[j];
    out.push(e / n);
  }
  return out;
}

/** How far a song's attacks stand out (dB): over each 3 s, its loudest 10 ms against its mean; the middle one of those. */
export function attackDbOf(song: Sides, sampleRate: number): number {
  const p = powers(song, sampleRate, 0.01);
  const each: number[] = [];
  for (let i = 0; i + 300 <= p.length; i += 300) {
    let sum = 0;
    let most = 0;
    for (let j = i; j < i + 300; j++) {
      sum += p[j];
      most = Math.max(most, p[j]);
    }
    if (sum / 300 > 1e-7) each.push(powerDb(most / (sum / 300)));
  }
  each.sort((a, b) => a - b);
  return each.length ? each[Math.floor(each.length / 2)] : NaN;
}

/** How uneven a song is (dB): its 0.4 s stretches, the near-silent ones left out — the 95th loudest percentile over the 10th. */
export function evenDbOf(song: Sides, sampleRate: number): number {
  const p = powers(song, sampleRate, 0.4);
  const mean = p.reduce((a, b) => a + b, 0) / Math.max(1, p.length);
  const on = p.filter((x) => x > mean / 300).map(powerDb).sort((a, b) => a - b);
  if (on.length < 5) return NaN;
  const at = (q: number) => on[Math.round((on.length - 1) * q)];
  return at(0.95) - at(0.1);
}

/** How far the compressor (as FxChain runs it) would bring the song's power down at each threshold (dB). */
function reductions([l, r]: Sides, sampleRate: number, c: FxSettings["compressor"], thresholds: readonly number[]): number[] {
  // (Every fourth sample's worth: the peak of four, the followers' coefficients to the fourth.)
  const step = 4;
  const atk = Math.exp(-step / ((c.attackMs / 1000) * sampleRate));
  const rel = Math.exp(-step / ((c.releaseMs / 1000) * sampleRate));
  const slope = 1 - 1 / c.ratio;
  const gr = new Float64Array(thresholds.length);
  const kept = new Float64Array(thresholds.length);
  let all = 0;
  for (let i = 0; i + step <= l.length; i += step) {
    let peak = 0;
    let e = 0;
    for (let j = i; j < i + step; j++) {
      peak = Math.max(peak, Math.abs(l[j]), Math.abs(r[j]));
      e += l[j] * l[j] + r[j] * r[j];
    }
    all += e;
    const level = dB(peak);
    for (let k = 0; k < thresholds.length; k++) {
      const want = level > thresholds[k] ? (level - thresholds[k]) * slope : 0;
      const a = want > gr[k] ? atk : rel;
      gr[k] = a * gr[k] + (1 - a) * want;
      kept[k] += gr[k] > 1e-4 ? e * 10 ** (-gr[k] / 10) : e;
    }
  }
  return thresholds.map((_, k) => (all > 0 ? -powerDb(kept[k] / all) : 0));
}

/**
 * How much of the saturation (at SAT_DRIVE) to mix in so that what it adds to the song — all that is not the song
 * itself at another level — stands `distortionDb` under it. From the samples' own heights: the curve has no memory.
 */
export function saturationFor(song: Sides, distortionDb: number): FxSettings["saturation"] | null {
  const drive = 1 + SAT_DRIVE * 14;
  const bias = 0.2 * SAT_DRIVE;
  const norm = 1 / Math.tanh(drive);
  const zero = Math.tanh(bias);
  let n = 0, x2 = 0, w1 = 0, w2 = 0, xw = 0;
  for (const c of song)
    for (let i = 0; i < c.length; i += 3) {
      const x = c[i];
      const w = (Math.tanh(drive * x + bias) - zero) * norm;
      n++;
      x2 += x * x;
      w1 += w;
      w2 += w * w;
      xw += x * w;
    }
  if (!(x2 / Math.max(1, n) > 1e-8)) return null;
  const gain = xw / x2;
  const added = Math.max(0, w2 - (w1 * w1) / n - gain * gain * x2);
  if (!(added > 0)) return null;
  // m·√added against (1 − m + m·gain)·√x2, at the ratio asked for.
  const ratio = 10 ** (distortionDb / 20) * Math.sqrt(x2 / added);
  const mix = ratio / (1 + ratio - ratio * gain);
  const most = mix > 0 ? Math.min(SAT_MOST, mix) : SAT_MOST;
  return { on: true, auto: true, drive: SAT_DRIVE, mix: Math.max(0.01, Math.round(most * 100) / 100) };
}

/**
 * The master's トランジェント, コンプ and サチュレーション for a song (`song`: without its master). Only the groups in
 * `set` are decided; the others stay on it as `fx` has them, and what follows is measured through them — as it is
 * through a transient of the user's own that nothing better was found for (`keptOwn`: it stays).
 */
export function shapeFor(song: Sides, sampleRate: number, fx: FxSettings, level: FinishLevel, set: readonly Shaper[]): ShapeResult {
  const ask = FINISH[level];
  const now = structuredClone(fx);
  for (const g of set) if (!keptOwn(fx, g)) now[g].on = false;
  const lufs = integratedLoudness(song[0], song[1], sampleRate);
  const out: ShapeResult = { transient: null, compressor: null, saturation: null, attackDb: attackDbOf(song, sampleRate), evenDb: NaN };
  if (!Number.isFinite(lufs)) return out;

  if (set.includes("transient") && out.attackDb < HITS_DB) {
    for (const attackDb of [half(ask.attackDb / 2), ask.attackDb]) {
      const settings: FxSettings["transient"] = { on: true, auto: true, attackDb, sustainDb: 0 };
      const to = attackDbOf(through(song, sampleRate, { ...now, transient: settings }, ["transient"]), sampleRate);
      // (Nothing in it to sharpen — held notes only: the knob would only turn it up.)
      if (to < out.attackDb + 0.2) continue;
      out.transient = { settings, from: out.attackDb, to };
      if (to >= HITS_DB) break;
    }
    if (out.transient) now.transient = out.transient.settings;
  }
  let at = through(song, sampleRate, now, ["transient"]);

  out.evenDb = evenDbOf(at, sampleRate);
  if (set.includes("compressor") && out.evenDb > EVEN_DB) {
    const base: FxSettings["compressor"] = { ...DEFAULT_FX.compressor, ratio: 2, attackMs: 30, releaseMs: 200, makeupDb: 0 };
    const here = integratedLoudness(at[0], at[1], sampleRate);
    const thresholds = Array.from({ length: 19 }, (_, k) => Math.round(here + 8 - k)).filter((t) => t <= 0 && t >= -60);
    const down = reductions(at, sampleRate, base, thresholds);
    const plr = (s: Sides) => dB(truePeak(s[0], s[1])) - integratedLoudness(s[0], s[1], sampleRate);
    const before = plr(at);
    // (As asked for; where that leaves the peaks standing further out, half of it.)
    for (const aim of [ask.reductionDb, ask.reductionDb / 2]) {
      const k = down.findIndex((d) => d >= aim);
      if (k < 0) continue;
      const settings: FxSettings["compressor"] = { ...base, on: true, auto: true, thresholdDb: thresholds[k], makeupDb: half(down[k]) };
      const song2 = through(at, sampleRate, { ...now, compressor: settings }, ["compressor"]);
      const to = evenDbOf(song2, sampleRate);
      if (plr(song2) > before + PLR_WORSE_DB || to > out.evenDb - 0.1) continue;
      out.compressor = { settings, from: out.evenDb, to, reductionDb: down[k] };
      now.compressor = settings;
      at = song2;
      break;
    }
  }
  if (!out.compressor) at = through(at, sampleRate, now, ["compressor"]);

  if (set.includes("saturation")) {
    const settings = saturationFor(through(at, sampleRate, now, ["eq"]), ask.distortionDb);
    if (settings) out.saturation = { settings, distortionDb: ask.distortionDb };
  }
  return out;
}

/**
 * The master's リミッター for a song through the rest of its master: raised until its highest peak would pass the
 * ceiling by as much as brings the peak within the level's `plrDb` of the loudness, no more than its `limitDb`.
 * The kick keeps its punch: held down only as far as costs it no more than `punchLossDb`, and not under PUNCH_FLOOR_DB (キックの立ち上がり has just set it).
 * "over": it stands further over the ceiling than that as it is (the song has to come down, not the peaks).
 */
export function limiterFor(song: Sides, sampleRate: number, level: FinishLevel): LimitResult | "over" | null {
  const { limitDb, plrDb, punchLossDb } = FINISH[level];
  let peak = 0;
  for (const c of song) for (let i = 0; i < c.length; i++) peak = Math.max(peak, Math.abs(c[i]));
  const lufs = integratedLoudness(song[0], song[1], sampleRate);
  if (!(peak > 0) || !Number.isFinite(lufs)) return null;
  const over = dB(peak) - LIMIT_CEILING_DB;
  if (over > limitDb) return "over";
  const beforePlr = dB(truePeak(song[0], song[1])) - lufs;
  let out: LimitResult | null = null;
  // (None of it when the song is as dense as that already: only up to the ceiling.)
  const tries = beforePlr <= plrDb ? [0] : [0, 0.25, 0.5, 0.75, 1].map((s) => half(s * limitDb));
  const punch = lowPunchDb(song[0], song[1], sampleRate);
  const floor = Math.max(punch - punchLossDb, Math.min(punch, PUNCH_FLOOR_DB) - 0.05);
  for (const under of tries) {
    const gainDb = Math.round(Math.min(24, Math.max(0, under - over)) * 10) / 10;
    const settings: FxSettings["limiter"] = { ...DEFAULT_FX.limiter, on: true, auto: true, gainDb, ceilingDb: LIMIT_CEILING_DB };
    const s = through(song, sampleRate, { ...DEFAULT_FX, limiter: settings }, ["limiter"]);
    if (out && lowPunchDb(s[0], s[1], sampleRate) < floor) break;
    out = { settings, reductionDb: Math.max(0, over + gainDb), beforePlr, afterPlr: dB(truePeak(s[0], s[1])) - integratedLoudness(s[0], s[1], sampleRate) };
    if (out.afterPlr <= plrDb) break;
  }
  return out;
}
