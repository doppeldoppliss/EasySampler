// ドラム化 on a track (design.md 116): which drum and how much of it, and — folded — every knob the choice set, open to
// the hand. The panel holds nothing: it shows the track's knobs and hands back the changed ones.

import { pitchLabel } from "../analysis/pitch";
import { drumizeAsKind, drumizeOf, DRUMIZE_KINDS, DRUMIZE_RANGE, type Drumize, type DrumizeKind, type DrumizeNumber } from "../engine/drumize";
import { el } from "./dom";

export const DRUMIZE_NAMES: Record<DrumizeKind, string> = { kick: "キック", snare: "スネア", tom: "タム", hat: "ハット" };

const percent = (v: number) => `${Math.round(v * 100)}%`;
const time = (v: number) => (v < 1 ? `${Math.round(v * 1000)} ms` : `${v.toFixed(2)} 秒`);
const semis = (v: number) => `${v > 0 ? "+" : ""}${Math.round(v * 10) / 10} 半音`;
const db = (v: number) => `${v > 0 ? "+" : ""}${v} dB`;
const hz = (v: number) => (v < 1000 ? `${Math.round(v)} Hz` : `${(v / 1000).toFixed(1)} kHz`);

interface Knob {
  knob: DrumizeNumber;
  label: string;
  title: string;
  text: (v: number) => string;
  /** The slider's step; none: it moves by ratio (a time, a frequency). */
  step?: number;
}
const GROUPS: { head: string; knobs: (Knob | "onset" | "follow")[] }[] = [
  {
    head: "声(音源の音)",
    knobs: [
      { knob: "voice", label: "大きさ", title: "声をどれだけ残すか。小さくすると胴とざらつきが主役になります", text: percent, step: 0.05 },
      { knob: "tune", label: "高さ", title: "声の高さ。テープのように、声の太さも一緒に変わります(音符の高さはそのまま)", text: semis, step: 1 },
      { knob: "length", label: "長さ", title: "声が消えるまで。音符の長さには関係なく、この長さで消えます", text: time },
      { knob: "attackDb", label: "アタック", title: "叩いた瞬間(約 10 ミリ秒)の強さ", text: db, step: 0.5 },
      { knob: "grit", label: "声を荒らす", title: "声だけを先に歪ませて、高い成分を作ります(母音からハットを作るときに効きます)", text: percent, step: 0.05 },
      { knob: "hp", label: "低い音を切る", title: "これより低い声の成分を切ります", text: (v) => (v <= 20.02 ? "切らない" : hz(v)) },
      { knob: "lp", label: "高い音を切る", title: "これより高い声の成分を切ります", text: (v) => (v >= 19980 ? "切らない" : hz(v)) },
      "onset",
      { knob: "skip", label: "頭を飛ばす", title: "そこからさらに、これだけ先から鳴らします", text: time, step: 0.005 },
    ],
  },
  {
    head: "音程の落ち方(声と胴の両方)",
    knobs: [
      { knob: "drop", label: "落ちる幅", title: "叩いた瞬間だけ高く、すぐに落ちてきます(ドラムらしい「ドゥン」)", text: semis, step: 1 },
      { knob: "dropSec", label: "落ちる時間", title: "短いほど「コッ」、長いほど「ドゥーン」", text: time },
    ],
  },
  {
    head: "胴鳴り(声にはない低い響きを足す)",
    knobs: [
      { knob: "body", label: "大きさ", title: "声に対する大きさ", text: percent, step: 0.05 },
      { knob: "bodyNote", label: "高さ", title: "胴の高さ", text: (v) => pitchLabel(v), step: 1 },
      "follow",
      { knob: "bodySec", label: "長さ", title: "胴の響きが消えるまで", text: time },
    ],
  },
  {
    head: "ざらつき(スネアの響き線・ハットの金属音のもと)",
    knobs: [
      { knob: "noise", label: "大きさ", title: "声に対する大きさ", text: percent, step: 0.05 },
      { knob: "noiseHz", label: "これより上だけ", title: "高くするほど細かい音に", text: hz },
      { knob: "noiseSec", label: "長さ", title: "ざらつきが消えるまで", text: time },
    ],
  },
  { head: "全体", knobs: [{ knob: "drive", label: "歪み", title: "声・胴・ざらつきをまとめて歪ませ、1 つの音にします", text: percent, step: 0.05 }] },
];

/** The slider's place (0–1000) for a knob that moves by ratio, and back (to three figures). */
const place = (knob: DrumizeNumber, v: number) => {
  const [min, max] = DRUMIZE_RANGE[knob];
  const low = Math.max(min, 1e-3);
  return Math.round((1000 * Math.log(Math.max(low, v) / low)) / Math.log(max / low));
};
const fromPlace = (knob: DrumizeNumber, p: number) => {
  const [min, max] = DRUMIZE_RANGE[knob];
  const low = Math.max(min, 1e-3);
  return Math.min(max, Math.max(min, Number((low * (max / low) ** (p / 1000)).toPrecision(3))));
};

