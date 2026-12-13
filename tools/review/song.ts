// tools/review/song.ts — a finished song's WAV read the way a mastering check reads it, without ears: how loud,
// how dense, how the spectrum sits against the finished-song shapes (fx/balance.ts), how wide and how safe in
// mono, how the loudness moves over the song, how it starts and ends. Several files: side by side.
//
//   npm run review -- song.wav [earlier.wav …] [--bpm 130]
//
// The measures are the app's own (audio/loudness.ts, fx/balance.ts, audio/punch.ts), so a figure here is the
// figure the automatic mixing aims at. What only an ear can say — whether a chorus wobbles, a rounding distorts,
// a part is pleasant — is not here.

import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { integratedLoudness, stereoImage, truePeak } from "../../src/audio/loudness";
import { lowPunchDb } from "../../src/audio/punch";
import { BAND_HZ, bandSpectrum, nearestStyle, smoothBands, targetDb } from "../../src/fx/balance";

export function decodeWav(bytes: Uint8Array): { channels: Float32Array[]; sampleRate: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number) => String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new Error("not a WAV file");
  let format = 1, count = 2, sampleRate = 48000, bits = 16, data: [number, number] | null = null;
  for (let at = 12; at + 8 <= bytes.length; ) {
    const size = view.getUint32(at + 4, true);
    if (tag(at) === "fmt ") {
      format = view.getUint16(at + 8, true);
      count = view.getUint16(at + 10, true);
      sampleRate = view.getUint32(at + 12, true);
      bits = view.getUint16(at + 22, true);
      if (format === 0xfffe) format = view.getUint16(at + 32, true);
    } else if (tag(at) === "data") data = [at + 8, Math.min(size, bytes.length - at - 8)];
    at += 8 + size + (size & 1);
  }
  if (!data) throw new Error("no samples in the WAV file");
  const step = bits / 8;
  const frames = Math.floor(data[1] / (step * count));
  const channels = Array.from({ length: count }, () => new Float32Array(frames));
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < count; c++) {
      const at = data[0] + (i * count + c) * step;
      channels[c][i] =
        format === 3 ? (bits === 64 ? view.getFloat64(at, true) : view.getFloat32(at, true))
        : bits === 16 ? view.getInt16(at, true) / 32768
        : bits === 24 ? ((view.getUint8(at) | (view.getUint8(at + 1) << 8) | (view.getInt8(at + 2) << 16)) / 8388608)
        : bits === 32 ? view.getInt32(at, true) / 2147483648
        : (view.getUint8(at) - 128) / 128;
    }
  }
  return { channels, sampleRate };
}

const dB = (x: number) => (x > 0 ? 20 * Math.log10(x) : -Infinity);
const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.max(0, Math.round((s.length - 1) * p)))] : NaN; };

export interface SongReview {
  seconds: number;
  lufs: number;
  truePeakDb: number;
  plr: number;
  /** The true peak over the loudness of the full scenes (the louder half of the three-second stretches). */
  fullPlr: number;
  /** Samples at full scale (clipped), and the DC offset (dBFS). */
  clipped: number;
  dcDb: number;
  /** Short-term loudness (3 s windows, 1 s apart): its highest, and the spread between the 10th and 95th percentile. */
  shortMax: number;
  shortRange: number;
  /** Short-term loudness along the song, one figure per `stepSec`. */
  timeline: number[];
  stepSec: number;
  /** The spectrum against the nearest finished-song shape, by region (dB, + = more than the shape). */
  style: string;
  regions: [string, number][];
  correlation: number;
  sideDb: number;
  sideUpDb: number;
  balanceDb: number;
  /** The side against the mid under 150 Hz (dB): lows that are not in the middle. */
  lowSideDb: number;
  /** The loudness of the two sides summed against the stereo (LU): what a mono speaker loses. */
  monoLossLu: number;
  punchDb: number;
  /** Seconds before the first sound, and from the last sound over −50 dB (against the peak) to the file's end; the level of the last 20 ms. */
  headSec: number;
  tailSec: number;
  endDb: number;
}

const REGIONS: [string, number, number][] = [["〜60 Hz", 0, 60], ["60〜150 Hz", 60, 150], ["150〜500 Hz", 150, 500], ["500 Hz〜2 kHz", 500, 2000], ["2〜6 kHz", 2000, 6000], ["6 kHz〜", 6000, 99999]];

