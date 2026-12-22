// A kit key's hit, made ahead (design.md 63): the recording's stretch or the plain drum, then its shape — pitch,
// backwards, length, attack, highs, drive, its own effects (design.md 64: the rack a track has, run over the one
// hit with the room to ring out), volume, pan — as the samples the engine plays when the key is struck.
// Made again only when the slot changes, so shaping every drum costs nothing while the song plays, and the
// playback and the file render hear the same hit.

import { FxChain } from "../fx/chain";
import { DEFAULT_FX, type FxSettings } from "../instrument/types";
import { renderDrum, type DrumOptions } from "../song/drumSynth";
import type { HitSet } from "../song/sounds";
import { hitFx, type KitSlot, type Strike } from "./kit";

/** Where 明るさ's shelf turns (Hz). */
export const BRIGHT_HZ = 4000;
/** Where 太さ's shelf turns (Hz): a voice's and a drum's body are under it. */
export const LOW_HZ = 200;
/** 音程の落ち方 on a recording: how far above its pitch it starts at 100% (a ratio), and the time constant of its fall (seconds). */
export const FALL_FROM = 2;
export const FALL_SEC = 0.025;
const BLOCK = 128;
/** A hit's effects ring out to here (−80 dBFS): what follows is cut. */
const SILENCE = 1e-4;
/** The effects whose speed follows the song's tempo: a hit with one is made again when the tempo changes. */
const tempoSynced = (fx: FxSettings) => fx.delay.on || fx.pan.on || (fx.filter.on && fx.filter.lfoOctaves > 0);

/** The strength a note has when none is given (the model's DEFAULT_VELOCITY): the hit as shaped is the hit at this strength. */
export const USUAL_VELOCITY = 0.8;
/**
 * 強さで音色 at 100% (design.md 68): the hits made for a soft, a usual and a hard strike — how far each one's highs
 * (the 明るさ shelf) and attack are moved from the hit as shaped. A strike between two plays both, mixed.
 */
export const VELOCITY_LAYERS: readonly { velocity: number; brightDb: number; attackDb: number }[] = [
  { velocity: 0.2, brightDb: -9, attackDb: -5 },
  { velocity: USUAL_VELOCITY, brightDb: 0, attackDb: 0 },
  { velocity: 1, brightDb: 4, attackDb: 2 },
];
/**
 * 揺らぎ at 100% (design.md 68): each take's pitch (semitones), highs (dB), level (dB) and — a plain drum's —
 * length (a share), from the hit as shaped. The first is the hit itself. (Fixed, not drawn by chance: the same
 * settings make the same hits every time.)
 */
export const TAKES: readonly { tune: number; brightDb: number; levelDb: number; decay: number }[] = [
  { tune: 0, brightDb: 0, levelDb: 0, decay: 0 },
  { tune: 0.25, brightDb: -1.2, levelDb: 0.8, decay: -0.12 },
  { tune: -0.25, brightDb: 2, levelDb: -1.5, decay: 0.05 },
  { tune: 0.1, brightDb: -2, levelDb: 1.5, decay: 0.12 },
];

/** A recording to cut the hit from, or null for the plain drum. */
export type HitAudio = { channels: readonly Float32Array[]; sampleRate: number } | null;

/** The last plain drums made (design.md 99): the strengths of one drum (強さで音色) are one synthesis shaped three ways. */
const made = new Map<string, Float32Array>();
function plainHit(key: number, sampleRate: number, options: DrumOptions): Float32Array {
  const id = JSON.stringify([key, sampleRate, options.tone ?? 0, options.tune ?? 0, options.decay ?? 1, options.take ?? 0]);
  let hit = made.get(id);
  if (!hit) {
    hit = renderDrum(key, sampleRate, options);
    if (made.size >= 8) made.delete(made.keys().next().value!);
    made.set(id, hit);
  }
  return hit.slice();
}

/** A recording's hit comes in over this long (seconds): a cut in the middle of a wave does not click. */
const RECORDING_FADE_IN_SEC = 0.002;

/**
 * A hit as a recording to put on a key (design.md 89): the same samples behind as much silence as a recording's
 * fade-in takes, so that the fade falls on the silence and the hit sounds as it was — 2 ms later. With the slot's
 * フェード at 0 and nothing else set, the key then plays exactly this hit.
 */
