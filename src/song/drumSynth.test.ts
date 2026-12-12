import { describe, expect, it } from "vitest";
import { BackingSynth } from "./backing";
import { drumKindOf, renderDrum, sanitizeTone, toneOf } from "./drumSynth";

const SR = 48000;

/** The backing synth's own hit on `key` (a fresh synth, full velocity). */
function live(key: number, frames: number): Float32Array {
  const synth = new BackingSynth(SR);
  const out = new Float32Array(frames);
  synth.noteOn(key, 1, true);
  for (let at = 0; at < frames; at += 128) {
    const block = out.subarray(at, Math.min(frames, at + 128));
    synth.renderAdd(block, block, block.length, 1);
  }
  return out;
}
const rms = (x: Float32Array, from = 0, to = x.length) => {
  let s = 0;
  for (let i = from; i < to; i++) s += x[i] * x[i];
  return Math.sqrt(s / Math.max(1, to - from));
};
const peak = (x: Float32Array) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
/** The strongest frequency between two (Hz), by a plain scan. */
function strongest(x: Float32Array, lo: number, hi: number, from = 0, to = x.length): number {
  let best = 0;
  let at = lo;
  for (let f = lo; f <= hi; f *= 2 ** (1 / 24)) {
    let re = 0;
    let im = 0;
    for (let i = from; i < to; i++) {
      re += x[i] * Math.cos((2 * Math.PI * f * i) / SR);
      im += x[i] * Math.sin((2 * Math.PI * f * i) / SR);
    }
    const p = re * re + im * im;
    if (p > best) {
      best = p;
      at = f;
    }
  }
  return at;
}

