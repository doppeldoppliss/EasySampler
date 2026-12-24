// 「わたしは・ねこが・だいすき・です」 over a beat, as it is said: 4, 3, (a rest), 4, 2 — sixteenths at BPM 110, close to the
// line's own speed, each group on a beat (the user, on round 1's even row of eighths: the phrases' own lengths decide
// where a line may be parted, and a rest belongs between 猫が and 大好き).

import type { ClipSpec } from "../../src/song/sounds";
import type { RenderTrack } from "../../src/daw/songRender";
import { plain } from "./lib";
import { drums, loopFrom, setOf, sounds, voice, type Hit } from "./parts";

export const PHRASE_BPM = 110;
const BEAT = 60 / PHRASE_BPM;
export const SIXTEENTH = BEAT / 4;
/** The sixteenth each sound is put on. */
export const SLOTS = [0, 1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12, 13];
const SECOND = 7;
/** What of each sound is put there. (です's last vowel is not voiced: its s is what is heard, from a little after it sets in.) */
export const srcOf = (i: number, place: "at" | "vowel") => (place === "at" ? sounds[i].at : i === sounds.length - 1 ? sounds[i].at + 0.04 : sounds[i].vowel);
const BACK: Hit[] = [[0, 36, 0.9], [2, 36, 0.9], [2.75, 36, 0.6], [1, 38, 0.8], [3, 38, 0.8], ...Array.from({ length: 8 }, (_, i): Hit => [i / 2, 42, i % 2 ? 0.5 : 0.75])];

export interface Way {
  place: "at" | "vowel";
  /** The voice this much after the beat (seconds; before it: negative). */
  late?: number;
  /** 猫が's last sound held through the rest. */
  held?: boolean;
  /** The voice alone (for measuring). */
  bare?: boolean;
}

export async function phrase({ place, late = 0, held = false, bare = false }: Way): Promise<Float32Array[]> {
  const group = (from: number, to: number, endSlot: number | null) => {
    const first = srcOf(from, place);
    // (Its first consonant, and a breath of room before it, at the recording's own speed ahead of the beat.)
    const offsetSec = Math.max(0, from ? sounds[from].at - 0.004 : first - 0.09);
    const start = SLOTS[from] * SIXTEENTH - (first - offsetSec);
    const marks = [];
    for (let i = from; i < to; i++) marks.push({ sec: SLOTS[i] * SIXTEENTH - start, src: srcOf(i, place) });
    let end = SLOTS[to - 1] * SIXTEENTH + 0.3;
    if (endSlot !== null) {
      end = endSlot * SIXTEENTH - 0.03;
      marks.push({ sec: end - start, src: sounds[to].at - 0.004 });
    }
    const clip: Omit<ClipSpec, "material"> & { channels: Float32Array[] } = { channels: voice, offsetSec, rate: 1, marks: marks.filter((m) => m.sec > 0.001), fadeOut: { from: end - start - 0.02, to: end - start } };
    return { clip, start: start + late, end: end + late };
  };
  const groups = [group(0, SECOND, held ? 8 : 7), group(SECOND, sounds.length, null)];
  const track: RenderTrack = { id: "v", instrument: null, ...plain, gain: 1.6, clips: groups.map((g) => g.clip), notes: groups.map((g, i) => ({ start: g.start, end: g.end, note: i, velocity: 1, drum: false })) };
  return loopFrom(4 * BEAT, PHRASE_BPM, bare ? [track] : [track, drums(setOf("edm"), BACK, BEAT, 3.5)]);
}
