// SF2 (design.md 101), read from the format's published specification: one file with 16-bit recordings, instruments
// that lay them over keys and strengths, and presets made of instruments. The drum kits are, by custom, bank 128.
// Read in pieces: the tables first, then only the recordings of the hits that are kept.

import { PackError, type PackFile } from "./pack";
import type { FileAudio } from "./audioFile";
import type { DrumSource, KitSource, Region } from "./kitSource";
import { keyFromName } from "../daw/kit";

interface Sample {
  name: string;
  start: number;
  end: number;
  loopStart: number;
  loopEnd: number;
  rate: number;
  key: number;
  cents: number;
  type: number;
}
type Gens = Map<number, number>;
interface Zone {
  gens: Gens;
  /** The instrument (a preset's zone) or the sample (an instrument's) it plays; null: a zone for all the others. */
  plays: number | null;
}
interface Preset {
  name: string;
  program: number;
  bank: number;
  zones: Zone[];
}
export interface Sf2 {
  presets: Preset[];
  instruments: { name: string; zones: Zone[] }[];
  samples: Sample[];
  /** Where the 16-bit samples begin in the file (bytes), and how many there are. */
  smplAt: number;
  smplCount: number;
  licence: string;
  file: PackFile;
}

const text = (b: Uint8Array) => {
  const end = b.indexOf(0);
  return new TextDecoder("latin1").decode(end < 0 ? b : b.subarray(0, end)).trim();
};

export async function openSf2(file: PackFile): Promise<Sf2> {
  const wrong = () => new PackError(`「${file.path}」は SF2 として読めませんでした。`);
  const head = await file.bytes(0, 12);
  if (text(head.subarray(0, 4)) !== "RIFF" || text(head.subarray(8, 12)) !== "sfbk") throw wrong();
  const tables = new Map<string, Uint8Array>();
  let smplAt = 0;
  let smplCount = 0;
  const papers: string[] = [];
  for (let at = 12; at + 12 <= file.size; ) {
    const h = await file.bytes(at, at + 12);
    const size = new DataView(h.buffer).getUint32(4, true);
    const list = text(h.subarray(8, 12));
    // (The sound's list is walked by its headers: it is most of the file.)
    if (list === "sdta") {
      for (let p = at + 12; p + 8 <= at + 8 + size; ) {
        const c = await file.bytes(p, p + 8);
        const n = new DataView(c.buffer).getUint32(4, true);
        if (text(c.subarray(0, 4)) === "smpl") [smplAt, smplCount] = [p + 8, n >> 1];
        p += 8 + n + (n & 1);
      }
    } else if (list === "pdta" || list === "INFO") {
      const body = await file.bytes(at + 12, at + 8 + size);
      const v = new DataView(body.buffer);
      for (let p = 0; p + 8 <= body.length; ) {
        const id = text(body.subarray(p, p + 4));
        const n = v.getUint32(p + 4, true);
        const data = body.subarray(p + 8, p + 8 + n);
        if (list === "pdta") tables.set(id, data);
        else if (["INAM", "IENG", "ICOP", "ICMT"].includes(id) && text(data)) papers.push(`${{ INAM: "名前", IENG: "作った人", ICOP: "著作権", ICMT: "説明" }[id]}: ${text(data)}`);
        p += 8 + n + (n & 1);
      }
    }
    at += 8 + size + (size & 1);
  }
  const rows = (id: string, size: number) => {
    const t = tables.get(id);
    if (!t || !smplAt) throw wrong();
    const v = new DataView(t.buffer, t.byteOffset, t.byteLength);
    return Array.from({ length: Math.floor(t.length / size) }, (_, i) => ({ v, at: i * size, bytes: t.subarray(i * size, (i + 1) * size) }));
  };
  // (Each table ends in a row that only says where the last one's zones end.)
  const zones = (bags: string, gens: string, plays: number) => {
    const g = rows(gens, 4).map(({ v, at }) => [v.getUint16(at, true), v.getUint16(at + 2, true)] as const);
    const b = rows(bags, 4).map(({ v, at }) => v.getUint16(at, true));
    return (from: number, to: number): Zone[] =>
      Array.from({ length: Math.max(0, to - from) }, (_, i) => {
        const own = new Map<number, number>(g.slice(b[from + i], b[from + i + 1]));
        return { gens: own, plays: own.get(plays) ?? null };
      }).filter((z, i) => z.plays !== null || i === 0);
  };
  const presetZones = zones("pbag", "pgen", 41);
  const instZones = zones("ibag", "igen", 53);
  const phdr = rows("phdr", 38);
  const inst = rows("inst", 22);
  return {
    file,
    smplAt,
    smplCount,
    licence: papers.join("\n"),
    presets: phdr.slice(0, -1).map(({ v, at, bytes }, i) => ({ name: text(bytes.subarray(0, 20)), program: v.getUint16(at + 20, true), bank: v.getUint16(at + 22, true), zones: presetZones(v.getUint16(at + 24, true), phdr[i + 1].v.getUint16(phdr[i + 1].at + 24, true)) })),
    instruments: inst.slice(0, -1).map(({ v, at, bytes }, i) => ({ name: text(bytes.subarray(0, 20)), zones: instZones(v.getUint16(at + 20, true), inst[i + 1].v.getUint16(inst[i + 1].at + 20, true)) })),
    samples: rows("shdr", 46).slice(0, -1).map(({ v, at, bytes }) => ({ name: text(bytes.subarray(0, 20)), start: v.getUint32(at + 20, true), end: v.getUint32(at + 24, true), loopStart: v.getUint32(at + 28, true), loopEnd: v.getUint32(at + 32, true), rate: v.getUint32(at + 36, true), key: v.getUint8(at + 40), cents: v.getInt8(at + 41), type: v.getUint16(at + 44, true) })),
  };
}

