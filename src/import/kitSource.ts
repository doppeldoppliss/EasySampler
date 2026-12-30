// A drum kit of another product as the importer sees it, whatever its format (design.md 101): drums, each a list of
// regions — a recording that sounds for some strengths, on some turns, together with others (its microphones). A
// format's reader makes the regions; what is common to all is here: which regions sound together, sorted into
// strengths and takes, and each strike mixed down to the one stereo hit a kit key plays.
//
// How loud: in the kit's own player a strike of strength v plays its recording at the region's gain for v. Here the
// engine multiplies a hit by v itself, so each strength is written at its player's gain at the middle of its range,
// over that middle — a soft strike, recorded soft already, is not made softer twice.

import type { Strike } from "../daw/kit";
import type { FileAudio } from "./audioFile";
import { filtered, type Envelope, type Filter } from "./shape";

export interface Region {
  /** The strengths it sounds for (MIDI velocities, both ends in). */
  low: number;
  high: number;
  /** Its turn among strikes: `at` (from 1) of every `of`. */
  seq?: { at: number; of: number };
  /** Sounds when a number drawn for the strike (0–1) falls from [0] up to [1]. */
  rand?: [number, number];
  /** The recording (as the source's `read` knows it), and the part of it (its own frames; end 0: to its end). */
  sample: string;
  offset?: number;
  end?: number;
  /** Strengths (MIDI) between which it is faded in or out: what sounds together changes there. */
  edges?: number[];
  /** How loud at a strength (0–1), as an amplitude. */
  gain: (velocity: number) => number;
  /** −1 … 1, and how wide a stereo recording stays (1 = as it is, 0 = both sides together). */
  pan: number;
  width?: number;
  cents: number;
  /** Seconds it comes later. */
  delay?: number;
  reverse?: boolean;
  /** Played round and round (its own frames) while its envelope lasts. */
  loop?: { start: number; end: number };
  env?: Envelope;
  filter?: Filter;
}

export interface DrumSource {
  id: string;
  /** What it is called in the kit. */
  label: string;
  /** The GM key it is for, as the kit or its name says; null: not known. */
  key: number | null;
  regions: Region[];
}

export interface KitSource {
  drums: DrumSource[];
  /** What the kit says of its use, in its own fields. */
  licence: string;
  /** What was left out in reading it, in words for the page. */
  notes: string[];
  read(sample: string): Promise<FileAudio>;
}

/** How much of a kit is kept: strengths, takes of each, and the longest a hit rings (seconds). */
export interface KeepSize {
  strengths: number;
  takes: number;
  seconds: number;
}

// ---------------------------------------------------------------- strengths and takes

export interface Strength {
  low: number;
  high: number;
  /** For each take, the regions that sound together. */
  takes: Region[][];
}

/** The most takes looked for at one strength. */
const TURNS_MAX = 64;
const USUAL = 0.8 * 127;
/** A region quieter than this at a strength is not in it (a layer faded out, a microphone turned off). */
const UNHEARD = 1e-4;

/** A drum's regions as strengths, soft to hard, each with its takes. */
export function strengthsOf(regions: readonly Region[]): Strength[] {
  const edges = new Set<number>([1, 128]);
  for (const r of regions) {
    edges.add(Math.max(1, r.low));
    edges.add(Math.min(128, r.high + 1));
    for (const e of r.edges ?? []) edges.add(Math.max(1, Math.min(128, Math.round(e))));
  }
  const at = [...edges].sort((a, b) => a - b);
  const out: Strength[] = [];
  const ids = new Map(regions.map((r, i) => [r, i]));
  const sign = (s: Strength) => s.takes.map((t) => t.map((r) => ids.get(r)).join()).join(";");
  for (let i = 0; i + 1 < at.length; i++) {
    const low = at[i];
    const high = at[i + 1] - 1;
    const mid = (low + high) / 2;
    const here = regions.filter((r) => r.low <= mid && r.high >= mid && Math.abs(r.gain(mid / 127)) > UNHEARD);
    if (!here.length) continue;
    const strength = { low, high, takes: takesOf(here) };
    const before = out.at(-1);
    if (before && before.high === low - 1 && sign(before) === sign(strength)) before.high = high;
    else out.push(strength);
  }
  return out;
}

