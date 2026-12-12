import { describe, expect, it } from "vitest";
import { analyzeMaterial, prepareSource } from "../engine/prepare";
import { DEFAULT_FX, DEFAULT_PARAMS, withDecayChoice, type AmpOver } from "../instrument/types";
import { parseMidi } from "../song/midi";
import { demoSyllable } from "../testsignals/synthVoice";
import { writeMidi } from "./midiWrite";
import { emptyProject, newDrumTrack, newTrack, type Note } from "./model";
import { evenStems, renderSong } from "./songRender";
import { FxChain } from "../fx/chain";

const SR = 44100;
const n = (start: number, length: number, pitch: number, velocity = 0.8): Note => ({ id: 0, start, length, pitch, velocity });

describe("writeMidi", () => {
  it("writes the tempo, a track per song track, and drum notes on channel 10 on their GM keys; it reads back the same", () => {
    const p = emptyProject();
    p.bpm = 150;
    p.tracks = [{ ...newTrack("メロ", "m/c"), notes: [n(0, 1, 60), n(1.5, 0.5, 64, 1)] }, { ...newDrumTrack("ドラム"), notes: [n(0, 0.25, 36), n(1, 0.25, 42)] }];
    const song = parseMidi(writeMidi(p));
    expect(song.bpm).toBeCloseTo(150, 3);
    expect(song.tracks.map((t) => t.name)).toEqual(["メロ", "ドラム"]);
    expect(song.tracks[0].notes.map((x) => [x.startBeat, x.endBeat, x.pitch, x.velocity])).toEqual([
      [0, 1, 60, 102],
      [1.5, 2, 64, 127],
    ]);
    expect(song.tracks[1].notes.map((x) => [x.startBeat, x.pitch, x.channel])).toEqual([
      [0, 36, 9],
      [1, 42, 9],
    ]);
  });

  it("writes the time signature and the markers", () => {
    const p = emptyProject();
    p.timeSig = { num: 6, den: 8 };
    p.beatsPerBar = 3;
    p.markers = [{ beat: 6, name: "サビ" }];
    p.tracks = [{ ...newTrack("メロ", "m/c"), notes: [n(0, 1, 60)] }];
    const bytes = writeMidi(p);
    expect(parseMidi(bytes).timeSig).toEqual({ num: 6, den: 8 });
    // The marker's meta event (FF 06) with its name.
    const name = [...new TextEncoder().encode("サビ")];
    const at = bytes.findIndex((b, i) => b === 0xff && bytes[i + 1] === 0x06 && bytes[i + 2] === name.length);
    expect(at).toBeGreaterThan(0);
    expect([...bytes.slice(at + 3, at + 3 + name.length)]).toEqual(name);
  });
});

