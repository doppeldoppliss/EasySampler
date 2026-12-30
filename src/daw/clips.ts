// An audio track's clips edited on the timeline (design.md 96, 97), after REAPER's items: an edge dragged cuts the clip
// shorter or lets more of the recording out (the sound stays where it was), the same edge dragged as a stretch plays
// the same stretch of the recording faster or slower, and a clip is split where the position is. Stretch markers do it
// inside a clip: a marker moved plays what is before it faster and what is after it slower (or the other way round),
// as far as the markers beside it, the clip's length staying. Pure functions: beats in, notes out.

import { RATE_MAX, RATE_MIN } from "../song/stretch";
import { rateAt, sourceAt, stretches, timeOf, type Warp, type WarpMark } from "../song/warp";
import { beatsToSec, newId, secToBeats, warpOf, type Note, type Tempo } from "./model";

export type Edge = "start" | "end";

/** The shortest a clip gets (seconds): a piece of a consonant. */
export const MIN_CLIP_SEC = 0.01;
/** The nearest a stretch marker stands to another or to the clip's edge (seconds). */
export const MIN_MARK_SEC = 0.005;

/** A clip's length on the timeline (seconds). */
export const clipSec = (n: Pick<Note, "start" | "length">, tempo: Tempo): number => beatsToSec(n.start + n.length, tempo) - beatsToSec(n.start, tempo);

/** Where in the recording a clip ends (seconds). */
export const clipEnd = (n: Note, tempo: Tempo): number => sourceAt(warpOf(n, tempo), clipSec(n, tempo));

/** How fast a clip plays its recording (1 = as recorded) — on the whole, when it has stretch markers. */
export function clipRate(n: Note, tempo: Tempo): number {
  if (!n.clip?.marks?.length) return n.clip?.rate ?? 1;
  return (clipEnd(n, tempo) - n.clip.offset) / Math.max(1e-6, clipSec(n, tempo));
}

/** The clip at a place (seconds), playing this of its recording. (A speed that is 1 in all but the rounding is none.) */
function placed(n: Note, startSec: number, endSec: number, tempo: Tempo, w: Warp): Note {
  const from = Math.max(0, startSec);
  const start = secToBeats(from, tempo);
  const { rate: _rate, marks: _marks, ...clip } = n.clip!;
  const rate = w.rate ?? 1;
  const marks = (w.marks ?? []).filter((m) => m.sec > 1e-6 && m.sec < endSec - from - 1e-6).map((m) => ({ beat: secToBeats(from + m.sec, tempo) - start, src: m.src }));
  return {
    ...n,
    start,
    length: secToBeats(endSec, tempo) - start,
    clip: { ...clip, offset: Math.max(0, w.offsetSec), ...(Math.abs(rate - 1) < 1e-4 ? {} : { rate }), ...(marks.length ? { marks } : {}) },
  };
}

const spanOf = (n: Note, tempo: Tempo) => ({ start: beatsToSec(n.start, tempo), end: beatsToSec(n.start + n.length, tempo) });

/** What is left of a clip's way through its recording from `from` to `to` (seconds from its start; also outside it). */
function part(w: Warp, from: number, to: number): Warp {
  return {
    offsetSec: sourceAt(w, from),
    rate: rateAt(w, Math.max(from, to - 1e-9)),
    marks: (w.marks ?? []).filter((m) => m.sec > from + 1e-6 && m.sec < to - 1e-6).map((m) => ({ sec: m.sec - from, src: m.src })),
  };
}

/**
 * 切り詰め: an edge moved by `bySec`, the sound left where it is. The start goes back no further than the recording's
 * beginning (or the song's); the end no further than the recording's end, when its length is known.
 */
export function trimClip(n: Note, edge: Edge, bySec: number, tempo: Tempo, recordingSec: number | null = null): Note {
  if (!n.clip) return n;
  const w = warpOf(n, tempo);
  const { start, end } = spanOf(n, tempo);
  if (edge === "start") {
    const to = Math.min(end - MIN_CLIP_SEC, Math.max(0, start + timeOf(w, 0), start + bySec));
    return placed(n, to, end, tempo, part(w, to - start, end - start));
  }
  // (A clip already longer than its recording is not cut by being touched.)
  const last = recordingSec === null ? Infinity : Math.max(end, start + timeOf(w, recordingSec));
  const to = Math.max(start + MIN_CLIP_SEC, Math.min(last, end + bySec));
  return placed(n, start, to, tempo, part(w, 0, to - start));
}

/** A clip's way through its recording, all of it `by` times as long. */
const longer = (w: Warp, by: number): Warp => ({ offsetSec: w.offsetSec, rate: (w.rate ?? 1) / by, marks: (w.marks ?? []).map((m) => ({ sec: m.sec * by, src: m.src })) });

