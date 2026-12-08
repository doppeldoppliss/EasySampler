import { describe, expect, it } from "vitest";
import { drumGuess, songScale } from "./drumGuess";
import { trackRoles } from "./roles";
import type { Note } from "./model";

let id = 1;
const n = (pitch: number, start: number, length: number): Note => ({ id: id++, pitch, start, length, velocity: 0.8 });
/** Repeated over bars: a pattern of [pitch, beat in the bar, length]. */
const bars = (pattern: [number, number, number][], count = 12) => Array.from({ length: count }, (_, b) => pattern.map(([p, s, l]) => n(p, b * 4 + s, l))).flat();

// A song in E major, as プロジェクト 8 is (its melody on E, B, A, G#).
const melody = bars([[64, 0, 0.5], [71, 0.5, 0.5], [69, 1, 0.5], [68, 1.5, 0.5], [64, 2, 1], [76, 3, 1]]);
// Its C4a: snare 2 (E2), clap (D#2) and a splash on G3 — off the key — all hits of 0.07 beats.
const c4a = bars([[40, 0.75, 0.07], [40, 1.75, 0.07], [39, 1, 0.07], [40, 2.75, 0.07], [39, 3, 0.07], [55, 3.5, 0.07]]);
// Its C3: one kick key (B1, 35) on every beat, 0.5–0.8 beats long.
const c3 = bars([[35, 0, 0.83], [35, 1, 0.83], [35, 2, 0.83], [35, 3, 0.5]]);
// Its C2: a bass line in E on the low keys (most of them inside 35–59), 0.24 beats.
const c2 = bars([[40, 0, 0.24], [47, 0.5, 0.24], [40, 1, 0.24], [45, 1.5, 0.24], [42, 2, 0.24], [44, 2.5, 0.24], [39, 3, 0.24], [35, 3.5, 0.24]]);
// Its C7: an arpeggio in E (B3 G#3 F#3 E3), all inside 35–59, 0.24 beats.
const c7 = bars([[59, 0, 0.24], [56, 0.5, 0.24], [54, 1, 0.24], [52, 1.5, 0.24]]);

const tracks = [melody, c4a, c3, c2, c7].map((notes) => ({ kind: "melodic" as const, notes }));
const scale = songScale(tracks);

describe("a drum part on a melodic track", () => {
  it("reads the song's key from its melodic tracks", () => {
    expect([...scale!].sort((a, b) => a - b)).toEqual([1, 3, 4, 6, 8, 9, 11]);
  });

  it("is sure of short hits off the key on drum keys, and names them", () => {
    const g = drumGuess(c4a, scale)!;
    expect(g.sure).toBe(true);
    expect(g.keys.map((k) => k.name)).toEqual(["スネア", "クラップ", "スプラッシュ"]);
  });

  it("only says maybe of one kick key on every beat", () => {
    expect(drumGuess(c3, scale)).toMatchObject({ sure: false, keys: [{ pitch: 35, name: "キック" }] });
  });

  it("leaves a bass line and an arpeggio in the key alone, though their notes sit on drum keys", () => {
    expect(drumGuess(c2, scale)).toBeNull();
    expect(drumGuess(c7, scale)).toBeNull();
    expect(drumGuess(melody, scale)).toBeNull();
  });

  it("takes the sure one for the drums when the roles are worked out (not the bass)", () => {
    const roles = trackRoles(tracks).map((r) => r.role);
    expect(roles[1]).toBe("drum");
    expect(roles[2]).toBe("bass");
    expect(roles[3]).toBe("bass");
  });
});
