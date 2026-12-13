import { describe, expect, it } from "vitest";
import { resample } from "../engine/prepare";
import { renderDrum } from "../song/drumSynth";
import { DEFAULT_FX, type FxSettings } from "../instrument/types";
import { hitFx, isShaped, newSlot, sanitizeKit } from "./kit";
import { DEFAULT_VELOCITY } from "./model";
import { asRecording, bakeHit, bakeHits, hitSignature, layerShape, TAKES, USUAL_VELOCITY, usualHit, VELOCITY_LAYERS, withLayers } from "./kitBake";

const SR = 48000;
const peak = (x: Float32Array) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const rms = (x: Float32Array, from = 0, to = x.length) => {
  let s = 0;
  for (let i = from; i < to; i++) s += x[i] * x[i];
  return Math.sqrt(s / Math.max(1, to - from));
};
/** How much of a sound is in its highs: the energy of its first difference against its own. */
const highShare = (x: Float32Array) => {
  let d = 0;
  for (let i = 1; i < x.length; i++) d += (x[i] - x[i - 1]) ** 2;
  return d / (rms(x) ** 2 * x.length);
};
/** A recorded hit: a 200 Hz tone dying away over 0.3 s, at full scale. */
const hit = () => Float32Array.from({ length: Math.round(0.3 * SR) }, (_, i) => Math.sin((2 * Math.PI * 200 * i) / SR) * Math.exp(-i / (0.06 * SR)));
const audio = () => ({ channels: [hit()], sampleRate: SR });

