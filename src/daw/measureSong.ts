// What a measuring render job works out from the samples (design.md 38), the same in the render worker and on the
// page where no worker can be made: loudness, peaks, the third-octave bands, width; and, when asked, where a soft
// clip would start (ピークを丸める) and the excitation in both ears (the 埋もれ diagnosis, design.md 50).

import { integratedLoudness, stereoImage, truePeak } from "../audio/loudness";
import { earPattern, type EarPattern } from "../audio/ear";
import { lowPunchDb } from "../audio/punch";
import { bandsOf } from "../fx/balance";
import { roundingFor, type Rounding } from "../fx/clip";
import { limiterFor, shapeFor, type FinishLevel, type LimitResult, type Shaper, type ShapeResult } from "../fx/finish";
import type { FxSettings } from "../instrument/types";
import type { RenderedSong } from "./songRender";

export interface RenderMeasure {
  /** Integrated loudness (LUFS; −Infinity when silent). */
  lufs: number;
  /** The highest sample and the true peak (dBFS / dBTP). */
  peakDb: number;
  truePeakDb: number;
  /** Third-octave band levels (BAND_HZ), null when silent. */
  bands: number[] | null;
  /** Over how many frames the bands are the mean (the silent ones left out). */
  bandFrames: number;
  /** How wide it is (stereoImage). */
  correlation: number;
  sideDb: number;
  /** The left against the right over 400 Hz (dB, + = left), and the side against the mid there. */
  balanceDb: number;
  sideUpDb: number;
  /** Asked for with `rounding`: where a soft clip would start to bring the peak that near the loudness (null: none needed). */
  rounding?: Rounding | null;
  /** Asked for with `shape`: the master's transient, compressor and saturation; with `limit`: its limiter (fx/finish.ts). */
  shape?: ShapeResult;
  limit?: LimitResult | "over" | null;
  /** Asked for with `ear`: the excitation in both ears (audio/ear.ts). */
  ear?: EarPattern;
  /** Asked for with `punch`: how hard the kick hits through the rest (audio/punch.ts, dB). */
  punchDb?: number;
  /** Asked for with `spans`: the loudness of each (LUFS; −Infinity when silent). */
  spanLufs?: number[];
}

/** ピークを丸める for this peak over the loudness, no further under the peak than this. */
export interface RoundingAsk {
  targetPlr: number;
  maxUnderPeakDb: number;
}

/** What a measuring job may also work out. */
export interface MeasureAsk {
  rounding?: RoundingAsk;
  /** (The song rendered without its master, which is given here.) */
  shape?: { fx: FxSettings; level: FinishLevel; set: readonly Shaper[] };
  /** (The song rendered through its master but for the limiter.) */
  limit?: FinishLevel;
  ear?: boolean;
  punch?: boolean;
  /** Stretches of the song, [from, to) in seconds, whose own loudness is wanted. */
  spans?: readonly (readonly [number, number])[];
}

const dB = (x: number) => (x > 0 ? 20 * Math.log10(x) : -Infinity);

export function measureSong(song: RenderedSong, ask: MeasureAsk = {}): RenderMeasure {
  const [l, r] = song.channels;
  let peak = 0;
  for (const c of song.channels) for (let i = 0; i < c.length; i++) peak = Math.max(peak, Math.abs(c[i]));
  const spectrum = bandsOf(song.channels, song.sampleRate);
  return {
    lufs: integratedLoudness(l, r, song.sampleRate),
    peakDb: dB(peak),
    truePeakDb: dB(truePeak(l, r)),
    bands: spectrum?.bands ?? null,
    bandFrames: spectrum?.frames ?? 0,
    ...stereoImage(l, r, song.sampleRate),
    ...(ask.rounding ? { rounding: roundingFor(l, r, song.sampleRate, ask.rounding.targetPlr, ask.rounding.maxUnderPeakDb) } : {}),
    ...(ask.shape ? { shape: shapeFor([l, r], song.sampleRate, ask.shape.fx, ask.shape.level, ask.shape.set) } : {}),
    ...(ask.limit ? { limit: limiterFor([l, r], song.sampleRate, ask.limit) } : {}),
    ...(ask.ear ? { ear: earPattern(l, r, song.sampleRate) } : {}),
    ...(ask.spans
      ? {
          spanLufs: ask.spans.map(([from, to]) => {
            const a = Math.max(0, Math.round(from * song.sampleRate));
            const b = Math.min(l.length, Math.round(to * song.sampleRate));
            return b > a ? integratedLoudness(l.subarray(a, b), r.subarray(a, b), song.sampleRate) : -Infinity;
          }),
        }
      : {}),
    ...(ask.punch ? { punchDb: lowPunchDb(l, r, song.sampleRate) } : {}),
  };
}
