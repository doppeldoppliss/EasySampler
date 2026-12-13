import { describe, expect, it } from "vitest";
import { remapMaterials } from "../audio/projects";
import { clearOwnSound, drumRows, guessKey, isShaped, keyLabel, kitHears, kitSampleIds, newSlot, rowName, sanitizeKit, shapeFor, soundKey, toggleKitKey, type Kit } from "./kit";
import { bakeHit } from "./kitBake";

describe("drum kit", () => {
  it("puts a file on the key its name says, or the next common one free", () => {
    const none = new Set<number>();
    expect(guessKey("Kick_01", none)).toBe(36);
    expect(guessKey("snare-tight", none)).toBe(38);
    expect(guessKey("HH closed", none)).toBe(42);
    expect(guessKey("open hat", none)).toBe(46);
    expect(guessKey("clap", none)).toBe(39);
    expect(guessKey("crash cymbal", none)).toBe(49);
    expect(guessKey("キック", none)).toBe(36);
    expect(guessKey("whoosh", none)).toBe(36);
    expect(guessKey("whoosh", new Set([36, 38]))).toBe(42);
  });

  it("shows the core drums, the kit's keys and the keys the notes use, kick first", () => {
    const kit = { slots: [newSlot(56, "s1", "cowbell")] };
    expect(drumRows(kit, [{ pitch: 81 }])).toEqual([36, 37, 38, 39, 42, 46, 49, 56, 81]);
  });

  it("cuts, fades and resamples a sound as the engine plays it", () => {
    const sr = 1000;
    const x = new Float32Array(1000).fill(1);
    const slot = { ...newSlot(36, "s", "kick"), start: 0.1, end: 0.5, fade: 0.1, gain: 0.5 };
    const [y] = bakeHit(36, slot, { channels: [x], sampleRate: sr }, sr, (a) => a);
    expect(y.length).toBe(400);
    expect(y[200]).toBeCloseTo(0.5);
    expect(y[0]).toBe(0); // faded in over a hair
    expect(y[399]).toBeLessThan(0.01); // faded out
    const [z] = bakeHit(36, { ...slot, end: 0 }, { channels: [x], sampleRate: sr }, 2 * sr, (a, ratio) => new Float32Array(Math.floor(a.length * ratio)).fill(1));
    expect(z.length).toBe(1800); // to the end, at twice the rate
  });

  it("repairs a stored kit (one slot per key, in key order)", () => {
    const kit = sanitizeKit({ slots: [{ key: 42, sample: "a" }, { key: 36, sample: "b", gain: 9 }, { key: 42 }, "x"] });
    expect(kit.slots.map((s) => [s.key, s.sample, s.gain])).toEqual([
      [36, "b", 4],
      [42, "a", 1],
    ]);
  });

  it("a kit saved before the shapes reads them as untouched; a stored shape is held to its ranges", () => {
    const [old, wild] = sanitizeKit({ slots: [{ key: 36, sample: "b" }, { key: 38, tune: 99, decay: 0, pan: -3, reverse: true, tone: { snap: 0.2, x: 1 } }] }).slots;
    expect(isShaped(old)).toBe(false);
    expect([wild.tune, wild.decay, wild.pan, wild.reverse, wild.tone]).toEqual([24, 0.1, -1, true, { snap: 0.2 }]);
    expect(isShaped(wild)).toBe(true);
  });

  it("a key without a slot is shaped by its partner's (the electric snare by the snare's)", () => {
    const kit = { slots: [{ ...newSlot(38, null, "snare"), tune: 3 }] };
    expect(shapeFor(kit, 40)?.tune).toBe(3);
    expect(shapeFor(kit, 38)?.tune).toBe(3);
    expect(shapeFor(kit, 36)).toBeUndefined();
  });

  it("a copied project's kit points at the copied sounds", () => {
    const out = remapMaterials({ materials: [], kit: { slots: [{ key: 36, sample: "k1" }, { key: 38, sample: null }] } }, new Map([["k1", "k2"]])) as { kit: { slots: { sample: string | null }[] } };
    expect(out.kit.slots.map((s) => s.sample)).toEqual(["k2", null]);
  });
});

describe("drum kit: where a hit begins", async () => {
  const { detectOnset } = await import("./kit");
  it("finds the hit after leading silence, a hair early; 0 for silence or a hit at the start", () => {
    const sr = 10000;
    const x = new Float32Array(sr);
    for (let i = 3000; i < 4000; i++) x[i] = 0.5 * Math.exp(-(i - 3000) / 300);
    for (let i = 0; i < 3000; i++) x[i] = 0.0005; // a little noise floor
    expect(detectOnset([x], sr)).toBeCloseTo(0.298, 3);
    expect(detectOnset([new Float32Array(100)], sr)).toBe(0);
    const y = new Float32Array(100).fill(0.3);
    expect(detectOnset([y], sr)).toBe(0);
  });
});