describe("renderSong", () => {
  const material = demoSyllable(SR);
  const analysis = analyzeMaterial([material], SR);
  const source = prepareSource([material], analysis, SR);
  const instrument = { source, markers: analysis.markers, params: { ...DEFAULT_PARAMS, root: analysis.root!.midi }, hold: 1 };
  const plain = { fx: null, gain: 1, pan: 0, mute: false, solo: false };
  const rms = (x: Float32Array, a: number, b: number) => {
    let s = 0;
    for (let i = a; i < b; i++) s += x[i] * x[i];
    return Math.sqrt(s / Math.max(1, b - a));
  };

  it("plays every track's notes where they are, and runs on until the sound has died away", async () => {
    const click = new Float32Array(Math.round(0.05 * SR)).fill(0.3);
    const song = await renderSong({
      sampleRate: SR,
      bpm: 120,
      masterFx: null,
      tracks: [
        { id: "a", instrument, notes: [{ start: 0, end: 0.5, note: 62, velocity: 1, drum: false }], ...plain },
        { id: "d", instrument: null, samples: [[click]], notes: [{ start: 1, end: 1.1, note: 0, velocity: 1, drum: false }], ...plain },
      ],
    });
    const [l] = song.channels;
    expect(rms(l, Math.round(0.1 * SR), Math.round(0.4 * SR))).toBeGreaterThan(0.01);
    // The drum hit at 1 s: the click, nothing else is sounding by then.
    expect(rms(l, Math.round(1.005 * SR), Math.round(1.045 * SR))).toBeGreaterThan(0.2);
    expect(l.length / SR).toBeGreaterThan(1.04);
    expect(l.length / SR).toBeLessThan(2);
  });

  it("leaves out a muted track, and brings a mix over full scale down as a whole", async () => {
    const loud = new Float32Array(SR / 10).fill(0.8);
    const tracks = [
      { id: "x", instrument: null, samples: [[loud]], notes: [{ start: 0, end: 0.1, note: 0, velocity: 1, drum: false }], ...plain },
      { id: "y", instrument: null, samples: [[loud]], notes: [{ start: 0, end: 0.1, note: 0, velocity: 1, drum: false }], ...plain },
    ];
    const both = await renderSong({ sampleRate: SR, bpm: 120, masterFx: null, tracks });
    expect(both.gain).toBeCloseTo(0.98 / 1.6, 3);
    expect(Math.max(...both.channels[0])).toBeLessThanOrEqual(0.981);
    const one = await renderSong({ sampleRate: SR, bpm: 120, masterFx: null, tracks: [tracks[0], { ...tracks[1], mute: true }] });
    expect(one.gain).toBe(1);
    expect(Math.max(...one.channels[0])).toBeCloseTo(0.8, 3);
  });

  it("sidechain: a track ducks under another (its key), even with the key muted", async () => {
    const pad = Float32Array.from({ length: SR }, () => 0.3);
    const hit = new Float32Array(SR / 10).fill(0.8);
    const ducked = { ...structuredClone(DEFAULT_FX), duck: { ...DEFAULT_FX.duck, on: true, source: "kick", depthDb: -12, releaseMs: 50, thresholdDb: -24 } };
    const tracks = [
      { id: "kick", instrument: null, samples: [[hit]], notes: [{ start: 0.5, end: 0.6, note: 0, velocity: 1, drum: false }], ...plain, mute: true },
      { id: "pad", instrument: null, samples: [[pad]], notes: [{ start: 0, end: 1, note: 0, velocity: 1, drum: false }], ...plain, fx: ducked },
    ];
    const song = await renderSong({ sampleRate: SR, bpm: 120, masterFx: null, tracks });
    const at = (sec: number) => Math.abs(song.channels[0][Math.round(sec * SR)]);
    // Before the kick: the pad as it is; during it: about 12 dB down; well after it: back.
    expect(at(0.3)).toBeCloseTo(0.3, 2);
    expect(20 * Math.log10(at(0.55) / 0.3)).toBeLessThan(-10);
    expect(at(0.9)).toBeCloseTo(0.3, 2);
  });

  it("a loop range exported keeps the song's beats: a gate opens where it does in the song", async () => {
    // A pad through a gate open on the first beat of each 4-beat pattern only (sixteenths 0–3); the loop is beats 2–6.
    const pad = Float32Array.from({ length: SR * 4 }, () => 0.3);
    const gate = { ...structuredClone(DEFAULT_FX), gate: { ...DEFAULT_FX.gate, on: true, smoothMs: 2, steps: Array.from({ length: 16 }, (_, i) => i < 4) } };
    const tracks = [{ id: "pad", instrument: null, samples: [[pad]], notes: [{ start: 0, end: 4, note: 0, velocity: 1, drum: false }], ...plain, fx: gate }];
    // (At 120 BPM a beat is 0.5 s: the loop is 1–3 s of the song, rendered twice from 0 and the second pass kept.)
    const song = await renderSong({ sampleRate: SR, bpm: 120, masterFx: null, tracks, window: { fromSec: 2, lengthSec: 2 }, beatOffset: 2 - 4 });
    const level = (from: number, to: number) => Math.max(...Array.from(song.channels[0].subarray(Math.round(from * SR), Math.round(to * SR))).map(Math.abs));
    // Song beats 2–4 are closed; beat 4 (1 s into the loop) opens.
    expect(level(0.05, 0.9)).toBeLessThan(0.01);
    expect(level(1.05, 1.4)).toBeGreaterThan(0.25);
  });

  it("sidechains in a chain work in any track order (A ducks to B, B to C)", async () => {
    const pad = Float32Array.from({ length: SR }, () => 0.3);
    const duckTo = (source: string) => ({ ...structuredClone(DEFAULT_FX), duck: { ...DEFAULT_FX.duck, on: true, source, depthDb: -12, releaseMs: 50, thresholdDb: -24 } });
    const tracks = [
      { id: "A", instrument: null, samples: [[pad]], notes: [{ start: 0, end: 1, note: 0, velocity: 1, drum: false }], ...plain, fx: duckTo("B") },
      { id: "B", instrument: null, samples: [[pad]], notes: [{ start: 0, end: 1, note: 0, velocity: 1, drum: false }], ...plain, mute: true, fx: duckTo("C") },
      { id: "C", instrument: null, samples: [[pad]], notes: [], ...plain, mute: true },
    ];
    const song = await renderSong({ sampleRate: SR, bpm: 120, masterFx: null, tracks });
    // Only A is heard; B (loud, its own key C silent) holds A down.
    expect(20 * Math.log10(Math.abs(song.channels[0][Math.round(0.5 * SR)]) / 0.3)).toBeLessThan(-10);
  });

  it("書き出す音量: brings the song to the target loudness under -1 dBTP, quiet or loud", async () => {
    const tone = (amp: number) => Float32Array.from({ length: SR * 3 }, (_, i) => amp * Math.sin((2 * Math.PI * 440 * i) / SR));
    for (const amp of [0.05, 0.9]) {
      const tracks = [{ id: "x", instrument: null, samples: [[tone(amp)]], notes: [{ start: 0, end: 3, note: 0, velocity: 1, drum: false }], ...plain }];
      const song = await renderSong({ sampleRate: SR, bpm: 120, masterFx: null, tracks, loudness: { targetLufs: -14, ceilingDb: -1 } });
      expect(song.matched!.afterLufs).toBeGreaterThan(-14.6);
      expect(song.matched!.afterLufs).toBeLessThan(-13.4);
      expect(song.matched!.truePeakDb).toBeLessThanOrEqual(-0.95);
    }
  });

  it("plays a part on the plain backing synth, and drum rows on its drum sound", async () => {
    const song = await renderSong({
      sampleRate: SR,
      bpm: 120,
      masterFx: null,
      tracks: [
        { id: "b", instrument: null, backing: true, notes: [{ start: 0, end: 0.5, note: 60, velocity: 1, drum: false }], ...plain },
        { id: "d", instrument: null, samples: [null], drumKeys: [38], notes: [{ start: 1, end: 1.1, note: 0, velocity: 1, drum: false }], ...plain },
      ],
    });
    const [l] = song.channels;
    expect(rms(l, Math.round(0.05 * SR), Math.round(0.4 * SR))).toBeGreaterThan(0.005);
    expect(rms(l, Math.round(1.0 * SR), Math.round(1.1 * SR))).toBeGreaterThan(0.005);
  });

  it("音階セット (design.md 71): a note plays the cut of its name — the same as a track of that cut where every name plays it", async () => {
    const notes = [
      { start: 0, end: 0.4, note: 60, velocity: 1, drum: false },
      { start: 0.5, end: 0.9, note: 62, velocity: 0.8, drum: false },
      { start: 1, end: 1.4, note: 74, velocity: 1, drum: false },
    ];
    const one = await renderSong({ sampleRate: SR, bpm: 120, masterFx: null, raw: true, tracks: [{ id: "a", instrument, notes, ...plain }] });
    const set = await renderSong({ sampleRate: SR, bpm: 120, masterFx: null, raw: true, tracks: [{ id: "a", instrument: null, chop: { parts: [instrument], plays: new Array(12).fill(0) }, notes, ...plain }] });
    expect(set.channels[0].length).toBe(one.channels[0].length);
    let diff = 0;
    for (let i = 0; i < one.channels[0].length; i++) diff = Math.max(diff, Math.abs(one.channels[0][i] - set.channels[0][i]));
    expect(diff).toBeLessThan(1e-6);
  });

  it("a fade set in beats follows the song's tempo (design.md 73) — on a track of one cut and on a 音階セット", async () => {
    const beats = { ...instrument, params: { ...instrument.params, amp: { ...instrument.params.amp, releaseBeats: 0.5 } } };
    const inSec = (sec: number) => ({ ...instrument, params: { ...instrument.params, amp: { ...instrument.params.amp, release: sec } } });
    const notes = [{ start: 0, end: 0.4, note: 62, velocity: 1, drum: false }];
    const one = (inst: typeof instrument, bpm: number) => renderSong({ sampleRate: SR, bpm, masterFx: null, raw: true, tracks: [{ id: "a", instrument: inst, notes, ...plain }] });
    const set = (inst: typeof instrument, bpm: number) => renderSong({ sampleRate: SR, bpm, masterFx: null, raw: true, tracks: [{ id: "a", instrument: null, chop: { parts: [inst], plays: new Array(12).fill(0) }, notes, ...plain }] });
    for (const render of [one, set]) {
      // An eighth: 0.25 s at 120, 0.5 s at 60.
      expect([...(await render(beats, 120)).channels[0]]).toEqual([...(await render(inSec(0.25), 120)).channels[0]]);
      expect([...(await render(beats, 60)).channels[0]]).toEqual([...(await render(inSec(0.5), 60)).channels[0]]);
      const l = (await render(beats, 60)).channels[0];
      expect(rms(l, Math.round(0.7 * SR), Math.round(0.75 * SR))).toBeGreaterThan(0.003);
      // (At 120 the sound is over by then: the file is shorter.)
      expect((await render(beats, 120)).channels[0].length).toBeLessThan(l.length - 0.2 * SR);
    }
  });

  it("a track's own fades (design.md 75) are used in place of its cut's — one cut, a 音階セット, and an audio track's clips", async () => {
    const withAmp = (amp: Partial<typeof instrument.params.amp>) => ({ ...instrument, params: { ...instrument.params, amp: { ...instrument.params.amp, ...amp } } });
    const notes = [{ start: 0, end: 0.4, note: 62, velocity: 1, drum: false }];
    const fades = { in: { sec: 0, beats: 0.25 }, out: { sec: 0.2, beats: 0 } };
    const one = (inst: typeof instrument, f?: typeof fades) => renderSong({ sampleRate: SR, bpm: 120, masterFx: null, raw: true, tracks: [{ id: "a", instrument: inst, notes, fades: f, ...plain }] });
    const set = (inst: typeof instrument, f?: typeof fades) => renderSong({ sampleRate: SR, bpm: 120, masterFx: null, raw: true, tracks: [{ id: "a", instrument: null, chop: { parts: [inst], plays: new Array(12).fill(0) }, notes, fades: f, ...plain }] });
    for (const render of [one, set]) {
      // The same cut, on a track with fades of its own = a cut made with those fades.
      expect([...(await render(instrument, fades)).channels[0]]).toEqual([...(await render(withAmp({ attack: 0.125, release: 0.2 }))).channels[0]]);
      expect([...(await render(withAmp({ attack: 0.5, release: 1 }), fades)).channels[0]]).toEqual([...(await render(withAmp({ attack: 0.125, release: 0.2 }))).channels[0]]);
    }
    // A clip: a steady tone of 1 s, played for half a second.
    const tone = new Float32Array(SR).fill(0.5);
    const clip = (f?: typeof fades) => renderSong({ sampleRate: SR, bpm: 120, masterFx: null, raw: true, tracks: [{ id: "c", instrument: null, clips: [{ channels: [tone], offsetSec: 0 }], notes: [{ start: 0, end: 0.5, note: 0, velocity: 1, drum: false }], fades: f, ...plain }] });
    const bare = (await clip()).channels[0];
    const faded = (await clip(fades)).channels[0];
    const at = (x: Float32Array, sec: number) => x[Math.round(sec * SR)] ?? 0;
    expect(at(bare, 0.05)).toBeCloseTo(0.5, 5); // the short fade against clicks is over
    expect(at(faded, 0.0625)).toBeCloseTo(0.25, 2); // half way up a sixteenth (0.125 s at 120)
    expect(at(faded, 0.2)).toBeCloseTo(0.5, 5);
    expect(at(bare, 0.52)).toBe(0);
    expect(at(faded, 0.6)).toBeCloseTo(0.25, 2); // half way down the 0.2 s after its end
    expect(at(faded, 0.72)).toBe(0);
  });

  it("音符の終わりで (design.md 76): the track's choice in place of the cut's 離したら止める — one cut and a 音階セット", async () => {
    const shot = (stopOnRelease: boolean) => ({ ...instrument, params: { ...instrument.params, sustainEnabled: false, stopOnRelease } });
    const notes = [{ start: 0, end: 0.05, note: 62, velocity: 1, drum: false }];
    const one = (inst: typeof instrument, stop?: boolean | null) => renderSong({ sampleRate: SR, bpm: 120, masterFx: null, raw: true, tracks: [{ id: "a", instrument: inst, notes, stop, ...plain }] });
    const set = (inst: typeof instrument, stop?: boolean | null) => renderSong({ sampleRate: SR, bpm: 120, masterFx: null, raw: true, tracks: [{ id: "a", instrument: null, chop: { parts: [inst], plays: new Array(12).fill(0) }, notes, stop, ...plain }] });
    for (const render of [one, set]) {
      const rings = (await render(shot(false))).channels[0];
      const stops = (await render(shot(true))).channels[0];
      expect(rings.length).toBeGreaterThan(stops.length + 0.05 * SR); // the file runs on while the head plays out
      expect([...(await render(shot(false), true)).channels[0]]).toEqual([...stops]);
      expect([...(await render(shot(true), false)).channels[0]]).toEqual([...rings]);
      expect([...(await render(shot(true), null)).channels[0]]).toEqual([...stops]);
    }
  });

  it("強弱の効き方・音の消え方 (design.md 78): the track's choice in place of the cut's — one cut and a 音階セット", async () => {
    const withAmp = (over: Partial<typeof instrument.params.amp>) => ({ ...instrument, params: { ...instrument.params, amp: { ...instrument.params.amp, ...over } } });
    const notes = [{ start: 0, end: 1.2, note: 62, velocity: 0.5, drum: false }];
    const one = (inst: typeof instrument, amp?: AmpOver | null) => renderSong({ sampleRate: SR, bpm: 120, masterFx: null, raw: true, tracks: [{ id: "a", instrument: inst, notes, amp, ...plain }] });
    const set = (inst: typeof instrument, amp?: AmpOver | null) => renderSong({ sampleRate: SR, bpm: 120, masterFx: null, raw: true, tracks: [{ id: "a", instrument: null, chop: { parts: [inst], plays: new Array(12).fill(0) }, notes, amp, ...plain }] });
    for (const render of [one, set]) {
      const own = (await render(withAmp({ velocitySens: 0 }))).channels[0];
      // The velocity counted in full by the track: as a cut that counts it in full.
      const counted = (await render(withAmp({ velocitySens: 0 }), { velocitySens: 1, decay: null })).channels[0];
      expect([...counted]).toEqual([...(await render(withAmp({ velocitySens: 1 }))).channels[0]]);
      expect(counted).not.toEqual(own);
      // 短く by the track: as the cut set to 短く.
      const short = (await render(withAmp({ velocitySens: 0 }), { velocitySens: null, decay: "short" })).channels[0];
      const cutShort = { ...instrument, params: { ...instrument.params, amp: withDecayChoice({ ...instrument.params.amp, velocitySens: 0 }, "short") } };
      expect([...short]).toEqual([...(await render(cutShort)).channels[0]]);
      // Nothing set: the cut's own, as before.
      expect([...(await render(withAmp({ velocitySens: 0 }), null)).channels[0]]).toEqual([...own]);
      expect([...(await render(withAmp({ velocitySens: 0 }), { velocitySens: null, decay: null })).channels[0]]).toEqual([...own]);
    }
  });

  it("音階セット: each name its own cut, in every octave; a name that plays nothing is silent", async () => {
    // A second cut: the same voice at a quarter of the level (told apart by how loud it is).
    const quiet = material.map((v) => v * 0.25);
    const quietAnalysis = analyzeMaterial([quiet], SR);
    const second = { source: prepareSource([quiet], quietAnalysis, SR), markers: quietAnalysis.markers, params: { ...DEFAULT_PARAMS, root: quietAnalysis.root!.midi }, hold: 1 };
    const plays = new Array(12).fill(-1);
    plays[2] = 0; // D: the cut as it is
    plays[4] = 1; // E: the quiet one
    const song = await renderSong({
      sampleRate: SR,
      bpm: 120,
      masterFx: null,
      raw: true,
      tracks: [
        {
          id: "a",
          instrument: null,
          chop: { parts: [instrument, second], plays },
          notes: [
            { start: 0, end: 0.4, note: 62, velocity: 1, drum: false },
            { start: 1, end: 1.4, note: 64, velocity: 1, drum: false },
            { start: 2, end: 2.4, note: 60, velocity: 1, drum: false }, // C: nothing
            { start: 3, end: 3.4, note: 76, velocity: 1, drum: false }, // E, an octave up: the quiet one again
            { start: 4, end: 4.4, note: 50, velocity: 1, drum: false }, // D, an octave down
          ],
          ...plain,
        },
      ],
    });
    const [l] = song.channels;
    const at = (sec: number) => rms(l, Math.round((sec + 0.15) * SR), Math.round((sec + 0.35) * SR));
    expect(at(0)).toBeGreaterThan(0.01);
    expect(at(0) / at(1)).toBeGreaterThan(3);
    expect(at(0) / at(1)).toBeLessThan(5.5);
    expect(at(2)).toBeLessThan(1e-6);
    expect(at(3)).toBeGreaterThan(0.001);
    expect(at(0) / at(3)).toBeGreaterThan(2.5);
    expect(at(4) / at(3)).toBeGreaterThan(2.5);
  });

  it("puts the master effects on the mix (a limiter keeps it under its ceiling)", async () => {
    const loud = new Float32Array(SR / 5).fill(0.9);
    const masterFx = structuredClone(DEFAULT_FX);
    masterFx.limiter.on = true;
    masterFx.limiter.gainDb = 0;
    masterFx.limiter.ceilingDb = -6;
    const song = await renderSong({ sampleRate: SR, bpm: 120, masterFx, tracks: [{ id: "x", instrument: null, samples: [[loud]], notes: [{ start: 0, end: 0.2, note: 0, velocity: 1, drum: false }], ...plain }] });
    const peak = Math.max(...song.channels[0].map(Math.abs));
    expect(peak).toBeLessThan(0.55);
  });
});