/** The file's kits: its drum bank, or every preset when it has none. */
export function sf2Choices(sf2: Sf2): { id: string; label: string }[] {
  const all = sf2.presets.map((p, i) => ({ id: String(i), label: p.name || `音色 ${p.program}`, bank: p.bank, program: p.program }));
  const drums = all.filter((p) => p.bank === 128);
  return (drums.length ? drums : all).sort((a, b) => a.bank - b.bank || a.program - b.program).map(({ id, label }) => ({ id, label }));
}

const signed = (v: number) => (v << 16) >> 16;
const RANGES = [43, 44];
/** What a setting is where nothing says otherwise (the specification's table; the rest are 0). */
const REST: Gens = new Map([[8, 13500], [33, -12000], [34, -12000], [35, -12000], [36, -12000], [38, -12000], [46, -1], [47, -1], [56, 100], [58, -1]]);
/** These only an instrument says: a preset adds nothing to them. */
const ABSOLUTE = new Set([0, 1, 2, 3, 4, 12, 45, 46, 47, 50, 54, 57, 58]);
const seconds = (timecents: number) => (timecents <= -12000 ? 0 : 2 ** (Math.min(8000, timecents) / 1200));

/** One preset as a kit: for each key the zones of its instruments that lie over it. */
export function readSf2(sf2: Sf2, choice: string): Omit<KitSource, "licence"> {
  const preset = sf2.presets[Number(choice)];
  const drums = new Map<number, DrumSource>();
  let rom = 0;
  const split = (zones: readonly Zone[]) => ({ all: zones[0]?.plays === null ? zones[0].gens : new Map<number, number>(), each: zones.filter((z) => z.plays !== null) });
  const range = (g: Gens, base: Gens, id: number): [number, number] => {
    const v = g.get(id) ?? base.get(id) ?? 0x7f00;
    return [v & 0xff, v >> 8];
  };
  const outer = split(preset?.zones ?? []);
  for (const pz of outer.each) {
    const instrument = sf2.instruments[pz.plays!];
    if (!instrument) continue;
    const inner = split(instrument.zones);
    for (const iz of inner.each) {
      const s = sf2.samples[iz.plays!];
      if (!s) continue;
      if (s.type & 0x8000) {
        rom++;
        continue;
      }
      const [k1, k2] = [range(pz.gens, outer.all, 43), range(iz.gens, inner.all, 43)];
      const [v1, v2] = [range(pz.gens, outer.all, 44), range(iz.gens, inner.all, 44)];
      const get = (id: number) => {
        const own = iz.gens.get(id) ?? inner.all.get(id);
        const base = own === undefined ? (REST.get(id) ?? 0) : signed(own);
        return ABSOLUTE.has(id) || RANGES.includes(id) ? base : base + signed(pz.gens.get(id) ?? outer.all.get(id) ?? 0);
      };
      const low = Math.max(v1[0], v2[0]);
      const high = Math.min(v1[1], v2[1]);
      for (let key = Math.max(k1[0], k2[0]); key <= Math.min(127, k1[1], k2[1]); key++) {
        let drum = drums.get(key);
        if (!drum) drums.set(key, (drum = { id: `key${key}`, label: withoutSide(s.name) || instrument.name, key, regions: [] }));
        drum.regions.push(regionOf(s, iz.plays!, get, key, low, high));
      }
    }
  }
  return {
    drums: [...drums.values()].sort((a, b) => a.key! - b.key!).map((d) => (d.key! >= 35 && d.key! <= 81 ? d : { ...d, key: keyFromName(d.label) })),
    notes: rom ? ["サウンドカードの中の音を使う部分は、ファイルに録音が入っていないので外しました。"] : [],
    read: (id) => sampleOf(sf2, Number(id)),
  };
}

