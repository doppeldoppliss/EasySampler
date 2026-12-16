import { describe, expect, it } from "vitest";
import { soundHeads } from "./soundHeads";

const SR = 44100;
/** A line of syllables: each a hiss, a burst or nothing, then a vowel. */
function line(list: readonly { at: number; before: "s" | "k" | ""; sec: number }[], sec: number): Float32Array {
  const x = new Float32Array(Math.round(sec * SR));
  let seed = 3;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (const q of list) {
    const v = Math.round(q.at * SR);
    let last = 0;
    if (q.before === "s") for (let i = -0.09 * SR; i < 0; i++) {
      const n = noise();
      x[Math.round(v + i)] += 0.06 * (n - last); // (a hiss: its low part taken out)
      last = n;
    }
    if (q.before === "k") for (let i = 0; i < 0.01 * SR; i++) x[Math.round(v - 0.03 * SR + i)] += 0.1 * noise();
    for (let i = 0; i < q.sec * SR; i++) {
      const t = i / SR;
      const g = Math.min(1, t / 0.01, (q.sec - t) / 0.03);
      for (let h = 1; h <= 12; h++) x[v + i] += ((0.12 * g) / h) * Math.sin(2 * Math.PI * 150 * h * t);
    }
  }
  return x;
}

describe("where a line's sounds set in (design.md 97)", () => {
  const list = [
    { at: 0.2, before: "s", sec: 0.15 },
    { at: 0.5, before: "k", sec: 0.12 },
    { at: 0.8, before: "s", sec: 0.15 },
    { at: 1.1, before: "", sec: 0.2 },
  ] as const;
  const x = line(list, 1.5);

  it("at the vowel, not at the hiss or the burst before it", () => {
    const heads = soundHeads([x], SR, 0, 1.5);
    expect(heads).toHaveLength(4);
    heads.forEach((h, i) => expect(Math.abs(h.at - list[i].at)).toBeLessThan(0.015));
  });

  it("the cut leaves the consonant whole", () => {
    const heads = soundHeads([x], SR, 0, 1.5);
    expect(heads[1].cut).toBeLessThan(0.471);
    expect(heads[1].cut).toBeGreaterThan(0.34);
    expect(heads[2].cut).toBeLessThan(0.725);
    expect(heads[2].cut).toBeGreaterThan(0.6);
  });

  it("only in the stretch asked for, and nothing in silence", () => {
    expect(soundHeads([x], SR, 0.45, 1).map((h) => Math.round(h.at * 10) / 10)).toEqual([0.5, 0.8]);
    expect(soundHeads([new Float32Array(SR)], SR, 0, 1)).toEqual([]);
    expect(soundHeads([], SR, 0, 1)).toEqual([]);
  });
});