export function asRecording(hit: readonly Float32Array[], sampleRate: number): Float32Array[] {
  const pad = Math.round(RECORDING_FADE_IN_SEC * sampleRate);
  return hit.map((c) => {
    const out = new Float32Array(pad + c.length);
    out.set(c, pad);
    return out;
  });
}

/** A slot's settings as one string: the hit is made again when it changes. */
export function hitSignature(key: number, shape: KitSlot | undefined, audio: HitAudio, outRate: number, bpm = 120): string {
  const s = shape;
  const rack = hitFx(s);
  return JSON.stringify([key, audio ? s?.sample : null, outRate, s ? [audio ? [s.start, s.end, s.fade] : 0, s.gain, s.tune, s.decay, s.attackDb, s.bright, s.drive, s.pan, s.reverse, audio ? 0 : s.tone, s.velTone || 0, s.vary || 0, s.low || 0, audio ? [s.drop || 0, s.res ? [s.res, s.resNote, s.resSec] : 0] : 0] : 0, rack ? [rack, tempoSynced(rack) ? bpm : 0] : 0, ...(audio && s?.strikes ? [s.strikes] : [])]);
}

/**
 * The hit of `key`: `audio`'s stretch from the slot's start to its end (faded in over a hair, out over its fade), or
 * the plain drum of the key; shaped by `shape` (none: the plain drum as it is), then through the slot's own effects
 * — longer by their tail (a reverb, a delay's repeats at `bpm`), the volume and the pan after them, as a track's
 * fader is. One channel, two when the recording has two, the effects widen it or the hit is panned.
 * (`take`: a plain drum's noise is other noise for each — bakeHits.)
 */
export function bakeHit(key: number, shape: KitSlot | undefined, audio: HitAudio, outRate: number, resample: (x: Float32Array, ratio: number) => Float32Array, bpm = 120, take = 0): Float32Array[] {
  let chans: Float32Array[];
  if (audio && shape) {
    const n = audio.channels[0].length;
    const from = Math.min(n, Math.max(0, Math.round(shape.start * audio.sampleRate)));
    const to = shape.end > shape.start ? Math.min(n, Math.round(shape.end * audio.sampleRate)) : n;
    // (Read faster for a higher pitch: the length goes with it.)
    const ratio = outRate / audio.sampleRate / 2 ** (shape.tune / 12);
    chans = audio.channels.map((ch) => {
      const x = ch.slice(from, Math.max(from + 1, to));
      const y = ratio !== 1 ? resample(x, ratio) : x;
      return shape.drop > 0 ? fallIn(y, shape.drop, outRate) : y;
    });
  } else {
    chans = [plainHit(key, outRate, { tone: shape?.tone, tune: shape?.tune, decay: shape?.decay, take })];
  }
  if (!shape) return chans;
  let length = chans[0].length;
  if (shape.reverse) for (const c of chans) c.reverse();
  // A recording made shorter: it dies away to −60 dB over that share of its length.
  if (audio && shape.decay < 1) {
    const mul = Math.exp(Math.log(0.001) / Math.max(1, shape.decay * length));
    for (const c of chans) {
      let g = 1;
      for (let i = 0; i < length; i++) {
        c[i] *= g;
        g *= mul;
      }
    }
  }
  // 共鳴: the recording rings on at one pitch — longer by the ring.
  if (audio && shape.res > 0) {
    chans = ringOn(chans, outRate, shape.res, 440 * 2 ** ((shape.resNote - 69) / 12), shape.resSec);
    length = chans[0].length;
  }
  const low = shape.low || 0;
  if (shape.attackDb !== 0 || shape.bright !== 0 || low !== 0) {
    run(chans, outRate, {
      ...DEFAULT_FX,
      transient: { on: shape.attackDb !== 0, attackDb: shape.attackDb, sustainDb: 0 },
      eq: { ...DEFAULT_FX.eq, on: shape.bright !== 0 || low !== 0, highDb: shape.bright, highHz: BRIGHT_HZ, ...(low !== 0 ? { lowDb: low, lowHz: LOW_HZ } : {}) },
    });
  }
  if (shape.drive > 0) {
    // Driven from full scale whatever the hit's own level (a quiet drum distorts as a loud one), its peak put back.
    const before = peakOf(chans);
    if (before > 0) {
      scale(chans, 1 / before);
      run(chans, outRate, { ...DEFAULT_FX, saturation: { on: true, drive: shape.drive, mix: 1 } });
      const after = peakOf(chans);
      scale(chans, after > 0 ? before / after : 0);
    }
  }
  const fadeIn = audio ? Math.min(length, Math.round(RECORDING_FADE_IN_SEC * outRate)) : 0;
  const fadeOut = audio ? Math.min(length, Math.round(shape.fade * outRate)) : 0;
  const rack = hitFx(shape);
  for (const c of chans) {
    for (let i = 0; i < length; i++) {
      let g = rack ? 1 : shape.gain;
      if (i < fadeIn) g *= i / fadeIn;
      if (i >= length - fadeOut) g *= (length - i) / Math.max(1, fadeOut);
      c[i] *= g;
    }
  }
  if (rack) {
    chans = throughRack(chans, outRate, rack, bpm);
    length = chans[0].length;
    scale(chans, shape.gain);
  }
  if (shape.pan !== 0) {
    // (The mixer's own law: the far side comes down, the near side stays.)
    const left = chans[0];
    const right = chans[1] ?? left.slice();
    const gl = Math.min(1, 1 - shape.pan);
    const gr = Math.min(1, 1 + shape.pan);
    for (let i = 0; i < length; i++) {
      left[i] *= gl;
      right[i] *= gr;
    }
    chans = [left, right];
  }
  return chans;
}

