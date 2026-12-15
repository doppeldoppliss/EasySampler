// An audio track's clips edited on the timeline (design.md 96), after REAPER's items: an edge dragged cuts the clip
// shorter or lets more of the recording out (the sound stays where it was), the same edge dragged as a stretch plays
// the same stretch of the recording faster or slower, and a clip is split where the position is. Pure functions:
// beats in, notes out.

import { RATE_MAX, RATE_MIN } from "../song/stretch";
import { beatsToSec, newId, secToBeats, type Note, type Tempo } from "./model";

export type Edge = "start" | "end";

/** The shortest a clip gets (seconds): a piece of a consonant. */
export const MIN_CLIP_SEC = 0.01;

/** How fast a clip plays its recording (1 = as recorded). */
export const clipRate = (n: Pick<Note, "clip">): number => n.clip?.rate ?? 1;

/** A clip's length on the timeline (seconds). */
export const clipSec = (n: Pick<Note, "start" | "length">, tempo: Tempo): number => beatsToSec(n.start + n.length, tempo) - beatsToSec(n.start, tempo);

const clampRate = (rate: number) => Math.max(RATE_MIN, Math.min(RATE_MAX, rate));

/** The clip at a place (seconds) and speed. (A speed that is 1 in all but the rounding is none.) */
function placed(n: Note, startSec: number, endSec: number, tempo: Tempo, rate: number, offset: number): Note {
  const start = secToBeats(Math.max(0, startSec), tempo);
  const { rate: _rate, ...clip } = n.clip!;
  return {
    ...n,
    start,
    length: secToBeats(endSec, tempo) - start,
    clip: { ...clip, offset: Math.max(0, offset), ...(Math.abs(rate - 1) < 1e-4 ? {} : { rate }) },
  };
}

/**
 * 切り詰め: an edge moved by `bySec`, the sound left where it is. The start goes back no further than the recording's
 * beginning (or the song's); the end no further than the recording's end, when its length is known.
 */
export function trimClip(n: Note, edge: Edge, bySec: number, tempo: Tempo, recordingSec: number | null = null): Note {
  if (!n.clip) return n;
  const rate = clipRate(n);
  const start = beatsToSec(n.start, tempo);
  const end = beatsToSec(n.start + n.length, tempo);
  if (edge === "start") {
    const to = Math.min(end - MIN_CLIP_SEC, Math.max(0, start - n.clip.offset / rate, start + bySec));
    return placed(n, to, end, tempo, rate, n.clip.offset + (to - start) * rate);
  }
  // (A clip already longer than its recording is not cut by being touched.)
  const last = recordingSec === null ? Infinity : Math.max(end, start + (recordingSec - n.clip.offset) / rate);
  return placed(n, start, Math.max(start + MIN_CLIP_SEC, Math.min(last, end + bySec)), tempo, rate, n.clip.offset);
}

/**
 * 伸縮: the clips stretched together — the edge of the one held goes to `toSec`, the far end of them all stays, and
 * each keeps playing the same stretch of its recording: faster when shorter, slower when longer. No clip goes past
 * the speeds there are; the first to reach one stops them all.
 */
export function stretchClips(clips: readonly Note[], held: Note, edge: Edge, toSec: number, tempo: Tempo): Note[] {
  const spans = clips.map((n) => ({ n, start: beatsToSec(n.start, tempo), end: beatsToSec(n.start + n.length, tempo) }));
  const fixed = edge === "end" ? Math.min(...spans.map((s) => s.start)) : Math.max(...spans.map((s) => s.end));
  const from = beatsToSec(edge === "end" ? held.start + held.length : held.start, tempo);
  if (Math.abs(from - fixed) < 1e-9) return clips.map((n) => ({ ...n }));
  let by = (toSec - fixed) / (from - fixed);
  const rates = clips.map(clipRate);
  by = Math.max(Math.max(...rates) / RATE_MAX, Math.min(Math.min(...rates) / RATE_MIN, by));
  // (Stretched towards the song's start: no further than it.)
  if (edge === "start") by = Math.min(by, fixed / Math.max(1e-9, fixed - Math.min(...spans.map((s) => s.start))));
  return spans.map(({ n, start, end }) => placed(n, fixed + (start - fixed) * by, fixed + (end - fixed) * by, tempo, clipRate(n) / by, n.clip?.offset ?? 0));
}

/** A clip at a given speed: the same stretch of its recording from the same start, its length following. */
export function withRate(n: Note, rate: number, tempo: Tempo): Note {
  if (!n.clip) return n;
  const to = clampRate(rate);
  const start = beatsToSec(n.start, tempo);
  return placed(n, start, start + (clipSec(n, tempo) * clipRate(n)) / to, tempo, to, n.clip.offset);
}

/** A clip cut in two at a beat inside it: what it plays is the same. (Null: the beat is not inside it.) */
export function splitClip(n: Note, at: number, tempo: Tempo): [Note, Note] | null {
  if (!n.clip || at <= n.start + 1e-6 || at >= n.start + n.length - 1e-6) return null;
  const offset = n.clip.offset + (beatsToSec(at, tempo) - beatsToSec(n.start, tempo)) * clipRate(n);
  return [
    { ...n, length: at - n.start },
    { ...n, id: newId(), start: at, length: n.start + n.length - at, clip: { ...n.clip, offset } },
  ];
}
