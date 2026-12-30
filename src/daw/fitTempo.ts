// The song's tempo and bars set by a recording's (design.md 113): two places in the 原曲 that are the heads of bars,
// pointed at by hand, give its BPM and where its bars are. The recordings keep every second they had, among one
// another too — it is the grid that is laid under them; what is written in notes stays on its bars and beats.

import { sourceAt, timeOf, type Warp } from "../song/warp";
import { headBeat, trimClip, MIN_CLIP_SEC, MIN_MARK_SEC } from "./clips";
import { beatsToSec, secToBeats, setTempoList, sortNotes, warpOf, type BeatPoint, type Note, type Project, type Tempo, type TempoChange, type Track } from "./model";

/** How far from where it was pointed at a sound's beginning is looked for (seconds). */
export const ATTACK_REACH = 0.03;
/** What two places may be off by together (seconds), pointed at by hand, and when both are on a sound's beginning. */
export const HAND_SEC = 0.015;
export const SOUND_SEC = 0.006;
/** The recording may lose this much of its beginning (seconds: an mp3's silence) rather than start a bar later. */
const LOSABLE_SEC = 0.1;
/** A place this near a bar line (beats) is on that bar already. */
const ON_BAR = 0.25;

/**
 * Where the sound nearest a place begins (seconds), or null when nothing begins near it: the place where what comes
 * after is the most louder than what came before — by its high part, a bass note's own waves not counting as beginnings.
 */
export function attackNear(channels: readonly Float32Array[], sampleRate: number, sec: number, reach = ATTACK_REACH): number | null {
  const before = Math.round(0.02 * sampleRate);
  const after = Math.round(0.008 * sampleRate);
  const from = Math.max(before + 1, Math.round((sec - reach) * sampleRate));
  const to = Math.min((channels[0]?.length ?? 0) - after - 1, Math.round((sec + reach) * sampleRate));
  if (to <= from) return null;
  // (Running sums of the power, from the first sample needed.)
  const base = from - before;
  const sum = new Float64Array(to + after - base + 1);
  for (let i = base; i < to + after; i++) {
    let p = 0;
    for (const c of channels) p += (c[i] - c[i - 1]) ** 2;
    sum[i - base + 1] = sum[i - base] + p;
  }
  let best: number | null = null;
  let most = 0;
  for (let i = from; i <= to; i++) {
    const was = Math.sqrt((sum[i - base] - sum[i - before - base]) / before);
    const is = Math.sqrt((sum[i + after - base] - sum[i - base]) / after);
    if (is > was * 1.5 && is - was > most) {
      most = is - was;
      best = i;
    }
  }
  return best === null ? null : best / sampleRate;
}

/** The same in a track's clips, at a place in the song (seconds). A place no clip is at: null. */
export function attackInSong(track: Pick<Track, "notes">, sec: number, tempo: Tempo, recordingOf: (id: string) => { channels: Float32Array[]; sampleRate: number } | null): number | null {
  const n = track.notes.find((c) => c.clip && beatsToSec(c.start, tempo) <= sec && sec < beatsToSec(c.start + c.length, tempo));
  const r = n && recordingOf(n.clip!.material);
  if (!n || !r) return null;
  const w = warpOf(n, tempo);
  const start = beatsToSec(n.start, tempo);
  const found = attackNear(r.channels, r.sampleRate, sourceAt(w, sec - start));
  return found === null ? null : start + timeOf(w, found);
}

/** The BPM (quarter notes) at which `bars` bars last `sec` seconds. */
export const bpmOf = (sec: number, bars: number, beatsPerBar: number): number => (60 * bars * beatsPerBar) / sec;

/**
 * A whole BPM, else a half one, when the two places could as well have been that far apart (`within` seconds); else as
 * measured (to 0.001). A half one only from places far enough apart to tell it from what is between.
 */
export function roundBpm(bpm: number, sec: number, within: number): number {
  const whole = Math.round(bpm);
  if ((sec * Math.abs(bpm - whole)) / whole <= within) return whole;
  const half = Math.round(bpm * 2) / 2;
  if ((sec * Math.abs(bpm - half)) / half <= within && (sec * 0.5) / half >= within * 4) return half;
  return Math.round(bpm * 1000) / 1000;
}