export function reviewSong(channels: Float32Array[], sr: number, stepSec = 4): SongReview {
  const l = channels[0];
  const r = channels[1] ?? channels[0];
  const n = l.length;
  const lufs = integratedLoudness(l, r, sr);
  const tp = dB(truePeak(l, r));
  let peak = 0, clipped = 0, dc = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.max(Math.abs(l[i]), Math.abs(r[i]));
    if (a > peak) peak = a;
    if (a >= 0.9999) clipped++;
    dc += l[i] + r[i];
  }
  const win = Math.round(3 * sr);
  const short: number[] = [];
  for (let at = 0; at + win <= n; at += sr) short.push(integratedLoudness(l.subarray(at, at + win), r.subarray(at, at + win), sr));
  const sounding = short.filter((x) => Number.isFinite(x) && x > lufs - 20);
  // The full scenes: the louder half of the three-second stretches, their mean power. A song with quiet scenes has
  // a lower loudness over the whole of it and so a wider gap to its peak, though its full scenes are as dense.
  const upper = [...sounding].sort((a, b) => b - a).slice(0, Math.max(1, Math.ceil(sounding.length / 2)));
  const fullLufs = upper.length ? 10 * Math.log10(upper.reduce((a, x) => a + 10 ** (x / 10), 0) / upper.length) : lufs;
  const timeline: number[] = [];
  const stepN = Math.round(stepSec * sr);
  for (let at = 0; at < n; at += stepN) {
    const to = Math.min(n, at + stepN);
    timeline.push(to - at >= sr ? integratedLoudness(l.subarray(at, to), r.subarray(at, to), sr) : NaN);
  }
  const bands = bandSpectrum([l, r], sr);
  let style = "—";
  const regions: [string, number][] = [];
  if (bands) {
    const st = nearestStyle(bands);
    style = st;
    const measured = smoothBands(bands);
    const target = targetDb(st);
    const diff = measured.map((x, j) => x - target[j]);
    // (The overall level taken out over 100 Hz – 8 kHz, where every finished song has sound.)
    const mid = diff.filter((_, j) => BAND_HZ[j] >= 100 && BAND_HZ[j] <= 8000);
    const mean = mid.reduce((a, b) => a + b, 0) / mid.length;
    for (const [name, from, to] of REGIONS) {
      const xs = diff.filter((_, j) => BAND_HZ[j] >= from && BAND_HZ[j] < to);
      regions.push([name, xs.reduce((a, b) => a + b, 0) / xs.length - mean]);
    }
  }
  const image = stereoImage(l, r, sr);
  // Under 150 Hz: two one-pole low passes on the mid and on the side.
  const k = Math.exp((-2 * Math.PI * 150) / sr);
  let m1 = 0, m2 = 0, s1 = 0, s2 = 0, mm = 0, ss = 0;
  const mono = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const m = (l[i] + r[i]) / 2, s = (l[i] - r[i]) / 2;
    mono[i] = m;
    m1 = m1 * k + m * (1 - k); m2 = m2 * k + m1 * (1 - k);
    s1 = s1 * k + s * (1 - k); s2 = s2 * k + s1 * (1 - k);
    mm += m2 * m2; ss += s2 * s2;
  }
  const floor = peak * 10 ** (-50 / 20);
  let first = 0, last = n - 1;
  while (first < n && Math.max(Math.abs(l[first]), Math.abs(r[first])) < floor) first++;
  while (last > 0 && Math.max(Math.abs(l[last]), Math.abs(r[last])) < floor) last--;
  let end = 0;
  for (let i = Math.max(0, n - Math.round(0.02 * sr)); i < n; i++) end = Math.max(end, Math.abs(l[i]), Math.abs(r[i]));
  return {
    seconds: n / sr, lufs, truePeakDb: tp, plr: tp - lufs, fullPlr: tp - fullLufs, clipped, dcDb: dB(Math.abs(dc / (2 * n))),
    shortMax: Math.max(...sounding), shortRange: pct(sounding, 0.95) - pct(sounding, 0.1), timeline, stepSec,
    style, regions, ...image, lowSideDb: ss > 0 ? 10 * Math.log10(ss / mm) : -Infinity,
    monoLossLu: integratedLoudness(mono, mono, sr) - lufs, punchDb: lowPunchDb(l, r, sr),
    headSec: first / sr, tailSec: (n - 1 - last) / sr, endDb: dB(end),
  };
}