describe("bakeHit (a kit key's hit, made ahead)", () => {
  it("a key with no slot is the plain drum as it is", () => {
    expect(bakeHit(38, undefined, null, SR, resample)).toEqual([renderDrum(38, SR)]);
    // (A slot that changes nothing: the same.)
    expect(bakeHit(38, newSlot(38, null, "snare"), null, SR, resample)[0]).toEqual(renderDrum(38, SR));
  });

  it("a plain drum takes its slot's pitch, length, knobs and volume", () => {
    const slot = { ...newSlot(36, null, "kick"), tune: 5, decay: 2, tone: { click: 0.5 }, gain: 0.5 };
    const [y] = bakeHit(36, slot, null, SR, resample);
    const want = renderDrum(36, SR, { tune: 5, decay: 2, tone: { click: 0.5 } });
    expect(y.length).toBe(want.length);
    expect(peak(y)).toBeCloseTo(0.5 * peak(want), 5);
  });

  it("高さ on a recording reads it faster: an octave up, half as long", () => {
    const [y] = bakeHit(36, { ...newSlot(36, "s", "kick"), tune: 12 }, audio(), SR, resample);
    expect(y.length).toBe(Math.floor(hit().length / 2));
  });

  it("逆再生: the loud part comes last", () => {
    const [y] = bakeHit(36, { ...newSlot(36, "s", "kick"), reverse: true, fade: 0 }, audio(), SR, resample);
    expect(rms(y, y.length - 2000)).toBeGreaterThan(10 * rms(y, 0, 2000));
  });

  it("長さ under 100% lets a recording die away sooner", () => {
    const plain = bakeHit(36, newSlot(36, "s", "kick"), audio(), SR, resample)[0];
    const short = bakeHit(36, { ...newSlot(36, "s", "kick"), decay: 0.3 }, audio(), SR, resample)[0];
    expect(short.length).toBe(plain.length);
    const late = [Math.round(0.1 * SR), Math.round(0.12 * SR)] as const;
    expect(rms(short, ...late)).toBeLessThan(0.1 * rms(plain, ...late));
    expect(rms(short, 0, 500)).toBeGreaterThan(0.6 * rms(plain, 0, 500));
  });

  it("アタック brings the attack out, 明るさ the highs, 歪み keeps the peak", () => {
    const base = newSlot(38, null, "snare");
    const plain = bakeHit(38, base, null, SR, resample)[0];
    const hard = bakeHit(38, { ...base, attackDb: 9 }, null, SR, resample)[0];
    const head = Math.round(0.01 * SR);
    const tail = [Math.round(0.08 * SR), Math.round(0.12 * SR)] as const;
    expect(rms(hard, 0, head) / rms(plain, 0, head)).toBeGreaterThan(1.3);
    expect(rms(hard, ...tail) / rms(plain, ...tail)).toBeLessThan(1.15);
    const soft = bakeHit(38, { ...base, attackDb: -9 }, null, SR, resample)[0];
    expect(rms(soft, 0, head) / rms(plain, 0, head)).toBeLessThan(0.8);

    const kick = bakeHit(36, newSlot(36, null, "kick"), null, SR, resample)[0];
    const bright = bakeHit(38, { ...base, bright: 9 }, null, SR, resample)[0];
    const dark = bakeHit(38, { ...base, bright: -9 }, null, SR, resample)[0];
    expect(highShare(bright)).toBeGreaterThan(1.3 * highShare(plain));
    expect(highShare(dark)).toBeLessThan(0.7 * highShare(plain));

    const driven = bakeHit(36, { ...newSlot(36, null, "kick"), drive: 0.6 }, null, SR, resample)[0];
    expect(peak(driven)).toBeCloseTo(peak(kick), 3);
    // (Squared off: more of it near the peak, and harmonics the sine did not have.)
    expect(rms(driven)).toBeGreaterThan(1.2 * rms(kick));
    expect(highShare(driven)).toBeGreaterThan(1.4 * highShare(kick));
  });

  it("パン: two channels, the far side down", () => {
    const out = bakeHit(42, { ...newSlot(42, null, "hat"), pan: 0.5 }, null, SR, resample);
    expect(out.length).toBe(2);
    expect(peak(out[0])).toBeCloseTo(0.5 * peak(out[1]), 5);
    expect(bakeHit(42, newSlot(42, null, "hat"), null, SR, resample).length).toBe(1);
  });

  it("the signature changes with what changes the hit, and only then", () => {
    const slot = newSlot(36, null, "kick");
    const sig = hitSignature(36, slot, null, SR);
    expect(hitSignature(36, { ...slot, name: "other", start: 0.2 }, null, SR)).toBe(sig);
    expect(hitSignature(36, { ...slot, tone: { sweep: 0.5 } }, null, SR)).not.toBe(sig);
    expect(hitSignature(36, { ...slot, pan: 0.1 }, null, SR)).not.toBe(sig);
    expect(hitSignature(36, slot, null, 44100)).not.toBe(sig);
    const rec = { ...newSlot(36, "s", "kick") };
    expect(hitSignature(36, { ...rec, start: 0.2 }, audio(), SR)).not.toBe(hitSignature(36, rec, audio(), SR));
  });
});