/**
 * All the hits a key plays (design.md 68): one — the hit as shaped — unless the slot asks for more. 強さで音色: one
 * for each of VELOCITY_LAYERS, the highs and the attack moved by its share of them. 揺らぎ: for each of those, the
 * TAKES, moved by its share of theirs. Every hit goes the whole way bakeHit goes (its own effects too), so a soft
 * strike's reverb is a soft strike's.
 */
export function bakeHits(key: number, shape: KitSlot | undefined, audio: HitAudio, outRate: number, resample: (x: Float32Array, ratio: number) => Float32Array, bpm = 120): HitSet {
  const tone = shape?.velTone || 0;
  const vary = shape?.vary || 0;
  if (audio && shape?.strikes?.length) return bakeStrikes(key, shape, shape.strikes, audio, outRate, resample, bpm);
  const layers = shape && tone > 0 ? VELOCITY_LAYERS : [VELOCITY_LAYERS[1]];
  const takes = shape && vary > 0 ? TAKES : [TAKES[0]];
  return {
    velocities: layers.map((l) => l.velocity),
    hits: layers.map((layer) =>
      takes.map((t, take) => {
        if (!shape) return bakeHit(key, shape, audio, outRate, resample, bpm);
        const brightDb = tone * layer.brightDb + vary * t.brightDb;
        const attackDb = tone * layer.attackDb;
        if (brightDb === 0 && attackDb === 0 && take === 0) return bakeHit(key, shape, audio, outRate, resample, bpm);
        const moved: KitSlot = {
          ...shape,
          bright: shape.bright + brightDb,
          attackDb: shape.attackDb + attackDb,
          tune: shape.tune + vary * t.tune,
          gain: shape.gain * 10 ** ((vary * t.levelDb) / 20),
          // (A recording cannot ring longer than it is: only a plain drum's length moves.)
          decay: audio ? shape.decay : shape.decay * (1 + vary * t.decay),
        };
        return bakeHit(key, moved, audio, outRate, resample, bpm, take);
      }),
    ),
  };
}

/** How a strike of `velocity` differs from the usual one with 強さで音色 at 100%: between the two VELOCITY_LAYERS around it. */
function strengthOf(velocity: number): { brightDb: number; attackDb: number } {
  const at = VELOCITY_LAYERS.findIndex((l) => l.velocity >= velocity);
  if (at <= 0) return VELOCITY_LAYERS[at === 0 ? 0 : VELOCITY_LAYERS.length - 1];
  const a = VELOCITY_LAYERS[at - 1];
  const b = VELOCITY_LAYERS[at];
  const t = (velocity - a.velocity) / (b.velocity - a.velocity);
  return { brightDb: a.brightDb + t * (b.brightDb - a.brightDb), attackDb: a.attackDb + t * (b.attackDb - a.attackDb) };
}

/**
 * The hits of a recording that holds many strikes (design.md 101): each made as any recording's hit is. The strengths
 * are recordings of their own, so the engine goes from one to the next and never mixes two (`switched`: two
 * recordings of a drum together cancel each other here and there). 強さで音色 moves each strength by where it lies,
 * 揺らぎ each take by a take's share — neither makes more hits than were recorded, but for a drum recorded once.
 */
