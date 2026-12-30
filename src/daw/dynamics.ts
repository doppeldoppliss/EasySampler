// 場面の強弱 (design.md 43): a master volume line drawn from the arrangement — how thick each bar is (how many
// tracks sound in it, for how much of it, how hard), the bars gathered into scenes of about one thickness, and the
// thinner scenes brought down a little so the full ones stand out. The scenes are read from the notes; how quiet
// each already is comes from a render (design.md 117), and only what is missing is taken off. A starting point, to
// finish by hand on the line.

import type { BeatPoint, Note } from "./model";

/** A note counts for at least this long (beats): a drum hit is a short note but fills its place in the bar. */
const MIN_NOTE_BEATS = 0.5;
/** Steps per beat the bars are looked at in. */
const STEPS = 4;
/** A bar this far (of the full thickness) from the scene so far starts a new scene. */
const SCENE_STEP = 0.08;
/** Scenes shorter than this (bars) join a neighbour: a one-bar break keeps its own drop in thickness, the line does not chase it. */
const MIN_SCENE_BARS = 2;
/**
 * The thinnest scene comes down by the whole depth, the others by their place between it and the full ones — but
 * the thinnest is taken for no thinner than half the full thickness (a lone intro does not flatten the rest) and
 * no thicker than THIN_MOST (scenes within 15% of each other are one thickness: nothing is made of that).
 */
const THIN_LEAST = 0.5;
const THIN_MOST = 0.85;
/** A scene this near the full ones (of the full thickness) is a full one: a part does not step by half a dB where one track rests. */
const FULL_FROM = 0.9;
/**
 * The head of a part (design.md 95): a scene of up to this many bars that stands between a thinner scene and a
 * fuller one — the part has begun and some of its tracks come in a few bars later. It is given what the fuller
 * scene is given, so the part is one level from its first bar. (A four-bar phrase is a scene of its own.)
 */
const HEAD_BARS = 3;
/** The line moves between two scenes over this long (beats): up before the bar line (the full scene starts at its level), down after it. */
const RAMP_BEATS = 1;

export interface Scene {
  /** Bars, [from, to). */
  from: number;
  to: number;
  /** Its thickness against the full scenes' (0–1). */
  level: number;
  /** What the line gives it (dB, 0 or under). */
  db: number;
}

/** How thick each bar is: over the tracks, the share of the bar in which each sounds, by how hard its notes are hit. */
export function barThickness(tracks: readonly (readonly Note[])[], beatsPerBar: number): number[] {
  let end = 0;
  for (const notes of tracks) for (const n of notes) end = Math.max(end, n.start + n.length);
  const bars = Math.ceil(end / beatsPerBar - 1e-9);
  const perBar = Math.max(1, Math.round(beatsPerBar * STEPS));
  const out = new Array<number>(Math.max(0, bars)).fill(0);
  for (const notes of tracks) {
    // The hardest note sounding in each step.
    const steps = new Float32Array(bars * perBar);
    for (const n of notes) {
      const from = Math.max(0, Math.floor(n.start * STEPS + 1e-6));
      const to = Math.min(steps.length, Math.ceil((n.start + Math.max(n.length, MIN_NOTE_BEATS)) * STEPS - 1e-6));
      for (let k = from; k < to; k++) if (n.velocity > steps[k]) steps[k] = n.velocity;
    }
    for (let b = 0; b < bars; b++) {
      let sum = 0;
      for (let k = 0; k < perBar; k++) sum += steps[b * perBar + k];
      out[b] += sum / perBar;
    }
  }
  return out;
}

/**
 * The song's scenes and what each comes down by: bars of about one thickness together, the thickness measured
 * against the full bars' (the 90th percentile), the thinnest scene down by `depthDb` and the others in between (in
 * 0.5 dB steps; scenes that end on the same value are one). A scene within 10% of the full ones is full, and the
 * few bars a part starts with before all its tracks are in (HEAD_BARS) go with the part.
 */