describe("a drum's own effects (design.md 64)", () => {
  const fx = (change: (f: FxSettings) => void) => {
    const f = structuredClone(DEFAULT_FX);
    change(f);
    return f;
  };
  const snare = (f?: FxSettings, more = {}) => ({ ...newSlot(38, null, "snare"), ...(f ? { fx: f } : {}), ...more });
  const dry = renderDrum(38, SR);

  it("a rack with nothing on — or only what a track can do — leaves the hit as it was", () => {
    expect(hitFx(snare(structuredClone(DEFAULT_FX)))).toBeNull();
    const songOnly = fx((f) => ((f.gate.on = true), (f.stutter.on = true), (f.duck.on = true)));
    expect(hitFx(snare(songOnly))).toBeNull();
    expect(isShaped(snare(songOnly))).toBe(false);
    expect(bakeHit(38, snare(songOnly), null, SR, resample)).toEqual([dry]);
    expect(isShaped(snare(fx((f) => (f.reverb.on = true))))).toBe(true);
  });

  it("a reverb rings on after the hit, on two channels, and is cut where it has died away", () => {
    const out = bakeHit(38, snare(fx((f) => Object.assign(f.reverb, { on: true, size: 0.5, mix: 0.3 }))), null, SR, resample);
    expect(out.length).toBe(2);
    expect(out[0].length).toBeGreaterThan(dry.length + 0.3 * SR);
    expect(out[0].length).toBeLessThan(dry.length + 6 * SR);
    // (Still sounding a fifth of a second after the dry hit ended; silent at its own end.)
    const after = dry.length + Math.round(0.2 * SR);
    expect(rms(out[0], after, after + 2000)).toBeGreaterThan(1e-4);
    expect(Math.abs(out[0][out[0].length - 1])).toBeLessThan(1e-4);
    // (The two sides differ: a room.)
    expect(out[0].some((v, i) => Math.abs(v - out[1][i]) > 1e-4)).toBe(true);
  });

  it("a delay repeats on the song's tempo, and the hit is made again when the tempo changes", () => {
    const rack = fx((f) => Object.assign(f.delay, { on: true, beats: 0.5, feedback: 0, mix: 0.5, pingPong: false }));
    const at = (bpm: number) => {
      const [y] = bakeHit(38, snare(rack), null, SR, resample, bpm);
      // The loudest 5 ms after the dry hit has died away: the repeat.
      let best = 0;
      let where = 0;
      for (let i = Math.round(0.1 * SR); i + 240 < y.length; i += 48) {
        const level = rms(y, i, i + 240);
        if (level > best) [best, where] = [level, i];
      }
      return where / SR;
    };
    // (Short of an eighth note by the head's few milliseconds at most.)
    expect(at(120)).toBeGreaterThan(0.24);
    expect(at(120)).toBeLessThan(0.27);
    expect(at(150)).toBeGreaterThan(0.19);
    expect(at(150)).toBeLessThan(0.22);
    expect(hitSignature(38, snare(rack), null, SR, 120)).not.toBe(hitSignature(38, snare(rack), null, SR, 150));
    // (An EQ does not follow the tempo: the same hit at any.)
    const eq = fx((f) => Object.assign(f.eq, { on: true, lowDb: 6 }));
    expect(hitSignature(38, snare(eq), null, SR, 120)).toBe(hitSignature(38, snare(eq), null, SR, 150));
    expect(hitSignature(38, snare(eq), null, SR)).not.toBe(hitSignature(38, snare(), null, SR));
  });

  it("音量 and パン come after the effects, as a track's fader does", () => {
    const rack = fx((f) => Object.assign(f.compressor, { on: true, thresholdDb: -30, ratio: 8, makeupDb: 0 }));
    const full = bakeHit(38, snare(rack), null, SR, resample)[0];
    const half = bakeHit(38, snare(rack, { gain: 0.5 }), null, SR, resample)[0];
    expect(peak(full)).toBeLessThan(0.9 * peak(dry));
    expect(peak(half)).toBeCloseTo(0.5 * peak(full), 5);
    const panned = bakeHit(38, snare(rack, { pan: -0.5 }), null, SR, resample);
    expect(peak(panned[1])).toBeCloseTo(0.5 * peak(panned[0]), 5);
  });

  it("a limiter's look-ahead does not make the hit late", () => {
    const first = (x: Float32Array) => x.findIndex((v) => Math.abs(v) > 0.01);
    const [y] = bakeHit(38, snare(fx((f) => Object.assign(f.limiter, { on: true, gainDb: 6 }))), null, SR, resample);
    expect(Math.abs(first(y) - first(dry))).toBeLessThan(8);
  });

  it("a recording takes them too, after its cut and its fade", () => {
    const slot = { ...newSlot(36, "s", "kick"), fx: fx((f) => Object.assign(f.reverb, { on: true, size: 0.4, mix: 0.3 })) };
    const out = bakeHit(36, slot, audio(), SR, resample);
    expect(out[0].length).toBeGreaterThan(hit().length + 0.2 * SR);
  });

  it("a stored kit keeps a slot's effects, repaired", () => {
    const [slot] = sanitizeKit({ slots: [{ key: 38, fx: { reverb: { on: true, size: 9 } } }] }).slots;
    expect(slot.fx?.reverb.on).toBe(true);
    expect(slot.fx?.reverb.size).toBeLessThanOrEqual(1);
    expect(slot.fx?.eq.on).toBe(false);
    expect(sanitizeKit({ slots: [{ key: 38 }] }).slots[0].fx).toBeUndefined();
  });
});

