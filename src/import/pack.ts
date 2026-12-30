// What the person hands over to import a drum kit from (design.md 101): files, a folder, or a zip of one — each as a
// path and its bytes, read only when asked for (a kit can be a gigabyte; what is kept of it is a few dozen hits).
// Nothing is sent anywhere: the page reads the files where they are.
// What a maker has locked is not opened: such files are named and turned away.

import { crc32 } from "../export/zip";

/** Why something could not be imported, in words for the page. */
export class PackError extends Error {}

export interface PackFile {
  /** Its path in the folder or the zip, with forward slashes. */
  path: string;
  size: number;
  /** Its bytes, or those from `from` to `to`. */
  bytes(from?: number, to?: number): Promise<Uint8Array<ArrayBuffer>>;
}

export interface Pack {
  name: string;
  files: PackFile[];
  /** What of it could not be opened, in words. */
  notes?: string[];
}

const AUDIO = /\.(wav|wave|aif|aiff|aifc|flac|ogg|mp3|m4a)$/i;
export const isAudioPath = (path: string) => AUDIO.test(path);
export const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const stem = (path: string) => baseName(path).replace(/\.[^.]*$/, "");

/** Things a system leaves in folders and zips. */
const JUNK = /(^|\/)(__MACOSX|\.git)\/|(^|\/)(\.DS_Store|Thumbs\.db|\._[^/]*)$/i;

/** Files, each with its path when it came in a folder, as a pack; a zip among them is opened. */
export async function openPack(given: readonly { file: File; path?: string }[]): Promise<Pack> {
  const files: PackFile[] = [];
  let name = "";
  const bad: { error: unknown; note: string }[] = [];
  for (const { file, path } of given) {
    if (/\.zip$/i.test(file.name)) {
      try {
        files.push(...(await zipFiles(file)));
        name ||= stem(file.name);
      } catch (error) {
        bad.push({ error, note: `「${file.name}」は開けませんでした。` });
      }
    } else files.push(blobFile(file, path || file.webkitRelativePath || file.name));
  }
  const kept = files.filter((f) => !JUNK.test(f.path));
  // (One that does not open is only told when something else can be read.)
  if (bad.length && !kept.some((f) => isAudioPath(f.path) || /\.(sf2|sfz)$/i.test(f.path))) throw bad[0].error;
  if (!name) {
    const root = kept[0]?.path.includes("/") ? kept[0].path.split("/")[0] : "";
    const sole = kept.find((f) => /\.(sf2|sfz)$/i.test(f.path));
    name = root || (sole ? stem(sole.path) : kept.length === 1 ? stem(kept[0].path) : "WAV の音源");
  }
  return { name, files: kept, ...(bad.length ? { notes: bad.map((b) => b.note) } : {}) };
}

function blobFile(blob: Blob, path: string): PackFile {
  return {
    path: path.replaceAll("\\", "/"),
    size: blob.size,
    bytes: async (from = 0, to = blob.size) => new Uint8Array(await blob.slice(from, to).arrayBuffer()),
  };
}

// ---------------------------------------------------------------- zip

const END = 0x06054b50;
const ENTRY = 0x02014b50;

/** The last file unpacked: an SF2 in a zip is read in many pieces. */
let held: { of: Blob; path: string; bytes: Uint8Array<ArrayBuffer> } | null = null;
/** Lets go of what was unpacked last (the import is over). */
export const releasePack = () => void (held = null);