export function scenes(thickness: readonly number[], depthDb: number): Scene[] {
  const sounding = thickness.filter((x) => x > 0).sort((a, b) => a - b);
  if (!sounding.length) return [];
  const full = sounding[Math.min(sounding.length - 1, Math.floor(sounding.length * 0.9))];
  // (A silent bar is no scene of its own: it takes the bar before it, or the first sounding one.)
  const first = thickness.find((x) => x > 0)!;
  const level: number[] = [];
  thickness.forEach((x, b) => level.push(x > 0 ? Math.min(1, x / full) : b ? level[b - 1] : Math.min(1, first / full)));
  // Cut where a bar leaves the scene so far.
  let parts: { from: number; to: number }[] = [];
  let from = 0;
  let sum = 0;
  level.forEach((x, b) => {
    if (b > from && Math.abs(x - sum / (b - from)) > SCENE_STEP) {
      parts.push({ from, to: b });
      from = b;
      sum = 0;
    }
    sum += x;
  });
  parts.push({ from, to: level.length });
  const mean = (p: { from: number; to: number }) => level.slice(p.from, p.to).reduce((a, x) => a + x, 0) / (p.to - p.from);
  // The short ones join the neighbour nearer in thickness.
  for (;;) {
    const k = parts.findIndex((p) => p.to - p.from < MIN_SCENE_BARS);
    if (k < 0 || parts.length === 1) break;
    const before = k > 0 ? Math.abs(mean(parts[k - 1]) - mean(parts[k])) : Infinity;
    const after = k < parts.length - 1 ? Math.abs(mean(parts[k + 1]) - mean(parts[k])) : Infinity;
    const j = before <= after ? k - 1 : k;
    parts = [...parts.slice(0, j), { from: parts[j].from, to: parts[j + 1].to }, ...parts.slice(j + 2)];
  }
  // (A scene is as thick as its middle bar: a one-bar break that joined it does not pull the whole scene down.)
  const median = (p: { from: number; to: number }) => level.slice(p.from, p.to).sort((a, b) => a - b)[(p.to - p.from) >> 1];
  const own = parts.map(median);
  const thinnest = Math.min(...own);
  const floor = Math.min(THIN_MOST, Math.max(THIN_LEAST, thinnest));
  // (Not a head: a scene thin enough to take the whole depth, and the step before a head — a climb of several steps keeps its lower ones.)
  const head = parts.map((p, k) => k > 0 && k < parts.length - 1 && p.to - p.from <= HEAD_BARS && own[k] > floor && own[k - 1] < own[k] && own[k] < own[k + 1]);
  const out: Scene[] = [];
  parts.forEach((p, k) => {
    const mine = head[k] && !head[k + 1] ? own[k + 1] : own[k];
    const l = mine >= FULL_FROM ? 1 : mine;
    const db = thinnest > THIN_MOST ? 0 : -Math.round(2 * depthDb * Math.min(1, Math.max(0, (1 - l) / (1 - floor)))) / 2 || 0;
    const last = out[out.length - 1];
    if (last && last.db === db) {
      last.level = (last.level * (last.to - last.from) + l * (p.to - p.from)) / (p.to - last.from);
      last.to = p.to;
    } else out.push({ from: p.from, to: p.to, level: l, db });
  });
  return out;
}

/** A line that would take less than this (dB) off a scene is not drawn for it. */
const LEAST_DB = 1;

/**
 * The scenes with what the arrangement does by itself taken off what the line gives (design.md 117): `lufs` is each
 * scene's loudness as the song plays it without the line. A scene that rests half its tracks may be 3 dB under the
 * full ones already; the line on top of that brought it down twice. Never more than `scenes` gave, never up.
 */
export function easeScenes(list: readonly Scene[], lufs: readonly number[]): Scene[] {
  let power = 0;
  let bars = 0;
  list.forEach((s, k) => {
    if (s.db !== 0 || !Number.isFinite(lufs[k])) return;
    power += (s.to - s.from) * 10 ** (lufs[k] / 10);
    bars += s.to - s.from;
  });
  if (!bars) return [...list];
  const full = 10 * Math.log10(power / bars);
  const out: Scene[] = [];
  list.forEach((s, k) => {
    const under = Number.isFinite(lufs[k]) ? Math.max(0, full - lufs[k]) : 0;
    const left = Math.round(2 * Math.min(0, s.db + under)) / 2;
    const db = left > -LEAST_DB ? 0 : left;
    const last = out[out.length - 1];
    if (last && last.db === db) {
      last.level = (last.level * (last.to - last.from) + s.level * (s.to - s.from)) / (s.to - last.from);
      last.to = s.to;
    } else out.push({ ...s, db });
  });
  return out;
}

/** The master volume line for the scenes (empty when none comes down): up to a fuller scene over the last beat before it, down to a thinner one over its first beat. */
export function sceneLine(list: readonly Scene[], beatsPerBar: number): BeatPoint[] {
  if (!list.some((s) => s.db < 0)) return [];
  const value = (s: Scene) => Math.round(10 ** (s.db / 20) * 1000) / 1000;
  const points: BeatPoint[] = [{ beat: 0, value: value(list[0]) }];
  for (let k = 1; k < list.length; k++) {
    const at = list[k].from * beatsPerBar;
    const a = value(list[k - 1]);
    const b = value(list[k]);
    const ramp = Math.min(RAMP_BEATS, ((list[k].to - list[k].from) * beatsPerBar) / 2, ((list[k - 1].to - list[k - 1].from) * beatsPerBar) / 2);
    if (b > a) points.push({ beat: at - ramp, value: a }, { beat: at, value: b });
    else points.push({ beat: at, value: a }, { beat: at + ramp, value: b });
  }
  points.push({ beat: list[list.length - 1].to * beatsPerBar, value: value(list[list.length - 1]) });
  return points;
}