function bakeStrikes(key: number, shape: KitSlot, strikes: readonly Strike[], audio: HitAudio, outRate: number, resample: (x: Float32Array, ratio: number) => Float32Array, bpm: number): HitSet {
  const tone = shape.velTone || 0;
  const vary = shape.vary || 0;
  // (One strength recorded: 強さで音色 makes its three of it, mixed as any one hit's are.)
  const one = strikes.length === 1 && tone > 0;
  const layers = one ? VELOCITY_LAYERS.map((l) => ({ ...l, takes: strikes[0].takes })) : strikes.map((s, i) => ({ velocity: s.from, ...strengthOf((s.from + (strikes[i + 1]?.from ?? 1)) / 2), takes: s.takes }));
  return {
    ...(one ? {} : { switched: true }),
    velocities: layers.map((l) => l.velocity),
    hits: layers.map((strength) => {
      const takes = strength.takes.length === 1 && vary > 0 ? TAKES.map(() => strength.takes[0]) : strength.takes;
      return takes.map((take, t) => {
        const by = TAKES[t % TAKES.length];
        return bakeHit(
          key,
          {
            ...shape,
            ...take,
            bright: shape.bright + tone * strength.brightDb + vary * by.brightDb,
            attackDb: shape.attackDb + tone * strength.attackDb,
            tune: shape.tune + vary * by.tune,
            gain: shape.gain * 10 ** ((vary * by.levelDb) / 20),
          },
          audio,
          outRate,
          resample,
          bpm,
        );
      });
    }),
  };
}

/**
 * 音程の落ち方 on a recording: read faster at first — `amount` of the way to FALL_FROM times — and at its own speed
 * soon after, so it starts high and falls into its pitch (a little shorter for it).
 */
function fallIn(x: Float32Array, amount: number, sampleRate: number): Float32Array {
  const n = x.length;
  if (n < 4) return x;
  const out = new Float32Array(n);
  const tau = FALL_SEC * sampleRate;
  const extra = (FALL_FROM - 1) * amount;
  let at = 0;
  let made = 0;
  for (; made < n && at < n - 1; made++) {
    // (Four points, a cubic through the middle two.)
    const i = Math.floor(at);
    const t = at - i;
    const a = x[Math.max(0, i - 1)];
    const b = x[i];
    const c = x[i + 1];
    const d = x[Math.min(n - 1, i + 2)];
    out[made] = b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
    at += 1 + extra * Math.exp(-made / tau);
  }
  return out.subarray(0, Math.max(1, made));
}

/**
 * 共鳴: each channel through a resonator at `hz` whose ring dies away over `sec` (to −60 dB), added to the hit —
 * at `amount` 1 the ring's peak is the hit's. What rings is the recording's own energy at that pitch (a struck
 * sound has some everywhere), so the ring follows what was recorded. Longer by the ring's time.
 */
function ringOn(chans: Float32Array[], sampleRate: number, amount: number, hz: number, sec: number): Float32Array[] {
  const n = chans[0].length;
  const total = n + Math.round(sec * sampleRate);
  const r = 10 ** (-3 / (sec * sampleRate));
  const w = (2 * Math.PI * Math.min(hz, 0.45 * sampleRate)) / sampleRate;
  const a1 = 2 * r * Math.cos(w);
  const a2 = -r * r;
  let ringPeak = 0;
  const rings = chans.map((c) => {
    const y = new Float64Array(total);
    let y1 = 0;
    let y2 = 0;
    let x1 = 0;
    for (let i = 0; i < total; i++) {
      // (The sample before, and poles only: a click's ring starts from nothing and is all ring — none of the click
      // itself comes through, which would be measured as the ring's peak.)
      const v = x1 + a1 * y1 + a2 * y2;
      x1 = i < n ? c[i] : 0;
      y2 = y1;
      y1 = v;
      y[i] = v;
      ringPeak = Math.max(ringPeak, Math.abs(v));
    }
    return y;
  });
  const dry = peakOf(chans);
  if (ringPeak < 1e-12 || dry === 0) return chans;
  const gain = (amount * dry) / ringPeak;
  const fade = Math.min(total, Math.round(0.003 * sampleRate));
  return chans.map((c, k) => {
    const out = new Float32Array(total);
    out.set(c);
    for (let i = 0; i < total; i++) out[i] += gain * rings[k][i];
    for (let i = 0; i < fade; i++) out[total - 1 - i] *= i / fade;
    return out;
  });
}

