import { describe, expect, it } from "vitest";
import { barThickness, easeScenes, sceneLine, scenes } from "./dynamics";
import type { Note } from "./model";

let id = 0;
const note = (start: number, length: number, velocity = 1): Note => ({ id: id++, start, length, pitch: 60, velocity });
/** A track holding one note through each of these bars (4 beats a bar). */
const held = (from: number, to: number, velocity = 1) => Array.from({ length: to - from }, (_, k) => note((from + k) * 4, 4, velocity));

describe("場面の強弱", () => {
  it("measures a bar by the tracks sounding in it, for how much of it and how hard", () => {
    const t = barThickness([held(0, 2), [note(4, 2)], [note(4, 4, 0.5)]], 4);
    expect(t).toHaveLength(2);
    expect(t[0]).toBeCloseTo(1);
    expect(t[1]).toBeCloseTo(1 + 0.5 + 0.5);
    // A drum hit fills half a beat however short its note is.
    expect(barThickness([[note(0, 0.05), note(2, 0.05)]], 4)[0]).toBeCloseTo(0.25);
  });

  it("brings the thin scenes down and leaves the full ones", () => {
    // 4 bars of one track, 8 of four, 4 of two, 8 of four.
    const tracks = [held(0, 24), held(4, 12).concat(held(16, 24)), held(4, 12).concat(held(16, 24)), held(4, 24)];
    const list = scenes(barThickness(tracks, 4), 3);
    expect(list.map((s) => [s.from, s.to, s.db])).toEqual([
      [0, 4, -3],
      [4, 12, 0],
      [12, 16, -3],
      [16, 24, 0],
    ]);
    const line = sceneLine(list, 4);
    const quiet = Math.round(10 ** (-3 / 20) * 1000) / 1000;
    // Up over the beat before the full scene, down over the first beat of the thin one.
    expect(line).toEqual([
      { beat: 0, value: quiet },
      { beat: 15, value: quiet },
      { beat: 16, value: 1 },
      { beat: 48, value: 1 },
      { beat: 49, value: quiet },
      { beat: 63, value: quiet },
      { beat: 64, value: 1 },
      { beat: 96, value: 1 },
    ]);
    for (let k = 1; k < line.length; k++) expect(line[k].beat).toBeGreaterThanOrEqual(line[k - 1].beat);
  });

  it("takes the thinnest scene down by the whole depth, the ones between in part, and does not chase a one-bar break", () => {
    // Four tracks, three in bars 8–15 (the thinnest scene), one alone in bar 20.
    const tracks = [held(0, 24), held(0, 20).concat(held(21, 24)), held(0, 20).concat(held(21, 24)), held(0, 8).concat(held(16, 20), held(21, 24))];
    const list = scenes(barThickness(tracks, 4), 3);
    expect(list.map((s) => [s.from, s.to, s.db])).toEqual([
      [0, 8, 0],
      [8, 16, -3],
      [16, 24, 0],
    ]);
    const bars = (x: number) => [x, x, x, x];
    expect(scenes([...bars(4), ...bars(3), ...bars(2)], 3).map((s) => s.db)).toEqual([0, -1.5, -3]);
    // A lone thin intro takes the whole depth; the scene at three quarters is then only half way down.
    expect(scenes([...bars(1), ...bars(4), ...bars(3)], 3).map((s) => s.db)).toEqual([-3, 0, -1.5]);
    // Scenes within 15% of each other are one thickness.
    expect(scenes([...bars(4), ...bars(3.6), ...bars(4)], 3).map((s) => s.db)).toEqual([0]);
  });

  it("keeps a part at one level: its first bars before all the tracks are in, and a bar where one rests (design.md 95)", () => {
    // A pick-up, a part whose last tracks come in two bars late, a bridge, the part again (three bars late, one track resting in a bar), the bridge, the part.
    const level = [0.18, 0.18, 0.7, 0.74, ...Array(10).fill(1), 0.66, 0.62, 0.65, 0.85, 0.69, 0.73, 0.96, 0.96, 0.96, 0.96, 0.96, 0.75, 0.98, 0.98, 0.96, 0.94, 0.66, 0.62, 0.65, 0.85, 0.69, 0.73, 0.96, 0.96];
    expect(scenes(level, 5).map((s) => [s.from, s.to, s.db])).toEqual([
      [0, 2, -5],
      [2, 14, 0],
      [14, 17, -3.5],
      [17, 30, 0],
      [30, 33, -3.5],
      [33, 38, 0],
    ]);
    const bars = (x: number, n = 4) => Array<number>(n).fill(x);
    // Four bars are a scene of their own (a build before the full part), and so is a thinner scene after a full one.
    expect(scenes([...bars(0.5, 8), ...bars(0.75), ...bars(1, 8)], 4).map((s) => s.db)).toEqual([-4, -2, 0]);
    expect(scenes([...bars(1, 8), ...bars(0.75, 2), ...bars(0.5, 8), ...bars(1, 8)], 4).map((s) => s.db)).toEqual([0, -2, -4, 0]);
    // The same three bars at the head of the full part go with it; at the song's start they are an intro.
    expect(scenes([...bars(0.5, 8), ...bars(0.75, 3), ...bars(1, 8)], 4).map((s) => [s.from, s.to, s.db])).toEqual([
      [0, 8, -4],
      [8, 19, 0],
    ]);
    expect(scenes([...bars(0.75, 3), ...bars(1, 8), ...bars(0.5, 8)], 4).map((s) => s.db)).toEqual([-2, 0, -4]);
    // A climb of two short steps: the upper one goes with the part, the lower one stays.
    expect(scenes([...bars(0.5, 8), ...bars(0.65, 2), ...bars(0.8, 2), ...bars(1, 8)], 4).map((s) => [s.from, s.to, s.db])).toEqual([
      [0, 8, -4],
      [8, 10, -3],
      [10, 20, 0],
    ]);
    // Two bars barely thicker than the thinnest scene are still that scene's, not the part's head.
    expect(scenes([...bars(0.3, 8), ...bars(0.42, 2), ...bars(1, 8)], 4).map((s) => [s.from, s.to, s.db])).toEqual([
      [0, 10, -4],
      [10, 18, 0],
    ]);
    // Within 10% of the full scenes is full.
    expect(scenes([...bars(1, 8), ...bars(0.92, 8), ...bars(0.5, 8)], 4).map((s) => s.db)).toEqual([0, -4]);
  });

  it("draws nothing for a song of one thickness, or with no notes", () => {
    expect(sceneLine(scenes(barThickness([held(0, 16), held(0, 16)], 4), 3), 4)).toEqual([]);
    expect(scenes(barThickness([], 4), 3)).toEqual([]);
  });

  it("takes off only what the arrangement has not taken off by itself", () => {
    const s = (from: number, to: number, db: number) => ({ from, to, level: db ? 0.5 : 1, db });
    const list = [s(0, 8, 0), s(8, 12, -3), s(12, 20, 0), s(20, 24, -3)];
    const dbs = (lufs: number[]) => easeScenes(list, lufs).map((x) => [x.from, x.to, x.db]);
    // As loud as the rest: as drawn. Quieter by 1 dB: 2 dB more. Quieter by 3.4 dB: nothing, and its neighbours join.
    expect(dbs([-14, -14, -14, -14])).toEqual([[0, 8, 0], [8, 12, -3], [12, 20, 0], [20, 24, -3]]);
    expect(dbs([-14, -15, -14, -17.4])).toEqual([[0, 8, 0], [8, 12, -2], [12, 24, 0]]);
    expect(sceneLine(easeScenes(list, [-14, -17.4, -14, -18]), 4)).toEqual([]);
    // Louder than the full ones, or silent: never more than was drawn.
    expect(dbs([-14, -12, -14, -Infinity])).toEqual([[0, 8, 0], [8, 12, -3], [12, 20, 0], [20, 24, -3]]);
  });
});
