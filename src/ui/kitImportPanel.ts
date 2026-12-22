// 音源を取り込む (design.md 101): the panel in the kit view that opens a drum kit of another maker — SFZ, SF2, or
// recordings by their names — shows what is in it and what it says of its use, and puts the drums chosen on the kit's
// keys. Everything is read on this device. Nothing changes before 「取り込む」, and that asks first whether the
// person may use these sounds: the page cannot know the terms they came under.

import { drumName } from "../song/parts";
import { hitLevelDb } from "../daw/kitBalance";
import { pitchLabel } from "../analysis/pitch";
import { makeKit, openKit, placeDrums, sizeOf, usualOf, type Decode, type ImportedDrum, type OpenedPack } from "../import/kitImport";
import { makeDrum, scaleDrums, strengthsOf, type DrumSource, type KeepSize, type KitSource } from "../import/kitSource";
import { openPack, PackError, refusal, releasePack } from "../import/pack";
import { el } from "./dom";

export interface KitImportDeps {
  ios: boolean;
  sampleRate: () => number;
  resample: (x: Float32Array, ratio: number) => Float32Array;
  decode: Decode;
  /** The plain drum's level on a key (hitLevelDb). */
  plainDb: (key: number) => number;
  hear: (channels: readonly Float32Array[], sampleRate: number) => void;
  /** Puts the drums on the kit; throws, in words for the page, when they could not be kept. */
  apply: (drums: readonly ImportedDrum[], pack: { name: string; licence: string }) => Promise<void>;
  /** The kit's keys (GM). */
  keys: () => readonly number[];
}

export interface GivenFile {
  file: File;
  path?: string;
}

const SIZES: { id: string; label: string; keep: KeepSize }[] = [
  { id: "light", label: "軽い(強さ 3 段 × 2 回・2 秒)", keep: { strengths: 3, takes: 2, seconds: 2 } },
  { id: "usual", label: "標準(強さ 4 段 × 4 回・4 秒)", keep: { strengths: 4, takes: 4, seconds: 4 } },
  { id: "large", label: "大きい(強さ 8 段 × 6 回・8 秒)", keep: { strengths: 8, takes: 6, seconds: 8 } },
];
const ROWS_MAX = 200;

/** Whether a file is a kit (or may hold one), not a single sound. */
export const isKitFile = (name: string) => /\.(sfz|sf2|zip|nki|nkm|nkx|nkc|ncw|nicnt|nbkt|kt2|kt3|mxsnd|mxgrp|obw|bfdlac|bfdca|tci|gog|dspreset|dslibrary|dsproduct|h2drumkit|multisample|adg|adv|exs|xpm|sf3|rar|7z)$/i.test(name);

