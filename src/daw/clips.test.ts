import { describe, expect, it } from "vitest";
import { clipRate, clipSec, splitClip, stretchClips, trimClip, withRate } from "./clips";
import { beatsToSec, clipsToSeq, emptyProject, newAudioTrack, sanitizeProject, trimClips, type Note } from "./model";

/** 120 bpm: a beat is half a second. */
const T = 120;
const clip = (start: number, length: number, offset = 1, rate?: number): Note => ({ id: start * 100 + length, start, length, pitch: 0, velocity: 1, clip: { material: "m", offset, ...(rate ? { rate } : {}) } });

describe("clips on the timeline (design.md 96)", () => {
  it("an edge cuts the clip without moving its sound", () => {
    const a = trimClip(clip(4, 4), "start", 0.5, T);
    expect([a.start, a.length, a.clip!.offset]).toEqual([5, 3, 1.5]);
    // Back out again, no further than the recording's beginning.
    const b = trimClip(a, "start", -3, T);
    expect([b.start, b.length, b.clip!.offset]).toEqual([2, 6, 0]);
    const c = trimClip(clip(4, 4), "end", -1, T);
    expect([c.start, c.length, c.clip!.offset]).toEqual([4, 2, 1]);
    // No further than the recording's end (4 s long: 3 s from 1 s on).
    expect(trimClip(clip(4, 4), "end", 9, T, 4).length).toBeCloseTo(6);
    // At twice the speed, a second of the song is two of the recording.
    const d = trimClip(clip(4, 4, 1, 2), "start", 0.5, T);
    expect([d.start, d.clip!.offset, d.clip!.rate]).toEqual([5, 2, 2]);
    expect(trimClip(clip(4, 4, 1, 2), "end", 9, T, 8).length).toBeCloseTo(7);
    // It never turns inside out.
    expect(trimClip(clip(4, 4), "start", 99, T).length).toBeGreaterThan(0);
    expect(trimClip(clip(4, 4), "end", -99, T).length).toBeGreaterThan(0);
  });

  it("a stretch plays the same of the recording faster or slower", () => {
    const n = clip(4, 4);
    const [a] = stretchClips([n], n, "end", beatsToSec(6, T), T);
    expect([a.start, a.length, a.clip!.offset, a.clip!.rate]).toEqual([4, 2, 1, 2]);
    const [b] = stretchClips([n], n, "start", beatsToSec(0, T), T);
    expect([b.start, b.length, b.clip!.offset, b.clip!.rate]).toEqual([0, 8, 1, 0.5]);
    // Back to its length: as recorded, with nothing left over.
    const [c] = stretchClips([a], a, "end", beatsToSec(8, T), T);
    expect(c).toEqual(n);
    // As far as the speeds go.
    expect(clipRate(stretchClips([n], n, "end", beatsToSec(4.01, T), T)[0])).toBeCloseTo(4);
    expect(clipRate(stretchClips([n], n, "end", beatsToSec(400, T), T)[0])).toBeCloseTo(0.25);
    expect(clipRate(stretchClips([n], n, "end", beatsToSec(1, T), T)[0])).toBeCloseTo(4);
  });

  it("several clips stretch as one, about the end that stays", () => {
    const list = [clip(4, 2), clip(7, 1, 3, 2)];
    const out = stretchClips(list, list[1], "end", beatsToSec(12, T), T);
    expect(out.map((n) => [n.start, n.length, clipRate(n)])).toEqual([
      [4, 4, 0.5],
      [10, 2, 1],
    ]);
    // Held by the start of the first, the end of the last stays.
    const back = stretchClips(out, out[0], "start", beatsToSec(8, T), T);
    expect(back.map((n) => [n.start, n.length, clipRate(n)])).toEqual([
      [8, 2, 1],
      [11, 1, 2],
    ]);
  });

  it("a cut leaves what is heard as it was", () => {
    const [a, b] = splitClip(clip(4, 4, 1, 2), 5, T)!;
    expect([a.start, a.length, a.clip!.offset, a.clip!.rate]).toEqual([4, 1, 1, 2]);
    expect([b.start, b.length, b.clip!.offset, b.clip!.rate]).toEqual([5, 3, 2, 2]);
    expect(b.id).not.toBe(a.id);
    expect(splitClip(clip(4, 4), 4, T)).toBeNull();
    expect(splitClip(clip(4, 4), 9, T)).toBeNull();
  });

  it("a speed set as a number keeps the start, and the length follows", () => {
    const n = withRate(clip(4, 4), 0.8, T);
    expect(n.start).toBe(4);
    expect(n.length).toBeCloseTo(5);
    expect(withRate(n, 1, T).length).toBeCloseTo(4);
    expect(withRate(n, 1, T).clip).toEqual({ material: "m", offset: 1 });
  });

  it("works in the song's time where the tempo changes", () => {
    const tempo = { bpm: 120, tempos: [{ beat: 4, bpm: 60 }] };
    const n = clip(2, 4); // 1 s at 120, 2 s at 60
    expect(clipSec(n, tempo)).toBeCloseTo(3);
    const [half] = stretchClips([n], n, "end", beatsToSec(2, tempo) + 1.5, tempo);
    expect(clipRate(half)).toBeCloseTo(2);
    expect(clipSec(half, tempo)).toBeCloseTo(1.5);
    const [a, b] = splitClip(n, 5, tempo)!;
    expect(b.clip!.offset).toBeCloseTo(1 + 2);
    expect(clipSec(a, tempo)).toBeCloseTo(2);
  });

  it("is kept, put right, and given to the player", () => {
    const p = emptyProject();
    const t = { ...newAudioTrack("声", "m"), notes: [clip(0, 2), clip(2, 2, 1, 1.5), { ...clip(4, 2, 1, 99), clip: { material: "m", offset: 1, rate: 99, tape: true } }] };
    const kept = sanitizeProject(JSON.parse(JSON.stringify({ ...p, tracks: [t] })));
    // (A clip as recorded is stored as it always was.)
    expect(kept.tracks[0].notes.map((n) => n.clip)).toEqual([{ material: "m", offset: 1 }, { material: "m", offset: 1, rate: 1.5 }, { material: "m", offset: 1, rate: 4, tape: true }]);
    expect(clipsToSeq(kept.tracks[0].notes, T).clips).toEqual([{ material: "m", offsetSec: 1 }, { material: "m", offsetSec: 1, rate: 1.5 }, { material: "m", offsetSec: 1, rate: 4, tape: true }]);
  });

  it("follows its material cut shorter at its own speed", () => {
    const tracks = [{ notes: [clip(4, 4, 1, 2)] }];
    trimClips(tracks, "m", 2, T);
    const n = tracks[0].notes[0];
    // A second of the recording gone is half a second of the song: it starts a beat later, at the new beginning.
    expect([n.start, n.length, n.clip!.offset]).toEqual([5, 3, 0]);
  });
});
