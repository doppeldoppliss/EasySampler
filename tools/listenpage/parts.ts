// What the rounds have in common: the drums over a beat, the sets' two bars, the test voice.

import { readFileSync } from "node:fs";
import { hitLevelDb } from "../../src/daw/kitBalance";
import { bakeHit, bakeHits } from "../../src/daw/kitBake";
import { emptyKit, shapeFor } from "../../src/daw/kit";
import { applyKitSet, KIT_SETS, type KitSet } from "../../src/daw/kitSets";
import type { RenderTrack } from "../../src/daw/songRender";
import { resample } from "../../src/engine/prepare";
import { loopOf, plain, SR, type Clip } from "./lib";

export type Hit = [beat: number, key: number, velocity: number];

export function drums(set: KitSet, hits: Hit[], beat: number, gain = 1): RenderTrack {
  const kit = emptyKit();
  applyKitSet(kit, set, (key, slot) => hitLevelDb(bakeHit(key, slot, null, SR, resample), SR));
  const keys = [...new Set(hits.map((h) => h[1]))];
  return {
    id: "drums", instrument: null, ...plain, gain, drumKeys: keys,
    samples: keys.map((key) => bakeHits(key, shapeFor(kit, key), null, SR, resample)),
    notes: hits.map(([at, key, velocity]) => ({ start: at * beat, end: (at + 0.2) * beat, note: keys.indexOf(key), velocity, drum: false })),
  };
}

export const setOf = (id: string) => KIT_SETS.find((s) => s.id === id)!;

// --- The sets: the same two bars, the second with a fill of toms.
export const BEAT = 60 / 140;
export const hats = (from: number, count: number): Hit[] => Array.from({ length: count }, (_, i) => [from + i / 4, 42, i % 4 === 0 ? 0.8 : i % 2 ? 0.4 : 0.6]);
export const TWO_BARS: Hit[] = [
  [0, 49, 0.8], [0, 36, 0.9], [1.5, 36, 0.7], [2.5, 36, 0.8], [1, 38, 0.9], [3, 38, 1], [3, 39, 0.7], ...hats(0, 14), [3.5, 46, 0.7],
  [4, 36, 0.9], [5.5, 36, 0.7], [6.5, 36, 0.8], [5, 38, 0.9], ...hats(4, 12), [7, 50, 0.9], [7.25, 50, 0.7], [7.5, 47, 0.9], [7.75, 45, 0.9],
];
export const sets: Clip[] = [];
for (const set of KIT_SETS) sets.push({ id: set.id, label: set.label, channels: await loopOf(8 * BEAT, 140, [drums(set, TWO_BARS, BEAT)]) });

// --- The real kit with and without 強さで音色 and 揺らぎ: running hats and a snare roll, where a repeat is heard.
export const ROLL: Hit[] = [
  ...Array.from({ length: 24 }, (_, i): Hit => [i / 4, 42, i % 4 === 0 ? 0.85 : i % 2 ? 0.45 : 0.65]), [0, 36, 0.9], [2, 36, 0.9], [2.5, 36, 0.7], [4, 36, 0.9], [1, 38, 0.9], [3, 38, 0.9], [5, 38, 0.9],
  ...Array.from({ length: 8 }, (_, i): Hit => [6 + i / 4, 38, 0.35 + 0.09 * i]),
];
export const real = setOf("real");
export const even = await loopOf(8 * BEAT, 140, [drums({ ...real, velTone: 0, vary: 0 }, ROLL, BEAT)]);
export const alive = await loopOf(8 * BEAT, 140, [drums(real, ROLL, BEAT)]);

// --- The voice: the PC's own speech synthesis (tools/tmp/out/tts, not in the repository), 「私は猫が大好きです」, with the
// times its phonemes begin.
export function wav(file: string): { sampleRate: number; x: Float32Array } {
  const b = readFileSync(file);
  let at = 12;
  while (b.toString("ascii", at, at + 4) !== "data") at += 8 + b.readUInt32LE(at + 4);
  return { sampleRate: b.readUInt32LE(24), x: new Float32Array(b.readUInt32LE(at + 4) / 2).map((_, i) => b.readInt16LE(at + 8 + i * 2) / 32768) };
}
const VOICE = "tools/tmp/out/tts/h6-0";
// (At its own 16 kHz: asked for 44.1 kHz, Windows puts a click at every other block — 43 in this line, down from −33 dB.)
const recorded = wav("tools/tmp/out/tts2/n16000.wav");
export const voice = [recorded.sampleRate === SR ? recorded.x : resample(recorded.x, SR / recorded.sampleRate)];
/** Each sound's start and its vowel's (the times are in 1/2.75625 s: the synthesis counts bytes of 16 kHz sound). */
export const sounds = readFileSync(`${VOICE}.txt`, "utf8").replace(/^\uFEFF/, "").trim().split(/\r?\n/).map((l) => l.split(" "))
  .filter((p) => !/^['+_]$/.test(p[2]))
  .map((p) => ({ name: p[2], at: Number(p[0]) / 2.75625, vowel: Number(p[0]) / 2.75625 + (/[アイウエオィ]/.test(p[2]) ? 0 : Number(p[1])) }));
/** loopOf for notes that begin before the loop does: everything half a beat later, then turned back. */
export async function loopFrom(sec: number, bpm: number, tracks: RenderTrack[]): Promise<Float32Array[]> {
  const by = 60 / bpm;
  const out = await loopOf(sec, bpm, tracks.map((t) => ({ ...t, notes: t.notes.map((n) => ({ ...n, start: n.start + by, end: n.end + by })) })));
  const shift = Math.round(by * SR);
  return out.map((c) => { const x = new Float32Array(c.length); x.set(c.subarray(shift)); x.set(c.subarray(0, shift), c.length - shift); return x; });
}

