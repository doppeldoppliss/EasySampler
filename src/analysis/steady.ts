// 高さの合う所を探す (design.md 72): where in a material the pitch stays on one key — a syllable's vowel held, a
// word's steady middle — so that a 音階セット (71) can be filled from a voice's own recordings: each stretch is a
// candidate for the note name it sits on. Read from the period analysis (pyin) the material already has.

import type { PitchTrack } from "./pyin";

export interface SteadyStretch {
  /** Where the pitch is on the key (seconds). */
  start: number;
  end: number;
  /** Where the sound that leads into it starts: a consonant just before it, when there is one (else `start`). */
  from: number;
  /** Its pitch: the median over the stretch (a MIDI note with cents). */
  midi: number;
  /** How far the pitch moves about within it (semitones, the middle 80% of its frames). */
  spread: number;
  /** Its level (mean RMS, linear). */
  level: number;
}

/** A stretch counts from this long (a sixteenth at a fast tempo is about 0.1 s). */
export const STEADY_MIN_SEC = 0.06;
/** A stretch begins within half a semitone of a key and goes on while it stays this near it. */
const STAY = 0.65;
/** A consonant before a stretch is taken in up to this long. */
const LEAD_MAX_SEC = 0.12;
/** Under this share of the material's loudest frame a frame is silence. */
const QUIET = 0.03;

/**
 * The stretches of a material whose pitch stays on one key for at least `minSec`: runs of pitched frames that keep
 * within STAY of the key the run began nearest to. Each with the consonant leading into it (unpitched frames just
 * before it that are not silence, up to LEAD_MAX_SEC, and not past the stretch before).
 */
export function steadyStretches(track: PitchTrack, minSec = STEADY_MIN_SEC): SteadyStretch[] {
  const hop = track.hopSec;
  const n = track.f0.length;
  let loudest = 0;
  for (let i = 0; i < n; i++) if (track.rms[i] > loudest) loudest = track.rms[i];
  if (!(loudest > 0)) return [];
  const floor = loudest * QUIET;
  const pitched = (i: number) => Number.isFinite(track.f0[i]) && track.rms[i] >= floor;
  const out: SteadyStretch[] = [];
  let lastEnd = 0; // (frames: where the stretch before this one ended)
  let i = 0;
  while (i < n) {
    if (!pitched(i)) {
      i++;
      continue;
    }
    const key = Math.round(track.f0[i]);
    let j = i;
    while (j < n && pitched(j) && Math.abs(track.f0[j] - key) <= STAY) j++;
    if ((j - i) * hop >= minSec) {
      const values = Array.from(track.f0.subarray(i, j)).sort((a, b) => a - b);
      const at = (share: number) => values[Math.min(values.length - 1, Math.floor(share * values.length))];
      let level = 0;
      for (let k = i; k < j; k++) level += track.rms[k];
      // The consonant before it: frames without a pitch that still sound, back to silence, a pitch, or the stretch before.
      let lead = i;
      const leadMin = Math.max(lastEnd, i - Math.round(LEAD_MAX_SEC / hop));
      while (lead > leadMin && !Number.isFinite(track.f0[lead - 1]) && track.rms[lead - 1] >= floor) lead--;
      out.push({ start: i * hop, end: j * hop, from: lead * hop, midi: at(0.5), spread: at(0.9) - at(0.1), level: level / (j - i) });
      lastEnd = j;
    }
    // (A run too short to count: the next begins where it broke off — the pitch may settle on the next key.)
    i = Math.max(j, i + 1);
  }
  return out;
}

/**
 * How good a stretch is for the key it sits on, lower the better: its distance from the key (cents), half of how
 * far it moves about (cents), less up to 50 for its length (0.4 s and over).
 */
export function steadyScore(s: SteadyStretch): number {
  const off = Math.abs(s.midi - Math.round(s.midi)) * 100;
  return off + s.spread * 50 - 50 * Math.min(1, (s.end - s.start) / 0.4);
}
