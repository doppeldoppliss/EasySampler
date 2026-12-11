import { describe, expect, it } from "vitest";
import { resample } from "../engine/prepare";
import { renderDrum } from "../song/drumSynth";
import { DEFAULT_FX, type FxSettings } from "../instrument/types";
import { hitFx, isShaped, newSlot, sanitizeKit } from "./kit";
import { DEFAULT_VELOCITY } from "./model";
import { bakeHit, bakeHits, hitSignature, TAKES, USUAL_VELOCITY, usualHit, VELOCITY_LAYERS } from "./kitBake";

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
