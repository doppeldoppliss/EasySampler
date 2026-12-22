// Small made-up kits for the importer's tests: tones written as WAV, AIFF and SF2 (no recording of anyone's).

import type { Pack } from "./pack";

export const RATE = 48000;

/** A tone that starts at once and dies away. */
export function tone(level: number, hz = 200, seconds = 0.05, rate = RATE): Float32Array {
  return Float32Array.from({ length: Math.round(seconds * rate) }, (_, i) => level * Math.cos((2 * Math.PI * hz * i) / rate) * Math.exp((-3 * i) / (seconds * rate)));
}

const ascii = (s: string) => new TextEncoder().encode(s);
export const joined = (...parts: Uint8Array[]): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
function numbers(little: boolean, ...values: [size: 1 | 2 | 4, value: number][]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(values.reduce((n, [s]) => n + s, 0));
  const v = new DataView(out.buffer);
  let at = 0;
  for (const [size, value] of values) {
    if (size === 1) v.setUint8(at, value & 0xff);
    else if (size === 2) v.setUint16(at, value & 0xffff, little);
    else v.setUint32(at, value >>> 0, little);
    at += size;
  }
  return out;
}
function chunk(id: string, data: Uint8Array, little = true): Uint8Array<ArrayBuffer> {
  return joined(ascii(id), numbers(little, [4, data.length]), data, new Uint8Array(data.length & 1));
}

/** Interleaved whole-number samples of a width. */
function pcm(channels: readonly Float32Array[], bits: number, little: boolean): Uint8Array<ArrayBuffer> {
  const width = bits / 8;
  const out = new Uint8Array(channels[0].length * channels.length * width);
  let at = 0;
  for (let i = 0; i < channels[0].length; i++) {
    for (const c of channels) {
      const value = Math.max(-(2 ** (bits - 1)), Math.min(2 ** (bits - 1) - 1, Math.round(c[i] * 2 ** (bits - 1)))) + (bits === 8 && little ? 128 : 0);
      for (let b = 0; b < width; b++) out[at + (little ? b : width - 1 - b)] = Math.floor(value / 2 ** (8 * b)) & 0xff;
      at += width;
    }
  }
  return out;
}

export function wav(channels: readonly Float32Array[], { rate = RATE, bits = 16, float = false, extensible = false } = {}): Uint8Array<ArrayBuffer> {
  const n = channels.length;
  const width = bits / 8;
  const kind = float ? 3 : 1;
  const fmt = numbers(true, [2, extensible ? 0xfffe : kind], [2, n], [4, rate], [4, rate * n * width], [2, n * width], [2, bits]);
  const more = extensible ? joined(numbers(true, [2, 22], [2, bits], [4, 0], [2, kind]), new Uint8Array(14)) : new Uint8Array(0);
  let data: Uint8Array;
  if (float) {
    data = new Uint8Array(channels[0].length * n * 4);
    const v = new DataView(data.buffer);
    channels.forEach((c, k) => c.forEach((x, i) => v.setFloat32(4 * (i * n + k), x, true)));
  } else data = pcm(channels, bits, true);
  return chunk("RIFF", joined(ascii("WAVE"), chunk("fmt ", joined(fmt, more)), chunk("LIST", ascii("INFO1")), chunk("data", data)));
}

export function aiff(channels: readonly Float32Array[], { rate = RATE, bits = 16, type = "" } = {}): Uint8Array<ArrayBuffer> {
  // (80 bits: the exponent and the mantissa with its first bit shown.)
  const e = Math.floor(Math.log2(rate));
  const ext = numbers(false, [2, 16383 + e], [4, rate * 2 ** (31 - e)], [4, 0]);
  const comm = joined(numbers(false, [2, channels.length], [4, channels[0].length], [2, bits]), ext, type ? joined(ascii(type), new Uint8Array(2)) : new Uint8Array(0));
  return chunk("FORM", joined(ascii(type ? "AIFC" : "AIFF"), chunk("COMM", comm, false), chunk("SSND", joined(new Uint8Array(8), pcm(channels, bits, type === "sowt")), false)), false);
}

