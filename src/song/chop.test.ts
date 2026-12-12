import { describe, expect, it } from "vitest";
import { chopAssign, chopKey, chopPlays, chopShift, nameOf } from "./chop";

const has = (...names: number[]) => Array.from({ length: 12 }, (_, i) => names.includes(i));

describe("音階セット: which name plays which cut (design.md 71)", () => {
  it("a note's name is the same in every octave", () => {
    expect([60, 72, 48, 61, 59, 0, 127].map(nameOf)).toEqual([0, 0, 0, 1, 11, 0, 7]);
  });

  it("a name with a cut plays its own; one without plays the nearest, or nothing", () => {
    // C, E and G have cuts.
    expect(chopPlays(has(0, 4, 7), true)).toEqual([0, 0, 0, 4, 4, 4, 7, 7, 7, 7, 0, 0]);
    expect(chopPlays(has(0, 4, 7), false)).toEqual([0, -1, -1, -1, 4, -1, -1, 7, -1, -1, -1, -1]);
    // (D is as far from C as from E: the lower one.)
    expect(chopPlays(has(0, 4), true)[2]).toBe(0);
    // (B is nearest C, round the octave's end.)
    expect(chopPlays(has(0, 4), true)[11]).toBe(0);
  });

  it("an empty set plays nothing, a full one only its own", () => {
    expect(chopPlays(has(), true)).toEqual(new Array(12).fill(-1));
    expect(chopPlays(has(0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11), true)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  });

  it("how far a cut is moved to a name: the nearest way, whatever the octave", () => {
    expect(chopShift(0, 60)).toBe(0);
    expect(chopShift(0, 60.3)).toBeCloseTo(-0.3, 9);
    expect(chopShift(2, 61.63)).toBeCloseTo(0.37, 9);
    expect(chopShift(0, 71)).toBe(1); // B up to C
    expect(chopShift(11, 60)).toBe(-1); // C down to B
    expect(chopShift(6, 60)).toBe(6);
    expect(chopKey(2, 61.63)).toBe(62);
    expect(chopKey(0, 71.2)).toBe(72);
    expect(chopKey(11, 48.1)).toBe(47);
  });

  it("cuts go to the names they were recorded at; what is set stays", () => {
    const cuts = [
      { id: "a/1", root: 60.1 }, // C
      { id: "a/2", root: 61.63 }, // D (−37¢)
      { id: "a/3", root: 62.05 }, // D, nearer
      { id: "b/1", root: 79.4 }, // G, an octave up
      { id: "b/2", root: 64 }, // E
    ];
    const first = chopAssign(new Array(12).fill(null), cuts);
    expect(first.filled).toBe(4);
    expect(first.slots[0]).toBe("a/1");
    expect(first.slots[2]).toBe("a/3");
    expect(first.slots[4]).toBe("b/2");
    expect(first.slots[7]).toBe("b/1");
    expect(first.slots.filter((s) => s !== null)).toHaveLength(4);
    // E already has a cut put there by hand (one recorded at D): it stays, and that cut is not put on D as well.
    const hand = new Array(12).fill(null) as (string | null)[];
    hand[4] = "a/3";
    const second = chopAssign(hand, cuts);
    expect(second.slots[4]).toBe("a/3");
    expect(second.slots[2]).toBe("a/2");
    expect(second.filled).toBe(3);
    // Nothing left to place: nothing changes.
    expect(chopAssign(second.slots, cuts)).toEqual({ slots: second.slots, filled: 0 });
  });
});
