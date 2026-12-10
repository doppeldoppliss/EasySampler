import { describe, expect, it } from "vitest";
import { renderDrum } from "../song/drumSynth";
import { hitLevelDb, kitBalance, KIT_TOLERANCE_DB, type BalanceItem } from "./kitBalance";

const SR = 48000;
const plain = (key: number, gain = 1): BalanceItem => ({ key, levelDb: hitLevelDb([renderDrum(key, SR)], SR) + 20 * Math.log10(gain), gain, free: true });

describe("hitLevelDb", () => {
  it("follows the level, counts one channel on both sides, and is −∞ for silence", () => {
    const x = renderDrum(38, SR);
    const base = hitLevelDb([x], SR);
    expect(hitLevelDb([x.map((v) => v * 0.5)], SR)).toBeCloseTo(base - 6.02, 1);
    expect(hitLevelDb([x, x], SR)).toBeCloseTo(base, 5);
    expect(hitLevelDb([x, new Float32Array(x.length)], SR)).toBeCloseTo(base - 3.01, 1);
    expect(hitLevelDb([new Float32Array(100)], SR)).toBe(-Infinity);
  });
});

describe("kitBalance", () => {
  const KEYS = [36, 38, 39, 37, 42, 46, 45, 49, 56, 70];

  it("leaves the plain kit as it is", () => {
    const { gains, anchor } = kitBalance(KEYS.map((k) => plain(k)));
    expect(anchor).toBe(36);
    expect([...gains]).toEqual([]);
  });

  it("brings a drum that is far off to its place, and leaves it there on a second run", () => {
    // A quiet snare (−10 dB) and a loud hat (+8 dB).
    const items = [plain(36), plain(38, 0.316), plain(42, 2.5), plain(39)];
    const { gains } = kitBalance(items);
    expect([...gains.keys()].sort()).toEqual([38, 42]);
    const again = items.map((it) => (gains.has(it.key) ? plain(it.key, gains.get(it.key)!) : it));
    const level = (key: number) => again.find((it) => it.key === key)!.levelDb - again[0].levelDb;
    expect(level(38)).toBeCloseTo(-3.5, 0);
    expect(level(42)).toBeCloseTo(-17, 0);
    expect([...kitBalance(again).gains]).toEqual([]);
  });

  it("a kick far louder than the rest comes down, the others up to the slider's top", () => {
    // (A recording at full scale beside the plain drums: +14 dB.)
    const loud: BalanceItem = { ...plain(36), levelDb: plain(36).levelDb + 14 };
    const items = [loud, plain(38), plain(42)];
    const { gains } = kitBalance(items);
    expect(Math.max(...gains.values())).toBe(2);
    expect(kitBalance(items).downDb).toBeGreaterThan(3);
    expect(gains.get(36)!).toBeLessThan(1);
    // The snare ends where it belongs against the kick.
    const kick = loud.levelDb + 20 * Math.log10(gains.get(36)!);
    const snare = plain(38).levelDb + 20 * Math.log10(gains.get(38)!);
    expect(snare - kick).toBeCloseTo(-3.5, 0);
    const again = items.map((it) => ({ ...it, levelDb: it.levelDb + 20 * Math.log10(gains.get(it.key) ?? 1), gain: gains.get(it.key) ?? it.gain }));
    expect([...kitBalance(again).gains]).toEqual([]);
  });

  it("one set by hand stays; without a kick the snare is what the others are held against", () => {
    const hand = { ...plain(42, 3), free: false };
    expect(kitBalance([plain(36), hand, plain(38, 0.2)]).gains.has(42)).toBe(false);
    // (When the whole kit comes down to make room, it comes down with it: its place among the others is kept.)
    const room = kitBalance([plain(36), hand, { ...plain(38), levelDb: plain(38).levelDb - 14 }]);
    expect(room.downDb).toBeGreaterThan(0);
    expect(room.gains.get(42)! / 3).toBeCloseTo(room.gains.get(36)!, 1);
    const { anchor, gains } = kitBalance([plain(38), plain(42, 3)]);
    expect(anchor).toBe(38);
    expect([...gains.keys()]).toEqual([42]);
    // (One drum alone has nothing to be balanced against.)
    expect(kitBalance([plain(38, 0.1)]).anchor).toBeNull();
    expect(KIT_TOLERANCE_DB).toBeGreaterThan(0);
  });
});