/** What sounds on each turn: every turn of the sequences with every part of the draw, the same set only once. */
function takesOf(here: readonly Region[]): Region[][] {
  const turns = [...new Set(here.map((r) => r.seq?.of ?? 1))].reduce((a, b) => (a * b) / gcd(a, b), 1);
  const cuts = [...new Set([0, 1, ...here.flatMap((r) => r.rand ?? [])])].filter((x) => x >= 0 && x <= 1).sort((a, b) => a - b);
  const draws = cuts.slice(1).map((c, i) => (c + cuts[i]) / 2);
  const seen = new Set<string>();
  const takes: Region[][] = [];
  for (const draw of draws) {
    for (let turn = 0; turn < Math.min(turns, TURNS_MAX) && takes.length < TURNS_MAX; turn++) {
      const set = here.filter((r) => (!r.seq || turn % r.seq.of === r.seq.at - 1) && (!r.rand || (draw >= r.rand[0] && draw < r.rand[1])));
      const id = set.map((r) => here.indexOf(r)).join();
      if (!set.length || seen.has(id)) continue;
      seen.add(id);
      takes.push(set);
    }
  }
  return takes;
}
const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

/** The strengths kept, when there are more than `most`: spread over them all, the usual one always. */
export function thin(strengths: readonly Strength[], most: number): Strength[] {
  if (strengths.length <= most) return [...strengths];
  const usual = usualOf(strengths);
  if (most <= 1) return [strengths[usual]];
  const picked = Array.from({ length: most }, (_, i) => Math.round((i * (strengths.length - 1)) / (most - 1)));
  if (!picked.includes(usual)) picked[picked.reduce((best, p, i) => (Math.abs(p - usual) < Math.abs(picked[best] - usual) ? i : best), 0)] = usual;
  return [...new Set(picked)].sort((a, b) => a - b).map((i) => strengths[i]);
}

/** Which of the strengths the usual one (80%) falls in: the hardest that begins at or under it. */
const usualOf = (strengths: readonly Strength[]) => Math.max(0, strengths.findLastIndex((s) => s.low <= USUAL));
/** Where a strength's loudness is taken: the usual strength (80%) in the one it falls in, else the middle. */
const middle = (s: Strength) => (s.low <= USUAL && s.high + 1 > USUAL ? USUAL : (s.low + s.high) / 2) / 127;

// ---------------------------------------------------------------- a drum made

/** A drum as the kit keeps it: one recording with all its strikes in it. */
export interface MadeDrum {
  channels: Float32Array[];
  /** The usual strike's part of it (seconds); the strikes, when there is more than one. */
  start: number;
  end: number;
  strikes?: Strike[];
  strengths: number;
  /** The most takes a strength has. */
  takes: number;
}

/** Quiet before a strike, so the 2 ms a recording is faded in over fall on silence and not on the attack. */
const LEAD_SEC = 0.002;
/** A hit is over once it stays this far under its peak (−60 dB). */
const OVER = 0.001;

export interface MakeOptions {
  sampleRate: number;
  keep: KeepSize;
  resample: (x: Float32Array, ratio: number) => Float32Array;
  /** Whether the recordings carry their strengths' loudness themselves (files with no player to say so): told from their peaks. */
  bare?: boolean;
  /** Called between strikes: a large kit takes a while, and the page is to go on. */
  pause?: () => Promise<void>;
}