export class DrumizePanel {
  private value: Drumize | null = null;
  private readonly kind = el("select", { ariaLabel: "ドラム化" }, [el("option", { value: "", textContent: "しない" }), ...DRUMIZE_KINDS.map((k) => el("option", { value: k, textContent: DRUMIZE_NAMES[k] }))]);
  private readonly amount = el("input", { type: "range", min: "0.05", max: "1", step: "0.05", ariaLabel: "ドラム化のかかり具合", title: "左ほど元の声に近く、右ほどドラムに" });
  private readonly amountText = el("output", { className: "num fine" });
  private readonly amountLabel = el("label", { className: "inline kit-knob" }, ["かかり具合 ", this.amount, this.amountText]);
  private readonly back = el("button", { type: "button", className: "button small", textContent: "この種類の値に戻す", title: "手で動かしたつまみを、選んだ種類の値に戻します" });
  private readonly note = el("span", { className: "fine" });
  private readonly refreshers: ((d: Drumize) => void)[] = [];
  private readonly fold: HTMLDetailsElement;
  readonly element: HTMLElement;
  private readonly change: (d: Drumize | null) => void;

  /** `change`: the track's new ドラム化 (null: none). */
  constructor(change: (d: Drumize | null) => void) {
    this.change = change;
    this.back.addEventListener("click", () => this.value && this.change({ ...drumizeOf(this.value.kind), amount: this.value.amount }));
    this.fold = el("details", { className: "sub drumize-knobs" }, [el("summary", { textContent: "つまみで細かく" }), ...GROUPS.map((g) => el("div", { className: "kit-knobs" }, [el("span", { className: "fine kit-knob-head", textContent: g.head }), ...g.knobs.map((k) => (k === "onset" ? this.tick("onset", "声が立ち上がった所から鳴らす", "オフにすると、音源の頭(子音や息)から鳴らします") : k === "follow" ? this.tick("bodyFollow", "音符の高さに合わせて動く", "オンにすると、音符の高さで胴の高さも動きます(タムのように音階で叩けます)") : this.slider(k, g.head)))]))]);
    this.element = el("div", { className: "track-options track-drumize" }, [
      el("div", { className: "row" }, [
        el("label", { className: "inline", title: "このトラックが鳴らす音源を、ドラムのような音にして鳴らします。音源そのものは変わらず、「しない」に戻せば元の音です" }, ["ドラム化 ", this.kind]),
        this.amountLabel,
        this.back,
        this.note,
      ]),
      this.fold,
    ]);
    this.kind.addEventListener("change", () => {
      const kind = this.kind.value as DrumizeKind | "";
      this.change(kind ? { ...drumizeOf(kind), amount: this.value?.amount ?? 1 } : null);
    });
    this.amount.addEventListener("input", () => (this.amountText.textContent = percent(Number(this.amount.value))));
    this.amount.addEventListener("change", () => this.value && this.change({ ...this.value, amount: Number(this.amount.value) }));
  }

  private slider(k: Knob, group: string): HTMLElement {
    const [min, max] = DRUMIZE_RANGE[k.knob];
    const read = (s: string) => (k.step ? Number(s) : fromPlace(k.knob, Number(s)));
    const input = el("input", { type: "range", min: k.step ? String(min) : "0", max: k.step ? String(max) : "1000", step: String(k.step ?? 1), ariaLabel: `ドラム化: ${group.replace(/\(.*/, "")}の${k.label}`, title: `${k.title}(ダブルクリックで、選んだ種類の値)` });
    input.dataset.drumize = k.knob;
    const out = el("output", { className: "num fine" });
    input.addEventListener("input", () => (out.textContent = k.text(read(input.value))));
    input.addEventListener("change", () => this.value && this.change({ ...this.value, [k.knob]: read(input.value) }));
    input.addEventListener("dblclick", () => this.value && this.change({ ...this.value, [k.knob]: drumizeOf(this.value.kind)[k.knob] }));
    this.refreshers.push((d) => {
      input.value = String(k.step ? d[k.knob] : place(k.knob, d[k.knob]));
      out.textContent = k.text(d[k.knob]);
    });
    return el("label", { className: "inline fine kit-knob" }, [`${k.label} `, input, out]);
  }

  private tick(knob: "onset" | "bodyFollow", label: string, title: string): HTMLElement {
    const box = el("input", { type: "checkbox", ariaLabel: `ドラム化: ${label}` });
    box.dataset.drumize = knob;
    box.addEventListener("change", () => this.value && this.change({ ...this.value, [knob]: box.checked }));
    this.refreshers.push((d) => (box.checked = d[knob]));
    return el("label", { className: "inline fine", title }, [box, ` ${label}`]);
  }

  show(d: Drumize | null): void {
    this.value = d;
    this.kind.value = d?.kind ?? "";
    this.amountLabel.hidden = this.fold.hidden = !d;
    this.back.hidden = !d || drumizeAsKind(d);
    this.note.textContent = d ? "音源はそのままです。長さは下の「声」と「胴鳴り」で決まり、音符を離しても鳴り切ります。" : "このトラックだけ、音源をドラムのような音にして鳴らします(音源は変わりません)。";
    if (!d) return;
    this.amount.value = String(d.amount);
    this.amountText.textContent = percent(d.amount);
    for (const f of this.refreshers) f(d);
  }
}