describe("more than one hit per key (design.md 68)", () => {
  it("a slot that asks for neither has the one hit, as before", () => {
    expect(USUAL_VELOCITY).toBe(DEFAULT_VELOCITY);
    for (const [shape, sound] of [[undefined, null], [newSlot(38, null, "snare"), null], [{ ...newSlot(36, "a", "kick"), drive: 0.4, bright: 3 }, audio()]] as const) {
      const set = bakeHits(shape?.key ?? 38, shape, sound, SR, resample);
      expect(set.velocities).toEqual([USUAL_VELOCITY]);
      expect(set.hits).toEqual([[bakeHit(shape?.key ?? 38, shape, sound, SR, resample)]]);
    }
  });

  it("強さで音色: a soft, a usual and a hard hit — the usual one as shaped, the soft rounder, the hard sharper", () => {
    // (A recording with highs to move: a burst of noise dying away.)
    let seed = 1;
    const burst = Float32Array.from({ length: Math.round(0.2 * SR) }, (_, i) => ((seed = (seed * 16807) % 2147483647) / 1073741824 - 1) * Math.exp(-i / (0.04 * SR)));
    for (const sound of [null, { channels: [burst], sampleRate: SR }]) {
      const slot = { ...newSlot(38, sound ? "a" : null, "snare"), velTone: 1 };
      const set = bakeHits(38, slot, sound, SR, resample);
      expect(set.velocities).toEqual(VELOCITY_LAYERS.map((l) => l.velocity));
      expect(set.hits.map((l) => l.length)).toEqual([1, 1, 1]);
      const [soft, usual, hard] = set.hits.map((l) => l[0][0]);
      expect(usual).toEqual(bakeHit(38, { ...slot, velTone: 0 }, sound, SR, resample)[0]);
      expect(usualHit(set)[0]).toBe(usual);
      expect(highShare(soft)).toBeLessThan(0.7 * highShare(usual));
      expect(highShare(hard)).toBeGreaterThan(1.1 * highShare(usual));
      // (Half the amount: half the way.)
      const half = bakeHits(38, { ...slot, velTone: 0.5 }, sound, SR, resample).hits[0][0][0];
      expect(highShare(half)).toBeGreaterThan(highShare(soft));
      expect(highShare(half)).toBeLessThan(highShare(usual));
    }
  });

  it("揺らぎ: a few takes — the first the hit as shaped, the others a little off in pitch, highs and level", () => {
    const slot = { ...newSlot(36, "a", "kick"), vary: 1 };
    const set = bakeHits(36, slot, audio(), SR, resample);
    expect(set.velocities).toEqual([USUAL_VELOCITY]);
    const takes = set.hits[0].map((t) => t[0]);
    expect(takes.length).toBe(TAKES.length);
    expect(takes[0]).toEqual(bakeHit(36, { ...slot, vary: 0 }, audio(), SR, resample)[0]);
    // A higher take is read faster (shorter), a lower one slower; none is louder or quieter by more than 2 dB.
    expect(takes[1].length).toBeLessThan(takes[0].length);
    expect(takes[2].length).toBeGreaterThan(takes[0].length);
    for (const t of takes.slice(1)) {
      const db = 20 * Math.log10(peak(t) / peak(takes[0]));
      expect(Math.abs(db)).toBeLessThan(2);
      expect(Math.abs(db)).toBeGreaterThan(0.3);
    }
    // (A little of it: nearer.)
    const few = bakeHits(36, { ...slot, vary: 0.2 }, audio(), SR, resample).hits[0].map((t) => t[0]);
    expect(Math.abs(few[1].length - few[0].length)).toBeLessThan(Math.abs(takes[1].length - takes[0].length));
  });

  it("揺らぎ on a plain drum: its noise is other noise in each take, and the same settings make the same takes", () => {
    const slot = { ...newSlot(42, null, "hat"), vary: 0.5 };
    const takes = bakeHits(42, slot, null, SR, resample).hits[0].map((t) => t[0]);
    expect(takes[0]).toEqual(renderDrum(42, SR));
    for (let a = 0; a < takes.length; a++) for (let b = a + 1; b < takes.length; b++) expect(Array.from(takes[a].subarray(0, 256))).not.toEqual(Array.from(takes[b].subarray(0, 256)));
    expect(bakeHits(42, slot, null, SR, resample).hits[0].map((t) => t[0])).toEqual(takes);
    // (Its length stays near: the takes are one drum.)
    for (const t of takes) expect(Math.abs(t.length / takes[0].length - 1)).toBeLessThan(0.1);
  });

  it("both: every layer has every take; the signature follows the two settings; a stored kit keeps them, held to 0–1", () => {
    const slot = { ...newSlot(38, null, "snare"), velTone: 0.6, vary: 0.4 };
    const set = bakeHits(38, slot, null, SR, resample);
    expect(set.hits.map((l) => l.length)).toEqual([TAKES.length, TAKES.length, TAKES.length]);
    const sig = (s: typeof slot) => hitSignature(38, s, null, SR);
    expect(sig({ ...slot })).toBe(sig(slot));
    expect(sig({ ...slot, velTone: 0.7 })).not.toBe(sig(slot));
    expect(sig({ ...slot, vary: 0 })).not.toBe(sig(slot));
    expect(isShaped(slot)).toBe(true);
    const [kept, old] = sanitizeKit({ slots: [{ key: 38, velTone: 3, vary: 0.4 }, { key: 36 }] }).slots.sort((a, b) => b.key - a.key);
    expect([kept.velTone, kept.vary]).toEqual([1, 0.4]);
    expect([old.velTone, old.vary]).toEqual([0, 0]);
  });
});

