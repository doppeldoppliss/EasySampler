import { describe, expect, it } from "vitest";
import { addMark, asRecorded, clipEnd, clipRate, clipSec, cutAtSounds, headBeat, markPlaces, marksToGrid, moveMark, removeMark, slideMark, splitClip, stretchClips, trimClip, withHead, withRate } from "./clips";
import { sourceAt } from "../song/warp";
import { beatsToSec, clipsToSeq, emptyProject, newAudioTrack, sanitizeProject, trimClips, warpOf, type Note } from "./model";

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
    expect(clipRate(stretchClips([n], n, "end", beatsToSec(4.01, T), T)[0], T)).toBeCloseTo(4);
    expect(clipRate(stretchClips([n], n, "end", beatsToSec(400, T), T)[0], T)).toBeCloseTo(0.25);
    expect(clipRate(stretchClips([n], n, "end", beatsToSec(1, T), T)[0], T)).toBeCloseTo(4);
  });

  it("several clips stretch as one, about the end that stays", () => {
    const list = [clip(4, 2), clip(7, 1, 3, 2)];
    const out = stretchClips(list, list[1], "end", beatsToSec(12, T), T);
    expect(out.map((n) => [n.start, n.length, clipRate(n, T)])).toEqual([
      [4, 4, 0.5],
      [10, 2, 1],
    ]);
    // Held by the start of the first, the end of the last stays.
    const back = stretchClips(out, out[0], "start", beatsToSec(8, T), T);
    expect(back.map((n) => [n.start, n.length, clipRate(n, T)])).toEqual([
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
    expect(clipRate(half, tempo)).toBeCloseTo(2);
    expect(clipSec(half, tempo)).toBeCloseTo(1.5);
    const [a, b] = splitClip(n, 5, tempo)!;
    expect(b.clip!.offset).toBeCloseTo(1 + 2);
    expect(clipSec(a, tempo)).toBeCloseTo(2);
  });

  it("is kept, put right, and given to the player", () => {
    const p = emptyProject();
    const t = { ...newAudioTrack("声"), notes: [clip(0, 2), clip(2, 2, 1, 1.5), { ...clip(4, 2, 1, 99), clip: { material: "m", offset: 1, rate: 99, tape: true } }] };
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

/** What of its recording a clip plays at a beat of the song. */
const hears = (n: Note, beat: number, tempo: Parameters<typeof warpOf>[1] = T) => sourceAt(warpOf(n, tempo), beatsToSec(beat, tempo) - beatsToSec(n.start, tempo));

describe("stretch markers in a clip (design.md 97)", () => {
  // 4 beats = 2 s of the recording from 1 s on.
  const plain = clip(4, 4);
  const two = markPlaces(plain, [1.5, 2], T); // at beats 5 and 6

  it("put down, they change nothing that is heard", () => {
    expect(two.clip!.marks).toEqual([{ beat: 1, src: 1.5 }, { beat: 2, src: 2 }]);
    for (const b of [4, 4.7, 5, 5.5, 7.9]) expect(hears(two, b)).toBeCloseTo(hears(plain, b), 9);
    expect(addMark(two, 5, T)).toBeNull();
    expect(addMark(two, 4, T)).toBeNull();
    expect(addMark(two, 9, T)).toBeNull();
  });

  it("one moved stretches what is between its neighbours, and nothing else", () => {
    const n = moveMark(two, 0, 5.5, T);
    expect([n.start, n.length]).toEqual([4, 4]);
    expect(hears(n, 5.5)).toBeCloseTo(1.5);
    for (const b of [4, 6, 7, 8]) expect(hears(n, b)).toBeCloseTo(hears(two, b), 9);
    // The last: as far as the clip's end, which keeps its sound.
    const last = moveMark(two, 1, 7, T);
    expect(hears(last, 7)).toBeCloseTo(2);
    expect(clipEnd(last, T)).toBeCloseTo(3);
    // Never past its neighbours, or the speeds there are.
    for (const to of [-5, 4, 5.99, 6, 99]) {
      const m = moveMark(two, 0, to, T);
      expect(hears(m, 6)).toBeCloseTo(2);
      const at = m.start + m.clip!.marks![0].beat;
      expect(at).toBeGreaterThan(4);
      expect(at).toBeLessThan(6);
      expect((1.5 - 1) / (beatsToSec(at, T) - 2)).toBeLessThanOrEqual(4.0001);
    }
  });

  it("one taken away, or put right, leaves the others", () => {
    const n = moveMark(two, 0, 5.5, T);
    const gone = removeMark(n, 0, T);
    expect(gone.clip!.marks).toHaveLength(1);
    expect(hears(gone, 5)).toBeCloseTo(1.5);
    expect(removeMark(removeMark(two, 0, T), 0, T)).toEqual(plain);
    // Moved alone: it marks what is heard there.
    const slid = slideMark(two, 0, 5.2, T);
    expect(slid.clip!.marks![0].src).toBeCloseTo(1.6);
    for (const b of [4, 5, 6, 8]) expect(hears(slid, b)).toBeCloseTo(hears(two, b), 9);
  });

  it("go with the clip: cut, stretched, split, set to a speed", () => {
    const n = moveMark(two, 0, 5.5, T);
    for (const edge of ["start", "end"] as const) {
      const cut = trimClip(n, edge, edge === "start" ? 0.9 : -1.1, T); // past a marker
      for (const b of [5.9, 6]) if (b < cut.start + cut.length) expect(hears(cut, Math.max(b, cut.start))).toBeCloseTo(hears(n, Math.max(b, cut.start)), 6);
    }
    const [a, b] = splitClip(n, 5.7, T)!;
    for (const at of [4.5, 5.5, 5.69]) expect(hears(a, at)).toBeCloseTo(hears(n, at), 6);
    for (const at of [5.71, 6, 7.5]) expect(hears(b, at)).toBeCloseTo(hears(n, at), 6);
    expect([a.clip!.marks?.length, b.clip!.marks?.length]).toEqual([1, 1]);
    const [twice] = stretchClips([n], n, "end", beatsToSec(12, T), T);
    for (const at of [0, 1, 1.5, 2, 3]) expect(hears(twice, 4 + at * 2)).toBeCloseTo(hears(n, 4 + at), 6);
    expect(clipRate(twice, T)).toBeCloseTo(0.5);
    expect(withRate(twice, 1, T).length).toBeCloseTo(4);
    expect(asRecorded(twice, T).clip).toEqual({ material: "m", offset: 1 });
    expect(asRecorded(twice, T).length).toBeCloseTo(4);
  });

  it("all onto the grid, each on a line of its own", () => {
    const n = markPlaces(plain, [1.45, 1.6, 1.62, 2.4], T); // beats 4.9, 5.2, 5.24, 6.8
    const put = marksToGrid(n, 0.5, T);
    expect(put.clip!.marks!.map((m) => +(m.beat + 4).toFixed(6))).toEqual([5, 5.5, 6, 7]);
    expect(put.clip!.marks!.map((m) => +m.src.toFixed(6))).toEqual([1.45, 1.6, 1.62, 2.4]);
    expect(clipEnd(put, T)).toBeCloseTo(3);
  });

  it("on the grid never run past the speeds there are at the end, which a song read back would not keep", () => {
    // Every 0.2 s of 4 s, on whole beats: what the last would leave to the clip's end is too much for it.
    const many = markPlaces(clip(0, 8, 0), Array.from({ length: 19 }, (_, i) => 0.2 * (i + 1)), T);
    const put = marksToGrid(many, 1, T);
    expect(put.clip!.rate ?? 1).toBeLessThanOrEqual(4);
    expect(put.clip!.marks!.length).toBeGreaterThan(2);
    expect(clipEnd(put, T)).toBeCloseTo(4);
    const track = { ...newAudioTrack("声"), notes: [put] };
    const p = emptyProject();
    p.tracks = [track];
    expect(clipEnd(sanitizeProject(structuredClone(p)).tracks[0].notes[0], T)).toBeCloseTo(4);
  });

  it("stay on their beats when the tempo changes", () => {
    const n = moveMark(two, 0, 5.5, T);
    expect(hears(n, 5.5, 90)).toBeCloseTo(1.5);
    expect(hears(n, 6, 90)).toBeCloseTo(2);
  });

  it("the place on the beat stays on its sound", () => {
    const n = withHead(plain, 5, T);
    expect(n.clip!.head).toBeCloseTo(1.5);
    expect(headBeat(n, T)).toBeCloseTo(5);
    expect(headBeat(trimClip(n, "start", 0.2, T), T)).toBeCloseTo(5);
    expect(headBeat(stretchClips([n], n, "end", beatsToSec(12, T), T)[0], T)).toBeCloseTo(6);
    const [a, b] = splitClip(n, 4.5, T)!;
    expect([a.clip!.head, headBeat(b, T)]).toEqual([undefined, 5]);
    expect(headBeat(a, T)).toBe(4);
    expect(withHead(n, 4, T).clip).toEqual(plain.clip);
  });

  it("cut at its sounds: the consonant with its vowel, the vowel on the beat", () => {
    const pieces = cutAtSounds(plain, [{ at: 1.2, cut: 1.1 }, { at: 1.8, cut: 1.7 }, { at: 2.5, cut: 2.45 }], T);
    expect(pieces.map((n) => +n.clip!.offset.toFixed(6))).toEqual([1, 1.7, 2.45]);
    expect(pieces.map((n) => n.clip!.head)).toEqual([1.2, 1.8, 2.5]);
    expect(pieces.reduce((s, n) => s + n.length, 0)).toBeCloseTo(4);
    for (const n of pieces) expect(hears(n, n.start + 0.01)).toBeCloseTo(hears(plain, n.start + 0.01), 6);
  });

  it("are kept, put right, and follow their material cut shorter", () => {
    const t = { ...newAudioTrack("声"), notes: [{ ...two, clip: { ...two.clip!, head: 1.5, fadeIn: 0.1, marks: [...two.clip!.marks!, { beat: 1.5, src: 9 }, { beat: 3, src: NaN }] } }] };
    const kept = sanitizeProject(JSON.parse(JSON.stringify({ ...emptyProject(), tracks: [t] }))).tracks[0];
    expect(kept.notes[0].clip).toEqual({ ...two.clip, head: 1.5, fadeIn: 0.1 });
    expect(kept.crossfade).toBe(true);
    const n = structuredClone(moveMark(two, 0, 5.5, T));
    const tracks = [{ notes: [n] }];
    trimClips(tracks, "m", 1.25, T);
    expect(n.clip!.offset).toBe(0);
    // (Two that share their settings, as copies do: each moved once.)
    const a = clip(0, 4, 3);
    const copied = [{ notes: [a, { ...a, id: 99, start: 8 }] }];
    trimClips(copied, "m", 1, T);
    expect(copied[0].notes.map((x) => x.clip!.offset)).toEqual([2, 2]);
    expect(hears(n, 5.5)).toBeCloseTo(0.25);
    expect(hears(n, 6)).toBeCloseTo(0.75);
    expect(hears(n, 8)).toBeCloseTo(1.75);
  });

  it("clips that run into one another cross over, when the track says so", () => {
    const notes = [clip(0, 4, 0), clip(3, 3, 9), clip(4, 1, 20), clip(6, 2, 30)];
    const spans = clipsToSeq(notes, T, true).clips;
    expect(spans[0].fadeOut).toEqual({ from: 1.5, to: 2, even: true });
    expect(spans[1].fadeIn).toEqual({ from: 0, to: 0.5, even: true });
    // (One wholly inside another plays on top; one that only follows is left alone.)
    expect([spans[1].fadeOut, spans[2].fadeIn, spans[3].fadeIn]).toEqual([undefined, undefined, undefined]);
    expect(clipsToSeq(notes, T).clips.some((c) => c.fadeIn || c.fadeOut)).toBe(false);
    // The same sound under both: together as loud as the one.
    const [a, b] = splitClip(clip(0, 4, 0), 2, T)!;
    const drawn = clipsToSeq([a, trimClip(b, "start", -0.25, T)], T, true).clips;
    expect(drawn[0].fadeOut).toEqual({ from: 0.75, to: 1 });
  });
});
