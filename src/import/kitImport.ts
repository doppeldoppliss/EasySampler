// A pack into the drum kit (design.md 101): which kits are in it, one of them read, its drums on the kit's keys,
// and those chosen made into recordings the kit plays.

import { keyFromName } from "../daw/kit";
import { hitLevelDb } from "../daw/kitBalance";
import { drumKindOf } from "../song/drumSynth";
import { flacRate, readPcm, type FileAudio } from "./audioFile";
import { makeDrum, scaleDrums, type DrumSource, type KeepSize, type KitSource, type MadeDrum } from "./kitSource";
import { baseName, PackError, papersOf, stem, type Pack } from "./pack";
import { openSf2, readSf2, sf2Choices, type Sf2 } from "./sf2";
import { finder, readSfz, sfzChoices } from "./sfz";
import { wavDrums, wavFolders } from "./wavNames";

export interface Choice {
  id: string;
  label: string;
}

/** Reads what the browser has to decode (FLAC, MP3…) at a rate; the page's own, so this file runs without one. */
export type Decode = (bytes: Uint8Array<ArrayBuffer>, sampleRate: number) => Promise<FileAudio>;

export interface OpenedPack {
  name: string;
  choices: Choice[];
  /** The texts about its use found in it ("" = none). */
  papers: string;
  read(choice: string): Promise<KitSource & { bare: boolean }>;
}

/** The most recordings a folder's choice "all of them" is offered for. */
const ALL_MAX = 200;
/** Recordings kept decoded while a kit is made: a file is often used by many regions (bytes). */
const HELD_MAX = 64e6;

export async function openKit(pack: Pack, decode: Decode, sampleRate: number): Promise<OpenedPack> {
  const papers = await papersOf(pack);
  const choices: Choice[] = [];
  const banks: Sf2[] = [];
  const skipped = [...(pack.notes ?? [])];
  let bad: unknown = null;
  for (const { id, label } of await sfzChoices(pack)) choices.push({ id: `sfz:${id}`, label });
  const sf2s = pack.files.filter((f) => /\.sf2$/i.test(f.path));
  for (const file of sf2s) {
    let bank: Sf2;
    try {
      bank = await openSf2(file);
    } catch (error) {
      bad ??= error;
      skipped.push(`「${baseName(file.path)}」は読めませんでした。`);
      continue;
    }
    const i = banks.push(bank) - 1;
    for (const { id, label } of sf2Choices(bank)) choices.push({ id: `sf2:${i}:${id}`, label: sf2s.length > 1 ? `${stem(file.path)}: ${label}` : label });
  }
  const folders = wavFolders(pack);
  const count = folders.reduce((n, f) => n + f.count, 0);
  // (Beside an .sfz the recordings by their names are a last resort: its folders are not offered one by one.)
  const beside = choices.length > 0;
  if (count && count <= ALL_MAX) choices.push({ id: "wav", label: beside ? `録音のファイル名から(${count} 個)` : `すべての録音(${count} 個)` });
  if (!beside && (folders.length > 1 || count > ALL_MAX)) for (const f of folders) choices.push({ id: `wav:${f.folder}`, label: `${f.folder ? f.folder.split("/").slice(-2).join("/") : "(いちばん上)"}(${f.count} 個)` });
  // (A bank that does not read is only told when something else can be.)
  if (!choices.length && bad) throw bad;

  const find = finder(pack);
  const held = new Map<string, FileAudio>();
  const file = async (path: string): Promise<FileAudio> => {
    const had = held.get(path);
    if (had) return had;
    const f = find(path);
    if (!f) throw new PackError(`録音「${baseName(path)}」が見つかりません。`);
    const bytes = await f.bytes();
    let audio: FileAudio | null;
    try {
      audio = readPcm(bytes) ?? (await decode(bytes, flacRate(bytes) ?? sampleRate));
    } catch (error) {
      if (error instanceof PackError) throw error;
      throw new PackError(`録音「${baseName(path)}」は、このブラウザでは読めませんでした。`);
    }
    if (!audio.channels[0]?.length) throw new PackError(`録音「${baseName(path)}」は空です。`);
    held.set(path, audio);
    const size = (a: FileAudio) => 4 * a.channels.length * a.channels[0].length;
    for (let total = [...held.values()].reduce((n, a) => n + size(a), 0); total > HELD_MAX && held.size > 1; ) {
      const [oldest, a] = held.entries().next().value!;
      held.delete(oldest);
      total -= size(a);
    }
    return audio;
  };
  return {
    name: pack.name,
    choices,
    papers: [papers, ...banks.map((b) => b.licence && `── ${baseName(b.file.path)} の中の情報 ──\n${b.licence}`)].filter(Boolean).join("\n\n"),
    read: async (choice) => {
      const [kind, ...rest] = choice.split(":");
      const told = <T extends { notes: string[] }>(source: T): T => ({ ...source, notes: [...skipped, ...source.notes] });
      if (kind === "sfz") return { ...told(await readSfz(pack, rest.join(":"))), licence: "", read: file, bare: false };
      if (kind === "sf2") return { ...told(readSf2(banks[Number(rest[0])], rest[1])), licence: "", bare: false };
      return { drums: wavDrums(pack, choice === "wav" ? null : rest.join(":")), notes: skipped, licence: "", read: file, bare: true };
    },
  };
}

