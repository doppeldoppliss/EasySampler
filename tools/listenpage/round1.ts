// The first round (design.md 102): what was built in December and never judged by ear — 簡易ドラムのセット and 揺らぎ
// (99), the audio track's stretching (96), a sound's vowel on the beat (97), how far off is too far (98).
//
//   npx tsx tools/listenpage/round1.ts [out dir]
//
// The voice is the PC's own speech synthesis (tools/tmp/out/tts, not in the repository): 「私は猫が大好きです」, with the
// times its phonemes begin. No recording of anyone's, and nothing of the user's songs.

import { readFileSync } from "node:fs";
import { hitLevelDb } from "../../src/daw/kitBalance";
import { bakeHit, bakeHits } from "../../src/daw/kitBake";
import { emptyKit, shapeFor } from "../../src/daw/kit";
import { applyKitSet, KIT_SETS, type KitSet } from "../../src/daw/kitSets";
import type { RenderTrack } from "../../src/daw/songRender";
import { resample } from "../../src/engine/prepare";
import { loopOf, plain, SR, writeRound, type Clip } from "./lib";

type Hit = [beat: number, key: number, velocity: number];

function drums(set: KitSet, hits: Hit[], beat: number, gain = 1): RenderTrack {
  const kit = emptyKit();
  applyKitSet(kit, set, (key, slot) => hitLevelDb(bakeHit(key, slot, null, SR, resample), SR));
  const keys = [...new Set(hits.map((h) => h[1]))];
  return {
    id: "drums", instrument: null, ...plain, gain, drumKeys: keys,
    samples: keys.map((key) => bakeHits(key, shapeFor(kit, key), null, SR, resample)),
    notes: hits.map(([at, key, velocity]) => ({ start: at * beat, end: (at + 0.2) * beat, note: keys.indexOf(key), velocity, drum: false })),
  };
}

const setOf = (id: string) => KIT_SETS.find((s) => s.id === id)!;

// --- 1. The sets: the same two bars, the second with a fill of toms.
const BEAT = 60 / 140;
const hats = (from: number, count: number): Hit[] => Array.from({ length: count }, (_, i) => [from + i / 4, 42, i % 4 === 0 ? 0.8 : i % 2 ? 0.4 : 0.6]);
const TWO_BARS: Hit[] = [
  [0, 49, 0.8], [0, 36, 0.9], [1.5, 36, 0.7], [2.5, 36, 0.8], [1, 38, 0.9], [3, 38, 1], [3, 39, 0.7], ...hats(0, 14), [3.5, 46, 0.7],
  [4, 36, 0.9], [5.5, 36, 0.7], [6.5, 36, 0.8], [5, 38, 0.9], ...hats(4, 12), [7, 50, 0.9], [7.25, 50, 0.7], [7.5, 47, 0.9], [7.75, 45, 0.9],
];
const sets: Clip[] = [];
for (const set of KIT_SETS) sets.push({ id: set.id, label: set.label, channels: await loopOf(8 * BEAT, 140, [drums(set, TWO_BARS, BEAT)]) });

// --- 2. The real kit with and without 強さで音色 and 揺らぎ: running hats and a snare roll, where a repeat is heard.
const ROLL: Hit[] = [
  ...Array.from({ length: 24 }, (_, i): Hit => [i / 4, 42, i % 4 === 0 ? 0.85 : i % 2 ? 0.45 : 0.65]), [0, 36, 0.9], [2, 36, 0.9], [2.5, 36, 0.7], [4, 36, 0.9], [1, 38, 0.9], [3, 38, 0.9], [5, 38, 0.9],
  ...Array.from({ length: 8 }, (_, i): Hit => [6 + i / 4, 38, 0.35 + 0.09 * i]),
];
const real = setOf("real");
const even = await loopOf(8 * BEAT, 140, [drums({ ...real, velTone: 0, vary: 0 }, ROLL, BEAT)]);
const alive = await loopOf(8 * BEAT, 140, [drums(real, ROLL, BEAT)]);