describe("renderDrum (the plain drums, made ahead)", () => {
  it("at the defaults, the kinds the backing synth has come out as it plays them", () => {
    for (const key of [36, 35, 38, 40, 42, 46, 49, 55, 45, 50, 60]) {
      const made = renderDrum(key, SR);
      const heard = live(key, made.length);
      // (All but the last few ms, which the made hit fades to nothing.)
      let diff = 0;
      for (let i = 0; i < made.length - 200; i++) diff = Math.max(diff, Math.abs(made[i] - heard[i]));
      expect(diff, `key ${key}`).toBeLessThan(1e-5);
      expect(Math.abs(made[made.length - 1])).toBe(0);
    }
  });

  it("the clap, the rim and the cowbell have sounds of their own", () => {
    expect([39, 37, 56].map(drumKindOf)).toEqual(["clap", "rim", "cowbell"]);
    const clap = renderDrum(39, SR);
    // Three bursts 11 ms apart, then the tail: loud at each burst's start, quieter just before the next.
    const at = (ms: number) => rms(clap, Math.round((ms / 1000) * SR), Math.round(((ms + 2) / 1000) * SR));
    expect(at(11.5)).toBeGreaterThan(1.5 * at(8.5));
    expect(at(22.5)).toBeGreaterThan(1.5 * at(19.5));
    expect(peak(clap)).toBeCloseTo(0.35 * 0.9, 2);
    expect(clap.length / SR).toBeCloseTo(0.253, 2);
    // Its noise sits around 1.2 kHz, not across the band as the snare's.
    expect(strongest(clap, 300, 8000)).toBeGreaterThan(800);
    expect(strongest(clap, 300, 8000)).toBeLessThan(1800);
    const rim = renderDrum(37, SR);
    expect(rim.length / SR).toBeCloseTo(0.05, 2);
    expect(strongest(rim, 300, 4000)).toBeCloseTo(1700, -2);
    const bell = renderDrum(56, SR);
    expect(peak(bell)).toBeGreaterThan(0.1);
    const ring = strongest(bell, 400, 1000);
    expect([540, 800].some((f) => Math.abs(ring - f) < 40)).toBe(true);
  });

  it("高さ moves the pitch and keeps the length; 長さ the length", () => {
    const plain = renderDrum(36, SR);
    const up = renderDrum(36, SR, { tune: 12 });
    expect(up.length).toBe(plain.length);
    const late = (x: Float32Array) => strongest(x, 30, 200, Math.round(0.15 * SR), Math.round(0.3 * SR));
    expect(late(plain)).toBeCloseTo(45, -1);
    expect(late(up) / late(plain)).toBeGreaterThan(1.9);
    expect(late(up) / late(plain)).toBeLessThan(2.1);
    expect(renderDrum(36, SR, { decay: 2 }).length).toBe(2 * plain.length);
    expect(renderDrum(42, SR, { decay: 0.5 }).length).toBe(Math.floor(0.025 * SR));
  });

  it("the knobs: the kick's fall and click, the snare's noise, the hat's metal", () => {
    // No fall: the kick starts where it ends.
    const flat = renderDrum(36, SR, { tone: { sweep: 0 } });
    const head = (x: Float32Array) => strongest(x, 30, 400, 0, Math.round(0.02 * SR));
    expect(head(flat)).toBeLessThan(70);
    expect(head(renderDrum(36, SR))).toBeGreaterThan(90);
    expect(head(renderDrum(36, SR, { tone: { sweep: 2 } }))).toBeGreaterThan(head(renderDrum(36, SR)) * 1.3);
    // A click: highs in the first ms that the plain kick does not have.
    const highs = (x: Float32Array) => {
      let s = 0;
      for (let i = 1; i < Math.round(0.004 * SR); i++) s += (x[i] - x[i - 1]) ** 2;
      return s;
    };
    expect(highs(renderDrum(36, SR, { tone: { click: 1 } }))).toBeGreaterThan(20 * highs(renderDrum(36, SR)));
    // All body: a tone at 190 Hz; all noise: no such peak.
    const body = renderDrum(38, SR, { tone: { snap: 0 } });
    expect(strongest(body, 100, 400)).toBeCloseTo(190, -1);
    // Metal: as loud as the noise it replaces, and not the same sound.
    const noise = renderDrum(46, SR);
    const metal = renderDrum(46, SR, { tone: { metal: 1 } });
    expect(rms(metal) / rms(noise)).toBeGreaterThan(0.7);
    expect(rms(metal) / rms(noise)).toBeLessThan(1.4);
    let same = 0;
    for (let i = 0; i < noise.length; i++) same += noise[i] * metal[i];
    expect(Math.abs(same) / (rms(noise) * rms(metal) * noise.length)).toBeLessThan(0.2);
  });

  it("a snare's shell and wires apart (design.md 69): its overtones, the wires' length and band, its pitch's fall", () => {
    const plain = renderDrum(38, SR);
    // The knobs at their rest values: the snare as it was, sample for sample.
    expect(renderDrum(38, SR, { tone: { ring: 0, wire: 1, crisp: 0, drop: 0 } })).toEqual(plain);
    // 胴の余韻: the drumhead's next mode (190 × 1.593 = 303 Hz) is there, and the hit rings on past the plain one's end.
    const tone = (x: Float32Array, hz: number, from: number, to: number) => {
      let re = 0;
      let im = 0;
      for (let i = from; i < to; i++) {
        re += x[i] * Math.cos((2 * Math.PI * hz * i) / SR);
        im += x[i] * Math.sin((2 * Math.PI * hz * i) / SR);
      }
      return Math.hypot(re, im) / (to - from);
    };
    const shell = renderDrum(38, SR, { tone: { snap: 0, ring: 1 } });
    const dry = renderDrum(38, SR, { tone: { snap: 0 } });
    expect(tone(shell, 303, 0, dry.length)).toBeGreaterThan(8 * tone(dry, 303, 0, dry.length));
    expect(shell.length).toBe(2 * dry.length);
    expect(rms(shell, dry.length, dry.length + 2400)).toBeGreaterThan(0.002);
    // スナッピーの長さ: the noise outlasts the shell (the tail is noise: no tone at 190 Hz in it), or ends before it.
    const long = renderDrum(38, SR, { tone: { wire: 2 } });
    expect(long.length).toBe(2 * plain.length);
    const half = Math.floor(plain.length / 2);
    expect(rms(long, half, plain.length)).toBeGreaterThan(2 * rms(plain, half, plain.length));
    const short = renderDrum(38, SR, { tone: { wire: 0.3 } });
    expect(short.length).toBe(plain.length);
    // (Its second half is the shell alone: smooth, where the plain snare's is noise.)
    const rough = (x: Float32Array) => {
      let s = 0;
      for (let i = half + 1; i < plain.length - 200; i++) s += (x[i] - x[i - 1]) ** 2;
      return s;
    };
    expect(rough(short)).toBeLessThan(0.05 * rough(plain));
    // スナッピーの細さ: the noise's lows are gone (all noise, to hear it alone).
    const lows = (x: Float32Array) => [300, 500, 800, 1200].reduce((s, hz) => s + tone(x, hz, 0, x.length), 0);
    expect(lows(renderDrum(38, SR, { tone: { snap: 1, crisp: 1 } }))).toBeLessThan(0.1 * lows(renderDrum(38, SR, { tone: { snap: 1 } })));
    // 音程の落ち方: the shell starts above its note and is at it soon after.
    const fall = renderDrum(38, SR, { tone: { snap: 0, drop: 1 } });
    expect(strongest(fall, 150, 500, 0, 480)).toBeGreaterThan(240);
    expect(strongest(fall, 150, 500, 2400, 4800)).toBeCloseTo(190, -1);
  });

  it("a stored tone is repaired; a knob left out is the default", () => {
    expect(sanitizeTone({ sweep: 9, click: 0, snap: "x", metal: 0.5, other: 1 })).toEqual({ sweep: 2, metal: 0.5 });
    expect(toneOf(undefined, "snap")).toBe(0.7);
    expect(toneOf({ snap: 0.2 }, "snap")).toBe(0.2);
  });
});