describe("renderSong: a window (the loop range, seamless)", () => {
  it("is exactly the window, and what rang past the loop's end is heard at its start", async () => {
    const SR = 44100;
    const ring = new Float32Array(Math.round(0.3 * SR)).fill(0.4); // longer than the loop
    const plain = { fx: null, gain: 1, pan: 0, mute: false, solo: false };
    // A hit at 0.1 s of a 0.2 s loop, given twice (as the page does); the second pass is kept.
    const notes = [0.1, 0.3].map((start) => ({ start, end: start + 0.01, note: 0, velocity: 1, drum: false }));
    const song = await renderSong({ sampleRate: SR, bpm: 120, masterFx: null, window: { fromSec: 0.2, lengthSec: 0.2 }, tracks: [{ id: "d", instrument: null, samples: [[ring]], notes, ...plain }] });
    expect(song.channels[0].length).toBe(Math.round(0.2 * SR));
    // At the window's start the first hit (from 0.1 s, 0.3 s long) still rings.
    expect(Math.abs(song.channels[0][10])).toBeGreaterThan(0.3);
  });
});

describe("stems", () => {
  it("come out at one gain and one length, so they add up to the mix", async () => {
    const loud = new Float32Array(SR / 10).fill(0.8);
    const plain = { fx: null, gain: 1, pan: 0, mute: false, solo: false };
    const a = await renderSong({ sampleRate: SR, bpm: 120, masterFx: null, raw: true, tracks: [{ id: "x", instrument: null, samples: [[loud]], notes: [{ start: 0, end: 0.1, note: 0, velocity: 1, drum: false }], ...plain }] });
    const b = await renderSong({ sampleRate: SR, bpm: 120, masterFx: null, raw: true, tracks: [{ id: "y", instrument: null, samples: [[loud.map((v) => v * 2)]], notes: [{ start: 0.5, end: 0.6, note: 0, velocity: 1, drum: false }], ...plain }] });
    const even = evenStems([a.channels, b.channels]);
    expect(even.stems[0][0].length).toBe(even.stems[1][0].length);
    // The louder one (1.6) sets the gain for both: their levels keep their ratio.
    expect(even.gain).toBeCloseTo(0.98 / 1.6, 3);
    expect(Math.max(...even.stems[0][0]) / Math.max(...even.stems[1][0])).toBeCloseTo(0.5, 3);
  });
});

describe("tempo changes and the master effects", () => {
  it("the player tells the master its new tempo", async () => {
    const seen: number[] = [];
    const original = FxChain.prototype.setTempo;
    FxChain.prototype.setTempo = function (bpm: number) {
      seen.push(bpm);
      return original.call(this, bpm);
    };
    try {
      const click = new Float32Array(100).fill(0.3);
      await renderSong({ sampleRate: SR, bpm: 120, masterFx: DEFAULT_FX, tempoMap: [{ sec: 0, bpm: 120 }, { sec: 0.5, bpm: 90 }], tracks: [{ id: "d", instrument: null, samples: [[click]], notes: [{ start: 0, end: 0.1, note: 0, velocity: 1, drum: false }, { start: 1, end: 1.1, note: 0, velocity: 1, drum: false }], fx: null, gain: 1, pan: 0, mute: false, solo: false }] });
    } finally {
      FxChain.prototype.setTempo = original;
    }
    expect(seen.filter((b) => b === 90).length).toBeGreaterThanOrEqual(2); // the track's chain and the master's
  });
});
