import { describe, expect, it } from "vitest";
import { drumKindOf, TONE_KNOBS, TONE_RANGE, type DrumKind } from "../song/drumSynth";
import { newSlot, sanitizeKit, SHAPE_RANGE, type KitSlot } from "./kit";
import { bakeHit } from "./kitBake";
import { hitLevelDb } from "./kitBalance";
import { applyType, chooseType, DRUM_TYPES, TYPE_KNOBS, typeOf, typesFor } from "./kitTypes";

const SR = 48000;
/** A key of each kind. */
const KEY: Record<DrumKind, number> = { kick: 36, snare: 38, clap: 39, rim: 37, hat: 42, openHat: 46, cymbal: 49, tom: 45, cowbell: 56, click: 60 };
const STEP: Record<string, number> = { tune: 0.5, decay: 0.05, attackDb: 1, bright: 1, drive: 0.05 };
const onStep = (v: number, step: number) => Math.abs(v / step - Math.round(v / step)) < 1e-9;
const none = (x: Float32Array, ratio: number) => {
  void ratio;
  return x;
};

describe("a plain drum's types (design.md 69)", () => {
  it("every kind of drum has some, the plain drum first", () => {
    for (const kind of Object.keys(KEY) as DrumKind[]) {
      const types = DRUM_TYPES[kind];
      expect(drumKindOf(KEY[kind])).toBe(kind);
      expect(types.length, kind).toBeGreaterThanOrEqual(4);
      expect(types[0]).toEqual({ id: "standard", label: "標準" });
      expect(new Set(types.map((t) => t.id)).size).toBe(types.length);
      expect(new Set(types.map((t) => t.label)).size).toBe(types.length);
    }
  });

  it("a type's values are inside the sliders' ranges and on their steps, and only the kind's own knobs", () => {
    for (const kind of Object.keys(KEY) as DrumKind[]) {
      for (const type of DRUM_TYPES[kind]) {
        for (const [knob, v] of Object.entries(type.shape ?? {})) {
          const r = SHAPE_RANGE[knob as (typeof TYPE_KNOBS)[number]];
          expect(v >= r.min && v <= (knob === "decay" ? 3 : r.max), `${kind} ${type.id} ${knob}`).toBe(true);
          expect(onStep(v, STEP[knob]), `${kind} ${type.id} ${knob}`).toBe(true);
        }
        for (const [knob, v] of Object.entries(type.tone ?? {})) {
          expect(TONE_KNOBS[kind], `${kind} ${type.id}`).toContain(knob);
          const r = TONE_RANGE[knob as keyof typeof TONE_RANGE];
          expect(v >= r.min && v <= r.max && onStep(v, 0.05), `${kind} ${type.id} ${knob}`).toBe(true);
        }
      }
    }
  });

  it("each type of a kind is a different hit", () => {
    for (const kind of Object.keys(KEY) as DrumKind[]) {
      const key = KEY[kind];
      const hits = typesFor(key).map((type) => {
        const slot = newSlot(key, null, "x");
        applyType(slot, type);
        return bakeHit(key, slot, null, SR, none)[0];
      });
      for (let a = 0; a < hits.length; a++) {
        for (let b = a + 1; b < hits.length; b++) {
          // How far apart two hits are, against their own size (0 = the same hit).
          const n = Math.max(hits[a].length, hits[b].length);
          let diff = 0;
          let size = 0;
          for (let i = 0; i < n; i++) {
            const x = hits[a][i] ?? 0;
            const y = hits[b][i] ?? 0;
            diff += (x - y) ** 2;
            size += x * x + y * y;
          }
          expect(diff / size, `${kind}: ${typesFor(key)[a].id} / ${typesFor(key)[b].id}`).toBeGreaterThan(0.05);
        }
      }
    }
  });

  it("the plain drum's hit is not changed by being chosen", () => {
    for (const kind of Object.keys(KEY) as DrumKind[]) {
      const key = KEY[kind];
      const slot = newSlot(key, null, "x");
      applyType(slot, typesFor(key)[0]);
      expect(bakeHit(key, slot, null, SR, none)[0]).toEqual(bakeHit(key, undefined, null, SR, none)[0]);
    }
  });

  it("chosen in the page, a type is as loud as the drum was (its 音量 moved), and the kit balance may still set it", () => {
    const level = (key: number) => (s: ReturnType<typeof newSlot>) => hitLevelDb(bakeHit(key, s, null, SR, none), SR);
    // Without it the driven snare is far louder than the plain one.
    const loud = newSlot(38, null, "snare");
    applyType(loud, typesFor(38).find((t) => t.id === "909")!);
    expect(level(38)(loud) - level(38)(newSlot(38, null, "snare"))).toBeGreaterThan(8);
    for (const kind of Object.keys(KEY) as DrumKind[]) {
      const key = KEY[kind];
      for (const type of typesFor(key)) {
        const slot = { ...newSlot(key, null, "x"), gain: 0.8 };
        const before = level(key)(slot);
        chooseType(slot, type, level(key));
        expect(typeOf(key, slot)).toBe(type);
        // (To the slider's top and no further: a type much quieter than the plain drum stays a little under.)
        if (slot.gain < 2) expect(Math.abs(level(key)(slot) - before), `${kind} ${type.id}`).toBeLessThan(0.05);
        else expect(level(key)(slot)).toBeLessThan(before);
        // Moved by hand before (80%): the balance leaves it.
        expect(slot.balanced).toBeUndefined();
      }
    }
    // One at 100% (the balance may set it) is still the balance's to set; and back to the plain drum is back to 100%.
    const slot = newSlot(38, null, "snare");
    chooseType(slot, typesFor(38).find((t) => t.id === "909")!, level(38));
    expect(slot.gain).toBeLessThan(0.4);
    expect(slot.balanced).toBe(slot.gain);
    chooseType(slot, typesFor(38)[0], level(38));
    expect([slot.gain, slot.balanced]).toEqual([1, 1]);
  });

  it("choosing one sets the character and leaves the rest; the type shown is the one the knobs hold", () => {
    const slot: KitSlot = { ...newSlot(38, null, "snare"), gain: 0.5, pan: 0.3, velTone: 0.6, vary: 0.4, reverse: true, drive: 0.5, tone: { snap: 0.1 } };
    const fat = typesFor(38).find((t) => t.id === "fat")!;
    applyType(slot, fat);
    expect([slot.tune, slot.decay, slot.attackDb, slot.bright, slot.drive]).toEqual([-5, 1.5, 0, 0, 0]);
    expect(slot.tone).toEqual({ snap: 0.6, ring: 0.15, wire: 1.3 });
    expect([slot.gain, slot.pan, slot.velTone, slot.vary, slot.reverse]).toEqual([0.5, 0.3, 0.6, 0.4, true]);
    expect(typeOf(38, slot)).toBe(fat);
    // Kept with the song and read back: still that type.
    expect(typeOf(38, sanitizeKit(JSON.parse(JSON.stringify({ slots: [slot] }))).slots[0])?.id).toBe("fat");
    // A knob moved by hand: no type's.
    slot.tune = -4;
    expect(typeOf(38, slot)).toBeNull();
    slot.tune = -5;
    slot.tone = { ...slot.tone, ring: 0.5 };
    expect(typeOf(38, slot)).toBeNull();
    // Back to the plain drum; a key with no slot is the plain drum; a knob of another kind of drum is not looked at.
    applyType(slot, typesFor(38)[0]);
    expect(slot.tone).toEqual({});
    expect(typeOf(38, slot)?.id).toBe("standard");
    expect(typeOf(38, undefined)?.id).toBe("standard");
    expect(typeOf(38, { ...newSlot(38, null, "x"), tone: { metal: 0.5 } })?.id).toBe("standard");
  });
});