describe("a recording's 響き: 太さ, 音程の落ち方, 共鳴 (design.md 70)", () => {
  /** How much of `x` is at `hz` (over samples from..to). */
  const at = (x: Float32Array, hz: number, from = 0, to = x.length) => {
    let re = 0;
    let im = 0;
    for (let i = from; i < to; i++) {
      re += x[i] * Math.cos((2 * Math.PI * hz * i) / SR);
      im += x[i] * Math.sin((2 * Math.PI * hz * i) / SR);
    }
    return Math.hypot(re, im) / Math.max(1, to - from);
  };
  /** A struck sound: a click (energy at every pitch; 5 ms in, past the hit's fade-in) into a tone at 600 Hz, 0.1 s long. */
  const struck = () => {
    const n = Math.round(0.1 * SR);
    const x = Float32Array.from({ length: n }, (_, i) => (i < 240 ? 0 : 0.4 * Math.sin((2 * Math.PI * 600 * i) / SR) * Math.exp(-(i - 240) / (0.02 * SR))));
    x[240] = 0.8;
    x[241] = -0.5;
    return { channels: [x], sampleRate: SR };
  };
  const base = () => ({ ...newSlot(36, "s", "kick"), fade: 0 });

  it("at rest they change nothing: a slot kept before them (none of the three in it) makes the hit it made", () => {
    const old = sanitizeKit({ slots: [{ key: 36, sample: "s", name: "kick", fade: 0, bright: 3 }] }).slots[0];
    expect([old.low, old.drop, old.res]).toEqual([0, 0, 0]);
    const { low: _low, drop: _drop, res: _res, resNote: _note, resSec: _sec, ...before } = old;
    void [_low, _drop, _res, _note, _sec];
    expect(bakeHit(36, old, audio(), SR, resample)).toEqual(bakeHit(36, before as typeof old, audio(), SR, resample));
    expect(hitSignature(36, old, audio(), SR)).toBe(hitSignature(36, before as typeof old, audio(), SR));
  });

  it("太さ: the lows up or down, the rest about where it was — on a plain drum too", () => {
    // (A tone at 100 Hz and one at 2 kHz, to see each.)
    const two = { channels: [Float32Array.from({ length: Math.round(0.3 * SR) }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 100 * i) / SR) + 0.3 * Math.sin((2 * Math.PI * 2000 * i) / SR))], sampleRate: SR };
    const plain = bakeHit(36, base(), two, SR, resample)[0];
    const thick = bakeHit(36, { ...base(), low: 6 }, two, SR, resample)[0];
    const thin = bakeHit(36, { ...base(), low: -12 }, two, SR, resample)[0];
    const mid = [4800, 12000] as const;
    expect(20 * Math.log10(at(thick, 100, ...mid) / at(plain, 100, ...mid))).toBeGreaterThan(4);
    expect(20 * Math.log10(at(thin, 100, ...mid) / at(plain, 100, ...mid))).toBeLessThan(-8);
    expect(Math.abs(20 * Math.log10(at(thick, 2000, ...mid) / at(plain, 2000, ...mid)))).toBeLessThan(0.5);
    const kick = bakeHit(36, newSlot(36, null, "kick"), null, SR, resample)[0];
    const thinKick = bakeHit(36, { ...newSlot(36, null, "kick"), low: -12 }, null, SR, resample)[0];
    expect(rms(thinKick)).toBeLessThan(0.5 * rms(kick));
    expect(hitSignature(36, { ...base(), low: 6 }, two, SR)).not.toBe(hitSignature(36, base(), two, SR));
  });

  it("音程の落ち方: the recording starts high and is at its own pitch soon after, a little shorter", () => {
    const tone = { channels: [Float32Array.from({ length: Math.round(0.3 * SR) }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 200 * i) / SR))], sampleRate: SR };
    const plain = bakeHit(36, base(), tone, SR, resample)[0];
    const fall = bakeHit(36, { ...base(), drop: 1 }, tone, SR, resample)[0];
    // The first 5 ms: near an octave up (400 Hz) — more there than at 200; after 150 ms: at 200.
    expect(at(fall, 370, 0, 240)).toBeGreaterThan(at(fall, 200, 0, 240));
    expect(at(plain, 370, 0, 240)).toBeLessThan(at(plain, 200, 0, 240));
    const late = [7200, 12000] as const;
    expect(at(fall, 200, ...late)).toBeGreaterThan(0.9 * at(plain, 200, ...late));
    // (What it read faster, it has not: 25 ms of an octave's fall is 25 ms shorter.)
    expect(plain.length - fall.length).toBeGreaterThan(Math.round(0.02 * SR));
    expect(plain.length - fall.length).toBeLessThan(Math.round(0.03 * SR));
    expect(hitSignature(36, { ...base(), drop: 1 }, tone, SR)).not.toBe(hitSignature(36, base(), tone, SR));
  });

  it("共鳴: the hit rings on at the pitch chosen, for the time chosen, as loud as asked", () => {
    const dry = bakeHit(36, base(), struck(), SR, resample)[0];
    const slot = { ...base(), res: 1, resNote: 33, resSec: 0.4 };
    const [wet] = bakeHit(36, slot, struck(), SR, resample);
    // Longer by the ring; after the recording's end there is a tone at 55 Hz (A1) and nothing of the 600 Hz.
    expect(wet.length).toBe(dry.length + Math.round(0.4 * SR));
    const after = [dry.length, dry.length + 4800] as const;
    expect(at(wet, 55, ...after)).toBeGreaterThan(20 * at(wet, 600, ...after));
    expect(rms(wet, ...after)).toBeGreaterThan(0.05);
    // It dies away: 60 dB over the 0.4 s, so about 30 dB between 0.1 s and 0.3 s after the strike.
    const early = rms(wet, Math.round(0.1 * SR), Math.round(0.12 * SR));
    const end = rms(wet, Math.round(0.3 * SR), Math.round(0.32 * SR));
    expect(20 * Math.log10(early / end)).toBeGreaterThan(24);
    expect(20 * Math.log10(early / end)).toBeLessThan(36);
    expect(Math.abs(wet[wet.length - 1])).toBe(0);
    // The ring alone (what was added): its peak is the recording's at 100%, half of it at 50%.
    const ring = (amount: number) => {
      const y = bakeHit(36, { ...slot, res: amount }, struck(), SR, resample)[0];
      return peak(y.map((v, i) => v - (dry[i] ?? 0)));
    };
    expect(ring(1) / peak(dry)).toBeCloseTo(1, 2);
    expect(ring(0.5) / peak(dry)).toBeCloseTo(0.5, 2);
    // Another pitch, another ring; a recording twice as loud rings twice as loud.
    const high = bakeHit(36, { ...slot, resNote: 64 }, struck(), SR, resample)[0];
    expect(at(high, 330, ...after)).toBeGreaterThan(20 * at(high, 55, ...after));
    const loud = struck();
    loud.channels[0] = loud.channels[0].map((v) => v * 0.5);
    const half = bakeHit(36, slot, loud, SR, resample)[0];
    expect(rms(half, ...after) / rms(wet, ...after)).toBeCloseTo(0.5, 2);
    // Its settings are part of what the hit is made from — how it rings only while there is some.
    expect(hitSignature(36, slot, struck(), SR)).not.toBe(hitSignature(36, base(), struck(), SR));
    expect(hitSignature(36, { ...slot, resNote: 40 }, struck(), SR)).not.toBe(hitSignature(36, slot, struck(), SR));
    expect(hitSignature(36, { ...base(), resNote: 40, resSec: 1 }, struck(), SR)).toBe(hitSignature(36, base(), struck(), SR));
    expect(isShaped({ ...base(), resNote: 40, resSec: 1 })).toBe(false);
    expect(isShaped(slot)).toBe(true);
  });

  it("a recording in two channels rings in two, by one measure", () => {
    const x = struck().channels[0];
    const two = { channels: [x, x.map((v) => v * 0.5)], sampleRate: SR };
    const [l, r] = bakeHit(36, { ...base(), res: 1, resNote: 45, resSec: 0.2 }, two, SR, resample);
    expect(l.length).toBe(r.length);
    const after = [x.length, x.length + 2400] as const;
    expect(rms(r, ...after) / rms(l, ...after)).toBeCloseTo(0.5, 2);
  });
});

