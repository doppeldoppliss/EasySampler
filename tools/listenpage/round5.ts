// The fifth round (design.md 109): people's voices instead of the synthesis, after round 4's placements were mostly
// "all bad". Is it the fitting itself, the even row of sixteenths, or where the phrases go?
//
//   npx tsx tools/listenpage/round5.ts [out dir]

import { writeRound, type Clip, type Question } from "./lib";
import { fit, RECORDED, type Fitting, type Recorded } from "./recorded";

const NAMES: Record<Fitting, string> = { said: "話したまま(文の頭だけ拍に)", heads: "区切りの頭を拍に(中は話したままの間合い)", even: "1 音ずつ等間隔(区切りの頭も拍に)" };
const ask = async (id: string, r: Recorded, order: Fitting[]): Promise<Question> => {
  const clips: Clip[] = [];
  for (const [i, how] of order.entries()) clips.push({ id: "abc"[i], label: "ABC"[i], reveal: NAMES[how], channels: await fit(r, how) });
  return { id, kind: "pick", title: r.text, ask: "どれがいちばん気持ちいいですか?", after: "合わせ方のうち、どれを手がかりとして見せる価値があるかを決めるのに使います。", clips };
};

writeRound(
  {
    id: "r5",
    title: "聴き比べ",
    date: "2026-12-24",
    intro: "人が演じた声で作り直しました。同じセリフを 3 通りの合わせ方で並べています。順番は質問ごとに変えてあります。良いものがなければ「どれも悪い」を押してください。",
    questions: [
      await ask("zako", RECORDED.zako, ["heads", "even", "said"]),
      await ask("uwaa", RECORDED.uwaa, ["said", "heads", "even"]),
      await ask("yami", RECORDED.yami, ["even", "said", "heads"]),
      await ask("kore", RECORDED.kore, ["said", "even", "heads"]),
      await ask("sonna", RECORDED.sonna, ["heads", "said", "even"]),
      await ask("ore", RECORDED.ore, ["even", "heads", "said"]),
    ],
  },
  process.argv[2] ?? "reports/listenpage",
);
