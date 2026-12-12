import { describe, expect, it } from "vitest";
import { parseSettings, serializeSettings } from "../export/settings";
import { DEFAULT_EXPORT, DEFAULT_PARAMS, FADE_BEATS, PRESETS, ampAt, fadeSec, nearestFadeBeats } from "./types";

describe("フェードの長さを拍で (design.md 73)", () => {
  it("a length in beats is counted in the tempo; without one, its seconds stay", () => {
    expect(fadeSec(0.3, undefined, 120)).toBe(0.3);
    expect(fadeSec(0.3, 0, 120)).toBe(0.3);
    expect(fadeSec(0.3, 0.25, 120)).toBeCloseTo(0.125, 9); // a sixteenth at 120
    expect(fadeSec(0.3, 0.25, 60)).toBeCloseTo(0.25, 9);
    expect(fadeSec(0.3, 1, 150)).toBeCloseTo(0.4, 9);
  });

  it("ampAt puts every fade in seconds, and leaves settings with none in beats as they are", () => {
    const plain = DEFAULT_PARAMS.amp;
    expect(ampAt(plain, 90)).toBe(plain);
    const at = ampAt({ ...plain, attackBeats: 0.5, releaseBeats: 0.25, fadeOut: 0.2 }, 120);
    expect(at).toEqual({ ...plain, attack: 0.25, release: 0.125, fadeOut: 0.2 });
    expect("attackBeats" in at).toBe(false);
  });

  it("the nearest offered length to a time, by ratio", () => {
    expect(nearestFadeBeats(0.125, 120)).toBe(0.25);
    expect(nearestFadeBeats(0.14, 120)).toBe(0.25);
    expect(nearestFadeBeats(0.4, 120)).toBe(1);
    expect(nearestFadeBeats(0, 120)).toBe(FADE_BEATS[0]);
    expect(nearestFadeBeats(60, 120)).toBe(FADE_BEATS[FADE_BEATS.length - 1]);
  });

  it("a settings file keeps a length in beats, and has no such key where there is none", () => {
    const markers = { rangeStart: 0, rangeEnd: 1, sustainStart: 0.3, sustainEnd: 0.6, attack: 0.1 };
    const cut = (amp: typeof DEFAULT_PARAMS.amp) => ({ id: "c", name: "音源 1", note: 60, noteMode: "auto" as const, detectedRoot: 60, markers, params: { ...DEFAULT_PARAMS, amp } });
    const file = (amp: typeof DEFAULT_PARAMS.amp) =>
      parseSettings(serializeSettings({ material: { name: "a.wav", durationSec: 1, sampleRate: 48000, channels: 1 }, export: DEFAULT_EXPORT, cuts: [cut(amp)] as never, currentCut: 0, corrections: [] })).cuts[0].params.amp;
    expect(file({ ...DEFAULT_PARAMS.amp, attackBeats: 0.25, fadeOutBeats: 1, releaseBeats: 99 })).toEqual({ ...DEFAULT_PARAMS.amp, attackBeats: 0.25, fadeOutBeats: 1, releaseBeats: 16 });
    expect(file(DEFAULT_PARAMS.amp)).toEqual(DEFAULT_PARAMS.amp);
    expect(file({ ...DEFAULT_PARAMS.amp, attackBeats: -1, releaseBeats: 0 })).toEqual(DEFAULT_PARAMS.amp);
  });

  it("a preset keeps the fades set in beats, as it keeps those in seconds (the release goes back to its own)", () => {
    const set = { ...DEFAULT_PARAMS, amp: { ...DEFAULT_PARAMS.amp, attackBeats: 0.5, fadeOutBeats: 1, releaseBeats: 0.25 } };
    for (const p of PRESETS) {
      const amp = p.apply(set).amp;
      expect(amp.attackBeats).toBe(0.5);
      expect(amp.fadeOutBeats).toBe(1);
      expect(amp.releaseBeats).toBeUndefined();
    }
  });
});