// --- The voice.
function wav(file: string): { sampleRate: number; x: Float32Array } {
  const b = readFileSync(file);
  let at = 12;
  while (b.toString("ascii", at, at + 4) !== "data") at += 8 + b.readUInt32LE(at + 4);
  return { sampleRate: b.readUInt32LE(24), x: new Float32Array(b.readUInt32LE(at + 4) / 2).map((_, i) => b.readInt16LE(at + 8 + i * 2) / 32768) };
}
const VOICE = "tools/tmp/out/tts/h6-0";
const recorded = wav(`${VOICE}.wav`);
const voice = [recorded.sampleRate === SR ? recorded.x : resample(recorded.x, SR / recorded.sampleRate)];
/** Each sound's start and its vowel's (the times are in 1/2.75625 s: the synthesis counts bytes of 16 kHz sound). */
const sounds = readFileSync(`${VOICE}.txt`, "utf8").replace(/^\uFEFF/, "").trim().split(/\r?\n/).map((l) => l.split(" "))
  .filter((p) => !/^['+_]$/.test(p[2]))
  .map((p) => ({ name: p[2], at: Number(p[0]) / 2.75625, vowel: Number(p[0]) / 2.75625 + (/[アイウエオィ]/.test(p[2]) ? 0 : Number(p[1])) }));
const SPOKEN: [number, number] = [0.08, 1.82];

// --- 3. The line at other speeds, by itself.
const SPEEDS = [1, 0.5, 0.75, 1.25, 1.5];
const speeds: Clip[] = [];
for (const rate of SPEEDS) {
  const sec = (SPOKEN[1] - SPOKEN[0]) / rate;
  const track: RenderTrack = { id: "v", instrument: null, ...plain, clips: [{ channels: voice, offsetSec: SPOKEN[0], rate }], notes: [{ start: 0.05, end: 0.05 + sec, note: 0, velocity: 1, drum: false }] };
  speeds.push({ id: `x${rate * 100}`, label: rate === 1 ? "元の速さ(お手本)" : `${rate} 倍${rate < 1 ? "(遅く)" : "(速く)"}`, channels: await loopOf(sec + 0.6, 120, [track]) });
}

// --- 4 and 5. The line over a beat, a sound on every 8th at BPM 160: 13 sounds from the first beat, looped over two bars.
const SONG = 60 / 160;
const EIGHTH = SONG / 2;
const BACK: Hit[] = [0, 2, 4, 6].flatMap((b): Hit[] => [[b, 36, 0.9], [b + 1, 38, 0.8]]).concat(Array.from({ length: 16 }, (_, i): Hit => [i / 2, 42, i % 2 ? 0.5 : 0.75]));
/** `place`: what of a sound is put on its 8th. The clip starts one 8th early (the bar's end), so the first consonant has room before the beat. */
async function onBeat(place: "at" | "vowel", lateSec = 0): Promise<Float32Array[]> {
  const lead = EIGHTH;
  const marks = sounds.map((s, i) => ({ sec: lead + i * EIGHTH, src: s[place] }));
  const first = marks[0];
  const offsetSec = Math.max(0, first.src - 0.1);
  const last = sounds.length - 1;
  // Before the first mark at the recording's own speed: the clip starts that much before it.
  const early = first.src - offsetSec;
  const clip = { channels: voice, offsetSec, rate: 1, marks: marks.map((m) => ({ sec: m.sec - lead + early, src: m.src })) };
  const start = 8 * SONG - early + lateSec; // (the pick-up before the loop's end; the loop is rendered twice, the second kept)
  const track: RenderTrack = { id: "v", instrument: null, ...plain, gain: 1.6, clips: [clip], notes: [{ start: start - 8 * SONG + 0, end: start - 8 * SONG + early + last * EIGHTH + 0.28, note: 0, velocity: 1, drum: false }] };
  return loopFrom(8 * SONG, [track, drums(setOf("edm"), BACK, SONG, 3.5)]);
}
/** loopOf for notes that begin before the loop does: everything half a beat later, then turned back. */
async function loopFrom(sec: number, tracks: RenderTrack[]): Promise<Float32Array[]> {
  const by = SONG;
  const out = await loopOf(sec, 160, tracks.map((t) => ({ ...t, notes: t.notes.map((n) => ({ ...n, start: n.start + by, end: n.end + by })) })));
  const shift = Math.round(by * SR);
  return out.map((c) => { const x = new Float32Array(c.length); x.set(c.subarray(shift)); x.set(c.subarray(0, shift), c.length - shift); return x; });
}

const byStart = await onBeat("at");
const byVowel = await onBeat("vowel");
const early = await onBeat("vowel", -0.04);
const late = await onBeat("vowel", 0.04);

writeRound(
  {
    id: "r1",
    title: "聴き比べ",
    date: "2026-12-24",
    intro: "12 月に作って、まだ耳で確かめていない音です。",
    questions: [
      {
        id: "sets", kind: "rate", title: "簡易ドラムのセット", ask: "同じ 2 小節を 11 のセットで鳴らします。曲で使えそうですか?",
        options: [{ id: "good", label: "使いたい" }, { id: "ok", label: "ふつう" }, { id: "fix", label: "直したい" }],
        clips: sets,
      },
      {
        id: "vary", kind: "pick", title: "ハットとスネアの連打", ask: "どちらの叩き方が良いですか?",
        after: "強さで音色・揺らぎの量を決めるのに使います。",
        clips: [{ id: "a", label: "A", reveal: "強さで音色・揺らぎあり(今の「生ドラム」)", channels: alive }, { id: "b", label: "B", reveal: "どちらもなし(同じ音のくり返し)", channels: even }],
      },
      {
        id: "stretch", kind: "rate", title: "セリフの伸縮", ask: "速さを変えたセリフは、お手本と比べて自然ですか?",
        options: [{ id: "good", label: "自然" }, { id: "ok", label: "使える" }, { id: "fix", label: "気になる" }],
        clips: speeds,
      },
      {
        id: "place", kind: "pick", title: "拍に置く場所", ask: "セリフの乗り方は、どちらが気持ちいいですか?",
        after: "「拍に置く点」を、はじめにどこへ打つかを決めるのに使います。",
        clips: [{ id: "a", label: "A", reveal: "子音の頭が拍の上", channels: byStart }, { id: "b", label: "B", reveal: "母音の頭が拍の上(今の作り)", channels: byVowel }],
      },
      {
        id: "off", kind: "pick", title: "前のめりと後ろ乗り", ask: "いちばん気持ちいいのはどれですか?",
        after: "ずれの数字の「ぴったり」を、どこに置くかを決めるのに使います。",
        clips: [{ id: "a", label: "A", reveal: "母音の頭が拍の 40 ミリ秒後", channels: late }, { id: "b", label: "B", reveal: "40 ミリ秒前", channels: early }, { id: "c", label: "C", reveal: "拍ちょうど", channels: byVowel }],
      },
    ],
  },
  process.argv[2] ?? "reports/listenpage",
);
