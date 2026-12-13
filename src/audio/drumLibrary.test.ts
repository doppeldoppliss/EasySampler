import { describe, expect, it } from "vitest";
import { newSlot } from "../daw/kit";
import { DEFAULT_FX } from "../instrument/types";
import { freeName, placed, sanitizeDrumLibrary, soundOf, type DrumSound } from "./drumLibrary";

describe("the drum sound library (design.md 79)", () => {
  it("a key's slot as a sound: its shape and its own FX stay, what a song's automatic mixing put on it does not", () => {
    const slot = { ...newSlot(38, "kitAudio1", "snare.wav"), tune: -3, bright: 4, start: 0.012, velTone: 0.5 };
    const sound = soundOf(slot, "スネア A", "lib1");
    expect(sound).toEqual({ ...slot, name: "スネア A", sample: "lib1" });
    // The level the kit balance set goes back to 100%; one set by hand since stays.
    expect(soundOf({ ...slot, gain: 0.7, balanced: 0.7 }, "s", "lib1").gain).toBe(1);
    expect(soundOf({ ...slot, gain: 0.7, balanced: 0.7 }, "s", "lib1").balanced).toBeUndefined();
    expect(soundOf({ ...slot, gain: 0.9, balanced: 0.7 }, "s", "lib1").gain).toBe(0.9);
    expect(soundOf({ ...slot, gain: 0.9 }, "s", "lib1").gain).toBe(0.9);
    // The kick's measured attack is the song's; a transient set by hand, and the rest of the rack, are the sound's.
    const auto = structuredClone(DEFAULT_FX);
    auto.transient = { on: true, auto: true, attackDb: 4, sustainDb: 0 };
    expect(soundOf({ ...slot, fx: auto }, "s", "lib1").fx).toBeUndefined();
    const both = structuredClone(auto);
    both.eq.on = true;
    const kept = soundOf({ ...slot, fx: both }, "s", "lib1").fx!;
    expect(kept.eq.on).toBe(true);
    expect(kept.transient).toEqual(DEFAULT_FX.transient);
    const hand = structuredClone(DEFAULT_FX);
    hand.transient = { on: true, attackDb: 3, sustainDb: 0 };
    expect(soundOf({ ...slot, fx: hand }, "s", "lib1").fx!.transient).toEqual(hand.transient);
    // A plain drum has no recording; the slot it came from is not touched.
    expect(soundOf({ ...newSlot(36, null, "キック"), drive: 0.3 }, "歪みキック", null)).toMatchObject({ sample: null, drive: 0.3, key: 36, name: "歪みキック" });
    expect(slot.name).toBe("snare.wav");
  });

  it("a sound put on a key: its settings there, on the kit's own copy of the recording", () => {
    const sound: DrumSound = { id: "lib1", name: "スネア A", slot: { ...newSlot(38, "lib1", "スネア A"), tune: -3 }, seconds: 0.4, addedAt: 1 };
    expect(placed(sound, 40, "kit9")).toEqual({ ...sound.slot, key: 40, sample: "kit9" });
    const there = placed(sound, 38, "kit9");
    there.tune = 5;
    expect(sound.slot.tune).toBe(-3); // a copy: the library's stays as saved
    expect(placed({ ...sound, slot: { ...sound.slot, sample: null } }, 36, null).sample).toBeNull();
  });

  it("what was stored is read back within the kit's ranges; anything else is dropped", () => {
    const good = { id: "a", name: "キック 808", slot: { ...newSlot(36, "a", "x"), tune: 99 }, seconds: 0.5, addedAt: 5 };
    const read = sanitizeDrumLibrary([good, null, 3, { id: "a", slot: newSlot(36, null, "dup") }, { id: "", slot: newSlot(36, null, "x") }, { id: "b" }, { id: "c", name: " ", slot: newSlot(42, null, "ハット"), seconds: 9 }]);
    expect(read.map((s) => s.id)).toEqual(["a", "c"]);
    expect(read[0]).toMatchObject({ name: "キック 808", seconds: 0.5, addedAt: 5 });
    expect(read[0].slot.tune).toBe(24);
    expect(read[0].slot.sample).toBe("a");
    expect(read[1]).toMatchObject({ name: "ハット", seconds: 0, addedAt: 0 });
    expect(read[1].slot.sample).toBeNull();
    expect(sanitizeDrumLibrary(undefined)).toEqual([]);
    expect(sanitizeDrumLibrary({})).toEqual([]);
  });

  it("a name already in the library gets a number", () => {
    expect(freeName("スネア", [])).toBe("スネア");
    expect(freeName("スネア", ["スネア"])).toBe("スネア 2");
    expect(freeName("スネア", ["スネア", "スネア 2", "キック"])).toBe("スネア 3");
  });
});

describe("the drum library and 重ねる音 (design.md 93)", () => {
  it("a key's sound into the library is the key's own: what lies under it is not part of it", () => {
    const slot = { ...newSlot(38, "s1", "snare1"), drive: 0.2, layers: [newSlot(38, "s2", "snare2")] };
    const sound = soundOf(slot, "スネア", "lib1");
    expect("layers" in sound).toBe(false);
    expect(sound).toMatchObject({ sample: "lib1", drive: 0.2, name: "スネア" });
    expect(slot.layers).toHaveLength(1);
  });
});
