import { describe, expect, it } from "vitest";
import { cutIsNamed, cutLabels, materialLabel } from "./cutName";

describe("音源の名前 (design.md 74)", () => {
  it("a name of the user's is anything but the app's own (音源 n, with a pitch, a copy) or nothing", () => {
    for (const n of ["音源 1", "音源 12(C4)", "音源 3(F#3)", "音源 2(C-1)", "音源 1 のコピー", "音源 2(A4) のコピー のコピー", "区間 4", "", "   "]) expect(cutIsNamed(n), n).toBe(false);
    for (const n of ["あ", "キック声", "音源", "音源 1 改", "音源A", "ド(C4)", "1"]) expect(cutIsNamed(n), n).toBe(true);
  });

  it("a named cut is called by its name; the others as before (the material, with the cut where there are several)", () => {
    // One material, one cut: the material's name — or the cut's, once it has one.
    expect(cutLabels([{ name: "声.wav", cuts: [{ name: "音源 1" }] }])).toEqual([["声.wav"]]);
    expect(cutLabels([{ name: "声.wav", cuts: [{ name: "あー" }] }])).toEqual([["あー"]]);
    // Several cuts, several materials.
    expect(
      cutLabels([
        { name: "声.wav", cuts: [{ name: "音源 1" }, { name: " ド " }, { name: "音源 3(D4)" }] },
        { name: "ピアノ", cuts: [{ name: "音源 1" }] },
      ]),
    ).toEqual([["声.wav / 音源 1", "ド", "声.wav / 音源 3(D4)"], ["ピアノ / 音源 1"]]);
    // A name left empty: the material's, with the cut's number.
    expect(cutLabels([{ name: "声.wav", cuts: [{ name: "" }, { name: "音源 2" }] }])).toEqual([["声.wav / 音源 1", "声.wav / 音源 2"]]);
  });

  it("the same given name twice: each with its material in front", () => {
    expect(
      cutLabels([
        { name: "a.wav", cuts: [{ name: "ド" }, { name: "レ" }] },
        { name: "b.wav", cuts: [{ name: "ド" }] },
      ]),
    ).toEqual([["a.wav / ド", "レ"], ["b.wav / ド"]]);
    // (A name that is another material's: the named one gives way.)
    expect(cutLabels([{ name: "声", cuts: [{ name: "音源 1" }] }, { name: "x", cuts: [{ name: "声 / 音源 1" }] }])).toEqual([["声 / 音源 1"], ["x / 声 / 音源 1"]]);
  });
it("a material in the list of materials: its cuts' given names first, its own after", () => {
    expect(materialLabel("声.wav", [{ name: "音源 1" }, { name: "音源 2(C4)" }])).toBe("声.wav");
    expect(materialLabel("声.wav", [])).toBe("声.wav");
    expect(materialLabel("声.wav", [{ name: "ド" }])).toBe("ド(声.wav)");
    expect(materialLabel("声.wav", [{ name: "ド" }, { name: "音源 2" }, { name: " レ " }])).toBe("ド・レ(声.wav)");
    expect(materialLabel("声.wav", [{ name: "ド" }, { name: "レ" }, { name: "ミ" }, { name: "ファ" }, { name: "ソ" }])).toBe("ド・レ・ミ ほか 2(声.wav)");
  });
});
