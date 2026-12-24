import { describe, expect, it } from "vitest";
import { aimedAt, aimLines, aimTrack, nearestAim, offText, refTrack } from "./aims";
import type { Note } from "./model";

const notes = (at: number[], pitch: (i: number) => number, velocity = 0.8): Note[] => at.map((start, i) => ({ id: i, start, length: 0.25, pitch: pitch(i), velocity }));
const lead = { id: "lead", kind: "melodic" as const, role: null, notes: notes([0, 0.5, 1, 1.5, 2, 2.75], (i) => 72 + i) };
const bass = { id: "bass", kind: "melodic" as const, role: null, notes: notes([0, 1, 2, 3], () => 36) };
const drums = { id: "drums", kind: "drum" as const, role: null, notes: notes([0, 1, 2, 3, 3.5], (i) => [36, 38, 36, 38, 42][i]) };
const voice = { id: "voice", kind: "audio" as const, role: null, notes: notes([0.1], () => 0) };
const song = [bass, voice, lead, drums];

describe("狙う線 (design.md 98)", () => {
  it("aims at the melody, the kick and the snare, in order", () => {
    const lines = aimLines(song, undefined, true);
    expect(lines.filter((l) => l.kind === "melody").map((l) => l.beat)).toEqual([0, 0.5, 1, 1.5, 2, 2.75]);
    expect(lines.filter((l) => l.kind === "kick").map((l) => l.beat)).toEqual([0, 2]);
    expect(lines.filter((l) => l.kind === "snare").map((l) => l.beat)).toEqual([1, 3]);
    expect(lines.map((l) => l.beat)).toEqual([...lines.map((l) => l.beat)].sort((a, b) => a - b));
    expect(aimLines(song, undefined, false).every((l) => l.kind === "melody")).toBe(true);
  });

  it("goes by the track chosen, by none, and back to the melody when the chosen one is gone", () => {
    expect(aimTrack(song, "bass")?.id).toBe("bass");
    expect(aimTrack(song, "")).toBeNull();
    expect(aimTrack(song, "no longer there")?.id).toBe("lead");
    expect(aimTrack(song, "voice")?.id).toBe("lead");
    expect(aimLines(song, "", false)).toEqual([]);
  });

  it("takes a chord for one line, as strong as its strongest note", () => {
    const chord = { ...lead, notes: [...notes([1, 1.005, 1.01], (i) => 60 + i, 0.4), ...notes([2], () => 60, 0.8)] };
    chord.notes[1].velocity = 0.6;
    const lines = aimLines([chord], "lead", false);
    expect(lines.map((l) => l.beat)).toEqual([1, 2]);
    expect(lines[0].strength).toBeCloseTo(0.75);
    expect(lines[1].strength).toBe(1);
  });

  it("finds the nearest line on either side, and the beats where there are none", () => {
    const lines = aimLines(song, undefined, true);
    expect(nearestAim(lines, -1)).toMatchObject({ beat: 0, kind: "melody" });
    expect(nearestAim(lines, 0.6).beat).toBe(0.5);
    expect(nearestAim(lines, 0.9)).toMatchObject({ beat: 1, kind: "melody" });
    expect(nearestAim(lines, 2.9)).toMatchObject({ beat: 3, kind: "snare" });
    expect(nearestAim(lines, 99).beat).toBe(3);
    expect(nearestAim([], 4.3)).toMatchObject({ beat: 4, kind: "beat" });
    expect(aimedAt(lines[0], 0.2)).toBe(true);
    expect(aimedAt(lines[0], 0.25)).toBe(false);
  });

  it("says how far off in words", () => {
    expect(offText(-0.012)).toBe("12 ms 前");
    expect(offText(0.0301)).toBe("30 ms 後");
    expect(offText(0.0004)).toBe("ぴったり");
    expect(offText(-0.0004)).toBe("ぴったり");
  });
});

describe("原曲の波形 (design.md 112)", () => {
  const whole = { ...voice, id: "whole", notes: [{ ...voice.notes[0], start: 0, length: 200 }] };
  const other = { ...voice, id: "other", notes: notes([4, 5], () => 0) };
  it("is the audio track with the most on it, over the others and not over itself", () => {
    const tracks = [voice, lead, other, whole];
    expect(refTrack(tracks, voice, undefined)).toBe(whole);
    expect(refTrack(tracks, whole, undefined)).toBeNull();
    expect(refTrack([voice, lead], voice, undefined)).toBeNull();
  });
  it("is the one chosen, or none; one that is gone (or is itself) leaves it to the song", () => {
    const tracks = [voice, other, whole];
    expect(refTrack(tracks, voice, "other")).toBe(other);
    expect(refTrack(tracks, whole, "voice")).toBe(voice);
    expect(refTrack(tracks, voice, "")).toBeNull();
    expect(refTrack(tracks, voice, "gone")).toBe(whole);
    expect(refTrack(tracks, voice, "voice")).toBe(whole);
  });
});
