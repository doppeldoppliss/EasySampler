import { describe, expect, it } from "vitest";
import type { PitchTrack } from "./pyin";
import { steadyScore, steadyStretches } from "./steady";

const HOP = 0.005;
/** A track from spans: [seconds, pitch (NaN: unpitched), level]. */
function track(spans: [number, number | ((t: number) => number), number][]): PitchTrack {
  const f0: number[] = [];
  const rms: number[] = [];
  for (const [sec, pitch, level] of spans) {
    const frames = Math.round(sec / HOP);
    for (let i = 0; i < frames; i++) {
      f0.push(typeof pitch === "function" ? pitch((i * HOP) / sec) : pitch);
      rms.push(level);
    }
  }
  return { hopSec: HOP, f0: Float32Array.from(f0), voicedProb: Float32Array.from(f0.map((v) => (Number.isFinite(v) ? 1 : 0))), rms: Float32Array.from(rms) };
}

describe("高さの合う所を探す (design.md 72)", () => {
  it("finds where the pitch stays on a key, with its pitch and how far it moves", () => {
    // silence, a held D4 −20¢ (0.2 s), a fast glide up (0.05 s), a held G4 with a little vibrato (0.3 s)
    const t = track([
      [0.1, NaN, 0],
      [0.2, 61.8, 0.2],
      [0.05, (x) => 61.8 + x * 5.2, 0.2],
      [0.3, (x) => 67 + 0.1 * Math.sin(x * 2 * Math.PI * 2), 0.3],
      [0.1, NaN, 0],
    ]);
    const found = steadyStretches(t);
    expect(found).toHaveLength(2);
    expect(found[0].start).toBeCloseTo(0.1, 2);
    expect(found[0].end).toBeGreaterThan(0.29);
    expect(found[0].end).toBeLessThan(0.32);
    expect(found[0].midi).toBeCloseTo(61.8, 3);
    expect(found[0].spread).toBeLessThan(0.05);
    expect(found[0].level).toBeCloseTo(0.2, 3);
    expect(found[1].midi).toBeCloseTo(67, 1);
    expect(found[1].spread).toBeGreaterThan(0.1);
    expect(found[1].spread).toBeLessThan(0.25);
    expect(found[1].end - found[1].start).toBeGreaterThan(0.28);
  });

  it("a glide, a stretch too short and silence are not candidates", () => {
    expect(steadyStretches(track([[0.5, (x) => 55 + x * 12, 0.2]]))).toHaveLength(0);
    expect(steadyStretches(track([[0.04, 62, 0.2], [0.1, NaN, 0], [0.04, 64, 0.2]]))).toHaveLength(0);
    expect(steadyStretches(track([[0.5, NaN, 0]]))).toHaveLength(0);
    // (A pitch read out of what is nearly silence — a breath's end — is left out.)
    expect(steadyStretches(track([[0.2, 62, 0.001], [0.2, 64, 0.2]])).map((s) => Math.round(s.midi))).toEqual([64]);
  });

  it("takes in the consonant before it: back to silence, at most 0.12 s, never into the stretch before", () => {
    // silence, 0.05 s of a consonant (unpitched, sounding), a held E4
    const ka = steadyStretches(track([[0.1, NaN, 0], [0.05, NaN, 0.1], [0.2, 64, 0.3]]));
    expect(ka).toHaveLength(1);
    expect(ka[0].from).toBeCloseTo(0.1, 2);
    expect(ka[0].start).toBeCloseTo(0.15, 2);
    // a long hiss before it: only the last 0.12 s
    const sa = steadyStretches(track([[0.3, NaN, 0.1], [0.2, 64, 0.3]]));
    expect(sa[0].start - sa[0].from).toBeCloseTo(0.12, 2);
    // straight on from another pitch: nothing before it
    const two = steadyStretches(track([[0.2, 62, 0.3], [0.2, 64, 0.3]]));
    expect(two).toHaveLength(2);
    expect(two[1].from).toBe(two[1].start);
  });

  it("a stretch near its key, steady and long is the better one", () => {
    const base = { start: 0, from: 0, level: 0.2 };
    const near = steadyScore({ ...base, end: 0.2, midi: 62.05, spread: 0.1 });
    expect(near).toBeLessThan(steadyScore({ ...base, end: 0.2, midi: 62.4, spread: 0.1 }));
    expect(near).toBeLessThan(steadyScore({ ...base, end: 0.2, midi: 62.05, spread: 0.6 }));
    expect(near).toBeLessThan(steadyScore({ ...base, end: 0.07, midi: 62.05, spread: 0.1 }));
    // (below the key counts as above it)
    expect(steadyScore({ ...base, end: 0.2, midi: 61.7, spread: 0.1 })).toBeCloseTo(steadyScore({ ...base, end: 0.2, midi: 62.3, spread: 0.1 }), 6);
  });
});