describe("a plain drum kept as a recording of its hit (design.md 89)", () => {
  it("sounds on another key as it did on its own: a shaped plain kick put on the hi-hat's key", () => {
    const kick = { ...newSlot(36, null, "kick"), tune: -3, decay: 1.6, drive: 0.4, gain: 0.8 };
    const saved = usualHit(bakeHits(36, kick, null, SR, resample));
    // On the hi-hat's key the same knobs make another sound: the plain drum is the key's own.
    const onHat = bakeHit(42, { ...kick, key: 42 }, null, SR, resample);
    expect(Math.abs(onHat[0].length - saved[0].length) > 100 || rms(onHat[0]) < rms(saved[0]) * 0.7 || rms(onHat[0]) > rms(saved[0]) * 1.4).toBe(true);
    // Its hit as a recording on that key, with nothing set but no fade at its end: the kick again, 2 ms later.
    const placed = bakeHit(42, { ...newSlot(42, "x", "kick"), fade: 0 }, { channels: asRecording(saved, SR), sampleRate: SR }, SR, resample);
    const pad = placed[0].length - saved[0].length;
    expect(pad).toBe(Math.round(0.002 * SR));
    let worst = 0;
    for (let i = 0; i < saved[0].length; i++) worst = Math.max(worst, Math.abs(placed[0][pad + i] - saved[0][i]));
    expect(worst).toBeLessThan(1e-6);
    expect(peak(placed[0].subarray(0, pad))).toBe(0);
  });
});