/** How much longer clips can get (a factor): none past the speeds there are. (One already past them — its tempo changed — may stay.) */
function within(by: number, warps: readonly Warp[]): number {
  const rates = warps.flatMap((w) => stretches(w).map((s) => s.rate));
  return Math.max(Math.min(1, Math.max(...rates) / RATE_MAX), Math.min(Math.max(1, Math.min(...rates) / RATE_MIN), by));
}

/**
 * 伸縮: the clips stretched together — the edge of the one held goes to `toSec`, the far end of them all stays, and
 * each keeps playing the same stretch of its recording: faster when shorter, slower when longer. No clip goes past
 * the speeds there are; the first to reach one stops them all.
 */
export function stretchClips(clips: readonly Note[], held: Note, edge: Edge, toSec: number, tempo: Tempo): Note[] {
  const spans = clips.map((n) => ({ n, w: warpOf(n, tempo), ...spanOf(n, tempo) }));
  const fixed = edge === "end" ? Math.min(...spans.map((s) => s.start)) : Math.max(...spans.map((s) => s.end));
  const from = beatsToSec(edge === "end" ? held.start + held.length : held.start, tempo);
  if (Math.abs(from - fixed) < 1e-9) return clips.map((n) => ({ ...n }));
  let by = within((toSec - fixed) / (from - fixed), spans.map((s) => s.w));
  // (Stretched towards the song's start: no further than it.)
  if (edge === "start") by = Math.min(by, fixed / Math.max(1e-9, fixed - Math.min(...spans.map((s) => s.start))));
  return spans.map(({ n, w, start, end }) => placed(n, fixed + (start - fixed) * by, fixed + (end - fixed) * by, tempo, longer(w, by)));
}

/** A clip at a given speed (on the whole): the same stretch of its recording from the same start, its length following. */
export function withRate(n: Note, rate: number, tempo: Tempo): Note {
  if (!n.clip) return n;
  const w = warpOf(n, tempo);
  const by = within(clipRate(n, tempo) / Math.max(RATE_MIN, Math.min(RATE_MAX, rate)), [w]);
  const { start, end } = spanOf(n, tempo);
  return placed(n, start, start + (end - start) * by, tempo, longer(w, by));
}

/** 等速に戻す: the same stretch of the recording as it was recorded, its markers gone. */
export function asRecorded(n: Note, tempo: Tempo): Note {
  if (!n.clip) return n;
  const start = beatsToSec(n.start, tempo);
  return placed(n, start, start + clipEnd(n, tempo) - n.clip.offset, tempo, { offsetSec: n.clip.offset });
}

/** A clip cut in two at a beat inside it: what it plays is the same. (Null: the beat is not inside it.) */
export function splitClip(n: Note, at: number, tempo: Tempo): [Note, Note] | null {
  if (!n.clip || at <= n.start + 1e-6 || at >= n.start + n.length - 1e-6) return null;
  const w = warpOf(n, tempo);
  const { start, end } = spanOf(n, tempo);
  const cut = beatsToSec(at, tempo);
  const a = placed(n, start, cut, tempo, part(w, 0, cut - start));
  const b = placed(n, cut, end, tempo, part(w, cut - start, end - start));
  // (Its fades stay at its ends, and the place put on the beat with the half it is in.)
  const { fadeOut: _out, ...left } = a.clip!;
  const { fadeIn: _in, ...right } = b.clip!;
  const { head } = n.clip;
  if (head !== undefined) delete (head < b.clip!.offset ? right : left).head;
  return [
    { ...a, start: n.start, length: at - n.start, clip: left },
    { ...b, id: newId(), start: at, length: n.start + n.length - at, clip: right },
  ];
}

// ---------------------------------------------------------------- stretch markers

/** The clip with these markers, its ends and what is heard there staying. */
function withMarks(n: Note, marks: readonly WarpMark[], tempo: Tempo): Note {
  const w = warpOf(n, tempo);
  const { start, end } = spanOf(n, tempo);
  const last = marks[marks.length - 1] ?? { sec: 0, src: w.offsetSec };
  return placed(n, start, end, tempo, { offsetSec: w.offsetSec, marks, rate: (clipEnd(n, tempo) - last.src) / Math.max(1e-6, end - start - last.sec) });
}

/** A marker at a beat (nothing is heard to change), or null where one stands already or the clip does not. */
export function addMark(n: Note, at: number, tempo: Tempo): Note | null {
  if (!n.clip) return null;
  const w = warpOf(n, tempo);
  const sec = beatsToSec(at, tempo) - beatsToSec(n.start, tempo);
  const marks = w.marks ?? [];
  if ([0, clipSec(n, tempo), ...marks.map((m) => m.sec)].some((s) => Math.abs(s - sec) < MIN_MARK_SEC) || sec < 0 || sec > clipSec(n, tempo)) return null;
  return withMarks(n, [...marks, { sec, src: sourceAt(w, sec) }].sort((a, b) => a.sec - b.sec), tempo);
}