/** A recording's name without which side of a pair it is: "Snare L", "Snare(R)", "SnareL" — but not Cowbell's or Floor's last letter. */
export const withoutSide = (name: string): string => name.replace(/[\s_-]+(L|R|left|right)$|\s*\((L|R)\)$/i, "").replace(/([a-z0-9])(L|R|Left|Right)$/, "$1");

function regionOf(s: Sample, id: number, get: (gen: number) => number, key: number, low: number, high: number): Region {
  const struck = get(46) >= 0 ? get(46) : key;
  const root = get(58) >= 0 ? get(58) : s.key <= 127 ? s.key : 60;
  // (Real players give the file's attenuation four tenths of its written worth, as the first sound cards did, and kits are made to that.)
  const level = 10 ** ((-0.4 * Math.max(0, get(48))) / 200);
  const strength = get(47);
  // (Decay is the time to fall 100 dB: to the sustain level it takes its share of that.)
  const fallDb = Math.max(0, Math.min(1000, get(37))) / 10;
  const env = {
    attack: seconds(get(34)),
    hold: seconds(get(35) + (60 - struck) * get(39)),
    decay: (seconds(get(36) + (60 - struck) * get(40)) * fallDb) / 100,
    sustain: fallDb >= 100 ? 0 : 10 ** (-fallDb / 20),
  };
  const mode = get(54) & 3;
  const looped = mode === 1 || mode === 3;
  const offset = get(0) + 32768 * get(4);
  const cutoff = get(8);
  return {
    low: Math.max(low, 0),
    high,
    sample: String(id),
    offset: Math.max(0, offset),
    end: Math.max(1, s.end - s.start + get(1) + 32768 * get(12)),
    gain: (v) => level * (strength >= 0 ? strength / 127 : v) ** 2,
    pan: get(17) / 500,
    cents: (struck - root) * get(56) + 100 * get(51) + get(52) + s.cents,
    delay: seconds(get(33)),
    ...(looped ? { loop: { start: s.loopStart - s.start + get(2) + 32768 * get(45), end: s.loopEnd - s.start + get(3) + 32768 * get(50) } } : {}),
    ...(looped || env.attack > 0.001 || fallDb > 0 ? { env } : {}),
    ...(cutoff < 13500 ? { filter: { type: "low" as const, hz: 8.176 * 2 ** (cutoff / 1200), resonanceDb: Math.max(0, get(9)) / 10 } } : {}),
  };
}

async function sampleOf(sf2: Sf2, id: number): Promise<FileAudio> {
  const s = sf2.samples[id];
  const from = Math.min(sf2.smplCount, s.start);
  const bytes = await sf2.file.bytes(sf2.smplAt + 2 * from, sf2.smplAt + 2 * Math.max(from, Math.min(sf2.smplCount, s.end)));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Float32Array(bytes.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = view.getInt16(2 * i, true) / 32768;
  return { channels: [out], sampleRate: s.rate >= 1000 && s.rate <= 400_000 ? s.rate : 44100 };
}