/** The files in a zip: its directory read, each file's bytes only when asked for (stored, or deflated). */
export async function zipFiles(blob: Blob): Promise<PackFile[]> {
  const read = async (from: number, to: number) => new Uint8Array(await blob.slice(Math.max(0, from), to).arrayBuffer());
  const tail = await read(blob.size - 65557, blob.size);
  const tv = new DataView(tail.buffer);
  let at = tail.length - 22;
  while (at >= 0 && tv.getUint32(at, true) !== END) at--;
  if (at < 0) throw new PackError("zip ファイルとして読めませんでした。壊れているか、途中までしかダウンロードされていないかもしれません。");
  const count = tv.getUint16(at + 10, true);
  const size = tv.getUint32(at + 12, true);
  const offset = tv.getUint32(at + 16, true);
  if (offset === 0xffffffff || count === 0xffff) throw new PackError("4 GB を超える zip は読めません。展開して、使うフォルダを選んでください。");
  const dir = await read(offset, offset + size);
  const view = new DataView(dir.buffer);
  const files: PackFile[] = [];
  let locked = false;
  for (let i = 0, p = 0; i < count && p + 46 <= dir.length && view.getUint32(p, true) === ENTRY; i++) {
    const flags = view.getUint16(p + 8, true);
    const method = view.getUint16(p + 10, true);
    const crc = view.getUint32(p + 16, true);
    const packed = view.getUint32(p + 20, true);
    const full = view.getUint32(p + 24, true);
    const nameLength = view.getUint16(p + 28, true);
    const local = view.getUint32(p + 42, true);
    const path = zipName(dir.subarray(p + 46, p + 46 + nameLength), (flags & 0x800) !== 0).replaceAll("\\", "/");
    p += 46 + nameLength + view.getUint16(p + 30, true) + view.getUint16(p + 32, true);
    if (path.endsWith("/")) continue;
    if (flags & 1) {
      locked = true;
      continue;
    }
    if (method !== 0 && method !== 8) continue;
    const unpack = async (): Promise<Uint8Array<ArrayBuffer>> => {
      if (held?.of === blob && held.path === path) return held.bytes;
      const head = new DataView((await read(local, local + 30)).buffer);
      const start = local + 30 + head.getUint16(26, true) + head.getUint16(28, true);
      const data = blob.slice(start, start + packed);
      const out = new Uint8Array(await (method === 0 ? data : new Response(data.stream().pipeThrough(new DecompressionStream("deflate-raw")))).arrayBuffer());
      if (out.length !== full || crc32(out) !== crc) throw new PackError(`zip の中の「${baseName(path)}」が壊れています。`);
      held = { of: blob, path, bytes: out };
      return out;
    };
    files.push({ path, size: full, bytes: async (from = 0, to = full) => (await unpack()).slice(from, to) });
  }
  if (!files.length && locked) throw new PackError("パスワード付きの zip は開けません。展開したフォルダを選んでください。");
  return files;
}

/** A name in a zip: UTF-8 where it says so or reads as it, else the Japanese Windows encoding. */
function zipName(bytes: Uint8Array, utf8: boolean): string {
  try {
    return new TextDecoder("utf-8", { fatal: !utf8 }).decode(bytes);
  } catch {
    return new TextDecoder("shift_jis").decode(bytes);
  }
}

/** A text file's text, in whichever of the two encodings it reads as. */
export const textOf = (bytes: Uint8Array): string => zipName(bytes, false).replace(/^\uFEFF/, "");

// ---------------------------------------------------------------- what is turned away, and what came with it

/** Kits of products whose files are their maker's own: by extension, what to say. */
const CLOSED: readonly (readonly [RegExp, string])[] = [
  [/\.(dsproduct)$/i, "コピー防止のかかった DecentSampler の音源なので、開きません。"],
  [/\.(nki|nkm|nkx|nkc|nkr|ncw|nicnt|nkb|kt2|kt3|nbkt|mxsnd|mxgrp)$/i, "Native Instruments(Kontakt・Battery・Maschine)の形式には対応していません。"],
  [/\.(obw|ezx|sdx)$/i, "Toontrack(Superior Drummer・EZdrummer)の音源は形式が公開されていないので、対応していません。"],
  [/\.(bfdlac|bfdca)$/i, "BFD の音源は形式が公開されていないので、対応していません。"],
  [/\.(tci|gog)$/i, "ドラム差し替えソフト用の形式には対応していません。"],
  [/\.(adg|adv|alp|exs|xpm|xty|xpj|dspreset|dslibrary|h2drumkit|multisample|sf3|rar|7z|bz2|gz|xz)$/i, "この形式にはまだ対応していません(読めるのは SFZ・SF2・WAV などの音のファイル、それらの zip とフォルダです)。"],
];

/** Why a pack cannot be imported at all, or null. */
export function refusal(pack: Pack): string | null {
  const has = (re: RegExp) => pack.files.some((f) => re.test(f.path));
  if (has(CLOSED[0][0])) return CLOSED[0][1];
  if (has(/\.(sf2|sfz)$/i) || pack.files.some((f) => isAudioPath(f.path))) return null;
  return CLOSED.find(([re]) => has(re))?.[1] ?? "音のファイルが見つかりませんでした。SFZ は、.sfz と録音の入ったフォルダごと(または zip で)選んでください。";
}

const PAPERS = /(licen[cs]e|copying|copyright|terms|eula|credits?|read[ _-]?me|ライセンス|規約|利用|お読み|はじめに)/i;

/** The texts in a pack about its use: licences first, then readmes. */
export async function papersOf(pack: Pack): Promise<string> {
  const found = pack.files.filter((f) => PAPERS.test(baseName(f.path)) && /(\.(txt|md|text)|\/?[^./]+)$/i.test(baseName(f.path)) && f.size < 200_000);
  const rank = (f: PackFile) => (/licen|copy|terms|eula|ライセンス|規約/i.test(baseName(f.path)) ? 0 : 1) * 100 + f.path.split("/").length;
  const texts: string[] = [];
  for (const f of found.sort((a, b) => rank(a) - rank(b)).slice(0, 4)) texts.push(`── ${baseName(f.path)} ──\n${textOf(await f.bytes()).trim()}`);
  return texts.join("\n\n");
}