/** How many bars there are between two places at the tempo there is (at least one). */
export const barsBetween = (a: number, b: number, project: Project): number => Math.max(1, Math.round((secToBeats(b, project) - secToBeats(a, project)) / project.beatsPerBar));

/** The bar a place goes on when none is said: the one it is at already, else the first that leaves every recording whole. */
export function barFor(project: Project, ref: Track, sec: number, bpm: number | null): number {
  const at = secToBeats(sec, project) / project.beatsPerBar;
  const starts = (tracks: readonly Track[]) => Math.min(Infinity, ...tracks.flatMap((t) => t.notes.map((n) => beatsToSec(n.start, project))));
  const own = starts([ref]);
  const others = starts(project.tracks.filter((t) => t.kind === "audio" && t !== ref));
  const before = Math.max(0, sec - own - LOSABLE_SEC, sec - others);
  const first = Math.ceil(secToBeats(before, bpm ?? project) / project.beatsPerBar - 1e-6) + 1;
  const now = Math.round(at) + 1;
  return Math.abs(at - Math.round(at)) * project.beatsPerBar < ON_BAR && now >= first ? now : first;
}

/**
 * The grid laid under the recordings: the place `sec` becomes the head of bar `bar` (1 = the first), at `bpm` (null: the
 * tempo there is). `ref`'s part before the song's start is cut off (returned: how much, seconds). Another recording
 * that would lie before it: nothing is done, and its track is returned instead.
 */
export function fitSong(project: Project, ref: Track, sec: number, bar: number, bpm: number | null): { cut: number } | { blocked: Track } {
  const old: Tempo = { bpm: project.bpm, tempos: [...project.tempos] };
  const next: Tempo = bpm ?? old;
  const by = beatsToSec((bar - 1) * project.beatsPerBar, next) - sec;
  const audio = project.tracks.filter((t) => t.kind === "audio");
  const startOf = (n: Note) => beatsToSec(n.start, old) + by;
  for (const t of audio) if (t !== ref && t.notes.some((n) => startOf(n) < -1e-6)) return { blocked: t };
  const beatAt = (s: number) => Math.max(0, secToBeats(s + by, next));
  let cut = 0;
  for (const t of audio) {
    const notes: Note[] = [];
    for (const was of t.notes) {
      let n = was;
      const over = -startOf(n);
      if (over > 1e-6) {
        cut = Math.max(cut, over);
        if (beatsToSec(n.start + n.length, old) + by <= MIN_CLIP_SEC) continue;
        n = trimClip(n, "start", over, old);
      }
      const from = beatsToSec(n.start, old);
      const start = beatAt(from);
      const marks = n.clip?.marks?.map((m) => ({ beat: beatAt(beatsToSec(n.start + m.beat, old)) - start, src: m.src }));
      notes.push({ ...n, start, length: beatAt(beatsToSec(n.start + n.length, old)) - start, ...(n.clip ? { clip: { ...n.clip, ...(marks ? { marks } : {}) } } : {}) });
    }
    t.notes = notes;
    // (Its lines go with what they were drawn over. Several come to lie at the song's start: the last counts.)
    const moved = (points: readonly BeatPoint[]) => points.map((q) => ({ ...q, beat: beatAt(beatsToSec(q.beat, old)) })).filter((q, i, all) => q.beat > 0 || !(all[i + 1]?.beat === 0));
    t.volumeAuto = moved(t.volumeAuto);
    t.panAuto = moved(t.panAuto);
  }
  if (bpm !== null) setTempoList(project, [{ beat: 0, bpm }]);
  return { cut };
}

/** Two clips play on from one to the other when the recording is at the same place in both there (seconds). */
const JOINED_SEC = 0.002;