/** A drum's strikes mixed down and put one after another, or null when nothing of it sounds. */
export async function makeDrum(regions: readonly Region[], read: (sample: string) => Promise<FileAudio>, options: MakeOptions): Promise<MadeDrum | null> {
  const { sampleRate, keep } = options;
  const made: { strength: Strength; hits: Float32Array[][]; peak: number }[] = [];
  for (const strength of thin(strengthsOf(regions), keep.strengths)) {
    const hits: Float32Array[][] = [];
    for (const take of strength.takes.slice(0, keep.takes)) {
      await options.pause?.();
      const hit = await struck(take, middle(strength), read, options);
      if (hit) hits.push(hit);
    }
    if (hits.length) made.push({ strength, hits, peak: Math.max(...hits.map(peakOf)) });
  }
  if (!made.length) return null;
  // (Files alone: soft strikes recorded soft are left as they are; all recorded — or brought — to one level, the
  // strength is to make the difference, as a sampler's usual curve does.)
  const level = options.bare && made.length > 1 && made[0].peak > 0.7 * made[made.length - 1].peak;
  const scaleOf = (s: Strength) => (options.bare ? (made.length === 1 ? 1 : level ? middle(s) : 1 / middle(s)) : 1 / middle(s));

  const all = made.flatMap((m) => m.hits);
  const mono = all.every(([l, r]) => sameSides(l, r));
  const lead = Math.round(LEAD_SEC * sampleRate);
  const total = all.reduce((n, [l]) => n + lead + l.length, 0);
  const channels = Array.from({ length: mono ? 1 : 2 }, () => new Float32Array(total));
  let at = 0;
  const strikes = made.map(({ strength, hits }, i): Strike => {
    const scale = scaleOf(strength);
    // (Strengths left out between two kept: each takes the half nearer to it.)
    const before = made[i - 1]?.strength;
    const from = !before ? 0 : before.high + 1 >= strength.low ? (strength.low - 0.5) / 127 : (middle(before) + middle(strength)) / 2;
    return {
      from,
      takes: hits.map((hit) => {
        const start = at / sampleRate;
        at += lead;
        channels.forEach((out, c) => {
          for (let n = 0; n < hit[c].length; n++) out[at + n] = hit[c][n] * scale;
        });
        at += hit[0].length;
        return { start, end: at / sampleRate };
      }),
    };
  });
  const usual = strikes[Math.max(0, strikes.findLastIndex((s) => s.from <= 0.8))].takes[0];
  const many = all.length > 1;
  return { channels, ...usual, ...(many ? { strikes } : {}), strengths: made.length, takes: Math.max(...made.map((m) => m.hits.length)) };
}

/**
 * Regions that sound together, as one stereo hit at a strength. Everything is done at the rate the recordings are
 * read at (their own, times how fast they play), and those of one rate — a strike's microphones — are brought to the
 * kit's rate together, after what is silent has been cut off: that is most of the work.
 */
async function struck(regions: readonly Region[], velocity: number, read: (sample: string) => Promise<FileAudio>, { sampleRate, keep, resample }: MakeOptions): Promise<Float32Array[] | null> {
  // (Room before a hit in its file, and for what is cut off again at its end.)
  const longest = keep.seconds + 1;
  const byRate = new Map<number, { sides: Float32Array[]; at: number }[]>();
  for (const r of regions) {
    if ((r.delay ?? 0) >= keep.seconds) continue; // (after all that is kept of a hit)
    const audio = await read(r.sample);
    // (Within reason: a damaged file can ask for a hundred million samples a second.)
    const rate = Math.max(sampleRate / 64, Math.min(sampleRate * 16, audio.sampleRate * 2 ** (r.cents / 1200)));
    const most = Math.ceil(longest * rate);
    const from = Math.min(audio.channels[0].length, r.offset ?? 0);
    const to = r.end ? Math.min(audio.channels[0].length, r.end) : audio.channels[0].length;
    if (to <= from) continue;
    const gain = r.gain(velocity);
    const sides = audio.channels.slice(0, 2).map((x) => {
      const y = r.loop && r.env ? looped(x, from, r.loop, most) : r.reverse ? x.slice(Math.max(from, to - most), to).reverse() : x.slice(from, Math.min(to, from + most));
      if (r.filter) filtered(y, r.filter, rate);
      if (r.env) enveloped(y, r.env, rate);
      for (let i = 0; i < y.length; i++) y[i] *= gain;
      return y;
    });
    const part = { sides: placed(sides, r.pan, r.width ?? 1), at: Math.round((r.delay ?? 0) * rate) };
    const same = Math.round(rate * 1000) / 1000;
    byRate.set(same, [...(byRate.get(same) ?? []), part]);
  }
  const brought = (hit: readonly Float32Array[], rate: number): Float32Array[] => {
    if (Math.abs(rate / sampleRate - 1) < 1e-6) return [...hit];
    const left = resample(hit[0], sampleRate / rate);
    return [left, sameSides(hit[0], hit[1]) ? left.slice() : resample(hit[1], sampleRate / rate)];
  };
  if (byRate.size === 1) {
    const [[rate, parts]] = byRate;
    const hit = trimmed(summed(parts), rate, keep.seconds);
    return hit && brought(hit, rate);
  }
  return trimmed(summed([...byRate].map(([rate, parts]) => ({ sides: brought(summed(parts), rate), at: 0 }))), sampleRate, keep.seconds);
}

