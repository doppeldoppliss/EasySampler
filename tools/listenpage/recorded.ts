// Lines spoken by people (あみたろの声素材工房, ユーフルカ; not in the repository: tools/tmp/out/dl), and three ways of
// laying one over a beat. The times were read by eye off spectrograms against the app's own sound finder: good to about
// 20 ms where a sound sets in clearly, less inside long vowels.

import type { ClipSpec } from "../../src/song/sounds";
import type { RenderTrack } from "../../src/daw/songRender";
import { integratedLoudness } from "../../src/audio/loudness";
import { resample } from "../../src/engine/prepare";
import { loopOf, plain, SR } from "./lib";
import { drums, setOf, wav, type Hit } from "./parts";

export interface Recorded {
  file: string;
  text: string;
  /** The sounds of each phrase. */
  counts: number[];
  /** Where each phrase is cut out: its first consonant, and where its voice ends. */
  cuts: [number, number][];
  /** Where each sound sets in: its vowel (an ん, a っ, a long vowel: where it begins). */
  at: number[];
  /** A sixteenth at this tempo is about one of its sounds. */
  bpm: number;
}
export const RECORDED = {
  zako: { file: "jakigan/wav/01_jakigan_before.wav", text: "雑魚にかまっている時間はない", counts: [3, 6, 4, 2], cuts: [[0.1, 0.62], [0.64, 1.22], [1.225, 1.62], [1.625, 1.88]], at: [0.23, 0.42, 0.51, 0.68, 0.785, 0.89, 1.0, 1.08, 1.14, 1.3, 1.41, 1.49, 1.56, 1.66, 1.76], bpm: 128 },
  yami: { file: "jakigan/wav/13_jakigan_attack.wav", text: "闇の炎に抱かれて消えろ", counts: [3, 4, 4, 3], cuts: [[0.1, 0.57], [0.575, 1.06], [1.07, 1.53], [1.55, 2.0]], at: [0.17, 0.37, 0.455, 0.65, 0.77, 0.84, 0.93, 1.09, 1.235, 1.305, 1.43, 1.64, 1.7, 1.8], bpm: 116 },
  kore: { file: "nekketsu/wav/01_nekketsu_before.wav", text: "これじゃあ弱い者いじめだぜ", counts: [4, 3, 7], cuts: [[0.02, 0.64], [0.64, 1.04], [1.045, 1.97]], at: [0.11, 0.27, 0.45, 0.54, 0.71, 0.865, 0.95, 1.09, 1.2, 1.29, 1.42, 1.49, 1.59, 1.72], bpm: 112 },
  ore: { file: "nekketsu/wav/29_nekketsu_win.wav", text: "俺に勝とうなんて、10年早いぜ", counts: [3, 6, 4, 4], cuts: [[0.02, 0.51], [0.535, 1.35], [1.67, 2.31], [2.33, 2.88]], at: [0.04, 0.24, 0.38, 0.58, 0.745, 0.84, 0.94, 1.02, 1.105, 1.84, 1.96, 2.135, 2.22, 2.385, 2.49, 2.6, 2.7], bpm: 124 },
  uwaa: { file: "amitaro/uwaakekkouseidaini_02.wav", text: "うわー、結構盛大にやっちゃったね", counts: [3, 4, 5, 6], cuts: [[0.05, 0.57], [0.9, 1.63], [1.7, 2.24], [2.25, 3.18]], at: [0.07, 0.21, 0.36, 0.945, 1.11, 1.36, 1.5, 1.765, 1.89, 1.985, 2.07, 2.17, 2.29, 2.39, 2.54, 2.6, 2.7, 2.84], bpm: 108 },
  sonna: { file: "amitaro/sonnnanjanai_01.wav", text: "そんなんじゃないってばぁ", counts: [4, 7], cuts: [[0.1, 0.71], [0.72, 1.8]], at: [0.235, 0.35, 0.51, 0.63, 0.735, 0.9, 1.0, 1.08, 1.21, 1.35, 1.5], bpm: 104 },
} satisfies Record<string, Recorded>;

