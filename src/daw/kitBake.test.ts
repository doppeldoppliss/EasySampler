import { describe, expect, it } from "vitest";
import { resample } from "../engine/prepare";
import { renderDrum } from "../song/drumSynth";
import { newSlot } from "./kit";
import { bakeHit, hitSignature } from "./kitBake";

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
