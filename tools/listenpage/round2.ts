// The second round (design.md 103), after what the user said of the first: slowed lines sounded wrong (now against a
// trial that lets the vowels give way, slow.ts), and the line on the beat was parted in the wrong places (now as its
// phrases go, phrase.ts). What was not answered comes again after them.
//
//   npx tsx tools/listenpage/round2.ts [out dir]

import type { RenderTrack } from "../../src/daw/songRender";
import { loopOf, plain, SR, writeRound } from "./lib";
import { alive, even, sets, voice } from "./parts";
import { phrase } from "./phrase";
import { slowed } from "./slow";

const [FROM, TO] = [0.08, 1.82];
/** The line by itself: as the app slows or hurries it, or a recording made beforehand (the trial). */
async function alone(rate: number, trial = false): Promise<Float32Array[]> {
  const sec = (TO - FROM) / rate;
  const clip = trial ? { channels: [slowed(voice[0], SR, FROM, TO, rate)], offsetSec: 0 } : { channels: voice, offsetSec: FROM, rate };
  const track: RenderTrack = { id: "v", instrument: null, ...plain, clips: [clip], notes: [{ start: 0.05, end: 0.05 + sec, note: 0, velocity: 1, drum: false }] };
  return loopOf(sec + 0.6, 120, [track]);
}
const model = await alone(1);
const NOW = "今の作り(全部を同じ割合で伸ばす)";
const TRIAL = "試作(子音はそのまま、母音を伸ばす)";
const byVowel = await phrase({ place: "vowel" });

writeRound(
  {
    id: "r2",
    title: "聴き比べ",
    date: "2026-12-24",
    intro: "前回の感想をもとに、セリフを作り直しました。区切りは 4・3・(休み)・4・2 です。",
    questions: [
      {
        id: "slow75", kind: "pick", title: "0.75 倍に遅くしたセリフ", ask: "どちらが自然ですか?",
        after: "試作のほうが良ければ、アプリの伸縮に入れます。",
        clips: [{ id: "model", label: "お手本(元の速さ)", reference: true, channels: model }, { id: "a", label: "A", reveal: TRIAL, channels: await alone(0.75, true) }, { id: "b", label: "B", reveal: NOW, channels: await alone(0.75) }],
      },
      {
        id: "slow50", kind: "pick", title: "半分の速さのセリフ", ask: "どちらが自然ですか?",
        after: "試作のほうが良ければ、アプリの伸縮に入れます。",
        clips: [{ id: "model", label: "お手本(元の速さ)", reference: true, channels: model }, { id: "a", label: "A", reveal: NOW, channels: await alone(0.5) }, { id: "b", label: "B", reveal: TRIAL, channels: await alone(0.5, true) }],
      },
      {
        id: "rest", kind: "pick", title: "「猫が」と「大好き」の間", ask: "間の取り方は、どちらが気持ちいいですか?",
        after: "区切りの見せ方を考えるのに使います。",
        clips: [{ id: "a", label: "A", reveal: "「が」を次まで伸ばす", channels: await phrase({ place: "vowel", held: true }) }, { id: "b", label: "B", reveal: "休符を入れる", channels: byVowel }],
      },
      {
        id: "place", kind: "pick", title: "拍に置く場所", ask: "セリフの乗り方は、どちらが気持ちいいですか?",
        after: "「拍に置く点」を、はじめにどこへ打つかを決めるのに使います。",
        clips: [{ id: "a", label: "A", reveal: "母音の頭が拍の上(今の作り)", channels: byVowel }, { id: "b", label: "B", reveal: "子音の頭が拍の上", channels: await phrase({ place: "at" }) }],
      },
      {
        id: "off", kind: "pick", title: "前のめりと後ろ乗り", ask: "いちばん気持ちいいのはどれですか?",
        after: "ずれの数字の「ぴったり」を、どこに置くかを決めるのに使います。",
        clips: [{ id: "a", label: "A", reveal: "拍の 30 ミリ秒前", channels: await phrase({ place: "vowel", late: -0.03 }) }, { id: "b", label: "B", reveal: "拍ちょうど", channels: byVowel }, { id: "c", label: "C", reveal: "30 ミリ秒後", channels: await phrase({ place: "vowel", late: 0.03 }) }],
      },
      {
        id: "fast", kind: "rate", title: "速くしたセリフ", ask: "前回の続きです。お手本と比べて自然ですか?",
        options: [{ id: "good", label: "自然" }, { id: "ok", label: "使える" }, { id: "fix", label: "気になる" }],
        clips: [{ id: "model", label: "お手本(元の速さ)", reference: true, channels: model }, { id: "x125", label: "1.25 倍", channels: await alone(1.25) }, { id: "x150", label: "1.5 倍", channels: await alone(1.5) }],
      },
      {
        id: "vary", kind: "pick", title: "ハットとスネアの連打", ask: "前回の続きです。どちらの叩き方が良いですか?",
        after: "強さで音色・揺らぎの量を決めるのに使います。",
        clips: [{ id: "a", label: "A", reveal: "強さで音色・揺らぎあり(今の「生ドラム」)", channels: alive }, { id: "b", label: "B", reveal: "どちらもなし(同じ音のくり返し)", channels: even }],
      },
      {
        id: "sets", kind: "rate", title: "簡易ドラムのセット", ask: "前回の続きです。気になるものだけでもかまいません。曲で使えそうですか?",
        options: [{ id: "good", label: "使いたい" }, { id: "ok", label: "ふつう" }, { id: "fix", label: "直したい" }],
        clips: sets,
      },
    ],
  },
  process.argv[2] ?? "reports/listenpage",
);
