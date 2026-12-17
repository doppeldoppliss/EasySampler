import { describe, expect, it } from "vitest";
import { PERCUSSION_KEYS } from "../song/drumParts";
import { emptyKit, newSlot, sanitizeKit, slotFor, type KitSlot } from "./kit";
import { bakeHit } from "./kitBake";
import { hitLevelDb, kitTargetDb } from "./kitBalance";
import { applyKitSet, KIT_SETS, kitSetOf, setKeys, setType } from "./kitSets";
import { typeOf, typesFor } from "./kitTypes";

const SR = 48000;
const level = (key: number, s: KitSlot | undefined) => hitLevelDb(bakeHit(key, s, null, SR, (x) => x), SR);

describe("簡易ドラムのセット (design.md 99)", () => {
  it("names only types its drums have", () => {
    for (const set of KIT_SETS) {
      for (const key of [35, 36, 37, 38, 39, 41, 42, 46, 49, 51, 52, 53, 55, 56, 54, 63]) {
        const id = setType(set, key).id;
        const named = set.keys?.[key] ?? set.types[({ 35: "kick", 36: "kick", 37: "rim", 38: "snare", 39: "clap", 41: "tom", 42: "hat", 46: "openHat", 56: "cowbell", 54: "click", 63: "click" } as const)[key as 35] ?? "cymbal"];
        expect(id, `${set.id} ${key}`).toBe(named ?? "standard");
      }
    }
    expect(new Set(KIT_SETS.map((s) => s.id)).size).toBe(KIT_SETS.length);
  });

  it("each set is what the kit then holds, every drum about as loud as it was, and 標準 is the kit as it began", () => {
    const used = [40, 54, 63, 81];
    for (const set of KIT_SETS) {
      const kit = emptyKit();
      applyKitSet(kit, set, used, level);
      expect(kitSetOf(kit, used)?.id).toBe(set.id);
      expect(kitSetOf(sanitizeKit(JSON.parse(JSON.stringify(kit))), used)?.id).toBe(set.id);
      for (const slot of kit.slots) {
        // (A tick that became an instrument takes the instrument's place.)
        const moved = kitTargetDb(slot.key, slot.tone) - kitTargetDb(slot.key);
        const want = level(slot.key, undefined) + moved;
        if (slot.gain < 2) expect(Math.abs(level(slot.key, slot) - want), `${set.id} ${slot.key}`).toBeLessThan(0.1);
        else expect(level(slot.key, slot)).toBeLessThan(want);
        // A hit never goes past full scale by much.
        const peak = bakeHit(slot.key, slot, null, SR, (x) => x)[0].reduce((m, v) => Math.max(m, Math.abs(v)), 0);
        expect(peak, `${set.id} ${slot.key}`).toBeLessThan(1);
      }
      // (The electric snare takes the snare's settings: no slot of its own.)
      expect(slotFor(kit, 40)).toBeUndefined();
      applyKitSet(kit, KIT_SETS[0], used, level);
      expect(kitSetOf(kit, used)?.id).toBe("standard");
      for (const slot of kit.slots) expect(bakeHit(slot.key, { ...slot, gain: 1 }, null, SR, (x) => x)).toEqual(bakeHit(slot.key, undefined, null, SR, (x) => x));
    }
    expect(emptyKit().slots.length).toBe(0);
  });

  it("leaves recordings, パン, FX and what is laid under alone; one drum changed by hand is no set's", () => {
    const kit = emptyKit();
    const recording = { ...newSlot(36, "a", "my kick"), tune: 2 };
    const snare: KitSlot = { ...newSlot(38, null, "snare"), pan: 0.3, layers: [newSlot(39, null, "clap")] };
    kit.slots.push(structuredClone(recording), snare);
    expect(setKeys(kit, [])).not.toContain(36);
    expect(setKeys(kit, [35])).not.toContain(35);
    applyKitSet(kit, KIT_SETS.find((s) => s.id === "real")!, [], level);
    expect(slotFor(kit, 36)).toEqual(recording);
    expect([snare.pan, snare.layers?.length, typeOf(38, snare)?.id, snare.velTone, snare.vary]).toEqual([0.3, 1, "real", 0.6, 0.5]);
    snare.tune += 1;
    expect(kitSetOf(kit, [])).toBeNull();
  });

  it("percussion keys offer their own instrument", () => {
    for (const key of PERCUSSION_KEYS) expect(typesFor(key).map((t) => t.id).slice(0, 2)).toEqual(["standard", "own"]);
  });
});
