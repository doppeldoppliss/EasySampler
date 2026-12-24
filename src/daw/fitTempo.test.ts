import { describe, expect, it } from "vitest";
import { attackInSong, attackNear, barFor, barsBetween, bpmOf, fitSong, HAND_SEC, roundBpm, SOUND_SEC } from "./fitTempo";
import { beatsToSec, emptyProject, newAudioTrack, newTrack, warpOf, type Note, type Project, type Track } from "./model";
import { sourceAt } from "../song/warp";

const clip = (id: number, start: number, length: number, more: Partial<NonNullable<Note["clip"]>> = {}): Note => ({ id, start, length, pitch: 0, velocity: 1, clip: { material: "m", offset: 0, ...more } });
/** A song at 120: the 原曲 whole from its start (200 s), a line spoken over it, a melody written in notes. */
function song(): { p: Project; ref: Track; voice: Track; lead: Track } {
  const p = emptyProject();
  p.bpm = 120;
  const ref = { ...newAudioTrack("原曲"), id: "ref", notes: [clip(1, 0, 400)] };
  const voice = { ...newAudioTrack("声"), id: "voice", notes: [clip(2, 20, 4, { offset: 1, marks: [{ beat: 1, src: 1.4 }, { beat: 2.5, src: 2.6 }], rate: 1.5 })] };
  const lead = { ...newTrack("メロディ", null), id: "lead", notes: [{ id: 3, start: 8, length: 1, pitch: 60, velocity: 1 }] };
  p.tracks = [ref, voice, lead];
  return { p, ref, voice, lead };
}
/** When (seconds) each clip is, and where in its recording every quarter of it is. */
const heard = (t: Track, p: Project) => t.notes.map((n) => {
  const from = beatsToSec(n.start, p);
  const sec = beatsToSec(n.start + n.length, p) - from;
  return { from, sec, src: [0, 0.25, 0.5, 0.75, 1].map((k) => sourceAt(warpOf(n, p), sec * k)) };
});

describe("the grid laid under a recording (design.md 113)", () => {
  it("two bar heads give the tempo; a round one within a hand's reach is the song's", () => {
    // 128 BPM: 16 bars are 30 s.
    expect(bpmOf(30, 16, 4)).toBeCloseTo(128);
    expect(roundBpm(bpmOf(30.01, 16, 4), 30.01, HAND_SEC)).toBe(128);
    expect(roundBpm(bpmOf((60 * 64) / 174.5, 16, 4) + 0.02, 22, HAND_SEC)).toBe(174.5);
    // Too far off to be the hand: as measured. And the further apart the places, the finer it is told.
    expect(roundBpm(127.8, 30, HAND_SEC)).toBe(127.8);
    expect(roundBpm(127.8, 7.5, HAND_SEC)).toBe(128);
    // Both on a sound's beginning: told from fewer bars. A half BPM not from so few that anything would be near one.
    expect(roundBpm(127.8, 7.5, SOUND_SEC)).toBe(127.8);
    expect(roundBpm(130.73, 7.34, HAND_SEC)).toBe(130.73);
  });

  it("the place becomes the bar's head, and the recordings keep their seconds among one another", () => {
    const { p, ref, voice, lead } = song();
    const was = [heard(ref, p), heard(voice, p)];
    voice.volumeAuto = [{ beat: 22, value: 0.5 }];
    // The first bar's head is 3.2 s into it, at 128: 3.2 s are 1.7 bars, so bar 3 leaves it whole.
    const bar = barFor(p, ref, 3.2, 128);
    expect(bar).toBe(3);
    expect(fitSong(p, ref, 3.2, bar, 128)).toEqual({ cut: 0 });
    expect([p.bpm, p.tempos]).toEqual([128, []]);
    const by = beatsToSec(8, 128) - 3.2;
    const now = [heard(ref, p), heard(voice, p)];
    for (const k of [0, 1]) {
      expect(now[k][0].from).toBeCloseTo(was[k][0].from + by, 9);
      expect(now[k][0].sec).toBeCloseTo(was[k][0].sec, 9);
      now[k][0].src.forEach((s, i) => expect(s).toBeCloseTo(was[k][0].src[i], 9));
    }
    expect(beatsToSec(voice.volumeAuto[0].beat, p)).toBeCloseTo(11 + by, 9);
    // What is written stays on its beat.
    expect(lead.notes[0].start).toBe(8);
  });

  it("put on an earlier bar, the 原曲 loses its beginning; another recording never does", () => {
    const { p, ref } = song();
    const r = fitSong(p, ref, 3.2, 1, 128);
    expect("cut" in r && r.cut).toBeCloseTo(3.2);
    expect(ref.notes[0].start).toBe(0);
    expect(ref.notes[0].clip!.offset).toBeCloseTo(3.2);
    expect(beatsToSec(ref.notes[0].length, p)).toBeCloseTo(196.8);
    const s = song();
    const before = JSON.stringify(s.p);
    expect(fitSong(s.p, s.ref, 30, 1, 128)).toEqual({ blocked: s.voice });
    expect(JSON.stringify(s.p)).toBe(before);
  });

  it("without a tempo only the place moves, along the tempo map there is", () => {
    const { p, ref } = song();
    p.tempos = [{ beat: 4, bpm: 60 }];
    const was = heard(ref, p);
    fitSong(p, ref, 1, 2, null);
    expect(p.tempos).toEqual([{ beat: 4, bpm: 60 }]);
    const now = heard(ref, p);
    expect(now[0].from).toBeCloseTo(was[0].from + 1);
    expect(now[0].sec).toBeCloseTo(was[0].sec);
  });

  it("asked again after it was fitted, the bars are the ones they are on", () => {
    const { p, ref } = song();
    fitSong(p, ref, 3.2, 3, 128);
    const a = beatsToSec(8, p);
    expect(barFor(p, ref, a, 128)).toBe(3);
    expect(barsBetween(a, a + 60, p)).toBe(32);
    // An mp3's silence before the first beat: no bar of nothing for it.
    const s = song();
    s.voice.notes = [];
    expect(barFor(s.p, s.ref, 0.05, 128)).toBe(1);
  });

  it("finds where the sound beside the place pointed at begins, bass or no bass", () => {
    const rate = 44100;
    let seed = 7;
    const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
    const x = Float32Array.from({ length: 4 * rate }, (_, i) => 0.4 * Math.sin((2 * Math.PI * 55 * i) / rate) + 0.02 * noise());
    for (const at of [1, 2, 3]) for (let i = 0; i < 0.1 * rate; i++) x[Math.round(at * rate) + i] += 0.5 * noise() * Math.exp(-i / 1500);
    for (const off of [-0.025, -0.01, 0, 0.012, 0.025]) expect(Math.abs(attackNear([x], rate, 2 + off)! - 2)).toBeLessThan(0.002);
    expect(attackNear([x], rate, 2.5)).toBeNull();
    // In a clip that starts later in the song and runs at another speed.
    const t = { ...newAudioTrack("a"), notes: [clip(1, 4, 8, { offset: 0.5, rate: 0.5 })] };
    const got = attackInSong(t, 5.01, 120, () => ({ channels: [x], sampleRate: rate }));
    // (2 s in the recording: 1.5 s past its offset, at half the speed 3 s after the clip's start at 2 s.)
    expect(Math.abs(got! - 5)).toBeLessThan(0.004);
    expect(attackInSong(t, 1, 120, () => ({ channels: [x], sampleRate: rate }))).toBeNull();
  });
});
