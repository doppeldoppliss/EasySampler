import { describe, expect, it } from "vitest";
import { Peaks } from "./peaks";

describe("a recording's outline (design.md 96)", () => {
  const x = new Float32Array(100_000).map((_, i) => Math.sin(i / 50) * (i < 50_000 ? 0.2 : 0.8));
  x[70_001] = -0.95;
  const p = new Peaks(x);

  it("finds the loudest, near and far", () => {
    expect(p.top).toBeCloseTo(0.95);
    expect(p.between(70_000, 70_003)![0]).toBeCloseTo(-0.95);
    expect(p.between(0, 100_000)![0]).toBeCloseTo(-0.95);
    expect(p.between(1000, 40_000)![1]).toBeCloseTo(0.2, 2);
    expect(p.between(60_000, 69_000)![0]).toBeCloseTo(-0.8, 2);
  });

  it("is nothing outside the recording", () => {
    expect(p.between(-500, -10)).toBeNull();
    expect(p.between(100_000, 100_100)).toBeNull();
    expect(new Peaks(new Float32Array(0)).between(0, 10)).toBeNull();
  });
});