/** Drums as kits' makers shorten them. */
const SHORT: [RegExp, number][] = [[/\bht\b.*\bopen\b/i, 46], [/\bht\b/i, 42], [/\bsn\b/i, 38], [/\bcr\b/i, 49], [/\brd\b/i, 51], [/^k$/i, 36]];
const drumSaid = (label: string) => keyFromName(label) ?? SHORT.find(([re]) => re.test(label))?.[1] ?? null;

/**
 * Which key each drum goes to at first: the one it is on, the first come for each. A kit made for an electronic set
 * has other strokes of its snare on the clap's key, or a tom's rim on a tom's: one whose name says another drum than
 * the key's goes to that drum's key if it is free, else nowhere — a song's clap is not to become a snare.
 */
export function placeDrums(drums: readonly DrumSource[]): Map<string, number> {
  const out = new Map<string, number>();
  const taken = new Set<number>();
  const put = (d: DrumSource, key: number) => {
    if (taken.has(key)) return;
    taken.add(key);
    out.set(d.id, key);
  };
  const moved: [DrumSource, number][] = [];
  for (const d of drums) {
    if (d.key === null || d.key < 35 || d.key > 81) continue;
    // (A cymbal taken hold of is an effect, wherever it lies.)
    if (/choke/i.test(d.label)) continue;
    const says = drumSaid(d.label);
    const kind = drumKindOf(d.key);
    // (Side stick is a stroke of the snare, and is often called one.)
    if (says === null || drumKindOf(says) === kind || (kind === "rim" && drumKindOf(says) === "snare")) put(d, d.key);
    else moved.push([d, says]);
  }
  for (const [d, key] of moved) put(d, key);
  return out;
}

/** The most the hits of some drums take, kept (bytes). */
export function sizeOf(drums: readonly DrumSource[], strengths: (d: DrumSource) => { strengths: number; takes: number }, keep: KeepSize, sampleRate: number): number {
  return drums.reduce((n, d) => {
    const s = strengths(d);
    return n + Math.min(s.strengths, keep.strengths) * Math.min(s.takes, keep.takes) * keep.seconds * sampleRate * 8;
  }, 0);
}

export const bytesOf = (d: MadeDrum) => 4 * d.channels.length * d.channels[0].length;
/** The usual strike of a made drum. */
export const usualOf = (d: MadeDrum, sampleRate: number) => d.channels.map((c) => c.subarray(Math.round(d.start * sampleRate), Math.round(d.end * sampleRate)));

class Stopped extends Error {}

export interface ImportedDrum {
  key: number;
  label: string;
  made: MadeDrum;
}

/** The chosen drums made, as loud together as the plain drums on the same keys are. What cannot be read is told, not fatal. */
export async function makeKit(
  source: KitSource & { bare: boolean },
  picks: ReadonlyMap<string, number>,
  options: {
    keep: KeepSize;
    sampleRate: number;
    resample: (x: Float32Array, ratio: number) => Float32Array;
    /** The plain drum's level on a key (hitLevelDb). */
    plainDb: (key: number) => number;
    /** Stops here: more than a device can hold (bytes). */
    most: number;
    progress: (done: number, of: number, label: string) => void;
    stopped: () => boolean;
  },
): Promise<{ drums: ImportedDrum[]; failed: string[]; bytes: number }> {
  const chosen = source.drums.filter((d) => picks.has(d.id));
  const drums: ImportedDrum[] = [];
  const failed: string[] = [];
  let bytes = 0;
  // (The page is let draw, and 中止 be pressed.)
  let rested = performance.now();
  const pause = async () => {
    if (performance.now() - rested < 30) return;
    await new Promise((r) => setTimeout(r));
    rested = performance.now();
    if (options.stopped()) throw new Stopped();
  };
  for (const [i, d] of chosen.entries()) {
    options.progress(i, chosen.length, d.label);
    try {
      await pause();
      const made = await makeDrum(d.regions, source.read, { sampleRate: options.sampleRate, keep: options.keep, resample: options.resample, bare: source.bare, pause });
      if (!made) {
        failed.push(`${d.label}(音が入っていません)`);
        continue;
      }
      bytes += bytesOf(made);
      if (bytes > options.most) throw new RangeError(`取り込む音が大きすぎます(${Math.round(options.most / 1e6)} MB まで)。「大きさ」を小さくするか、使わない楽器を外してください。`);
      drums.push({ key: picks.get(d.id)!, label: d.label, made });
    } catch (error) {
      if (error instanceof Stopped) return { drums: [], failed, bytes: 0 };
      if (!(error instanceof PackError)) throw error;
      failed.push(`${d.label}(${error.message})`);
    }
  }
  const off = drums.map((d) => options.plainDb(d.key) - hitLevelDb(usualOf(d.made, options.sampleRate), options.sampleRate)).filter(Number.isFinite).sort((a, b) => a - b);
  if (off.length) scaleDrums(drums.map((d) => d.made), 10 ** (off[off.length >> 1] / 20));
  return { drums, failed, bytes };
}