/**
 * A sound laid under a key (design.md 93) as the slot its hit is made from: its own, with the key's 音量 over its
 * own and the key's パン added to its own — the key's volume and place move the whole instrument.
 */
export function layerShape(layer: KitSlot, host: KitSlot | undefined): KitSlot {
  return { ...layer, gain: layer.gain * (host?.gain ?? 1), pan: Math.max(-1, Math.min(1, layer.pan + (host?.pan ?? 0))) };
}

/**
 * A key's hits with the sounds laid under it (design.md 93): each of `under` (a hit: its channels) added to every
 * hit of the set from the first sample on — as long as the longest, two channels when any has two. (The key's
 * 強さで音色 and 揺らぎ move its own sound; what lies under is the same each time.)
 */
export function withLayers(base: HitSet, under: readonly (readonly Float32Array[])[]): HitSet {
  if (!under.length) return base;
  const add = (hit: readonly Float32Array[]): Float32Array[] => {
    const all = [hit, ...under];
    const length = Math.max(...all.map((h) => h[0].length));
    const wide = all.some((h) => h.length > 1);
    return Array.from({ length: wide ? 2 : 1 }, (_, c) => {
      const out = new Float32Array(length);
      for (const h of all) {
        const x = h[c] ?? h[0];
        for (let i = 0; i < x.length; i++) out[i] += x[i];
      }
      return out;
    });
  };
  return { ...base, hits: base.hits.map((takes) => takes.map(add)) };
}

/** The hit as shaped among a key's hits: the usual strength's layer, its first take. */
export function usualHit(set: HitSet): Float32Array[] {
  // (Recorded strengths: the one the usual strength falls in.)
  if (set.switched) return set.hits[Math.max(0, set.velocities.findLastIndex((v) => v <= USUAL_VELOCITY))][0];
  const at = set.velocities.indexOf(USUAL_VELOCITY);
  return set.hits[Math.max(0, at)][0];
}

/**
 * A hit through its own effects: given the room their tail needs (and a limiter's look-ahead, taken off the front
 * again), widened to two channels where they widen, and cut where it has rung out.
 */
function throughRack(chans: Float32Array[], sampleRate: number, fx: FxSettings, bpm: number): Float32Array[] {
  const length = chans[0].length;
  const ahead = lookahead(sampleRate, fx);
  const total = length + ahead + Math.round(FxChain.tailSec(fx, bpm) * sampleRate);
  const room = (c: Float32Array) => {
    const y = new Float32Array(total);
    y.set(c);
    return y;
  };
  const left = room(chans[0]);
  const out = chans[1] ? [left, room(chans[1])] : FxChain.makesStereo(fx) ? [left, left.slice()] : [left];
  run(out, sampleRate, fx, bpm);
  let end = total;
  while (end > ahead + 1 && out.every((c) => Math.abs(c[end - 1]) < SILENCE)) end--;
  const fade = Math.min(end - ahead, Math.round(0.003 * sampleRate));
  return out.map((c) => {
    const y = c.slice(ahead, end);
    for (let i = 0; i < fade; i++) y[y.length - 1 - i] *= i / fade;
    return y;
  });
}

/** The delay a rack adds (samples): its limiter's look-ahead. */
function lookahead(sampleRate: number, fx: FxSettings): number {
  const chain = new FxChain(sampleRate);
  chain.set(fx);
  return chain.latency;
}

/** The effect chain over a whole hit, in place. */
function run(chans: Float32Array[], sampleRate: number, fx: FxSettings, bpm = 120): void {
  const chain = new FxChain(sampleRate);
  chain.set(fx);
  chain.setTempo(bpm);
  const left = chans[0];
  const right = chans[1] ?? left;
  for (let at = 0; at < left.length; at += BLOCK) {
    const end = Math.min(left.length, at + BLOCK);
    const l = left.subarray(at, end);
    chain.process(l, right === left ? l : right.subarray(at, end), end - at);
  }
}

function peakOf(chans: readonly Float32Array[]): number {
  let peak = 0;
  for (const c of chans) for (let i = 0; i < c.length; i++) peak = Math.max(peak, Math.abs(c[i]));
  return peak;
}

function scale(chans: readonly Float32Array[], gain: number): void {
  for (const c of chans) for (let i = 0; i < c.length; i++) c[i] *= gain;
}
