import { describe, expect, it } from "vitest";
import { ClipSound } from "./sounds";
import { StretchReader } from "./stretch";

const SR = 48000;
/** A voice-like tone: a fundamental and its harmonics, swelling slowly. */
const voice = (sec: number, hz: number) =>
  new Float32Array(Math.round(sec * SR)).map((_, i) => {
    const t = i / SR;
    let x = 0;
    for (let h = 1; h <= 6; h++) x += Math.sin(2 * Math.PI * hz * h * t) / h;
    return 0.2 * x * (0.8 + 0.2 * Math.sin(2 * Math.PI * 2 * t));
  });
const read = (channels: Float32Array[], rate: number, keep: boolean, frames: number, start = 0) => {
  const r = new StretchReader(channels, SR, start, rate, keep);
  const l = new Float32Array(frames);
  const right = new Float32Array(frames);
  // (In odd blocks, as a player may ask for it.)
  for (let at = 0; at < frames; at += 100) r.read(l.subarray(at, Math.min(frames, at + 100)), right.subarray(at, Math.min(frames, at + 100)), Math.min(100, frames - at));
  return { l, right, pos: r.pos };
};
/** The pitch of a stretch: the lag at which it is most like itself. */
const pitchOf = (x: Float32Array, at: number) => {
  let best = 0;
  let score = -Infinity;
  for (let lag = Math.round(SR / 500); lag <= Math.round(SR / 70); lag++) {
    let dot = 0;
    let e0 = 1e-9;
    let e1 = 1e-9;
    for (let i = 0; i < 3000; i++) {
      dot += x[at + i] * x[at + i + lag];
      e0 += x[at + i] ** 2;
      e1 += x[at + i + lag] ** 2;
    }
    const s = dot / Math.sqrt(e0 * e1) - lag * 1e-5;
    if (s > score) {
      score = s;
      best = lag;
    }
  }
  return { hz: SR / best, alike: score };
};
const rms = (x: Float32Array, a: number, b: number) => Math.sqrt(x.subarray(a, b).reduce((s, v) => s + v * v, 0) / (b - a));

describe("a clip's recording at another speed (design.md 96)", () => {
  it("at speed 1 is the recording itself", () => {
    const x = voice(0.5, 140);
    const { l } = read([x], 1, true, 20000, 1000);
    for (let i = 0; i < 20000; i += 97) expect(l[i]).toBe(x[1000 + i]);
  });

  it("keeps the pitch and the level at speeds from half to twice", () => {
    for (const hz of [95, 140, 260]) {
      const x = voice(3, hz);
      for (const rate of [0.5, 0.8, 1.25, 2]) {
        const frames = Math.floor((2.5 / rate) * SR);
        const { l, pos } = read([x], rate, true, frames);
        expect(pos).toBeCloseTo(frames * rate, 0);
        for (const at of [0.2, 0.5, 0.8]) {
          const p = pitchOf(l, Math.round(frames * at));
          expect(Math.abs(1200 * Math.log2(p.hz / hz))).toBeLessThan(12);
          // (The joints do not break the wave.)
          expect(p.alike).toBeGreaterThan(0.93);
        }
        expect(rms(l, 5000, frames - 5000) / rms(x, 5000, 2.4 * SR)).toBeGreaterThan(0.93);
      }
    }
  });

  it("like a tape the pitch goes with the speed", () => {
    const { l } = read([voice(3, 140)], 1.5, false, SR);
    expect(pitchOf(l, 10000).hz).toBeCloseTo(210, -0.5);
  });

  it("keeps what happens where it should be: a click comes at its time over the speed", () => {
    const x = voice(2, 120).map((v) => v * 0.05);
    for (let i = 0; i < 60; i++) x[SR + i] += 0.9 * (1 - i / 60);
    for (const rate of [0.7, 1.4, 2]) {
      const { l } = read([x], rate, true, Math.floor((1.8 / rate) * SR));
      let loudest = 0;
      l.forEach((v, i) => {
        if (Math.abs(v) > Math.abs(l[loudest])) loudest = i;
      });
      expect(Math.abs(loudest / SR - 1 / rate)).toBeLessThan(0.025);
    }
  });

  it("plays a consonant's burst whole and on time, from a third to three times the speed", () => {
    let seed = 1;
    const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
    const unit = 0.25 * SR;
    const x = new Float32Array(unit * 21);
    const vowel = voice(0.1, 120);
    const burst = 0.008 * SR;
    const at = (k: number) => k * unit + k * 37;
    for (let k = 0; k < 20; k++) {
      for (let i = 0; i < burst; i++) x[at(k) + i] = 0.5 * noise() * (1 - i / burst);
      x.set(vowel, at(k) + 2880);
    }
    const strongest = (y: Float32Array, a: number, b: number) => {
      let best = 0;
      for (let s = Math.max(0, Math.round(a)); s + 192 < b; s += 48) best = Math.max(best, y.subarray(s, s + 192).reduce((e, v) => e + v * v, 0));
      return best;
    };
    for (const rate of [1 / 3, 0.5, 0.8, 1.25, 1.5, 2, 3]) {
      const { l } = read([x], rate, true, Math.floor((20 * unit) / rate));
      for (let k = 1; k < 19; k++) {
        const due = at(k) / rate;
        const kept = strongest(l, due - 600, due + 900) / strongest(x, at(k) - 100, at(k) + 700);
        expect(kept).toBeGreaterThan(0.8);
        let first = Math.round(due - 1000);
        while (Math.abs(l[first]) < 0.05) first++;
        expect(Math.abs(first - due) / SR).toBeLessThan(0.008);
      }
    }
  });

  it("joins both channels at the same places", () => {
    const x = voice(2, 130);
    const { l, right } = read([x, x.map((v) => -0.5 * v)], 1.3, true, SR);
    for (let i = 0; i < SR; i += 311) expect(right[i]).toBeCloseTo(-0.5 * l[i], 5);
  });

  it("an audio track's clip ends where its recording, at its speed, does", () => {
    const x = voice(1, 130);
    const s = new ClipSound(SR, () => [x]);
    s.clips = [{ material: "m", offsetSec: 0, rate: 2 }, { material: "m", offsetSec: 0.5, rate: 0.5 }];
    const seconds = (clip: number, into = 0) => {
      s.resume(clip, into, 1);
      const l = new Float32Array(480);
      let n = 0;
      for (; !s.idle() && n < 400; n++) s.render(l, new Float32Array(480), 480);
      return n / 100;
    };
    expect(seconds(0)).toBeCloseTo(0.5, 1);
    expect(seconds(1)).toBeCloseTo(1, 1);
    // Started part-way (in the song's time).
    expect(seconds(1, 0.6)).toBeCloseTo(0.4, 1);
  });
});
