import { describe, expect, it } from "vitest";
import { centsOffGrid, onMaterialGrid } from "./pitch";

describe("onMaterialGrid / centsOffGrid (判定 moved by semitones, the material's cents kept)", () => {
  it("snaps to whole semitones from the reference, keeping its cents", () => {
    expect(onMaterialGrid(75.9, 74.45)).toBe(75.45);
    expect(onMaterialGrid(76, 74.45)).toBe(76.45);
    expect(onMaterialGrid(62.2, 61.63)).toBe(62.63);
    expect(onMaterialGrid(62.1, 61.63)).toBe(61.63);
    expect(onMaterialGrid(60.4, 60)).toBe(60);
    expect(onMaterialGrid(73.9, 74.06)).toBe(74.06);
  });
  it("measures how far a root is off that grid", () => {
    expect(centsOffGrid(72, 72.37)).toBe(-37);
    expect(centsOffGrid(74, 74.45)).toBe(-45);
    expect(centsOffGrid(75.45, 74.45)).toBe(0);
    expect(centsOffGrid(60.1, 61.95)).toBe(15);
  });
});