/** Files in memory as a pack. */
export function packOf(files: Record<string, Uint8Array<ArrayBuffer> | string>, name = "テストの音源"): Pack {
  return {
    name,
    files: Object.entries(files).map(([path, data]) => {
      const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
      return { path, size: bytes.length, bytes: async (from = 0, to = bytes.length) => bytes.slice(from, to) };
    }),
  };
}

export type Gen = [id: number, value: number];
export const range = (low: number, high: number) => low | (high << 8);

/** An SF2 of samples, instruments (zones over samples) and presets (zones over instruments). */
export function sf2(kit: {
  samples: { name: string; data: Float32Array; rate?: number; key?: number; loop?: [number, number] }[];
  instruments: { name: string; zones: { gens: Gen[]; sample?: number }[] }[];
  presets: { name: string; bank: number; program: number; zones: { gens: Gen[]; instrument?: number }[] }[];
  info?: Record<string, string>;
}): Uint8Array<ArrayBuffer> {
  const name = (s: string) => {
    const out = new Uint8Array(20);
    out.set(ascii(s).subarray(0, 19));
    return out;
  };
  const sound: Uint8Array[] = [];
  const shdr: Uint8Array[] = [];
  let at = 0;
  for (const s of kit.samples) {
    const [a, b] = s.loop ?? [0, 0];
    shdr.push(joined(name(s.name), numbers(true, [4, at], [4, at + s.data.length], [4, at + a], [4, at + b], [4, s.rate ?? RATE], [1, s.key ?? 60], [1, 0], [2, 0], [2, 1])));
    sound.push(pcm([s.data], 16, true), new Uint8Array(92));
    at += s.data.length + 46;
  }
  shdr.push(joined(name("EOS"), new Uint8Array(26)));
  const zones = (lists: { gens: Gen[]; plays?: number }[][], link: number) => {
    const bags: Uint8Array[] = [];
    const gens: Uint8Array[] = [];
    const firsts: number[] = [];
    for (const list of lists) {
      firsts.push(bags.length);
      for (const z of list) {
        bags.push(numbers(true, [2, gens.length], [2, 0]));
        for (const [id, v] of [...z.gens, ...(z.plays === undefined ? [] : [[link, z.plays] as Gen])]) gens.push(numbers(true, [2, id], [2, v]));
      }
    }
    firsts.push(bags.length);
    bags.push(numbers(true, [2, gens.length], [2, 0]));
    gens.push(numbers(true, [2, 0], [2, 0]));
    return { bags: joined(...bags), gens: joined(...gens), firsts };
  };
  const i = zones(kit.instruments.map((x) => x.zones.map((z) => ({ gens: z.gens, plays: z.sample }))), 53);
  const p = zones(kit.presets.map((x) => x.zones.map((z) => ({ gens: z.gens, plays: z.instrument }))), 41);
  const inst = [...kit.instruments, { name: "EOI" }].map((x, n) => joined(name(x.name), numbers(true, [2, i.firsts[n]])));
  const phdr = [...kit.presets, { name: "EOP", bank: 0, program: 0 }].map((x, n) => joined(name(x.name), numbers(true, [2, x.program], [2, x.bank], [2, p.firsts[n]], [4, 0], [4, 0], [4, 0])));
  const list = (id: string, ...parts: Uint8Array[]) => chunk("LIST", joined(ascii(id), ...parts));
  return chunk(
    "RIFF",
    joined(
      ascii("sfbk"),
      list("INFO", chunk("ifil", numbers(true, [2, 2], [2, 1])), ...Object.entries(kit.info ?? {}).map(([id, s]) => chunk(id, joined(ascii(s), new Uint8Array(1))))),
      list("sdta", chunk("smpl", joined(...sound))),
      list("pdta", chunk("phdr", joined(...phdr)), chunk("pbag", p.bags), chunk("pmod", new Uint8Array(10)), chunk("pgen", p.gens), chunk("inst", joined(...inst)), chunk("ibag", i.bags), chunk("imod", new Uint8Array(10)), chunk("igen", i.gens), chunk("shdr", joined(...shdr))),
    ),
  );
}
