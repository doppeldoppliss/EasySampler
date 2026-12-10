import { describe, expect, it } from "vitest";
import { analyzePitch } from "../analysis/pyin";
import { DEFAULT_PARAMS, type InstrumentParams, type Markers } from "../instrument/types";
import { synthVoice } from "../testsignals/synthVoice";
import { playedSpan, rootForMarkers } from "./prepare";

const SR = 44100;
// A line of speech cut as one material (design.md 61): the first syllable — the head and the sustain, 0–0.5 s — at
// 70.8, then a phrase that 伸ばす never plays, lower and longer, at 66 and 68.
const voice = synthVoice({ sampleRate: SR, durationSec: 2.4, pitch: (t) => (t < 0.5 ? 70.8 : t < 1.4 ? 66 : 68) });
const track = analyzePitch(voice, SR);
const markers: Markers = { rangeStart: 0.02, rangeEnd: 2.35, attack: 0.1, sustainStart: 0.15, sustainEnd: 0.45, tailStart: 0.45 };
const hold: InstrumentParams = { ...DEFAULT_PARAMS, sustainEnabled: true, sustainMode: "pool" };

describe("rootForMarkers reads the root over what plays (design.md 61)", () => {
  it("伸ばす: the head and the sustain, not the phrase after it", () => {
    expect(rootForMarkers(track, markers, hold)!.midi).toBeCloseTo(70.8, 1);
    expect(rootForMarkers(track, markers)!.midi).toBeCloseTo(70.8, 1);
  });
  it("録音の終わりまで: the whole range, evenly — here the phrase's pitch", () => {
    const toEnd = rootForMarkers(track, markers, { ...hold, sustainMode: "none" })!.midi;
    expect(toEnd).toBeLessThan(69);
  });
  it("頭部だけ: the head; and the whole range where the played part has no pitch", () => {
    expect(rootForMarkers(track, markers, { ...hold, sustainEnabled: false })!.midi).toBeCloseTo(70.8, 1);
    const silentHead: Markers = { ...markers, rangeStart: 0.6, attack: 0.61, sustainStart: 0.6, sustainEnd: 0.6 };
    expect(rootForMarkers(track, silentHead, { ...hold, sustainEnabled: false })).not.toBeNull();
  });
  it("playedSpan", () => {
    expect(playedSpan(markers, hold)).toEqual({ from: 0.02, to: 0.45, lean: true });
    expect(playedSpan(markers, { ...hold, sustainMode: "none" })).toEqual({ from: 0.02, to: 2.35, lean: false });
    expect(playedSpan(markers, { ...hold, sustainEnabled: false })).toEqual({ from: 0.02, to: 0.15, lean: false });
  });
});

describe("a short played part keeps the whole range's confidence (design.md 62)", () => {
  it("a tenth of a second of voice: its pitch, but as sure as the whole material", () => {
    const short: Markers = { ...markers, attack: 0.03, sustainStart: 0.05, sustainEnd: 0.12 };
    const got = rootForMarkers(track, short, hold)!;
    expect(got.midi).toBeCloseTo(70.8, 1);
    expect(got.confidence).toBeGreaterThan(0.4);
  });
});
