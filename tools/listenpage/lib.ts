// tools/listenpage — the 聴き比べ page (design.md 102): sounds side by side, judged by the user's ears on a page of
// their own. What a round is made of, and how its sounds are written: every one through the app's own render
// (daw/songRender.ts), all of a question equally loud, cut so that they loop without a seam.

import { mkdirSync, rmSync, writeFileSync, copyFileSync } from "node:fs";
import { join } from "node:path";
import { integratedLoudness, truePeak } from "../../src/audio/loudness";
import { encodeWavBytes } from "../../src/audio/wav";
import { renderSong, type RenderTrack } from "../../src/daw/songRender";

export const SR = 48000;
/** No question is louder than this, and no sound's true peak over CEILING_DB. */
const TARGET_LUFS = -17;
const CEILING_DB = -1;
const PEAKS = 160;

export interface Clip {
  id: string;
  /** What the page calls it before the answer. */
  label: string;
  /** What it was, shown once answered (a blind question). */
  reveal?: string;
  /** To compare with: not judged, not to be chosen. */
  reference?: boolean;
  /** Exactly one loop of it. */
  channels: Float32Array[];
}

export interface Question {
  id: string;
  title: string;
  ask: string;
  /** Each sound judged by itself (`options`), or one of them chosen. */
  kind: "rate" | "pick";
  options?: { id: string; label: string }[];
  /** Said once a blind question is answered: what it decides. */
  after?: string;
  clips: Clip[];
}

export interface Round {
  id: string;
  title: string;
  date: string;
  intro: string;
  questions: Question[];
}

export const plain = { fx: null, gain: 1, pan: 0, mute: false, solo: false };

/** One loop of `sec` seconds: rendered twice over and the second time kept, so what rang on from the end is at the start. */
export async function loopOf(sec: number, bpm: number, tracks: RenderTrack[]): Promise<Float32Array[]> {
  const twice = tracks.map((t) => ({
    ...t,
    // (An audio track's note is the number of its clip: the same clips again.)
    notes: [...t.notes, ...t.notes.map((n) => ({ ...n, start: n.start + sec, end: n.end + sec }))],
  }));
  const song = await renderSong({ sampleRate: SR, bpm, tracks: twice, masterFx: null, raw: true });
  const from = Math.round(sec * SR);
  return song.channels.map((c) => {
    const out = new Float32Array(from);
    out.set(c.subarray(from, 2 * from));
    return out;
  });
}

const dB = (x: number) => 20 * Math.log10(x);
const lufsOf = (c: Float32Array[]) => integratedLoudness(c[0], c[1] ?? c[0], SR);
/** (A loop's start and end meet: the peak between samples is looked for across them too.) */
const peakOf = (c: Float32Array[]) => truePeak(c[0], c[1] ?? c[0]);

/** Writes the round: round.json, a WAV per sound, and the page beside them. Prints what was measured. */
export function writeRound(round: Round, dir: string): void {
  rmSync(join(dir, "audio"), { recursive: true, force: true });
  mkdirSync(join(dir, "audio"), { recursive: true });
  const questions = round.questions.map((q) => {
    const read = q.clips.map((c) => ({ lufs: lufsOf(c.channels), peak: dB(peakOf(c.channels)) }));
    // The loudest every sound of the question can be with none over the ceiling.
    const target = Math.min(TARGET_LUFS, ...read.map((r) => r.lufs + CEILING_DB - r.peak));
    console.log(`\n${q.id} ${q.title}: ${target.toFixed(1)} LUFS`);
    const clips = q.clips.map((c, i) => {
      const gain = 10 ** ((target - read[i].lufs) / 20);
      const out = c.channels.map((x) => x.map((v) => v * gain));
      const same = out.length < 2 || out[0].every((v, k) => Math.abs(v - out[1][k]) < 1e-6);
      const kept = same ? [out[0]] : out;
      const file = `audio/${round.id}-${q.id}-${c.id}.wav`;
      const bytes = Buffer.from(encodeWavBytes(kept, SR));
      writeFileSync(join(dir, file), bytes);
      const n = out[0].length;
      const peaks = Array.from({ length: PEAKS }, (_, k) => {
        let p = 0;
        for (let j = Math.floor((k * n) / PEAKS); j < ((k + 1) * n) / PEAKS; j++) p = Math.max(p, Math.abs(out[0][j]));
        return Math.round(p * 100) / 100;
      });
      const seam = Math.abs(out[0][0] - out[0][n - 1]);
      console.log(`  ${c.id.padEnd(9)} ${(n / SR).toFixed(2)} s  ${lufsOf(out).toFixed(1)} LUFS  peak ${dB(peakOf(out)).toFixed(1)} dBTP  seam ${seam.toFixed(4)}  ${(bytes.length / 1024).toFixed(0)} KB  ${c.reveal ?? c.label}`);
      return { id: c.id, label: c.label, ...(c.reveal ? { reveal: c.reveal } : {}), ...(c.reference ? { reference: true } : {}), file, sec: n / SR, peaks };
    });
    return { ...q, clips };
  });
  writeFileSync(join(dir, "round.json"), JSON.stringify({ ...round, questions }));
  copyFileSync(new URL("index.html", import.meta.url), join(dir, "index.html"));
}
