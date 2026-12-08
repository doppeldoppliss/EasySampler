// A melodic track that is really a drum part (design.md 59): a MIDI file's percussion that came in on another channel
// than the drum one ends up on a track that plays a cut — a voice saying a snare's key as a pitch — and is taken for
// the bass. What gives it away: nearly all its notes on the GM drum keys (35–81), and either very short notes that
// leave the song's key (a snare, a clap and a splash on E2, D#2 and G3 in a song in E), or only a few keys; or one
// kick key on nearly every beat.

import { estimateKey, type Note, type Track } from "./model";
import { drumName } from "../song/parts";

/** The GM drum keys. */
export const GM_DRUM_LOW = 35;
export const GM_DRUM_HIGH = 81;
/** Notes this short or shorter (beats, the middle of them) are hits, not held notes. */
const HIT_BEATS = 0.15;

export interface DrumGuess {
  /** A drum part for sure (it becomes the drum role), or only maybe a kick (only said). */
  sure: boolean;
  /** Its keys, the most used first, with their GM drum names. */
  keys: { pitch: number; name: string; count: number }[];
}

/** The song's scale (pitch classes) from all its melodic tracks' notes, or null with too few to tell. */
export function songScale(tracks: readonly Pick<Track, "kind" | "notes">[]): Set<number> | null {
  const notes = tracks.flatMap((t) => (t.kind === "melodic" ? t.notes : []));
  if (notes.length < 16) return null;
  const { key, minor } = estimateKey(notes);
  // (Minor: the raised sixth and seventh too, as melodies use them.)
  const steps = minor ? [0, 2, 3, 5, 7, 8, 9, 10, 11] : [0, 2, 4, 5, 7, 9, 11];
  return new Set(steps.map((s) => (key + s) % 12));
}

/** Whether these notes (a melodic track's) look like a drum part; null when they do not. */
export function drumGuess(notes: readonly Note[], scale: Set<number> | null): DrumGuess | null {
  if (notes.length < 8) return null;
  const inGm = notes.filter((n) => n.pitch >= GM_DRUM_LOW && n.pitch <= GM_DRUM_HIGH).length / notes.length;
  if (inGm < 0.9) return null;
  const counts = new Map<number, number>();
  for (const n of notes) counts.set(n.pitch, (counts.get(n.pitch) ?? 0) + 1);
  const keys = [...counts].sort((a, b) => b[1] - a[1]).map(([pitch, count]) => ({ pitch, name: drumName(pitch), count }));
  const lengths = notes.map((n) => n.length).sort((a, b) => a - b);
  const short = lengths[lengths.length >> 1] <= HIT_BEATS;
  const offKey = scale ? notes.filter((n) => !scale.has(((n.pitch % 12) + 12) % 12)).length / notes.length : 0;
  if (short && (offKey >= 0.05 || keys.length <= 3)) return { sure: true, keys };
  // One kick key, on nearly every beat: four on the floor (or a pedal bass on that very note — only said, not taken).
  const onBeat = notes.filter((n) => Math.abs(n.start - Math.round(n.start)) < 1e-3).length / notes.length;
  if (keys.length === 1 && (keys[0].pitch === 35 || keys[0].pitch === 36) && onBeat >= 0.8 && notes.length >= 16) return { sure: false, keys };
  return null;
}

/** The keys said in a line: "スネア(40)・クラップ(39)・スプラッシュ(55)". */
export const drumKeysText = (g: DrumGuess, most = 4) => g.keys.slice(0, most).map((k) => `${k.name}(${k.pitch})`).join("・") + (g.keys.length > most ? ` ほか ${g.keys.length - most} 種` : "");