describe("a key without its own sound plays its partner's", () => {
  const kit = { slots: [newSlot(38, "s1", "punch1"), newSlot(49, "s2", "crash")] };
  it("the electric snare (40) plays the snare put on 38; the crash 2 (57) the crash's", () => {
    expect(soundKey(kit, 38)).toBe(38);
    expect(soundKey(kit, 40)).toBe(38);
    expect(soundKey(kit, 57)).toBe(49);
    expect(keyLabel(kit, 40)).toContain("punch1");
  });
  it("its own sound comes first; the hi-hats and unrelated keys do not borrow; a sound not loaded yet does not count", () => {
    const both = { slots: [newSlot(38, "s1", "a"), newSlot(40, "s3", "b")] };
    expect(soundKey(both, 40)).toBe(40);
    const hats = { slots: [newSlot(42, "h", "hat")] };
    expect(soundKey(hats, 46)).toBeNull();
    expect(soundKey(hats, 44)).toBeNull();
    expect(soundKey(kit, 36)).toBeNull();
    expect(soundKey(kit, 40, (k) => k !== 38)).toBeNull();
  });
});

describe("the kit's mute and solo (design.md 87)", () => {
  it("a muted key does not sound; with a solo, only the soloed ones do, and a muted one stays silent", () => {
    const kit = { slots: [] } as Kit;
    expect(kitHears(kit, 36)).toBe(true);
    toggleKitKey(kit, "mute", 38);
    expect(kitHears(kit, 38)).toBe(false);
    expect(kitHears(kit, 36)).toBe(true);
    toggleKitKey(kit, "solo", 42);
    toggleKitKey(kit, "solo", 36);
    expect(kit.solo).toEqual([36, 42]);
    expect([36, 38, 42, 46].map((k) => kitHears(kit, k))).toEqual([true, false, true, false]);
    toggleKitKey(kit, "solo", 38);
    expect(kitHears(kit, 38)).toBe(false); // muted and soloed: silent
    for (const k of [36, 38, 42]) toggleKitKey(kit, "solo", k);
    toggleKitKey(kit, "mute", 38);
    expect(kit).toEqual({ slots: [] }); // the empty lists are dropped: a kit nobody muted is saved as it was
  });

  it("is kept with the project, cleaned of what is not a key", () => {
    const kept = sanitizeKit({ slots: [], mute: [38, 38, "x", 200, 36.5], solo: [42, 36] });
    expect(kept.mute).toEqual([38]);
    expect(kept.solo).toEqual([36, 42]);
    expect(sanitizeKit({ slots: [] })).toEqual({ slots: [] });
    expect(sanitizeKit({ slots: [], mute: [], solo: "all" })).toEqual({ slots: [] });
  });
});

describe("重ねる音: sounds laid under a key (design.md 93)", () => {
  const layered = (): Kit => ({
    slots: [
      { ...newSlot(38, "s1", "snare1"), gain: 0.8, layers: [{ ...newSlot(38, "s2", "snare2"), gain: 0.5 }, { ...newSlot(36, null, "キック(808 風)"), tune: -2 }] },
      newSlot(36, "k1", "kick"),
    ],
  });
  it("a stored kit keeps them — at most three, none with layers of its own — and a kit without them is as it was", () => {
    const kit = sanitizeKit(layered());
    expect(kit.slots.find((s) => s.key === 38)!.layers!.map((l) => [l.key, l.sample, l.name, l.gain, l.tune])).toEqual([[38, "s2", "snare2", 0.5, 0], [36, null, "キック(808 風)", 1, -2]]);
    expect("layers" in kit.slots.find((s) => s.key === 36)!).toBe(false);
    const deep = { slots: [{ ...newSlot(38, null, "x"), layers: Array.from({ length: 5 }, (_, i) => ({ ...newSlot(38, `l${i}`, `l${i}`), layers: [newSlot(38, "inner", "inner")], balanced: 0.5 })) }] };
    const held = sanitizeKit(deep).slots[0].layers!;
    expect(held.map((l) => l.sample)).toEqual(["l0", "l1", "l2"]);
    expect(held.every((l) => !("layers" in l) && !("balanced" in l))).toBe(true);
    // (Two layers on the same drum's key are two layers: only a kit's own slots are one per key.)
    expect(sanitizeKit({ slots: [{ ...newSlot(38, null, "x"), layers: [newSlot(38, "a", "a"), newSlot(38, "b", "b")] }] }).slots[0].layers).toHaveLength(2);
  });
  it("every recording the kit plays: its keys' own and those under them, each once", () => {
    const kit = layered();
    kit.slots[1].layers = [newSlot(36, "s2", "snare2 again")];
    expect(kitSampleIds(kit)).toEqual(["s1", "s2", "k1"]);
  });
  it("the key's own sound taken off: what lies under it stays, under the plain drum; without any the slot goes", () => {
    const kit = layered();
    clearOwnSound(kit, 38);
    const snare = kit.slots.find((s) => s.key === 38)!;
    expect([snare.sample, snare.gain, snare.name, snare.layers!.length]).toEqual([null, 1, "スネア", 2]);
    clearOwnSound(kit, 36);
    expect(kit.slots.map((s) => s.key)).toEqual([38]);
  });
  it("the row says how many: 「… ＋2」", () => {
    expect(rowName(layered(), 38)).toBe(`${keyLabel(layered(), 38)} ＋2`);
    expect(rowName(layered(), 36)).toBe(keyLabel(layered(), 36));
  });
  it("a copied project's kit points at the copied sounds under its keys too", () => {
    const out = remapMaterials({ materials: [], kit: layered() }, new Map([["s2", "S2"], ["s1", "S1"]])) as Kit;
    const kit = (out as unknown as { kit: Kit }).kit;
    expect([kit.slots[0].sample, kit.slots[0].layers![0].sample, kit.slots[0].layers![1].sample, kit.slots[1].sample]).toEqual(["S1", "S2", null, "k1"]);
  });
});