/** What a finished song is held to, and whether this one is there: [what, how it reads, ok]. */
export function verdicts(v: SongReview): [string, string, boolean][] {
  const f = (x: number, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : x > 0 ? "∞" : "−∞");
  const off = v.regions.filter(([, d]) => Math.abs(d) > 3);
  return [
    ["天井", `トゥルーピーク ${f(v.truePeakDb)} dBTP(−1 以下ならどの変換でも割れない)・フルスケールのサンプル ${v.clipped} 個`, v.truePeakDb <= -0.9 && v.clipped === 0],
    ["密度", `厚い場面でのピークと聞こえの大きさの差 ${f(v.fullPlr)} dB(曲全体では ${f(v.plr)} dB。仕上がった曲は 8〜12。14 を超えると薄い、8 未満は潰れ気味)`, v.fullPlr >= 8 && v.fullPlr <= 12.5],
    ["音域", `「${v.style}」の形との差: ${v.regions.map(([n, d]) => `${n} ${d >= 0 ? "+" : "−"}${Math.abs(d).toFixed(1)}`).join("・")} dB(±3 以内が目安)`, off.length === 0],
    ["キック", `低音の立ち上がり ${f(v.punchDb)} dB(仕上がった曲は 6.6〜10.7、目安 8 以上)`, v.punchDb >= 7.5],
    ["広がり", `中高域の横の成分 ${f(v.sideUpDb)} dB(仕上がった曲は −3.5〜−10.5)・左右の相関 ${f(v.correlation, 2)}・左右の差 ${v.balanceDb >= 0 ? "左" : "右"}に ${f(Math.abs(v.balanceDb))} dB(1 以内)`, v.sideUpDb >= -10.5 && v.sideUpDb <= -3.5 && Math.abs(v.balanceDb) <= 1],
    ["モノラル", `モノラルで聞いたときの目減り ${f(v.monoLossLu)} LU(−1.5 より減ると痩せる)・150 Hz 以下の横の成分 ${f(v.lowSideDb)} dB(−20 以下なら低音は真ん中)`, v.monoLossLu >= -1.5 && v.lowSideDb <= -20],
    ["強弱", `3 秒ごとの大きさの幅 ${f(v.shortRange)} LU(2 未満は最初から最後まで同じ大きさ、10 を超えると場面で聞こえにくい所が出る)`, v.shortRange >= 2 && v.shortRange <= 10],
    ["始まりと終わり", `頭の無音 ${f(v.headSec, 2)} 秒・最後の音から終わりまで ${f(v.tailSec, 2)} 秒・最後の 20 ms の高さ ${f(v.endDb)} dBFS(−50 より高いと音の途中で切れている)`, v.headSec < 0.5 && v.endDb < -50],
  ];
}

function main(): void {
  const args = process.argv.slice(2);
  const files = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--bpm");
  const bpm = Number(args[args.indexOf("--bpm") + 1]) || 0;
  if (!files.length) {
    console.log("npm run review -- song.wav [earlier.wav …] [--bpm 130]");
    return;
  }
  // (With a tempo: the loudness along the song in steps of four bars.)
  const stepSec = bpm ? (16 * 60) / bpm : 4;
  for (const file of files) {
    const { channels, sampleRate } = decodeWav(new Uint8Array(readFileSync(file)));
    const v = reviewSong(channels, sampleRate, stepSec);
    console.log(`\n■ ${basename(file)} — ${v.seconds.toFixed(1)} 秒・${sampleRate} Hz・${v.lufs.toFixed(1)} LUFS`);
    for (const [what, reads, ok] of verdicts(v)) console.log(`  ${ok ? "○" : "△"} ${what}: ${reads}`);
    console.log(`  大きさの流れ(${bpm ? "4 小節" : `${stepSec} 秒`}ごと、LUFS): ${v.timeline.map((x) => (Number.isFinite(x) ? x.toFixed(0) : "·")).join(" ")}`);
  }
}

if (process.argv[1] && /song\.ts$/.test(process.argv[1])) main();
