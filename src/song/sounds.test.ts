import { describe, expect, it } from "vitest";
import { renderSong } from "../daw/songRender";
import { applyLoop } from "../export/loop";
import { DEFAULT_PARAMS, PRESETS } from "../instrument/types";
import { ClipSound, SampleSound } from "./sounds";
import { SongPlayer } from "./player";

describe("stops without a click, hi-hats choke in the file, a dying sound is not looped", () => {
  it("a drum hit stopped (loop wrap, stop) fades over a few ms instead of cutting off", () => {
    const s = new SampleSound(44100);
    s.rows = [[new Float32Array(44100).fill(0.5)]];
    s.noteOn(0, 1);
    const l = new Float32Array(128);
    s.render(l, l, 128);
    expect(l[127]).toBeCloseTo(0.5);
    s.allOff();
    s.render(l, l, 128);
    expect(l[0]).toBeGreaterThan(0.45); // no step at the stop
    for (let i = 0; i < 4; i++) s.render(l, l, 128);
    expect(s.idle()).toBe(true);
  });

  it("the song file chokes an open hi-hat when a closed one is struck, as playing does", async () => {
    const SR = 44100;
    const long = new Float32Array(SR).fill(0.3);
    const rows: (Float32Array[] | null)[] = Array.from({ length: 128 }, () => null);
    rows[46] = [long];
    rows[42] = [new Float32Array(10)];
    const song = await renderSong({
      sampleRate: SR,
      bpm: 120,
      masterFx: null,
      tracks: [{ id: "d", instrument: null, samples: rows, drumKeys: [], notes: [{ start: 0, end: 0.1, note: 46, velocity: 1, drum: false }, { start: 0.25, end: 0.3, note: 42, velocity: 1, drum: false }], fx: null, gain: 1, pan: 0, mute: false, solo: false }],
    });
    const at = (t: number) => Math.abs(song.channels[0][Math.round(t * SR)]);
    expect(at(0.2)).toBeGreaterThan(0.1);
    expect(at(0.3)).toBeLessThan(0.01); // cut off by the closed hat
  });

  it("does not loop a 減衰 note (it would jump back up in level every pass)", () => {
    const decay = PRESETS.find((p) => p.id === "decay")!.apply(DEFAULT_PARAMS);
    const rendered = { channels: [new Float32Array(44100 * 3).fill(0.1)], sampleRate: 44100, headSec: 0.1, holdEndSec: 2.8 } as unknown as Parameters<typeof applyLoop>[0];
    expect(applyLoop(rendered, decay)).toBeNull();
    expect(applyLoop(rendered, DEFAULT_PARAMS)).not.toBeNull();
  });
});

describe("audio track clips", () => {
  // A recording that counts its samples: sample i is i / 10000.
  const ramp = new Float32Array(10000).map((_, i) => i / 10000);

  it("plays a clip's recording from its offset, as recorded", async () => {
    const song = await renderSong({
      sampleRate: 1000,
      bpm: 120,
      masterFx: null,
      tracks: [{ id: "a", instrument: null, clips: [{ channels: [ramp], offsetSec: 2 }], notes: [{ start: 1, end: 3, note: 0, velocity: 1, drum: false }], fx: null, gain: 1, pan: 0, mute: false, solo: false }],
    });
    const out = song.channels[0];
    // Silent before 1 s; at 1.5 s, 0.5 s into the clip = 2.5 s into the recording (past the start fade).
    expect(Math.abs(out[500])).toBeLessThan(1e-6);
    expect(out[1500]).toBeCloseTo(2500 / 10000, 3);
    // Stopped at the note's end.
    expect(Math.abs(out[3100] ?? 0)).toBeLessThan(1e-6);
  });

  it("starts part-way when playback starts inside a clip", () => {
    const player = new SongPlayer(1000);
    const sound = new ClipSound(1000, () => [ramp]);
    sound.clips = [{ material: "m", offsetSec: 0 }];
    player.setTracks([{ id: "a", sound, notes: [{ start: 0, end: 5, note: 0, velocity: 1, drum: false }], fx: null, gain: 1, pan: 0, mute: false, solo: false }]);
    player.play(0, 2);
    const l = new Float32Array(128);
    const r = new Float32Array(128);
    player.render(0, l, r, 128);
    // 2 s into the song = 2 s into the clip (after its short fade-in).
    expect(l[100]).toBeCloseTo(2100 / 10000, 3);
  });

  it("the track's 入り counts from the clip's start: starting inside the clip, past it, is not faded in again (design.md 75)", () => {
    const flat = new Float32Array(10000).fill(0.5);
    const start = (fromSec: number) => {
      const player = new SongPlayer(1000);
      const sound = new ClipSound(1000, () => [flat]);
      sound.clips = [{ material: "m", offsetSec: 0 }];
      sound.setFades({ in: { sec: 1, beats: 0 }, out: null });
      player.setTracks([{ id: "a", sound, notes: [{ start: 0, end: 5, note: 0, velocity: 1, drum: false }], fx: null, gain: 1, pan: 0, mute: false, solo: false }]);
      player.play(0, fromSec);
      const l = new Float32Array(128);
      player.render(0, l, new Float32Array(128), 128);
      return l[100];
    };
    expect(start(0)).toBeCloseTo(0.5 * (101 / 1000), 3); // a tenth of the way up its second
    expect(start(0.5)).toBeCloseTo(0.5 * (601 / 1000), 3); // half way in: from there on up
    expect(start(2)).toBeCloseTo(0.5, 5); // past the fade
  });

  it("a stop is at once, whatever the track's 終わり", () => {
    const sound = new ClipSound(1000, () => [new Float32Array(10000).fill(0.5)]);
    sound.clips = [{ material: "m", offsetSec: 0 }];
    sound.setFades({ in: null, out: { sec: 2, beats: 0 } });
    const l = new Float32Array(128);
    sound.noteOn(0, 1);
    sound.render(l, l, 128);
    sound.noteOff(0);
    sound.render(l, l, 128);
    expect(l[100]).toBeGreaterThan(0.45); // the long fade has only begun
    sound.allOff();
    sound.render(l, l, 128);
    expect(l[0]).toBeGreaterThan(0.4); // no step
    expect(sound.idle()).toBe(true); // and over within the short fade
  });
});