/** An audio track's clips at another tempo (see setTempoKeepingClips), and where in the song a beat of the old one went. */
function relaid(notes: readonly Note[], old: Tempo, next: Tempo): { notes: Note[]; beatOf: (beat: number) => number } {
  const done: { was: Note; from: number; to: number; w: Warp; now: Note; at: number; wNow: Warp }[] = [];
  const out = [...notes].sort((a, b) => a.start - b.start).map((n): Note => {
    if (!n.clip) return n;
    const w = warpOf(n, old);
    const from = beatsToSec(n.start, old);
    const to = beatsToSec(n.start + n.length, old);
    const { offset, marks, head } = n.clip;
    const lay = (start: number): Note => ({ ...n, start, clip: { ...n.clip!, ...(marks ? { marks: marks.map((m) => ({ beat: n.start + m.beat - start, src: m.src })) } : {}) } });
    // A piece the one before it runs on into: right where it does. Else on its beat (拍に置く点, when it has one).
    const before = done.findLast((d) => d.was.clip!.material === n.clip!.material && from > d.from + 1e-6 && from <= d.to + JOINED_SEC && Math.abs(sourceAt(d.w, from - d.from) - offset) < JOINED_SEC);
    let now = lay(n.start);
    if (before) now = lay(secToBeats(before.at + timeOf(before.wNow, offset), next));
    else if (!marks && head !== undefined && head > offset) now = lay(secToBeats(Math.max(0, beatsToSec(headBeat(n, old), next) - timeOf(w, head)), next));
    // (Its markers stay on their beats: a start that would come up to one stays on its own.)
    if (now.clip!.marks?.length && beatsToSec(now.start + now.clip!.marks[0].beat, next) - beatsToSec(now.start, next) < MIN_MARK_SEC) now = lay(n.start);
    const wNow = warpOf(now, next);
    const at = beatsToSec(now.start, next);
    // As far into its recording as it went.
    now.length = secToBeats(at + timeOf(wNow, sourceAt(w, to - from)), next) - now.start;
    done.push({ was: n, from, to, w, now, at, wNow });
    return now;
  });
  return {
    notes: out,
    beatOf: (beat) => {
      const sec = beatsToSec(beat, old);
      const d = done.findLast((x) => sec >= x.from - 1e-9 && sec <= x.to + 1e-9);
      return d ? Math.max(0, secToBeats(d.at + timeOf(d.wNow, sourceAt(d.w, sec - d.from)), next)) : beat;
    },
  };
}

/** The tempo map as it would be `d` beats later. */
function tempoLater(tempo: Tempo, d: number): Tempo {
  if (typeof tempo === "number") return tempo;
  const list = [{ beat: 0, bpm: tempo.bpm }, ...(tempo.tempos ?? [])].map((c) => ({ beat: c.beat + d, bpm: c.bpm }));
  const first = list.findLast((c) => c.beat <= 1e-9) ?? list[0];
  return { bpm: first.bpm, tempos: list.filter((c) => c.beat > 1e-9 && c !== first) };
}

/**
 * Clips moved (or copied) by some beats to where the tempo may be another: each goes on for as long as it did, as when
 * the song's tempo changes under it — not for as many beats, which would cut its sound off or let more of it out.
 * `was`: the tempo they were laid at, when it is not the song's any more (what is on the clipboard).
 */
export function movedClips(notes: readonly Note[], d: number, tempo: Tempo, was: Tempo = tempo): Note[] {
  const later = notes.map((n) => ({ ...n, start: Math.max(0, n.start + d) }));
  const old = tempoLater(was, d);
  return JSON.stringify(old) === JSON.stringify(typeof tempo === "number" ? tempo : { bpm: tempo.bpm, tempos: tempo.tempos ?? [] }) ? later : relaid(later, old, tempo).notes;
}

/**
 * Another tempo (or tempo map) typed in or read from a MIDI file: what is in beats stays on its beats, and a recording
 * goes on for as long as it did — a clip starts on the beat it started on and ends where in its recording it ended
 * (design.md 114). Its stretch markers stay on their beats, as what was put there was; a clip cut in pieces that play on
 * from one another still does; the volume and pan lines stay over the sound they were drawn over.
 */
export function setTempoKeepingClips(project: Project, list: readonly TempoChange[]): void {
  const old = { bpm: project.bpm, tempos: [...project.tempos] };
  setTempoList(project, list);
  const next = { bpm: project.bpm, tempos: project.tempos };
  if (JSON.stringify(old) === JSON.stringify(next)) return;
  for (const t of project.tracks) {
    if (t.kind !== "audio" || !t.notes.length) continue;
    const { notes, beatOf } = relaid(t.notes, old, next);
    t.notes = sortNotes(notes);
    const moved = (points: readonly BeatPoint[]) => points.map((q) => ({ ...q, beat: beatOf(q.beat) })).sort((a, b) => a.beat - b.beat);
    t.volumeAuto = moved(t.volumeAuto);
    t.panAuto = moved(t.panAuto);
  }
}
