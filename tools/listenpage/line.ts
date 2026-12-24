// Any line of the speech synthesis laid over a beat in one of three ways, a sound to a sixteenth (design.md 107): what
// differs between them is only where the rests are. The lines and their sounds' times: tools/tmp/out/kugiri (not in the
// repository), 16 kHz, `<line>-0.wav` and `.txt`.

import { readFileSync } from "node:fs";
import type { ClipSpec } from "../../src/song/sounds";
import type { RenderTrack } from "../../src/daw/songRender";
import { resample } from "../../src/engine/prepare";
import { loopOf, plain, SR } from "./lib";
import { drums, setOf, wav, type Hit } from "./parts";

const DIR = "tools/tmp/out/kugiri";
export interface Said { counts: number[]; voice: Float32Array[]; sounds: { at: number; vowel: number }[]; end: number }

export function said(line: number, counts: number[]): Said {
  const { x, sampleRate } = wav(`${DIR}/${line}-0.wav`);
  const events = readFileSync(`${DIR}/${line}-0.txt`, "utf8").trim().split(/\r?\n/).map((l) => l.trim().split(" ")).map(([at, long, name]) => ({ at: Number(at), long: Number(long), name }));
  const sounds: { at: number; vowel: number }[] = [];
  for (const e of events) {
    if (/^['+_?]$/.test(e.name)) continue;
    const vowel = e.at + (/[アイウエオィンッ]/.test(e.name) ? 0 : e.long);
    const last = sounds.at(-1);
    if (last && last.at === e.at) last.vowel = Math.max(last.vowel, vowel);
    else sounds.push({ at: e.at, vowel });
  }
  if (sounds.length !== counts.reduce((a, b) => a + b)) throw new Error(`line ${line}: ${sounds.length} sounds`);
  return { counts, voice: [resample(x, SR / sampleRate)], sounds, end: events.at(-1)!.at };
}

/** heads: every phrase starts on a beat. ends: every phrase's last sound is on a beat. rest: a rest on the first beat, then straight through. */
export type Laying = "heads" | "ends" | "rest";

/** The sixteenth each sound is put on, in a bar of 16 (the pick-up before it: negative). */
export function slotsOf(counts: number[], laying: Laying): number[] {
  const out: number[] = [];
  let free = laying === "rest" ? 1 : laying === "heads" ? 0 : 1 - counts[0] + 4 * Math.floor((counts[0] - 1) / 4);
  for (const n of counts) {
    let from = free;
    if (laying === "heads") from = Math.ceil(free / 4) * 4;
    if (laying === "ends") from = Math.ceil((free + n - 1) / 4) * 4 - n + 1;
    for (let i = 0; i < n; i++) out.push(from + i);
    free = from + n;
  }
  if (free - out[0] > 16) throw new Error(`${counts.join("-")} ${laying}: more than a bar`);
  return out;
}

const BACK: Hit[] = [[0, 36, 0.9], [2, 36, 0.9], [2.75, 36, 0.6], [1, 38, 0.8], [3, 38, 0.8], ...Array.from({ length: 8 }, (_, i): Hit => [i / 2, 42, i % 2 ? 0.5 : 0.75])];

/**
 * Two bars, the line over the first: heard whole, with the beat alone before it comes again (looped over one bar, a line
 * with a pick-up would begin in the middle of its first phrase). The loop begins a beat before the bar, for the pick-up.
 */
export async function lay(s: Said, laying: Laying, bpm: number, late = 0, bare = false): Promise<Float32Array[]> {
  const slot = 15 / bpm, slots = slotsOf(s.counts, laying), n = slots.length;
  // Sounds with no rest between them are one clip.
  const runs: [number, number][] = [];
  for (let i = 0; i < n; i++) if (i && slots[i] === slots[i - 1] + 1) runs.at(-1)![1] = i + 1; else runs.push([i, i + 1]);
  // (Its first consonant and a breath before it, at the recording's own speed ahead of the beat.)
  const lead = (i: number) => s.sounds[i].vowel - Math.max(0, s.sounds[i].at - (i ? 0.004 : 0.05));
  const parts = runs.map(([from, to], k) => {
    const start = slots[from] * slot - lead(from), offsetSec = s.sounds[from].vowel - lead(from);
    const next = k + 1 < runs.length ? runs[k + 1][0] : 0;
    const until = (slots[next] + (k + 1 < runs.length ? 0 : 32)) * slot - lead(next);
    const end = Math.min((slots[to - 1] + (to === n ? 1.5 : 1)) * slot, until);
    const marks = [];
    for (let i = from; i < to; i++) marks.push({ sec: slots[i] * slot - start, src: s.sounds[i].vowel });
    marks.push({ sec: end - start, src: to === n ? s.end : s.sounds[to].at - 0.004 });
    const clip: Omit<ClipSpec, "material"> & { channels: Float32Array[] } = { channels: s.voice, offsetSec, rate: 1, marks: marks.filter((m) => m.sec > 0.001), fadeOut: { from: end - start - 0.02, to: end - start } };
    return { clip, start: start + late, end: end + late };
  });
  const track: RenderTrack = { id: "v", instrument: null, ...plain, gain: 1.6, clips: parts.map((p) => p.clip), notes: parts.map((p, i) => ({ start: p.start, end: p.end, note: i, velocity: 1, drum: false })) };
  const beat = 60 / bpm;
  const tracks = bare ? [track] : [track, drums(setOf("edm"), [...BACK, ...BACK.map(([at, key, v]): Hit => [at + 4, key, v])], beat, 3.5)];
  return loopOf(8 * beat, bpm, tracks.map((x) => ({ ...x, notes: x.notes.map((q) => ({ ...q, start: q.start + beat, end: q.end + beat })) })));
}