/** What was dropped, folders and all, when a folder or a kit is among it; else null. (Read at once: the event keeps it no longer.) */
export function droppedKit(data: DataTransfer | null, foldersToo: boolean): Promise<GivenFile[]> | null {
  if (!data) return null;
  const entries = [...data.items].map((i) => (i.kind === "file" ? i.webkitGetAsEntry?.() : null)).filter((e): e is FileSystemEntry => !!e);
  const files = [...data.files];
  const folder = foldersToo && entries.some((e) => e.isDirectory);
  if (!folder && !files.some((f) => isKitFile(f.name))) return null;
  if (!entries.some((e) => e.isDirectory)) return Promise.resolve(files.map((file) => ({ file })));
  const out: GivenFile[] = [];
  const walk = async (entry: FileSystemEntry): Promise<void> => {
    if (entry.isFile) {
      const file = await new Promise<File>((ok, no) => (entry as FileSystemFileEntry).file(ok, no));
      out.push({ file, path: entry.fullPath.replace(/^\//, "") });
      return;
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    // (A folder is given in parts, until an empty one.)
    for (;;) {
      const part = await new Promise<FileSystemEntry[]>((ok, no) => reader.readEntries(ok, no));
      if (!part.length) return;
      for (const e of part) await walk(e);
    }
  };
  return (async () => {
    for (const e of entries) await walk(e);
    return out;
  })();
}

export interface KitImportPanel {
  element: HTMLElement;
  toggle(): void;
  /** Opens the panel on files handed over (chosen, or dropped on the page). */
  open(files: readonly GivenFile[]): Promise<void>;
}

export function kitImportPanel(deps: KitImportDeps): KitImportPanel {
  const button = (text: string, className: string, onClick: () => void) => {
    const b = el("button", { className: `button ${className}`, textContent: text });
    b.addEventListener("click", onClick);
    return b;
  };
  const say = el("p", { className: "fine", role: "status" });
  const body = el("div", { className: "kit-import-body" });
  const fileInput = el("input", { type: "file", multiple: true, className: "visually-hidden", ariaLabel: "取り込む音源のファイル" });
  const folderInput = el("input", { type: "file", className: "visually-hidden", ariaLabel: "取り込む音源のフォルダ" });
  const folders = "webkitdirectory" in folderInput;
  if (folders) folderInput.webkitdirectory = true;
  for (const input of [fileInput, folderInput]) {
    input.addEventListener("change", () => {
      const files = [...(input.files ?? [])].map((file) => ({ file }));
      input.value = "";
      if (files.length) void open(files);
    });
  }
  const element = el("section", { className: "panel project-panel kit-import", hidden: true, ariaLabel: "音源を取り込む" }, [
    el("div", { className: "row" }, [el("span", { className: "control-label", textContent: "音源を取り込む" }), el("span", { className: "spacer" }), button("閉じる", "small", () => close())]),
    el("div", { className: "row" }, [button("ファイルを選ぶ", "small primary", () => fileInput.click()), ...(folders ? [button("フォルダを選ぶ", "small", () => folderInput.click())] : []), fileInput, folderInput]),
    el("p", { className: "fine", textContent: "ほかで作られたドラム音源を、このキットに入れます。読めるのは SFZ(.sfz と録音の入ったフォルダか、その zip)、SF2、WAV などの録音のフォルダか zip です。ここにドロップしても開けます。音源はこの端末の中だけで読み、どこにも送りません。Kontakt・Superior Drummer など、専用の形式の音源は開けません。" }),
    say,
    body,
  ]);

  // Each opening (and each choice in it) makes the work of the one before it void.
  let turn = 0;
  function close(): void {
    turn++;
    element.hidden = true;
    say.textContent = "";
    body.replaceChildren();
    releasePack();
  }

  const reason = (error: unknown) => (error instanceof PackError || error instanceof RangeError || error instanceof ImportError ? error.message : `読み込めませんでした: ${error instanceof Error ? error.message : error}`);

  async function open(files: readonly GivenFile[]): Promise<void> {
    const mine = ++turn;
    element.hidden = false;
    element.scrollIntoView({ block: "nearest", behavior: "smooth" });
    body.replaceChildren();
    say.textContent = "読んでいます…";
    try {
      const pack = await openPack(files);
      const no = refusal(pack);
      if (no) throw new PackError(no);
      const kit = await openKit(pack, deps.decode, deps.sampleRate());
      if (mine !== turn) return;
      if (!kit.choices.length) throw new PackError("ドラムの音が見つかりませんでした。");
      show(kit);
    } catch (error) {
      if (mine === turn) say.textContent = reason(error);
    }
  }

  function show(kit: OpenedPack): void {
    say.textContent = "";
    const choice = el("select", { ariaLabel: "取り込むキット" }, kit.choices.map((c) => el("option", { value: c.id, textContent: c.label })));
    const size = el("select", { ariaLabel: "取り込む大きさ", title: "1 つの楽器につき、強さの違う録音を何段、同じ強さの録音を何回ぶん、何秒まで入れるか。大きいほど生っぽく鳴りますが、ブラウザの容量とメモリを使います" }, SIZES.map((s) => el("option", { value: s.id, textContent: s.label })));
    size.value = deps.ios ? "light" : "usual";
    const may = el("input", { type: "checkbox", ariaLabel: "この音を自分の曲に使ってよいことを確認しました" });
    const go = button("取り込む", "small primary", () => void run());
    const stop = button("中止", "small", () => void turnOver());
    stop.hidden = true;
    const total = el("span", { className: "fine" });
    const notes = el("p", { className: "fine warn", hidden: true });
    const list = el("div", { className: "kit-list" });
    const parts: { source: (KitSource & { bare: boolean }) | null; picks: Map<string, number>; counts: Map<string, { strengths: number; takes: number }> } = { source: null, picks: new Map(), counts: new Map() };
    const keep = () => SIZES.find((s) => s.id === size.value)!.keep;
    const chosen = () => parts.source?.drums.filter((d) => parts.picks.has(d.id)) ?? [];
    const summary = () => {
      const n = chosen().length;
      const bytes = sizeOf(chosen(), (d) => parts.counts.get(d.id)!, keep(), deps.sampleRate());
      total.textContent = n ? `${n} 個の楽器・最大 ${Math.max(1, Math.round(bytes / 1e6))} MB(ふつうはもっと小さくなります)` : "入れる楽器が選ばれていません。";
      go.disabled = !may.checked || !n;
      go.title = may.checked ? "" : "先に、上の確認にチェックを入れてください";
    };
    may.addEventListener("change", summary);
    size.addEventListener("change", summary);

    const selects = new Map<string, HTMLSelectElement>();
    const row = (d: DrumSource) => {
      const key = el("select", { ariaLabel: `「${d.label}」を入れる鍵` }, [el("option", { value: "", textContent: "使わない" }), ...deps.keys().map((k) => el("option", { value: String(k), textContent: `${pitchLabel(k)} ${drumName(k)}` }))]);
      key.value = String(parts.picks.get(d.id) ?? "");
      selects.set(d.id, key);
      key.addEventListener("change", () => {
        parts.picks.delete(d.id);
        if (key.value) {
          // (One sound a key: the one that had it is left out.)
          for (const [other, k] of parts.picks) {
            if (k !== Number(key.value)) continue;
            parts.picks.delete(other);
            const theirs = selects.get(other);
            if (theirs) theirs.value = "";
          }
          parts.picks.set(d.id, Number(key.value));
        }
        summary();
      });
      const count = parts.counts.get(d.id)!;
      const text = [count.strengths > 1 ? `強さ ${count.strengths} 段` : "", count.takes > 1 ? `${count.takes} 回ぶん` : ""].filter(Boolean).join("・");
      const play = button("▶", "small", () => void hear(d));
      play.title = "ふつうの強さの 1 打を聴く";
      play.ariaLabel = `「${d.label}」を聴く`;
      return el("div", { className: "kit-row" }, [play, el("span", { className: "kit-name", textContent: d.label, title: d.label }), el("span", { className: "fine", textContent: text }), key]);
    };
    const hear = async (d: DrumSource) => {
      const source = parts.source;
      const mine = turn;
      if (!source) return;
      try {
        const made = await makeDrum(d.regions, source.read, { sampleRate: deps.sampleRate(), keep: { strengths: 1, takes: 1, seconds: 4 }, resample: deps.resample, bare: source.bare });
        if (mine !== turn) return;
        if (!made) throw new PackError(`「${d.label}」には音が入っていません。`);
        const hit = usualOf(made, deps.sampleRate());
        const by = deps.plainDb(parts.picks.get(d.id) ?? 38) - hitLevelDb(hit, deps.sampleRate());
        if (Number.isFinite(by)) scaleDrums([made], 10 ** (by / 20));
        deps.hear(hit, deps.sampleRate());
        say.textContent = "";
      } catch (error) {
        if (mine === turn) say.textContent = reason(error);
      }
    };

    const load = async () => {
      const mine = ++turn;
      parts.source = null;
      list.replaceChildren();
      summary();
      say.textContent = "読んでいます…";
      try {
        const source = await kit.read(choice.value);
        if (mine !== turn) return;
        parts.counts = new Map(
          source.drums.map((d) => {
            const s = strengthsOf(d.regions);
            return [d.id, { strengths: s.length, takes: Math.max(0, ...s.map((x) => x.takes.length)) }];
          }),
        );
        source.drums = source.drums.filter((d) => parts.counts.get(d.id)!.strengths);
        parts.source = source;
        parts.picks = placeDrums(source.drums);
        selects.clear();
        // (Those that go in first; a long list is cut.)
        const sorted = [...source.drums.filter((d) => parts.picks.has(d.id)), ...source.drums.filter((d) => !parts.picks.has(d.id))];
        list.replaceChildren(...sorted.slice(0, ROWS_MAX).map(row));
        const says = [...source.notes, ...(sorted.length > ROWS_MAX ? [`${sorted.length} 個のうち ${ROWS_MAX} 個だけを出しています。フォルダごとに選ぶと残りも出せます。`] : [])];
        notes.textContent = says.join(" ");
        notes.hidden = !says.length;
        say.textContent = source.drums.length ? "" : "この中に、鍵で鳴らせるドラムの音はありませんでした。";
      } catch (error) {
        if (mine === turn) say.textContent = reason(error);
      }
      summary();
    };
    choice.addEventListener("change", () => void load());

    const busy = (on: boolean) => {
      for (const c of [choice, size, may, ...selects.values()]) c.disabled = on;
      stop.hidden = !on;
      if (on) go.disabled = true;
      else summary();
    };
    const turnOver = () => {
      turn++;
      busy(false);
      say.textContent = "中止しました。キットは変わっていません。";
    };
    const run = async () => {
      const source = parts.source;
      if (!source || !may.checked) return;
      const mine = ++turn;
      busy(true);
      try {
        const { drums, failed, bytes } = await makeKit(source, parts.picks, {
          keep: keep(),
          sampleRate: deps.sampleRate(),
          resample: deps.resample,
          plainDb: deps.plainDb,
          // (Kept, played and handed to the audio thread: a phone has room for a few times this.)
          most: deps.ios ? 40e6 : 200e6,
          progress: (done, of, label) => (say.textContent = `取り込んでいます… ${done + 1} / ${of}(${label})`),
          stopped: () => mine !== turn,
        });
        if (mine !== turn) return;
        if (!drums.length) throw new PackError(`取り込める音がありませんでした。${failed.length ? `読めなかったもの: ${failed.join("、")}` : ""}`);
        stop.hidden = true;
        say.textContent = "保存しています…";
        const label = kit.choices.find((c) => c.id === choice.value)!.label;
        await deps.apply(drums, { name: kit.name === label || source.bare ? kit.name : `${kit.name}(${label})`, licence: kit.papers });
        if (mine !== turn) return;
        busy(false);
        body.replaceChildren();
        releasePack();
        say.textContent = `「${kit.name}」から ${drums.length} 個の楽器を入れました(${(bytes / 1e6).toFixed(1)} MB)。音量は、音源の中のつり合いのまま、簡易ドラムと同じくらいの大きさにそろえています。${failed.length ? `読めなかったもの: ${failed.join("、")}` : ""}`;
      } catch (error) {
        if (mine !== turn) return;
        busy(false);
        say.textContent = reason(error);
      }
    };

    const papers = kit.papers
      ? el("details", { className: "kit-import-papers", open: true }, [el("summary", { className: "fine", textContent: "この音源に付いていた利用規約・説明" }), el("pre", { textContent: kit.papers, tabIndex: 0 })])
      : el("p", { className: "fine warn", textContent: "この音源の中に、利用規約のファイルは見つかりませんでした。配布元のページで、使ってよい範囲を確かめてください。" });
    body.replaceChildren(
      el("div", { className: "row" }, [el("strong", { className: "kit-import-name", textContent: kit.name }), ...(kit.choices.length > 1 ? [el("label", { className: "inline" }, ["中身 ", choice])] : [])]),
      papers,
      notes,
      list,
      el("div", { className: "row" }, [el("label", { className: "inline" }, ["大きさ ", size]), total]),
      el("label", { className: "inline fine kit-import-may" }, [may, " この音を自分の曲に使ってよいことを、音源の利用規約で確認しました(市販の音源には、製品の外で使うことを禁じているものがあります)"]),
      el("div", { className: "row" }, [go, stop]),
    );
    void load();
  }

  return {
    element,
    toggle: () => {
      if (element.hidden) {
        element.hidden = false;
        element.scrollIntoView({ block: "nearest", behavior: "smooth" });
      } else close();
    },
    open,
  };
}

/** What stopped an import after its sounds were made, in words for the page. */
export class ImportError extends Error {}