/** as said: only the line's first sound put on a beat. heads: every phrase's, each phrase at one speed of its own. even: every sound a sixteenth. */
export type Fitting = "said" | "heads" | "even";

/** The sixteenth each phrase starts on: a beat, the next one free. */
export function headsOf(counts: number[]): number[] {
  const out: number[] = [];
  let free = 0;
  for (const n of counts) { out.push(free); free += Math.ceil(n / 4) * 4; }
  return out;
}

// (3 dB over the drums, as the synthesis was in round 4.)
const VOICE_LUFS = -12.5;
const BACK: Hit[] = [[0, 36, 0.9], [2, 36, 0.9], [2.75, 36, 0.6], [1, 38, 0.8], [3, 38, 0.8], ...Array.from({ length: 8 }, (_, i): Hit => [i / 2, 42, i % 2 ? 0.5 : 0.75])];

export function voiceOf(r: Recorded): Float32Array {
  const { x, sampleRate } = wav(`tools/tmp/out/dl/${r.file}`);
  const y = resample(x, SR / sampleRate);
  const gain = 10 ** ((VOICE_LUFS - integratedLoudness(y, y, SR)) / 20);
  return y.map((v) => v * gain);
}

export interface Piece { clip: Omit<ClipSpec, "material"> & { channels: Float32Array[] }; start: number; end: number; /** The speeds heard in it, slowest and fastest. */ speeds: [number, number] }

export function pieces(r: Recorded, how: Fitting): Piece[] {
  const slot = 15 / r.bpm, voice = [voiceOf(r)], heads = headsOf(r.counts);
  const piece = (cut: number, points: { at: number; src: number }[], end: number, src: number): Piece => {
    // (What is before the first point at the recording's own speed, ahead of the beat.)
    const start = points[0].at - (points[0].src - cut);
    const all = [...points, { at: end, src }];
    const speeds = all.slice(1).map((p, i) => (p.src - all[i].src) / (p.at - all[i].at));
    return { start, end, speeds: [Math.min(...speeds), Math.max(...speeds)], clip: { channels: voice, offsetSec: cut, rate: 1, marks: all.map((p) => ({ sec: p.at - start, src: p.src })).filter((m) => m.sec > 0.001), fadeIn: { from: 0, to: 0.004 }, fadeOut: { from: end - start - 0.02, to: end - start } } };
  };
  const last = r.cuts.at(-1)![1];
  if (how === "said") return [piece(r.cuts[0][0], [{ at: 0, src: r.at[0] }], last - r.at[0], last)];
  let k = 0;
  return r.counts.map((n, p) => {
    const at = r.at.slice(k, k + n), [cut, stop] = r.cuts[p], from = heads[p] * slot;
    k += n;
    // No later than the next phrase's consonant.
    const room = p + 1 < heads.length ? heads[p + 1] * slot - (r.at[k] - r.cuts[p + 1][0]) - from : Infinity;
    if (how === "heads") { const long = Math.min(room, n * slot); return piece(cut, [{ at: from, src: at[0] }], from + long, stop); }
    const points = at.map((src, i) => ({ at: from + i * slot, src }));
    // The last sound at its own speed for as long as there is room: up to half a slot more than its own.
    const tail = Math.min(room - (n - 1) * slot, slot * 1.5, stop - at[n - 1]);
    return piece(cut, points, points[n - 1].at + tail, at[n - 1] + tail);
  });
}

/** Two bars, the line from the first on; they begin a beat before it (line.ts). */
export async function fit(r: Recorded, how: Fitting, bare = false): Promise<Float32Array[]> {
  const beat = 60 / r.bpm, all = pieces(r, how);
  const track: RenderTrack = { id: "v", instrument: null, ...plain, gain: 1.6, clips: all.map((p) => p.clip), notes: all.map((p, i) => ({ start: p.start + beat, end: p.end + beat, note: i, velocity: 1, drum: false })) };
  const hits = [...BACK, ...BACK.map(([at, key, v]): Hit => [at + 4, key, v])].map(([at, key, v]): Hit => [at + 1, key, v]);
  return loopOf(8 * beat, r.bpm, bare ? [track] : [track, drums(setOf("edm"), hits, beat, 3.5)]);
}
