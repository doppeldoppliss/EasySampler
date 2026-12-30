import { describe, expect, it } from "vitest";
import { DEFAULT_FX, type FxSettings } from "../instrument/types";
import { FxChain } from "./chain";
import { attackDbOf, evenDbOf, FINISH, keptOwn, LIMIT_CEILING_DB, limiterFor, saturationFor, shapeFor, SHAPERS } from "./finish";

const SR = 48000;
/** A made-up song: a chord with a struck note every half second, swelling and falling every four seconds. */
function song(level: number, o: { hit?: number; uneven?: number; sec?: number; octaves?: number; steps?: boolean } = {}): [Float32Array, Float32Array] {
  const { hit = 0.3, uneven = 0.6, sec = 12, octaves = 0, steps = false } = o;
  const w = 2 * Math.PI * 2 ** octaves;
  const n = sec * SR;
  const l = new Float32Array(n);
  const r = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const since = t % 0.5;
    const scene = steps ? (Math.floor(t / 2) % 2 ? uneven : 1) : 1 - (1 - uneven) * (0.5 + 0.5 * Math.sin((2 * Math.PI * t) / 4));
    const pad = 0.25 * (Math.sin(w * 220 * t) + Math.sin(w * 277.2 * t));
    const struck = hit * Math.min(1, since * 500) * Math.exp(-since * 25) * Math.sin(w * 110 * t);
    l[i] = level * scene * (pad + struck);
    r[i] = level * scene * (pad * 0.8 + struck);
  }
  return [l, r];
}
const fx = (change: (f: FxSettings) => void = () => {}): FxSettings => {
  const f = structuredClone(DEFAULT_FX);
  change(f);
  return f;
};
const chained = (s: [Float32Array, Float32Array], f: FxSettings): [Float32Array, Float32Array] => {
  const c = new FxChain(SR);
  c.set(f);
  c.reset();
  const out: [Float32Array, Float32Array] = [s[0].slice(), s[1].slice()];
  c.process(out[0], out[1], out[0].length);
  return out;
};

describe("マスターを仕上げる (design.md 119)", () => {
  it("does the same to a quiet mix and a loud one: the threshold follows the level, the saturation its mix", () => {
    const quiet = shapeFor(song(0.2, { hit: 0.6 }), SR, fx(), "light", SHAPERS);
    const loud = shapeFor(song(0.6, { hit: 0.6 }), SR, fx(), "light", SHAPERS);
    const up = 20 * Math.log10(3);
    expect(loud.compressor!.settings.thresholdDb - quiet.compressor!.settings.thresholdDb).toBeGreaterThan(up - 1.5);
    expect(loud.compressor!.settings.thresholdDb - quiet.compressor!.settings.thresholdDb).toBeLessThan(up + 1.5);
    expect(quiet.saturation!.settings.mix).toBeGreaterThan(loud.saturation!.settings.mix * 1.5);
    expect(quiet.transient!.settings.attackDb).toBe(loud.transient!.settings.attackDb);
  });

  it("the compressor evens the song out by about what the setting asks, and gives that back", () => {
    for (const level of ["light", "strong"] as const) {
      const s = song(0.3);
      const c = shapeFor(s, SR, fx(), level, ["compressor"]).compressor!;
      expect(c.reductionDb).toBeGreaterThanOrEqual(FINISH[level].reductionDb / 2);
      expect(c.reductionDb).toBeLessThan(FINISH[level].reductionDb + 0.6);
      expect(Math.abs(c.settings.makeupDb - c.reductionDb)).toBeLessThanOrEqual(0.25);
      expect(evenDbOf(chained(s, fx((f) => (f.compressor = c.settings))), SR)).toBeLessThan(evenDbOf(s, SR) - 0.1);
    }
  });

  it("the saturation adds as far under the song as asked", () => {
    // (High up, where the 10 Hz high pass behind the curve turns nothing.)
    const s = song(0.3, { octaves: 3 });
    const wanted = -38;
    const sat = saturationFor(s, wanted)!;
    const out = chained(s, fx((f) => (f.saturation = sat)));
    let xy = 0, xx = 0, yy = 0;
    for (let i = SR; i < s[0].length; i++) {
      xy += s[0][i] * out[0][i];
      xx += s[0][i] ** 2;
      yy += out[0][i] ** 2;
    }
    const added = 10 * Math.log10((yy - (xy * xy) / xx) / ((xy * xy) / xx));
    expect(Math.abs(added - wanted)).toBeLessThan(2.5);
  });

  it("gives nothing to a song that has it already, and nothing to silence", () => {
    const even = song(0.3, { hit: 0, uneven: 1 });
    expect(shapeFor(even, SR, fx(), "strong", ["compressor"]).compressor).toBeNull();
    const sharp = song(0.3, { hit: 14, uneven: 1 });
    expect(attackDbOf(sharp, SR)).toBeGreaterThan(8);
    expect(shapeFor(sharp, SR, fx(), "strong", ["transient"]).transient).toBeNull();
    const silence: [Float32Array, Float32Array] = [new Float32Array(SR), new Float32Array(SR)];
    expect(shapeFor(silence, SR, fx(), "light", SHAPERS)).toMatchObject({ transient: null, compressor: null, saturation: null });
    expect(limiterFor(silence, SR, "light")).toBeNull();
  });

  it("leaves the compressor out where it would only make the peaks stand out", () => {
    const r = shapeFor(song(0.2, { hit: 1, uneven: 0.4, steps: true }), SR, fx(), "strong", ["compressor"]);
    expect(r.evenDb).toBeGreaterThan(3);
    expect(r.compressor).toBeNull();
  });

  it("decides only what it is let to, and keeps the user's own where it finds nothing — but for the compressor", () => {
    const own = fx((f) => {
      f.transient = { on: true, attackDb: 5, sustainDb: 0 };
      f.compressor = { ...f.compressor, on: true };
    });
    const r = shapeFor(song(0.3), SR, own, "light", ["saturation"]);
    expect([r.transient, r.compressor]).toEqual([null, null]);
    expect(r.saturation).not.toBeNull();
    expect([keptOwn(own, "transient"), keptOwn(own, "compressor"), keptOwn(own, "saturation")]).toEqual([true, false, false]);
    expect(keptOwn(fx((f) => (f.transient = { on: true, auto: true, attackDb: 1, sustainDb: 0 })), "transient")).toBe(false);
  });

  it("the limiter brings the peak to its ceiling, holding down no more than the setting lets it", () => {
    for (const level of ["light", "strong"] as const) {
      const s = song(0.2, { hit: 3 });
      const l = limiterFor(s, SR, level);
      if (!l || l === "over") throw new Error("no limiter");
      expect(l.reductionDb).toBeLessThanOrEqual(FINISH[level].limitDb + 0.06);
      expect(l.afterPlr).toBeLessThan(l.beforePlr);
      const out = chained(s, fx((f) => (f.limiter = l.settings)));
      const peak = 20 * Math.log10(out[0].reduce((m, x) => Math.max(m, Math.abs(x)), 0));
      expect(peak).toBeLessThanOrEqual(LIMIT_CEILING_DB + 0.01);
      expect(peak).toBeGreaterThan(LIMIT_CEILING_DB - 1);
    }
  });

  it("a song far over full scale gets no limiter; a dense one is only brought up to the ceiling", () => {
    expect(limiterFor(song(3), SR, "light")).toBe("over");
    const dense = limiterFor(song(0.2, { hit: 0, uneven: 1 }), SR, "light");
    if (!dense || dense === "over") throw new Error("no limiter");
    expect(dense.reductionDb).toBeLessThan(0.1);
  });
});
