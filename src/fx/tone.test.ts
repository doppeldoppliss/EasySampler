import { describe, expect, it } from "vitest";
import { DEFAULT_FX } from "../instrument/types";
import { BAND_HZ, targetDb } from "./balance";
import { sourceTone, toneEq, type ToneTrack } from "./tone";

const SR = 48000;
const target = targetDb("standard");
/** A bump `db` high around `hz`, `octaves` wide each way. */
const bump = (hz: number, db: number, octaves = 0.7) => BAND_HZ.map((f) => db * Math.exp(-((Math.log2(f / hz) / octaves) ** 2)));
const track = (bands: readonly number[], limits: Partial<ToneTrack> = {}): ToneTrack => ({ bands, frames: 1000, cutDb: 4, liftDb: 5, ...limits });
/** The song's shape shared between a low part and a high part (the split at 400 Hz). */
const low = BAND_HZ.map((hz, j) => target[j] - 60 - (hz > 400 ? 40 * Math.log2(hz / 400) : 0));
const high = BAND_HZ.map((hz, j) => target[j] - 60 - (hz < 400 ? 40 * Math.log2(400 / hz) : 0));
const plus = (a: readonly number[], b: readonly number[]) => a.map((x, j) => x + b[j]);

describe("sourceTone (音色を整える, design.md 122)", () => {
  it("a song of the usual shape is left as it is", () => {
    expect(sourceTone([track(low), track(high)], "standard", SR, DEFAULT_FX.eq).moves).toEqual([]);
    expect(sourceTone([], "standard", SR, DEFAULT_FX.eq).moves).toEqual([]);
  });

  it("an edge the master EQ takes only half of comes off the track it is in, which stays as loud", () => {
    const { moves, before, after } = sourceTone([track(low), track(plus(high, bump(4500, 10)))], "standard", SR, DEFAULT_FX.eq);
    expect(moves[0].track).toBe(1);
    expect(moves[0].hz).toBeGreaterThan(3000);
    expect(moves[0].hz).toBeLessThan(6500);
    expect(moves[0].db).toBeLessThan(-1.5);
    expect(moves[0].gainDb).toBeGreaterThan(0);
    const j = BAND_HZ.findIndex((hz) => hz > 4400);
    expect(Math.abs(after[j])).toBeLessThan(Math.abs(before[j]));
  });

  it("goes no further than a track may be moved, and leaves the ones only listened to", () => {
    const edgy = plus(high, bump(4500, 14));
    const held = sourceTone([track(low), track(edgy, { cutDb: 2, liftDb: 0 })], "standard", SR, DEFAULT_FX.eq).moves;
    expect(held.filter((m) => m.track === 1).every((m) => m.db >= -2)).toBe(true);
    expect(sourceTone([track(low, { cutDb: 0, liftDb: 0 }), track(edgy, { cutDb: 0, liftDb: 0 })], "standard", SR, DEFAULT_FX.eq).moves).toEqual([]);
  });

  it("a part that plays a tenth of the song counts for a tenth: its edge is not the song's", () => {
    const edgy = plus(high, bump(4500, 14));
    const rare = sourceTone([track(low), track(high), track(edgy, { frames: 20 })], "standard", SR, DEFAULT_FX.eq);
    expect(rare.moves).toEqual([]);
  });

  it("the bell goes on the second band, the clean-up EQ's cut and dip kept", () => {
    const eq = toneEq({ ...DEFAULT_FX.eq, on: true, auto: true, lowCutHz: 160, midDb: -3, midHz: 800 }, { hz: 5040, db: -2.5 });
    expect(eq).toMatchObject({ on: true, auto: true, lowCutHz: 160, midDb: -3, midHz: 800, mid2Hz: 5040, mid2Db: -2.5 });
  });
});
