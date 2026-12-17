// The kit's balance (design.md 65): how loud each drum's hit is, and the 音量 that brings the drums of a song to a
// kit's usual balance — a recording dropped in at full scale beside the plain hats, a quiet clap under a loud kick.
// Measured on the hits made ahead (kitBake.ts), so nothing is rendered.

import { kWeighting } from "../audio/loudness";
import { drumKindOf, toneOf, type DrumKind, type DrumTone } from "../song/drumSynth";

/** The window a hit's loudness is read over (seconds), and its step. */
const WINDOW_SEC = 0.05;
const HOP_SEC = 0.01;

/**
 * How loud a hit is (dB): its loudest 50 ms, K-weighted (as the ear weighs lows and highs), both sides added — one
 * channel sounds on both. −Infinity for silence.
 */
export function hitLevelDb(chans: readonly Float32Array[], sampleRate: number): number {
  const size = Math.max(1, Math.round(WINDOW_SEC * sampleRate));
  const hop = Math.max(1, Math.round(HOP_SEC * sampleRate));
  const n = chans[0]?.length ?? 0;
  // (The power per sample, both sides added, with room after the end for the last window.)
  const power = new Float64Array(n);
  for (const ch of chans.length === 1 ? [chans[0], chans[0]] : chans.slice(0, 2)) {
    const [a, b] = kWeighting(sampleRate);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0, u1 = 0, u2 = 0, v1 = 0, v2 = 0;
    for (let i = 0; i < n; i++) {
      const x = ch[i];
      const y = a.b0 * x + a.b1 * x1 + a.b2 * x2 - a.a1 * y1 - a.a2 * y2;
      x2 = x1;
      x1 = x;
      y2 = y1;
      y1 = y;
      const v = b.b0 * y + b.b1 * u1 + b.b2 * u2 - b.a1 * v1 - b.a2 * v2;
      u2 = u1;
      u1 = y;
      v2 = v1;
      v1 = v;
      power[i] += v * v;
    }
  }
  let best = 0;
  for (let from = 0; from === 0 || from + size <= n; from += hop) {
    let sum = 0;
    for (let i = from; i < Math.min(n, from + size); i++) sum += power[i];
    best = Math.max(best, sum / size);
  }
  return best > 0 ? 10 * Math.log10(best) : -Infinity;
}

/**
 * Where each kind of drum sits against the kick (dB of hitLevelDb): the plain kit's own balance, rounded toward what
 * mixes usually have — the snare and the clap a little under the kick, the toms with them, the hats and the small
 * percussion well under (short sounds read low on a 50 ms window, as they sound).
 */
export const KIT_TARGET_DB: Record<DrumKind, number> = { kick: 0, snare: -3.5, clap: -3.5, rim: -9, hat: -17, openHat: -8, tom: -3, cymbal: -10, cowbell: -8, click: -16 };
/** The hand percussion as instruments (楽器の音; design.md 99): drums under the kit's toms, wood and bells under those, shaken and scraped ones with the hats. */
const PERCUSSION_TARGET_DB: Record<number, number> = {
  54: -13, 58: -13, 60: -8, 61: -8, 62: -8, 63: -6, 64: -6, 65: -6, 66: -6, 67: -11, 68: -11, 69: -15, 70: -16, 71: -12, 72: -12, 73: -14, 74: -13, 75: -12, 76: -10, 77: -10, 78: -10, 79: -10, 80: -16, 81: -15,
};
/** Where a key's drum sits against the kick (dB), as it is made: a percussion key by whether it is its instrument or the tick. */
export function kitTargetDb(key: number, tone?: DrumTone): number {
  const own = drumKindOf(key) === "click" ? toneOf(tone, "own") : 0;
  return own >= 0.5 ? PERCUSSION_TARGET_DB[key] ?? KIT_TARGET_DB.click : KIT_TARGET_DB[drumKindOf(key)];
}
/** A drum this far (dB) from its place is brought to it; nearer, it is left as it is (the plain kit stays as it was). */
export const KIT_TOLERANCE_DB = 4;
/** The 音量 a slot can take (its slider's top), and the least the balance sets. */
const MOST = 2;
const LEAST = 0.05;

export interface BalanceItem {
  /** The key whose slot holds the 音量. */
  key: number;
  /** Its hit's level as it plays now (hitLevelDb, the 音量 in it). */
  levelDb: number;
  gain: number;
  /** Whether the balance may move it (not one set by hand). */
  free: boolean;
  /** Its place against the kick, when it is not its kind's (kitTargetDb). */
  targetDb?: number;
}

/**
 * The 音量 of each drum that is off its place by more than the tolerance (by key; only those that change), against
 * the anchor: the kick, else the snare, else the drum in the middle. A drum that would need more than the slider
 * has brings the whole kit down instead, by `downDb` — those set by hand with it, so they keep their place among
 * the others (the track's own volume is set after).
 */
export function kitBalance(items: readonly BalanceItem[]): { gains: Map<number, number>; anchor: number | null; downDb: number } {
  const gains = new Map<number, number>();
  const valid = items.filter((it) => Number.isFinite(it.levelDb) && it.gain > 0);
  if (valid.length < 2) return { gains, anchor: null, downDb: 0 };
  const offset = (it: BalanceItem) => it.levelDb - (it.targetDb ?? KIT_TARGET_DB[drumKindOf(it.key)]);
  const byOffset = [...valid].sort((a, b) => offset(a) - offset(b));
  const anchor = valid.find((it) => it.key === 36) ?? valid.find((it) => drumKindOf(it.key) === "kick") ?? valid.find((it) => it.key === 38) ?? valid.find((it) => drumKindOf(it.key) === "snare") ?? byOffset[byOffset.length >> 1];
  const wanted = new Map<number, number>();
  for (const it of valid) {
    const off = offset(it) - offset(anchor);
    wanted.set(it.key, it === anchor || !it.free || Math.abs(off) <= KIT_TOLERANCE_DB ? it.gain : it.gain * 10 ** (-off / 20));
  }
  const most = Math.max(...valid.filter((it) => it.free).map((it) => wanted.get(it.key)!), 0);
  const down = most > MOST ? MOST / most : 1;
  for (const it of valid) {
    // (One set by hand is not held to the slider: it only follows the whole kit down.)
    const raw = wanted.get(it.key)! * down;
    const gain = Math.round((it.free ? Math.min(MOST, Math.max(LEAST, raw)) : raw) * 100) / 100;
    if (Math.abs(gain - it.gain) > 0.005) gains.set(it.key, gain);
  }
  return { gains, anchor: anchor.key, downDb: down < 1 ? -20 * Math.log10(down) : 0 };
}
