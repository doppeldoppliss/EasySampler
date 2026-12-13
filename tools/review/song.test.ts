import { describe, expect, it } from "vitest";
import { encodeWavBytes } from "../../src/audio/wav";
import { decodeWav, reviewSong, verdicts } from "./song";

const SR = 48000;

/** A second of silence, then four seconds of two tones — the left one 6 dB louder — ending on a full-height sample. */
function song(): [Float32Array, Float32Array] {
  const n = 5 * SR;
  const l = new Float32Array(n);
  const r = new Float32Array(n);
  for (let i = SR; i < n; i++) {
    const t = i / SR;
    l[i] = 0.4 * Math.sin(2 * Math.PI * 220 * t) + 0.1 * Math.sin(2 * Math.PI * 2000 * t);
    r[i] = 0.2 * Math.sin(2 * Math.PI * 220 * t) + 0.05 * Math.sin(2 * Math.PI * 2000 * t);
  }
  return [l, r];
}

describe("the song review (tools/review/song.ts)", () => {
  it("reads back the 24-bit WAV the app writes", () => {
    const [l, r] = song();
    const back = decodeWav(new Uint8Array(encodeWavBytes([l, r], SR, undefined, undefined, { bits: 24 })));
    expect(back.sampleRate).toBe(SR);
    expect(back.channels.length).toBe(2);
    expect(back.channels[0].length).toBe(l.length);
    let worst = 0;
    for (let i = 0; i < l.length; i += 7) worst = Math.max(worst, Math.abs(back.channels[0][i] - l[i]), Math.abs(back.channels[1][i] - r[i]));
    expect(worst).toBeLessThan(1e-6);
  });

  it("says what a finished song is held to: the silence at the head, the lean to one side, the cut-off end", () => {
    const [l, r] = song();
    const v = reviewSong([l, r], SR);
    expect(v.seconds).toBeCloseTo(5, 3);
    expect(v.headSec).toBeCloseTo(1, 1);
    expect(v.balanceDb).toBeGreaterThan(4); // the left 6 dB louder (from 400 Hz up: the 2 kHz tone)
    expect(v.endDb).toBeGreaterThan(-50); // it stops in the middle of a sound
    expect(v.clipped).toBe(0);
    expect(Number.isFinite(v.lufs)).toBe(true);
    const by = new Map(verdicts(v).map(([what, , ok]) => [what, ok]));
    expect(by.get("天井")).toBe(true);
    expect(by.get("広がり")).toBe(false);
    expect(by.get("始まりと終わり")).toBe(false);
  });
});