describe("重ねる音: a key's hit with the sounds under it (design.md 93)", () => {
  it("each sound under it is added to every hit of the key, from the first sample on, as long as the longest", () => {
    const base = bakeHits(38, { ...newSlot(38, null, "snare"), velTone: 1, vary: 1 }, null, SR, resample);
    // (The takes are not all as long: 揺らぎ moves a plain drum's length.)
    const longest = Math.max(...base.hits.flat().map((h) => h[0].length));
    const first = base.hits[0][0][0].slice();
    const long = Float32Array.from({ length: longest + 1000 }, (_, i) => 0.1 * Math.sin(i / 20));
    const short = Float32Array.from({ length: 500 }, () => 0.05);
    const out = withLayers(base, [[long], [short]]);
    expect(out.velocities).toEqual(base.velocities);
    expect(out.hits.length).toBe(VELOCITY_LAYERS.length);
    expect(out.hits[0].length).toBe(TAKES.length);
    for (const [v, takes] of out.hits.entries()) {
      for (const [t, hit] of takes.entries()) {
        const own = base.hits[v][t][0];
        expect(hit).toHaveLength(1);
        expect(hit[0].length).toBe(long.length);
        for (const i of [0, 100, 499, 500, own.length - 1, own.length + 500]) expect(hit[0][i]).toBeCloseTo((own[i] ?? 0) + long[i] + (i < 500 ? 0.05 : 0), 6);
      }
    }
    // (The key's own hits are not changed in place.)
    expect(base.hits[0][0][0]).toEqual(first);
    // None under it: the set itself.
    expect(withLayers(base, [])).toBe(base);
  });
  it("two channels when any of them has two: a one-channel sound is on both sides", () => {
    const base = bakeHits(36, undefined, null, SR, resample);
    const left = new Float32Array(100).fill(0.2);
    const right = new Float32Array(100).fill(-0.2);
    const [l, r] = withLayers(base, [[left, right]]).hits[0][0];
    const own = base.hits[0][0][0];
    expect(l[50]).toBeCloseTo(own[50] + 0.2, 6);
    expect(r[50]).toBeCloseTo(own[50] - 0.2, 6);
    expect(r[own.length - 1]).toBeCloseTo(own[own.length - 1], 6);
  });
  it("the key's 音量 and パン are on what lies under it: its own times the key's, its place moved by the key's", () => {
    const layer = { ...newSlot(38, "s2", "snare2"), gain: 0.5, pan: 0.25 };
    expect(layerShape(layer, { ...newSlot(38, "s1", "snare1"), gain: 0.8, pan: -0.5, tune: 7, drive: 0.6 })).toEqual({ ...layer, gain: 0.4, pan: -0.25 });
    expect(layerShape(layer, { ...newSlot(38, null, "x"), pan: 1 }).pan).toBe(1);
    expect(layerShape(layer, undefined)).toEqual(layer);
    // Half the volume on the key: the whole hit — its own sound and the one under it — is half.
    const under = audio();
    const whole = (gain: number) => {
      const host = { ...newSlot(38, null, "snare"), gain };
      return withLayers(bakeHits(38, host, null, SR, resample), [bakeHit(38, layerShape(layer, host), under, SR, resample)]).hits[0][0];
    };
    const full = whole(1);
    const half = whole(0.5);
    expect(half.length).toBe(full.length);
    for (const i of [10, 1000, 5000]) for (const c of [0, 1]) expect(half[c][i]).toBeCloseTo(full[c][i] / 2, 6);
  });
});

describe("重ねる音: a plain drum under a key (design.md 94)", () => {
  it("is the drum it is — a kick under the snare is the kick's own hit, in its kind — whatever key it lies under", () => {
    const host = newSlot(38, null, "スネア");
    const kick = { ...newSlot(36, null, "キック(808 風)"), tune: -2, decay: 2.2 };
    const own = bakeHits(38, host, null, SR, resample);
    const under = bakeHit(kick.key, layerShape(kick, host), null, SR, resample);
    expect(under[0]).toEqual(renderDrum(36, SR, { tune: -2, decay: 2.2 }));
    const hit = withLayers(own, [under]).hits[0][0][0];
    const snare = own.hits[0][0][0];
    expect(hit.length).toBe(Math.max(snare.length, under[0].length));
    for (const i of [0, 200, 3000, snare.length - 1]) expect(hit[i]).toBeCloseTo(snare[i] + (under[0][i] ?? 0), 6);
  });
});
