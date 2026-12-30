// 音色を整える (design.md 122): what the master EQ leaves over — it moves the whole song, about halfway, and cannot
// take one voice's edge without the cymbals, or fill a hole over the bass without the chords — put right at its
// source: the one track most of that range comes from gets one wide bell. Its loudness is kept, so the balance the
// volumes were set to holds. Worked out from each track's own bands alone; nothing is rendered for it.

import type { FxSettings } from "../instrument/types";
import { BAND_HZ, bandDeviation, fitBalance, smoothBands, type BalanceStyle } from "./balance";
import { DEFAULT_FX } from "../instrument/types";
import { eqResponseDb } from "./chain";

/** A track as it plays in the mix. */
export interface ToneTrack {
  /** Its third-octave bands (dB, with its volume) over its own sounding frames, and how many those are. */
  bands: readonly number[];
  frames: number;
  /** The most its bell may take away and lift (dB); 0 / 0: it is only listened to. */
  cutDb: number;
  liftDb: number;
}

export interface ToneMove {
  track: number;
  hz: number;
  db: number;
  /** What its volume is to change by for the track to stay as loud (dB). */
  gainDb: number;
}

export interface ToneResult {
  moves: ToneMove[];
  /** Each band's distance from the target through the master EQ, before and after (dB, the overall level taken out). */
  before: number[];
  after: number[];
}

/** Within this of the target (dB) a range is as finished songs are: it is left. */
export const TONE_NEAR_DB = 2;
/** The bell's width: about an octave and a half. */
const TONE_Q = 0.9;
/** Where a bell may sit. */
const HZ = BAND_HZ.filter((hz) => hz >= 190 && hz <= 6400);
/** The ranges it looks at: under them the kick and the bass are the volumes' matter, over them the air's. */
const FROM_HZ = 150;
const TO_HZ = 7000;
/** A track gets a bell only where this share of the range's power is its own: another's hole is not filled with it. */
const SHARE = 0.4;
/** At most this many tracks are touched, each only if it brings the whole this much nearer (share of what is left over). */
const MOST_MOVES = 3;
const WORTH = 0.15;
/** What is left over under this is nothing to work on (the sum of the squares over the ranges' bands, dB²). */
const LEAST = 1.5;
/** Every dB asked for costs a little: of two near fits, the gentler. */
const DB_COST = 0.1;

const power = (db: number) => 10 ** (db / 10);
const dB = (p: number) => 10 * Math.log10(p + 1e-20);

/** How much each band counts in how loud a sound is heard (dB): the K weighting of LUFS, over 1.5 kHz up 4 dB, under 100 Hz down. */
const LOUD_DB = BAND_HZ.map((hz) => 4 / (1 + (1500 / hz) ** 3) - 10 * Math.log10(1 + (45 / hz) ** 4));

/** The bell on a track's EQ: the second one (the first is the clean-up EQ's dip). */
export function toneEq(eq: FxSettings["eq"], move: Pick<ToneMove, "hz" | "db">): FxSettings["eq"] {
  return { ...eq, on: true, auto: true, mid2Hz: Math.round(move.hz), mid2Db: move.db, mid2Q: TONE_Q };
}

/** The tracks' bells for a song brought toward `toward` by the master EQ (`current`: the one it has now). */
export function sourceTone(tracks: readonly ToneTrack[], toward: BalanceStyle | readonly number[], sampleRate: number, current: FxSettings["eq"]): ToneResult {
  const most = Math.max(1, ...tracks.map((t) => t.frames));
  const parts = tracks.map((t) => t.bands.map((b) => (power(b) * t.frames) / most));
  const sum = BAND_HZ.map((_, j) => parts.reduce((a, p) => a + p[j], 0));
  if (!sum.some((p) => p > 0)) return { moves: [], before: BAND_HZ.map(() => 0), after: BAND_HZ.map(() => 0) };
  const master = fitBalance(sum.map(dB), toward, sampleRate, current).eq;
  const through = BAND_HZ.map((hz) => eqResponseDb(master, sampleRate, hz));
  const read = (p: readonly number[]) => bandDeviation(smoothBands(p.map((x, j) => dB(x) + through[j])), toward);
  /** What is over the usual range, squared: the bands from FROM_HZ to TO_HZ. */
  const over = (d: readonly number[]) => d.reduce((a, x, j) => (BAND_HZ[j] < FROM_HZ || BAND_HZ[j] > TO_HZ ? a : a + Math.max(0, Math.abs(x) - TONE_NEAR_DB) ** 2), 0);
  const flat = { ...DEFAULT_FX.eq, on: true, lowCutHz: 0, lowDb: 0, midDb: 0, highDb: 0, highCutHz: 20000 };
  const curves = new Map<string, number[]>();
  const curve = (hz: number, db: number) => {
    const key = `${hz} ${db}`;
    let c = curves.get(key);
    if (!c) curves.set(key, (c = BAND_HZ.map((f) => eqResponseDb(toneEq(flat, { hz, db }), sampleRate, f))));
    return c;
  };
  const loud = (p: readonly number[]) => dB(p.reduce((a, x, j) => a + x * power(LOUD_DB[j]), 0));
  let now = sum;
  const before = read(now);
  let left = over(before);
  let after = before;
  const moves: ToneMove[] = [];
  while (moves.length < MOST_MOVES && left >= LEAST) {
    let best: { move: ToneMove; mix: number[]; left: number; cost: number; d: number[] } | null = null;
    for (const [i, t] of tracks.entries()) {
      if (moves.some((m) => m.track === i)) continue;
      const was = loud(parts[i]);
      for (const hz of HZ) {
        const j = BAND_HZ.indexOf(hz);
        const near = [j - 1, j, j + 1];
        if (near.reduce((a, k) => a + parts[i][k], 0) < SHARE * near.reduce((a, k) => a + now[k], 0)) continue;
        for (let db = -t.cutDb; db <= t.liftDb; db += 0.5) {
          if (Math.abs(db) < 1) continue;
          const c = curve(hz, db);
          const shaped = parts[i].map((p, k) => p * power(c[k]));
          const gainDb = was - loud(shaped);
          const mix = now.map((p, k) => p - parts[i][k] + shaped[k] * power(gainDb));
          const d = read(mix);
          const l = over(d);
          const cost = l + DB_COST * db * db;
          if (!best || cost < best.cost) best = { move: { track: i, hz, db, gainDb }, mix, left: l, cost, d };
        }
      }
    }
    if (!best || best.cost > left * (1 - WORTH)) break;
    moves.push({ ...best.move, gainDb: Math.round(best.move.gainDb * 10) / 10 });
    now = best.mix;
    left = best.left;
    after = best.d;
  }
  return { moves, before, after };
}
