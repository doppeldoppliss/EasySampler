// 音階セット (design.md 71): a track on which each note name (C, C#, … B) has its own cut — a C plays the cut
// put on C, a D the one put on D — so a melody is sung by switching between recordings, each near the pitch it
// was recorded at (a vocal chop), instead of by one recording moved up and down.
// Here: which name plays which cut, where cuts go by their recorded pitch, and how far each is moved.

/** The note names a set has a place for (C = 0 … B = 11). */
export const CHOP_NAMES = 12;

/** A note's name (0–11). */
export function nameOf(note: number): number {
  return ((Math.round(note) % CHOP_NAMES) + CHOP_NAMES) % CHOP_NAMES;
}

/**
 * The name whose cut each name plays: its own where it has one; where it has none, with `fill`, the nearest name
 * that has one (the lower of two as near: a voice moved up a little keeps its shape better than one moved down);
 * −1 where nothing plays.
 */
export function chopPlays(has: readonly boolean[], fill: boolean): number[] {
  const out: number[] = [];
  for (let name = 0; name < CHOP_NAMES; name++) {
    let plays = has[name] ? name : -1;
    if (plays < 0 && fill) {
      for (let d = 1; d <= CHOP_NAMES / 2 && plays < 0; d++) {
        const below = (name - d + CHOP_NAMES) % CHOP_NAMES;
        const above = (name + d) % CHOP_NAMES;
        if (has[below]) plays = below;
        else if (has[above]) plays = above;
      }
    }
    out.push(plays);
  }
  return out;
}

/** Semitones from a cut's recorded pitch (`root`, a MIDI note with cents) to the nearest key of a name: −6 < … ≤ 6. */
export function chopShift(name: number, root: number): number {
  const d = (((name - root) % CHOP_NAMES) + CHOP_NAMES) % CHOP_NAMES;
  return d > CHOP_NAMES / 2 ? d - CHOP_NAMES : d;
}

/** The key of a name nearest a cut's recorded pitch (what its ▶ plays). */
export function chopKey(name: number, root: number): number {
  return Math.round(root + chopShift(name, root));
}

/**
 * Cuts put on the names they were recorded at: every empty name gets the cut whose recorded pitch is nearest that
 * name's key (within half a semitone, so each cut has one name it can go to). Names that have a cut keep it, and a
 * cut already on a name is not put on a second. Returns the names as they are after, and how many were filled.
 */
export function chopAssign(slots: readonly (string | null)[], cuts: readonly { id: string; root: number }[]): { slots: (string | null)[]; filled: number } {
  const out = Array.from({ length: CHOP_NAMES }, (_, i) => slots[i] ?? null);
  const used = new Set(out.filter((id): id is string => id !== null));
  let filled = 0;
  for (let name = 0; name < CHOP_NAMES; name++) {
    if (out[name] !== null) continue;
    let best: { id: string; off: number } | null = null;
    for (const c of cuts) {
      if (used.has(c.id) || !Number.isFinite(c.root) || nameOf(c.root) !== name) continue;
      const off = Math.abs(c.root - Math.round(c.root));
      if (!best || off < best.off) best = { id: c.id, off };
    }
    if (!best) continue;
    out[name] = best.id;
    used.add(best.id);
    filled++;
  }
  return { slots: out, filled };
}