describe("a drum row with more than one hit (design.md 68)", () => {
  const flat = (value: number, n = 64) => [new Float32Array(n).fill(value)];
  const play = (s: SampleSound, row: number, velocity: number) => {
    s.noteOn(row, velocity);
    const l = new Float32Array(64);
    const r = new Float32Array(64);
    s.render(l, r, 64);
    return l[10];
  };

  it("a strike between two layers plays both by their shares; past the ends, the nearest", () => {
    const s = new SampleSound();
    s.rows = [{ velocities: [0.2, 0.8, 1], hits: [[flat(1)], [flat(2)], [flat(4)]] }];
    expect(play(s, 0, 0.1)).toBeCloseTo(0.1 * 1, 6);
    expect(play(s, 0, 0.2)).toBeCloseTo(0.2 * 1, 6);
    expect(play(s, 0, 0.5)).toBeCloseTo(0.5 * 1.5, 6);
    expect(play(s, 0, 0.8)).toBeCloseTo(0.8 * 2, 6);
    expect(play(s, 0, 0.9)).toBeCloseTo(0.9 * 3, 6);
    expect(play(s, 0, 1)).toBeCloseTo(4, 6);
    expect(s.idle()).toBe(true);
  });

  it("strengths that are recordings of their own: the one a strike falls in, alone", () => {
    const s = new SampleSound();
    s.rows = [{ switched: true, velocities: [0, 0.5], hits: [[flat(1)], [flat(4)]] }];
    expect(play(s, 0, 0.3)).toBeCloseTo(0.3 * 1, 6);
    expect(play(s, 0, 0.49)).toBeCloseTo(0.49 * 1, 6);
    expect(play(s, 0, 0.5)).toBeCloseTo(0.5 * 4, 6);
    expect(play(s, 0, 1)).toBeCloseTo(4, 6);
  });

  it("two layers of different lengths: each to its own end", () => {
    const s = new SampleSound();
    s.rows = [{ velocities: [0, 1], hits: [[flat(1, 16)], [flat(1, 48)]] }];
    s.noteOn(0, 0.5);
    const l = new Float32Array(64);
    s.render(l, new Float32Array(64), 64);
    expect([l[8], l[32], l[50]].map((v) => Math.round(v * 1000) / 1000)).toEqual([0.5, 0.25, 0]);
    expect(s.idle()).toBe(true);
  });

  it("takes follow one another: never the same twice running, all of them heard, the same order every time", () => {
    const order = () => {
      const s = new SampleSound();
      s.rows = [null, { velocities: [0.8], hits: [[flat(1), flat(2), flat(3), flat(4)]] }];
      return Array.from({ length: 64 }, () => Math.round(play(s, 1, 1)));
    };
    const a = order();
    for (let i = 1; i < a.length; i++) expect(a[i]).not.toBe(a[i - 1]);
    expect(new Set(a).size).toBe(4);
    expect(order()).toEqual(a);
    // (Not round and round: a hit on every sixteenth would get the same take on every beat.)
    expect(a.slice(0, 16)).not.toEqual(a.slice(16, 32));
  });

  it("one hit as before, and a set of one", () => {
    const s = new SampleSound();
    s.rows = [flat(3), { velocities: [0.8], hits: [[flat(3)]] }];
    expect(play(s, 0, 0.5)).toBeCloseTo(1.5, 6);
    expect(play(s, 1, 0.5)).toBeCloseTo(1.5, 6);
  });
});
