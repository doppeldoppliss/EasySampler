// The third round (design.md 104). The user heard noise in the voice: the PC's speech synthesis clicked (parts.ts), so
// round 2's slowed lines could not be judged. Now with three recordings the user gave for it (tools/tmp/out/voices, not
// in the repository, 48 kHz mono), and the synthesis without its clicks. The drums were judged: all good.
//
//   npx tsx tools/listenpage/round3.ts [out dir]

import type { RenderTrack } from "../../src/daw/songRender";
import { loopOf, plain, SR, writeRound, type Clip } from "./lib";
import { wav } from "./parts";
import { phrase } from "./phrase";
import { slowed } from "./slow";

/** A stretch of one of the user's recordings, as the app slows or hurries it, or as the trial does. */
interface Line { file: number; from: number; to: number }
const FIRST: Line = { file: 1, from: 0.45, to: 2.3 };
const SECOND: Line = { file: 2, from: 2.95, to: 4.95 };
const THIRD: Line = { file: 3, from: 1.82, to: 3.8 };
async function alone(line: Line, rate: number, trial = false): Promise<Float32Array[]> {
  const { x, sampleRate } = wav(`tools/tmp/out/voices/${line.file}.wav`);
  if (sampleRate !== SR) throw new Error("a voice has to be at 48 kHz");
  const sec = (line.to - line.from) / rate;
  const clip = trial ? { channels: [slowed(x, SR, line.from, line.to, rate)], offsetSec: 0 } : { channels: [x], offsetSec: line.from, rate };
  const track: RenderTrack = { id: "v", instrument: null, ...plain, clips: [clip], notes: [{ start: 0.02, end: 0.02 + sec, note: 0, velocity: 1, drum: false }] };
  return loopOf(sec + 0.4, 120, [track]);
}
const model = async (line: Line): Promise<Clip> => ({ id: "model", label: "お手本(元の速さ)", reference: true, channels: await alone(line, 1) });
const now = async (id: string, line: Line, rate: number): Promise<Clip> => ({ id, label: id.toUpperCase(), reveal: "今の作り(全部を同じ割合で伸ばす)", channels: await alone(line, rate) });
const trial = async (id: string, line: Line, rate: number): Promise<Clip> => ({ id, label: id.toUpperCase(), reveal: "試作(子音はそのまま、母音を伸ばす)", channels: await alone(line, rate, true) });
const after = "試作のほうが良ければ、アプリの伸縮に入れます。";
const byVowel = await phrase({ place: "vowel" });

writeRound(
  {
    id: "r3",
    title: "聴き比べ",
    date: "2026-12-24",
    intro: "いただいたボイスで作り直しました。前回の合成音声のプツプツという雑音も取り除いてあります。",
    questions: [
      { id: "slow75a", kind: "pick", title: "ボイス 1 を 0.75 倍に", ask: "どちらが自然ですか?", after, clips: [await model(FIRST), await now("a", FIRST, 0.75), await trial("b", FIRST, 0.75)] },
      { id: "slow75b", kind: "pick", title: "ボイス 3 を 0.75 倍に", ask: "どちらが自然ですか?", after, clips: [await model(THIRD), await trial("a", THIRD, 0.75), await now("b", THIRD, 0.75)] },
      { id: "slow50", kind: "pick", title: "ボイス 2 を半分の速さに", ask: "どちらが自然ですか?", after, clips: [await model(SECOND), await trial("a", SECOND, 0.5), await now("b", SECOND, 0.5)] },
      {
        id: "fast", kind: "rate", title: "ボイス 1 を速く", ask: "お手本と比べて自然ですか?",
        options: [{ id: "good", label: "自然" }, { id: "ok", label: "使える" }, { id: "fix", label: "気になる" }],
        clips: [await model(FIRST), { id: "x125", label: "1.25 倍", channels: await alone(FIRST, 1.25) }, { id: "x150", label: "1.5 倍", channels: await alone(FIRST, 1.5) }],
      },
      {
        id: "rest", kind: "pick", title: "「猫が」と「大好き」の間", ask: "合成音声です。間の取り方は、どちらが気持ちいいですか?", after: "区切りの見せ方を考えるのに使います。",
        clips: [{ id: "a", label: "A", reveal: "「が」を次まで伸ばす", channels: await phrase({ place: "vowel", held: true }) }, { id: "b", label: "B", reveal: "休符を入れる", channels: byVowel }],
      },
      {
        id: "place", kind: "pick", title: "拍に置く場所", ask: "合成音声です。乗り方は、どちらが気持ちいいですか?", after: "「拍に置く点」を、はじめにどこへ打つかを決めるのに使います。",
        clips: [{ id: "a", label: "A", reveal: "母音の頭が拍の上(今の作り)", channels: byVowel }, { id: "b", label: "B", reveal: "子音の頭が拍の上", channels: await phrase({ place: "at" }) }],
      },
      {
        id: "off", kind: "pick", title: "前のめりと後ろ乗り", ask: "合成音声です。いちばん気持ちいいのはどれですか?", after: "ずれの数字の「ぴったり」を、どこに置くかを決めるのに使います。",
        clips: [{ id: "a", label: "A", reveal: "拍の 30 ミリ秒前", channels: await phrase({ place: "vowel", late: -0.03 }) }, { id: "b", label: "B", reveal: "拍ちょうど", channels: byVowel }, { id: "c", label: "C", reveal: "30 ミリ秒後", channels: await phrase({ place: "vowel", late: 0.03 }) }],
      },
    ],
  },
  process.argv[2] ?? "reports/listenpage",
);