/** Markers at places of the recording (seconds), besides those there are. */
export function markPlaces(n: Note, places: readonly number[], tempo: Tempo): Note {
  let out = n;
  const from = beatsToSec(n.start, tempo);
  for (const src of places) out = addMark(out, secToBeats(from + timeOf(warpOf(n, tempo), src), tempo), tempo) ?? out;
  return out;
}

/** A marker moved to a beat: what is up to the marker (or the edge) on either side runs faster or slower. */
export function moveMark(n: Note, index: number, to: number, tempo: Tempo): Note {
  const w = warpOf(n, tempo);
  const marks = [...(w.marks ?? [])];
  const m = marks[index];
  if (!m) return n;
  const before = marks[index - 1] ?? { sec: 0, src: w.offsetSec };
  const after = marks[index + 1] ?? { sec: clipSec(n, tempo), src: clipEnd(n, tempo) };
  const least = Math.max(before.sec + (m.src - before.src) / RATE_MAX, after.sec - (after.src - m.src) / RATE_MIN, before.sec + MIN_MARK_SEC);
  const most = Math.min(after.sec - (after.src - m.src) / RATE_MAX, before.sec + (m.src - before.src) / RATE_MIN, after.sec - MIN_MARK_SEC);
  if (least > most) return n;
  marks[index] = { sec: Math.max(least, Math.min(most, beatsToSec(to, tempo) - beatsToSec(n.start, tempo))), src: m.src };
  return withMarks(n, marks, tempo);
}

export function removeMark(n: Note, index: number, tempo: Tempo): Note {
  return withMarks(n, (warpOf(n, tempo).marks ?? []).filter((_, i) => i !== index), tempo);
}

/** マーカーを拍へ: every marker on its nearest grid line, two never on the same one. */
export function marksToGrid(n: Note, grid: number, tempo: Tempo): Note {
  const marks = warpOf(n, tempo).marks ?? [];
  if (!marks.length || !(grid > 0)) return n;
  const from = beatsToSec(n.start, tempo);
  const end = n.start + n.length;
  let last = n.start;
  const put: WarpMark[] = [];
  for (const m of marks) {
    let at = Math.round(secToBeats(from + m.sec, tempo) / grid) * grid;
    if (at <= last + 1e-6) at = (Math.floor(last / grid + 1e-6) + 1) * grid;
    // (No line left before the clip's end: it goes, and what it held runs on from the one before.)
    if (at >= end - 1e-6) break;
    put.push({ sec: beatsToSec(at, tempo) - from, src: m.src });
    last = at;
  }
  // (What follows the last is then all that is left of the clip: a marker that would have it run past the speeds there
  // are goes too — a song read back keeps it within them, and the clip would end elsewhere in its recording.)
  let now = withMarks(n, put, tempo);
  while (put.length && !((now.clip!.rate ?? 1) <= RATE_MAX + 1e-6 && (now.clip!.rate ?? 1) >= RATE_MIN - 1e-6)) {
    put.pop();
    now = withMarks(n, put, tempo);
  }
  return now;
}

// ---------------------------------------------------------------- the place put on the beat

/** The beat of a clip that goes on the grid when it is moved: its 拍に置く点, or its start. */
export function headBeat(n: Note, tempo: Tempo): number {
  const head = n.clip?.head;
  if (head === undefined || head <= n.clip!.offset || head >= clipEnd(n, tempo)) return n.start;
  return secToBeats(beatsToSec(n.start, tempo) + timeOf(warpOf(n, tempo), head), tempo);
}

/** 拍に置く点 at a beat of the clip (its very start: none of its own). */
export function withHead(n: Note, at: number, tempo: Tempo): Note {
  if (!n.clip) return n;
  const { head: _head, ...clip } = n.clip;
  const sec = Math.min(clipSec(n, tempo), beatsToSec(at, tempo) - beatsToSec(n.start, tempo));
  return { ...n, clip: sec <= 0.001 ? clip : { ...clip, head: sourceAt(warpOf(n, tempo), sec) } };
}

/** A clip cut before each of its sounds, every piece with the place its sound proper sets in to go on the beat. */
export function cutAtSounds(n: Note, sounds: readonly { at: number; cut: number }[], tempo: Tempo): Note[] {
  const pieces: Note[] = [];
  let rest = n;
  const from = beatsToSec(n.start, tempo);
  const w = warpOf(n, tempo);
  sounds.forEach((s, i) => {
    if (i > 0) {
      const halves = splitClip(rest, secToBeats(from + timeOf(w, s.cut), tempo), tempo);
      if (halves) {
        pieces.push(halves[0]);
        rest = halves[1];
      }
    }
    rest = { ...rest, clip: { ...rest.clip!, head: s.at } };
  });
  return [...pieces, rest];
}

/** A marker put right without moving the sound: it marks what is heard at that beat now. */
export function slideMark(n: Note, index: number, to: number, tempo: Tempo): Note {
  return addMark(removeMark(n, index, tempo), to, tempo) ?? n;
}
