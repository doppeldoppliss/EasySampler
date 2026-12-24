// 狙う線 (design.md 98): where in the song a spoken sound can be put — the starts of the melody's notes, the kick and
// the snare — to be shown over an audio track's clips, stuck to, and measured against. It only shows: nothing is moved
// by it, and nothing is called right or wrong.

import { KICK_KEYS } from "../song/player";
import type { Note, Track } from "./model";
import { trackRoles } from "./roles";

export type AimKind = "melody" | "kick" | "snare" | "beat";

export interface AimLine {
  beat: number;
  kind: AimKind;
  /** How strong, against the strongest of its kind (0 … 1). */
  strength: number;
}

/** A backbeat's keys: the snares and the clap. */
const SNARE_KEYS: readonly number[] = [38, 39, 40];
/** Notes this near one another (beats) are one line: a chord played by hand. */
const TOGETHER = 1 / 48;
/** No line nearer than this (beats): a sound there is not aimed at any. */
const REACH = 0.25;

type AimTrack = Pick<Track, "id" | "kind" | "notes" | "role">;

/** The track whose notes are aimed at: the one chosen (`Track.aim`), "" = none, or (absent, or gone) the song's melody. */
export function aimTrack<T extends AimTrack>(tracks: readonly T[], chosen: string | undefined): T | null {
  if (chosen === "") return null;
  const own = tracks.find((t) => t.id === chosen && t.kind === "melodic");
  if (own) return own;
  const lead = trackRoles(tracks).findIndex((r) => r.role === "lead");
  return lead < 0 ? null : tracks[lead];
}

/**
 * The audio track whose waveform is shown over another one's (design.md 112): the one chosen (`Track.ref`), "" = none,
 * or (absent, or gone) the one with the most on it — the 原曲 under a line spoken over it. None over that one itself.
 */
export function refTrack<T extends AimTrack>(tracks: readonly T[], self: T, chosen: string | undefined): T | null {
  if (chosen === "") return null;
  const own = tracks.find((t) => t.id === chosen && t.kind === "audio" && t !== self);
  if (own) return own;
  const length = (t: T) => t.notes.reduce((sum, n) => sum + n.length, 0);
  let most = self;
  for (const t of tracks) if (t.kind === "audio" && length(t) > length(most)) most = t;
  return most === self ? null : most;
}

function linesOf(notes: readonly Note[], kind: AimKind): AimLine[] {
  const out: AimLine[] = [];
  const top = Math.max(1e-6, ...notes.map((n) => n.velocity));
  for (const n of [...notes].sort((a, b) => a.start - b.start)) {
    const last = out[out.length - 1];
    const strength = n.velocity / top;
    if (last && n.start - last.beat < TOGETHER) last.strength = Math.max(last.strength, strength);
    else out.push({ beat: n.start, kind, strength });
  }
  return out;
}

/** The lines of a song, in order. */
export function aimLines(tracks: readonly AimTrack[], chosen: string | undefined, drums: boolean): AimLine[] {
  const hits = drums ? tracks.filter((t) => t.kind === "drum").flatMap((t) => t.notes) : [];
  return [
    ...linesOf(aimTrack(tracks, chosen)?.notes ?? [], "melody"),
    ...linesOf(hits.filter((n) => KICK_KEYS.includes(n.pitch)), "kick"),
    ...linesOf(hits.filter((n) => SNARE_KEYS.includes(n.pitch)), "snare"),
  ].sort((a, b) => a.beat - b.beat);
}

/** The line nearest a beat (of two as near, the earlier in the list: the melody's). No lines at all: the beats. */
export function nearestAim(lines: readonly AimLine[], beat: number): AimLine {
  if (!lines.length) return { beat: Math.max(0, Math.round(beat)), kind: "beat", strength: 1 };
  let lo = 0;
  let hi = lines.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].beat < beat) lo = mid + 1;
    else hi = mid;
  }
  // (`lo`: the first at or after it, or the last of all.)
  let best = lines[lo];
  for (let i = lo - 1; i >= 0 && Math.abs(lines[i].beat - beat) <= Math.abs(best.beat - beat); i--) best = lines[i];
  return best;
}

/** Near enough to a line to be meant for it. */
export const aimedAt = (line: AimLine, beat: number): boolean => Math.abs(line.beat - beat) < REACH - 1e-6;

/** How far off a line in words: before it (前) or after it (後). */
export function offText(sec: number): string {
  const ms = Math.round(sec * 1000);
  return ms === 0 ? "ぴったり" : `${Math.abs(ms)} ms ${ms < 0 ? "前" : "後"}`;
}
