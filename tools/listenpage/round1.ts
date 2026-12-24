// The first round (design.md 102): what was built in December and never judged by ear — 簡易ドラムのセット and 揺らぎ
// (99), the audio track's stretching (96), a sound's vowel on the beat (97), how far off is too far (98).
//
//   npx tsx tools/listenpage/round1.ts [out dir]
//
// The voice is the PC's own speech synthesis (tools/tmp/out/tts, not in the repository): 「私は猫が大好きです」, with the
// times its phonemes begin. No recording of anyone's, and nothing of the user's songs.

import type { RenderTrack } from "../../src/daw/songRender";
import { loopOf, plain, writeRound, type Clip } from "./lib";
import { alive, drums, even, loopFrom, setOf, sets, sounds, voice, type Hit } from "./parts";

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
  return loopFrom(8 * SONG, 160, [track, drums(setOf("edm"), BACK, SONG, 3.5)]);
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