function summed(parts: readonly { sides: Float32Array[]; at: number }[]): Float32Array[] {
  const length = Math.max(1, ...parts.map((p) => p.at + p.sides[0].length));
  return [0, 1].map((c) => {
    const out = new Float32Array(length);
    for (const { sides, at } of parts) for (let i = 0; i < sides[c].length; i++) out[at + i] += sides[c][i];
    return out;
  });
}

/** A recording that goes round and round between two points from where it first reaches the second. */
function looped(x: Float32Array, from: number, loop: { start: number; end: number }, frames: number): Float32Array {
  const end = Math.min(x.length, loop.end);
  const size = end - loop.start;
  if (size < 2 || loop.start < 0) return x.slice(from);
  const out = new Float32Array(frames);
  for (let i = 0, at = from; i < frames; i++, at++) {
    if (at >= end) at -= size;
    out[i] = x[at];
  }
  return out;
}

function enveloped(x: Float32Array, env: Envelope, sampleRate: number): void {
  const attack = env.attack * sampleRate;
  const hold = attack + env.hold * sampleRate;
  const decay = Math.max(1, env.decay * sampleRate);
  // (It falls evenly in dB; to silence is to −100, as SF2 has it.)
  const floor = Math.max(env.sustain, 1e-5);
  const step = Math.log(floor) / decay;
  for (let i = 0; i < x.length; i++) {
    if (i < attack) x[i] *= i / attack;
    else if (i > hold) x[i] *= i - hold >= decay ? env.sustain : Math.exp(step * (i - hold));
  }
}

/** A recording put in its place between the sides: one channel at equal power, two by turning the far side down. */
function placed(sides: Float32Array[], pan: number, width: number): Float32Array[] {
  const p = Math.max(-1, Math.min(1, pan));
  if (sides.length === 1) {
    const l = Math.cos(((p + 1) * Math.PI) / 4);
    const r = Math.sin(((p + 1) * Math.PI) / 4);
    return [sides[0].map((v) => v * l), sides[0].map((v) => v * r)];
  }
  const near = (1 + width) / 2;
  const far = (1 - width) / 2;
  const gl = Math.min(1, 1 - p);
  const gr = Math.min(1, 1 + p);
  const [l, r] = sides;
  return [l.map((v, i) => (v * near + r[i] * far) * gl), r.map((v, i) => (v * near + l[i] * far) * gr)];
}

const peakOf = (hit: readonly Float32Array[]) => hit.reduce((m, c) => c.reduce((a, v) => Math.max(a, Math.abs(v)), m), 0);

/** The silence before a hit and after it taken off; one still sounding at `seconds` is faded out. Null: silence. */
function trimmed(hit: readonly Float32Array[], sampleRate: number, seconds: number): Float32Array[] | null {
  const peak = peakOf(hit);
  if (peak < 1e-6) return null;
  const loud = (i: number, over: number) => Math.abs(hit[0][i]) > over || Math.abs(hit[1][i]) > over;
  const n = hit[0].length;
  let first = 0;
  while (first < n && !loud(first, 0.05 * peak)) first++;
  first = Math.max(0, first - Math.round(LEAD_SEC * sampleRate));
  let last = n;
  while (last > first + 1 && !loud(last - 1, OVER * peak)) last--;
  const most = Math.round(seconds * sampleRate);
  const cut = last - first > most;
  const end = cut ? first + most : last;
  const out = hit.map((c) => c.slice(first, end));
  const fade = Math.min(end - first, Math.round((cut ? Math.min(0.5, seconds / 4) : 0.005) * sampleRate));
  for (const c of out) for (let i = 0; i < fade; i++) c[c.length - 1 - i] *= i / fade;
  return out;
}

const sameSides = (l: Float32Array, r: Float32Array) => {
  const over = 1e-4 * peakOf([l, r]);
  return l.every((v, i) => Math.abs(v - r[i]) <= over);
};

/** Every hit of the drums louder or softer by one amount, in place: the kit's own balance stays. */
export function scaleDrums(drums: readonly MadeDrum[], gain: number): void {
  for (const d of drums) for (const c of d.channels) for (let i = 0; i < c.length; i++) c[i] *= gain;
}
