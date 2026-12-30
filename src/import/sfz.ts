// SFZ (design.md 101), read from the format's public description (sfzformat.com): a text that says which recordings
// sound for which key, strength and turn. Headers hand their settings down — global, master, group, region — and a
// kit is often spread over many files (#include) with its names made of variables (#define).
// Controllers stand where the kit sets them (set_ccN): a microphone it turns off is off, its hi-hat pedal is where
// it leaves it. What only makes sense while playing (release sounds, keyswitches not chosen) is left out.

import { baseName, isAudioPath, stem, textOf, type Pack, type PackFile } from "./pack";
import type { DrumSource, KitSource, Region } from "./kitSource";
import type { Envelope } from "./shape";
import { keyFromName } from "../daw/kit";

type Ops = Map<string, string>;
interface Header {
  name: string;
  ops: Ops;
}

const FILES_MAX = 4000;

/** The kits a pack's .sfz files are: those no other one includes, the ones nearest the top first. */
export async function sfzChoices(pack: Pack): Promise<{ id: string; label: string }[]> {
  const all = pack.files.filter((f) => /\.sfz$/i.test(f.path)).slice(0, FILES_MAX);
  if (all.length <= 1) return all.map((f) => ({ id: f.path, label: stem(f.path) }));
  const included = new Set<string>();
  for (const f of all) for (const m of textOf(await f.bytes()).matchAll(/#include\s+"([^"]+)"/g)) included.add(baseName(m[1].replaceAll("\\", "/")).toLowerCase());
  const own = all.filter((f) => !included.has(baseName(f.path).toLowerCase()));
  const depth = (f: PackFile) => f.path.split("/").length;
  const list = (own.length ? own : all).sort((a, b) => depth(a) - depth(b) || a.path.localeCompare(b.path, "en", { numeric: true }));
  const names = list.map((f) => stem(f.path));
  // (Two of a name: told apart by the folder.)
  return list.map((f, i) => ({ id: f.path, label: names.indexOf(names[i]) === names.lastIndexOf(names[i]) ? names[i] : f.path.split("/").slice(-2).join("/") }));
}

/** Finds a pack's file by a path written in an .sfz: from its folder, in any case, and as another kind of audio when that kind is not there. */
export function finder(pack: Pack): (path: string) => PackFile | undefined {
  const plain = (path: string) => {
    const parts: string[] = [];
    for (const p of path.replaceAll("\\", "/").split("/")) {
      if (p === "..") parts.pop();
      else if (p && p !== ".") parts.push(p);
    }
    return parts.join("/").toLowerCase();
  };
  // (A zip's own paths too: some begin with "./".)
  const byPath = new Map(pack.files.map((f) => [plain(f.path), f]));
  const byStem = new Map(pack.files.filter((f) => isAudioPath(f.path)).map((f) => [plain(f.path).replace(/\.[^.]*$/, ""), f]));
  return (path) => {
    const at = plain(path);
    return byPath.get(at) ?? (isAudioPath(at) ? byStem.get(at.replace(/\.[^.]*$/, "")) : undefined);
  };
}

/** The text of an .sfz with what it includes in place and its variables written out, as headers with their settings. */
export async function readHeaders(main: string, find: (path: string) => PackFile | undefined): Promise<{ headers: Header[]; missing: string[] }> {
  const root = main.includes("/") ? main.slice(0, main.lastIndexOf("/") + 1) : "";
  const vars = new Map<string, string>();
  const headers: Header[] = [];
  const missing: string[] = [];
  const texts = new Map<string, string>();
  let names: string[] = [];
  let now: Header | null = null;
  // (A variable's name ends where a longer one would not be known: $KICKkey with $KICK defined is $KICK and "key".)
  const written = (line: string) => (line.includes("$") ? line.replace(/\$[A-Za-z0-9_]+/g, (word) => {
    const name = names.find((n) => word.startsWith(n));
    return name ? vars.get(name)! + word.slice(name.length) : word;
  }) : line);
  const take = (line: string) => {
    for (const m of line.matchAll(/<([a-z_]+)>|([A-Za-z0-9_]+)=((?:(?!\s+[A-Za-z0-9_]+=|\s*<[a-z_]+>).)*)/g)) {
      if (m[1]) headers.push((now = { name: m[1], ops: new Map() }));
      else now?.ops.set(m[2], m[3].trim());
    }
  };
  const open = async (path: string, depth: number): Promise<void> => {
    const file = find(path);
    if (!file || depth > 20) return void missing.push(path);
    let text = texts.get(file.path);
    if (text === undefined) texts.set(file.path, (text = textOf(await file.bytes()).replace(/\/\*[\s\S]*?\*\//g, " ")));
    for (const raw of text.split(/\r\n|\n|\r/)) {
      const line = raw.replace(/(^|\s)\/\/.*$/, "$1");
      let from = 0;
      for (const m of line.matchAll(/#include\s+"([^"]+)"|#define\s+(\$[A-Za-z0-9_]+)\s+(\S+)/g)) {
        take(written(line.slice(from, m.index)));
        from = m.index + m[0].length;
        if (m[1]) await open(root + written(m[1]), depth + 1);
        else {
          vars.set(m[2], written(m[3]));
          names = [...vars.keys()].sort((a, b) => b.length - a.length);
        }
      }
      take(written(line.slice(from)));
    }
  };
  await open(main, 0);
  return { headers, missing };
}

const NOTES: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };
/** A key as an .sfz writes it: a number, or a name (c4 = 60). */
export function noteOf(text: string | undefined): number | null {
  if (text === undefined) return null;
  if (/^-?\d+$/.test(text)) return Number(text);
  const m = /^([a-g])([#b♯♭]?)(-?\d+)$/i.exec(text);
  if (!m) return null;
  return NOTES[m[1].toLowerCase()] + (m[2] === "#" || m[2] === "♯" ? 1 : m[2] ? -1 : 0) + (Number(m[3]) + 1) * 12;
}

/** The format's own curves (a controller's 0–1 to what it does), by number; a kit's are from 7 on. */
const CURVES: readonly ((x: number) => number)[] = [(x) => x, (x) => 2 * x - 1, (x) => 1 - x, (x) => 1 - 2 * x, (x) => x * x, (x) => Math.sqrt(x), (x) => Math.sqrt(1 - x)];

/** Straight lines between points, `first` and `last` at the ends where none are given. */
function through(points: ReadonlyMap<number, number>, first: number, last: number): (x: number) => number {
  const all = new Map([[0, first], [127, last], ...points]);
  const at = [...all.keys()].sort((a, b) => a - b);
  return (x) => {
    const v = Math.max(0, Math.min(127, x * 127));
    const i = Math.max(1, at.findIndex((p) => p >= v));
    const t = (v - at[i - 1]) / (at[i] - at[i - 1]);
    return all.get(at[i - 1])! * (1 - t) + all.get(at[i])! * t;
  };
}

/** An .sfz of a pack as a kit. */
export async function readSfz(pack: Pack, main: string): Promise<Omit<KitSource, "read" | "licence">> {
  const find = finder(pack);
  const root = main.includes("/") ? main.slice(0, main.lastIndexOf("/") + 1) : "";
  const { headers, missing } = await readHeaders(main, find);
  // The controllers and the curves hold for the whole kit, wherever in it they are set.
  const cc = new Map<number, number>([[7, 100], [10, 64], [11, 127]]);
  const curves = new Map<number, (x: number) => number>(CURVES.map((c, i) => [i, c]));
  let switched: number | null = null;
  for (const { name, ops } of headers) {
    for (const [k, v] of ops) {
      const m = name === "control" ? /^set_(hd)?cc(\d+)$/.exec(k) : null;
      if (m) cc.set(Number(m[2]), m[1] ? Number(v) * 127 : Number(v));
      if (k === "sw_default") switched = noteOf(v);
    }
    if (name === "curve") {
      const points = new Map([...ops].flatMap(([k, v]): [number, number][] => (/^v\d+$/.test(k) ? [[Number(k.slice(1)), Number(v)]] : [])));
      const index = Number(ops.get("curve_index"));
      if (index >= CURVES.length) curves.set(index, through(points, 0, 1));
    }
  }

  const lost = new Set<string>();
  let made = 0;
  const pedalled = new Set<number>();
  /** The kit's drums as the controllers stand. */
  const pass = (cc: ReadonlyMap<number, number>): Map<number, DrumSource> => {
    const levels: Record<string, Ops> = { global: new Map(), master: new Map(), group: new Map() };
    let path = "";
    let shift = 0;
    const drums = new Map<number, DrumSource>();
    for (const { name, ops } of headers) {
      if (name === "control") {
        path = ops.get("default_path") ?? "";
        shift = Number(ops.get("note_offset") ?? 0) + 12 * Number(ops.get("octave_offset") ?? 0);
      } else if (name === "global") Object.assign(levels, { global: ops, master: new Map(), group: new Map() });
      else if (name === "master") Object.assign(levels, { master: ops, group: new Map() });
      else if (name === "group") levels.group = ops;
      else if (name === "region") {
        const all: Ops = new Map();
        for (const level of [levels.global, levels.master, levels.group, ops]) {
          // (`key` is all three at once: it goes over a range handed down from further out.)
          if (noteOf(level.get("key")) !== null) for (const k of ["lokey", "hikey", "pitch_keycenter"]) all.delete(k);
          for (const [k, v] of level) all.set(k, v);
        }
        const region = regionOf(all, cc, curves, switched);
        if (!region) continue;
        const file = find(root + path + region.sample) ?? find(root + region.sample);
        if (!file) {
          lost.add(region.sample);
          continue;
        }
        made++;
        const pedal = [...all.keys()].some((k) => PEDAL.test(k));
        for (let key = region.lowKey + shift; key <= region.highKey + shift; key++) {
          if (key < 0 || key > 127) continue;
          if (pedal) pedalled.add(key);
          let drum = drums.get(key);
          if (!drum) drums.set(key, (drum = { id: `key${key}`, label: [all.get("master_label"), all.get("group_label")].filter(Boolean).join(" "), key, regions: [] }));
          drum.regions.push({ ...region.region, sample: file.path, cents: region.region.cents + (key - shift - region.center) * region.track });
        }
      }
    }
    return drums;
  };
  const found = [...pass(cc).values()].map(named);
  // A hi-hat that opens with the pedal is two drums here, for the kit has a key for each: the pedal down (by custom
  // at 127), and up.
  if (/cc4\b/.test(headers.flatMap((h) => [...h.ops.keys()]).join(" "))) {
    const [up, down] = [0, 127].map((v) => pass(new Map([...cc, [4, v]])));
    for (const key of pedalled) {
      const [open, closed] = [up, down].map((drums) => drums.get(key)).map((d) => d && named(d));
      if (!open || !closed || open.regions.map((r) => r.sample).join() === closed.regions.map((r) => r.sample).join()) continue;
      const at = found.findIndex((d) => d.id === `key${key}`);
      const hat = key === 42 || key === 46;
      // (Some kits have the pedal the other way round: their recordings' names tell.)
      const swapped = (OPEN.test(closed.label) && !OPEN.test(open.label)) || (CLOSED.test(open.label) && !CLOSED.test(closed.label));
      const [shut, wide] = swapped ? [open, closed] : [closed, open];
      const both = [
        { ...shut, id: `key${key}shut`, label: `${shut.label}(閉じた音)`, key: hat ? 42 : shut.key },
        { ...wide, id: `key${key}wide`, label: `${wide.label}(開いた音)`, key: hat ? 46 : null },
      ];
      if (at < 0) found.push(...both);
      else found.splice(at, 1, ...both);
    }
  }
  const notes: string[] = [];
  if (missing.length) notes.push(`読み込む先のファイルが見つかりません: ${missing.slice(0, 3).map(baseName).join("、")}${missing.length > 3 ? ` ほか ${missing.length - 3} 個` : ""}`);
  if (lost.size) notes.push(`録音が見つからないものが ${lost.size} 個あります(${[...lost].slice(0, 2).map((p) => baseName(p.replaceAll("\\", "/"))).join("、")} など)。${made ? "" : ".sfz と録音の入ったフォルダを、まとめて選んでください。"}`);
  return { drums: found.sort((a, b) => (a.key ?? 128) - (b.key ?? 128) || Number(a.id !== `key${a.key}`) - Number(b.id !== `key${b.key}`)), notes };
}

/** Words in a recording's name that say which of a drum's it is, not which drum. */
const MARK = /^((vl|vel|v|rr|r|take|layer|lyr|dyn|mic)?\d*|p+|m[pf]|f+|soft|hard|medium|mic|close|room|oh|overheads?|left|right|l|r)$/i;

/** What the names of a drum's recordings have in common: kickmic_snare_vl1, ohmic_snare_vl2 … → snare. */
function commonName(paths: readonly string[]): string {
  const names = [...new Set(paths)].map((p) => stem(p).split(/[\s_\-.]+/).filter(Boolean));
  const words = names[0].filter((w) => !MARK.test(w));
  const shared = words.filter((w) => names.every((n) => n.includes(w)));
  return (shared.length ? shared : words).join(" ") || stem(paths[0]);
}

/** Its name where the kit gives none; a drum outside the drum keys goes where its name says. */
const named = (d: DrumSource): DrumSource => {
  const label = d.label || commonName(d.regions.map((r) => r.sample));
  return { ...d, label, key: d.key! >= 35 && d.key! <= 81 ? d.key : keyFromName(label) };
};

/** What a hat's name says of it; and a setting that turns with its pedal (controller 4). */
const OPEN = /open|\bop\b/i;
const CLOSED = /\b(cl|closed?|tight)\b/i;
const PEDAL = /^((lo|hi)(hd)?cc4|xf(in|out)_(lo|hi)cc4)$/;

interface SfzRegion {
  region: Omit<Region, "sample">;
  sample: string;
  lowKey: number;
  highKey: number;
  center: number;
  /** Cents per key away from `center`. */
  track: number;
}

/** One region with its settings handed down, as the controllers stand; null when a struck key does not sound it. */
function regionOf(ops: Ops, cc: ReadonlyMap<number, number>, curves: ReadonlyMap<number, (x: number) => number>, switched: number | null): SfzRegion | null {
  const num = (k: string, d: number) => {
    const v = Number(ops.get(k));
    return ops.has(k) && Number.isFinite(v) ? v : d;
  };
  const sample = ops.get("sample") ?? "";
  if (!sample || sample.startsWith("*") || num("end", 0) < 0) return null;
  if (!["attack", "first"].includes(ops.get("trigger") ?? "attack")) return null;
  if (num("lochan", 1) > 10 || num("hichan", 16) < 1) return null;
  const last = noteOf(ops.get("sw_last"));
  if (last !== null && switched !== null && last !== switched) return null;
  const key = noteOf(ops.get("key"));
  const lowKey = noteOf(ops.get("lokey")) ?? key ?? 0;
  const highKey = noteOf(ops.get("hikey")) ?? key ?? 127;
  if (highKey < 0 || (key === null && !ops.has("lokey") && !ops.has("hikey"))) return null;

  // What the controllers do, each where the kit leaves it.
  const at = (n: number) => (cc.get(n) ?? 0) / 127;
  let volume = num("volume", 0) + num("global_volume", 0) + num("master_volume", 0) + num("group_volume", 0);
  let amplitude = (num("amplitude", 100) * num("global_amplitude", 100) * num("master_amplitude", 100) * num("group_amplitude", 100)) / 1e8;
  let pan = num("pan", 0);
  let width = num("width", 100);
  let cents = num("tune", num("pitch", 0)) + num("group_tune", 0) + num("master_tune", 0) + num("global_tune", 0) + 100 * num("transpose", 0);
  for (const [k, v] of ops) {
    const range = /^(lo|hi|on_lo|on_hi|start_lo|start_hi)(hd)?cc(\d+)$/.exec(k);
    if (range) {
      const [, side, fine, n] = range;
      // (Struck by a controller, not by a key. Those from 128 on are not controllers: the strike's own numbers.)
      if (side.startsWith("on") || side.startsWith("start")) return null;
      if (Number(n) > 127) continue;
      const value = (cc.get(Number(n)) ?? 0) / (fine ? 127 : 1);
      if (side === "lo" ? value < Number(v) : value > Number(v) + (fine ? 0 : 0.999)) return null;
      continue;
    }
    const by = /^(volume|gain|amplitude|pan|width|tune|pitch)_(?:on)?cc(\d+)$/.exec(k);
    if (!by || Number(by[2]) > 127) continue;
    const curve = curves.get(num(`${by[1]}_curvecc${by[2]}`, 0)) ?? CURVES[0];
    const moved = Number(v) * curve(at(Number(by[2])));
    if (!Number.isFinite(moved)) continue;
    if (by[1] === "volume" || by[1] === "gain") volume += moved;
    else if (by[1] === "amplitude") amplitude *= moved / 100;
    else if (by[1] === "pan") pan += moved;
    else if (by[1] === "width") width += moved;
    else cents += moved;
  }
  const fades: ((velocity: number) => number)[] = [];
  const power = (kind: string) => (ops.get(kind) === "gain" ? (x: number) => x : Math.sqrt);
  const ramp = (x: number, from: number, to: number) => (to <= from ? (x >= to ? 1 : 0) : Math.max(0, Math.min(1, (x - from) / (to - from))));
  if (ops.has("xfin_lovel") || ops.has("xfin_hivel")) fades.push((v) => power("xf_velcurve")(ramp(v * 127, num("xfin_lovel", 0), num("xfin_hivel", 0))));
  if (ops.has("xfout_lovel") || ops.has("xfout_hivel")) fades.push((v) => power("xf_velcurve")(1 - ramp(v * 127, num("xfout_lovel", 127), num("xfout_hivel", 127))));
  for (const k of ops.keys()) {
    const m = /^xf(in|out)_hicc(\d+)$/.exec(k);
    if (!m || Number(m[2]) > 127) continue;
    const r = ramp(at(Number(m[2])) * 127, num(`xf${m[1]}_locc${m[2]}`, 0), num(k, 0));
    amplitude *= power("xf_cccurve")(m[1] === "in" ? r : 1 - r);
  }

  const points = new Map([...ops].flatMap(([k, v]): [number, number][] => (/^amp_velcurve_\d+$/.test(k) ? [[Number(k.slice(13)), Number(v)]] : [])));
  const curve = points.size ? through(points, 0, 1) : (v: number) => v * v;
  const track = Math.max(-1, Math.min(1, num("amp_veltrack", 100) / 100));
  const level = amplitude * 10 ** (volume / 20) * (["invert"].includes(ops.get("phase") ?? "") ? -1 : 1);
  const gain = (v: number) => level * fades.reduce((g, f) => g * f(v), 1) * (track >= 0 ? 1 - track * (1 - curve(v)) : 1 + track * curve(v));

  const env: Envelope = { attack: num("ampeg_attack", 0), hold: num("ampeg_hold", 0), decay: num("ampeg_decay", 0), sustain: Math.max(0, Math.min(1, num("ampeg_sustain", 100) / 100)) };
  const shaped = env.attack > 0 || (env.sustain < 1 && env.decay > 0);
  const cutoff = num("cutoff", 0);
  const type = ops.get("fil_type") ?? "lpf_2p";
  const of = Math.max(1, Math.round(num("seq_length", 1)));
  const rand: [number, number] = [num("lorand", 0), num("hirand", 1)];
  const center = noteOf(ops.get("pitch_keycenter")) ?? key ?? 60;
  return {
    sample,
    lowKey,
    highKey,
    center,
    track: num("pitch_keytrack", 100),
    region: {
      low: num("lovel", 0),
      high: num("hivel", 127),
      ...(of > 1 ? { seq: { at: Math.round(num("seq_position", 1)), of } } : {}),
      ...(rand[0] > 0 || rand[1] < 1 ? { rand } : {}),
      offset: num("offset", 0),
      // (`end` is the last frame played.)
      end: ops.has("end") ? num("end", 0) + 1 : 0,
      gain,
      ...(fades.length ? { edges: ["xfin_lovel", "xfin_hivel", "xfout_lovel", "xfout_hivel"].flatMap((k) => (ops.has(k) ? [num(k, 0)] : [])) } : {}),
      pan: pan / 100,
      width: width / 100,
      cents,
      delay: Math.max(0, num("delay", 0)),
      reverse: ops.get("direction") === "reverse",
      ...(shaped ? { env } : {}),
      ...(cutoff > 0 && /^(lpf|hpf)_/.test(type) ? { filter: { type: type.startsWith("lpf") ? ("low" as const) : ("high" as const), hz: cutoff, resonanceDb: num("resonance", 0) } } : {}),
    },
  };
}
