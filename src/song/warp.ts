// What of its recording a clip plays when (design.md 97): from its offset on, through its stretch markers — each a
// place of the recording heard at a given time, straight in between — and after the last at the clip's own speed.

export interface WarpMark {
  /** Seconds from the clip's start. */
  sec: number;
  /** Seconds into the recording. */
  src: number;
}

export interface Warp {
  offsetSec: number;
  /** The speed after the last marker (absent = 1). */
  rate?: number;
  /** In order, in time and in the recording alike. */
  marks?: readonly WarpMark[];
}

/** The straight stretches a clip plays: from a time on, a place and a speed. */
export function stretches(w: Warp): { sec: number; src: number; rate: number }[] {
  const out: { sec: number; src: number; rate: number }[] = [];
  let sec = 0;
  let src = w.offsetSec;
  for (const m of w.marks ?? []) {
    if (!(m.sec > sec)) continue;
    out.push({ sec, src, rate: (m.src - src) / (m.sec - sec) });
    ({ sec, src } = m);
  }
  out.push({ sec, src, rate: w.rate ?? 1 });
  return out;
}

/** The place in the recording heard at a time (seconds from the clip's start; before it, as its first stretch runs). */
export function sourceAt(w: Warp, sec: number): number {
  const list = stretches(w);
  let s = list[0];
  for (const q of list) if (q.sec <= sec) s = q;
  return s.src + (sec - s.sec) * s.rate;
}

/** When a place in the recording is heard (seconds from the clip's start). */
export function timeOf(w: Warp, src: number): number {
  const list = stretches(w);
  let s = list[0];
  for (const q of list) if (q.src <= src) s = q;
  return s.sec + (src - s.src) / Math.max(1e-6, s.rate);
}

/** The speed at a time. */
export function rateAt(w: Warp, sec: number): number {
  const list = stretches(w);
  let s = list[0];
  for (const q of list) if (q.sec <= sec) s = q;
  return s.rate;
}
