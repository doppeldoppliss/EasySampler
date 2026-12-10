// A kit key's hit, made ahead (design.md 63): the recording's stretch or the plain drum, then its shape — pitch,
// backwards, length, attack, highs, drive, its own effects (design.md 64: the rack a track has, run over the one
// hit with the room to ring out), volume, pan — as the samples the engine plays when the key is struck.
// Made again only when the slot changes, so shaping every drum costs nothing while the song plays, and the
// playback and the file render hear the same hit.

import { FxChain } from "../fx/chain";
import { DEFAULT_FX, type FxSettings } from "../instrument/types";
import { renderDrum } from "../song/drumSynth";
import { hitFx, type KitSlot } from "./kit";

/** Where 明るさ's shelf turns (Hz). */
export const BRIGHT_HZ = 4000;
const BLOCK = 128;
/** A hit's effects ring out to here (−80 dBFS): what follows is cut. */
const SILENCE = 1e-4;
/** The effects whose speed follows the song's tempo: a hit with one is made again when the tempo changes. */
const tempoSynced = (fx: FxSettings) => fx.delay.on || fx.pan.on || (fx.filter.on && fx.filter.lfoOctaves > 0);

/** A recording to cut the hit from, or null for the plain drum. */
export type HitAudio = { channels: readonly Float32Array[]; sampleRate: number } | null;

/** A slot's settings as one string: the hit is made again when it changes. */
export function hitSignature(key: number, shape: KitSlot | undefined, audio: HitAudio, outRate: number, bpm = 120): string {
  const s = shape;
  const rack = hitFx(s);
  return JSON.stringify([key, audio ? s?.sample : null, outRate, s ? [audio ? [s.start, s.end, s.fade] : 0, s.gain, s.tune, s.decay, s.attackDb, s.bright, s.drive, s.pan, s.reverse, audio ? 0 : s.tone] : 0, rack ? [rack, tempoSynced(rack) ? bpm : 0] : 0]);
}

/**
 * The hit of `key`: `audio`'s stretch from the slot's start to its end (faded in over a hair, out over its fade), or
 * the plain drum of the key; shaped by `shape` (none: the plain drum as it is), then through the slot's own effects
 * — longer by their tail (a reverb, a delay's repeats at `bpm`), the volume and the pan after them, as a track's
 * fader is. One channel, two when the recording has two, the effects widen it or the hit is panned.
 */
export function bakeHit(key: number, shape: KitSlot | undefined, audio: HitAudio, outRate: number, resample: (x: Float32Array, ratio: number) => Float32Array, bpm = 120): Float32Array[] {
  let chans: Float32Array[];
  if (audio && shape) {
    const n = audio.channels[0].length;
    const from = Math.min(n, Math.max(0, Math.round(shape.start * audio.sampleRate)));
    const to = shape.end > shape.start ? Math.min(n, Math.round(shape.end * audio.sampleRate)) : n;
    // (Read faster for a higher pitch: the length goes with it.)
    const ratio = outRate / audio.sampleRate / 2 ** (shape.tune / 12);
    chans = audio.channels.map((ch) => {
      const x = ch.slice(from, Math.max(from + 1, to));
      return ratio !== 1 ? resample(x, ratio) : x;
    });
  } else {
    chans = [renderDrum(key, outRate, { tone: shape?.tone, tune: shape?.tune, decay: shape?.decay })];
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
  if (shape.attackDb !== 0 || shape.bright !== 0) {
    run(chans, outRate, {
      ...DEFAULT_FX,
      transient: { on: shape.attackDb !== 0, attackDb: shape.attackDb, sustainDb: 0 },
      eq: { ...DEFAULT_FX.eq, on: shape.bright !== 0, highDb: shape.bright, highHz: BRIGHT_HZ },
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
  const fadeIn = audio ? Math.min(length, Math.round(0.002 * outRate)) : 0;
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
