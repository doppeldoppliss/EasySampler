// The fourth round (design.md 107): before a guide for a line's phrases is built, does any one way of laying them feel
// best over several lines? One line comes twice, to see how steady the answers are. And how late a voice is liked,
// again: round 3 had it once, on one line at one tempo.
//
//   npx tsx tools/listenpage/round4.ts [out dir]

import { writeRound, type Clip, type Question } from "./lib";
import { lay, said, type Laying, type Said } from "./line";

const NAMES: Record<Laying, string> = { heads: "区切りの頭を拍に", ends: "区切りの最後の音を拍に", rest: "頭に休符を 1 つ、あとは続けて" };
export const LINES = { omae: said(1, [4, 2, 5]), nande: said(2, [3, 3, 3, 4]), ramen: said(9, [5, 3, 3]), sonna: said(11, [3, 4, 3, 4]) };
const laid = async (id: string, title: string, s: Said, order: Laying[]): Promise<Question> => {
  const clips: Clip[] = [];
  for (const [i, way] of order.entries()) clips.push({ id: "abc"[i], label: "ABC"[i], reveal: NAMES[way], channels: await lay(s, way, 120) });
  return { id, kind: "pick", title, ask: "どの置き方がいちばん気持ちいいですか?", after: "好みの置き方が、文によって変わるかを見ます。", clips };
};
const late = async (id: string, title: string, s: Said, bpm: number, order: number[]): Promise<Question> => {
  const clips: Clip[] = [];
  for (const [i, ms] of order.entries()) clips.push({ id: "abc"[i], label: "ABC"[i], reveal: ms ? `拍の ${ms} ミリ秒後` : "拍ちょうど", channels: await lay(s, "heads", bpm, ms / 1000) });
  return { id, kind: "pick", title, ask: "どれがいちばん気持ちいいですか?", after: "前回の「30 ミリ秒後ろ」が、別の文とテンポでも同じかを見ます。", clips };
};

writeRound(
  {
    id: "r4",
    title: "聴き比べ",
    date: "2026-12-24",
    intro: "セリフの置き方を比べます。声はすべて合成音声です。並び順は質問ごとに変えてあり、答えの確かさを見るために 1 つの文は 2 回出ます。",
    questions: [
      await laid("omae", "お前はもう死んでいる", LINES.omae, ["ends", "heads", "rest"]),
      await laid("nande", "なんでそんなことを言うんだ", LINES.nande, ["rest", "ends", "heads"]),
      await laid("ramen", "ラーメンを食べに行こう", LINES.ramen, ["heads", "rest", "ends"]),
      await laid("sonna", "そんなことより早くしてくれ", LINES.sonna, ["ends", "rest", "heads"]),
      await late("late100", "ゆっくりのテンポでのずれ", LINES.nande, 100, [20, 40, 0]),
      await late("late145", "速いテンポでのずれ", LINES.omae, 145, [0, 40, 20]),
      await laid("again", "お前はもう死んでいる(2 回目)", LINES.omae, ["rest", "heads", "ends"]),
    ],
  },
  process.argv[2] ?? "reports/listenpage",
);
