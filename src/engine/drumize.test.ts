import { describe, expect, it } from "vitest";
import { renderSong, type RenderTrack } from "../daw/songRender";
import { drumizeOn, newTrack, playOf, sanitizeProject } from "../daw/model";
import { trackRoles } from "../daw/roles";
import { DEFAULT_PARAMS, type InstrumentParams } from "../instrument/types";
import { demoSyllable } from "../testsignals/synthVoice";
import { bodyPitch, DRUMIZE_KINDS, drumizeAsKind, drumizeAt, drumizeOf, sanitizeDrumize, type Drumize } from "./drumize";
import { Engine } from "./engine";
import { analyzeMaterial, prepareSource } from "./prepare";

const SR = 44100;
const syllable = demoSyllable(SR);
const analysis = analyzeMaterial([syllable], SR);
const source = prepareSource([syllable], analysis, SR);
const ROOT = Math.round(analysis.root!.midi);

function engineOf(d: Drumize | null, over: Partial<InstrumentParams> = {}): Engine {
  const e = new Engine(SR);
  e.setSource(source);
  e.setInstrument(analysis.markers, { ...DEFAULT_PARAMS, root: analysis.root!.midi, ...over });
  e.setDrumize(d);
  return e;
}
function hit(e: Engine, note = ROOT, hold = 0.1, total = 1.5, velocity = 1): Float32Array {
  const out = new Float32Array(Math.ceil((total * SR) / 128) * 128);
  const l = new Float32Array(128);
  const r = new Float32Array(128);
  e.noteOn(note, velocity);
  let off = false;
  for (let at = 0; at < out.length; at += 128) {
    if (!off && at >= hold * SR) {
      e.noteOff(note);
      off = true;
    }
    e.render(l, r);
    out.set(l, at);
  }
  return out;
}
const rms = (x: Float32Array, from = 0, to = 1.5) => Math.sqrt(x.subarray(from * SR, to * SR).reduce((a, v) => a + v * v, 0) / ((to - from) * SR));
/** The pitch (Hz) by its zero crossings upward. */
const crossings = (x: Float32Array, from: number, to: number) => {
  const at: number[] = [];
  for (let i = Math.round(from * SR) + 1; i < to * SR; i++) if (x[i - 1] < 0 && x[i] >= 0) at.push(i);
  return ((at.length - 1) * SR) / (at[at.length - 1] - at[0]);
};
/** Only the body: what the voice and the noise would add is off. */
const bare = (over: Partial<Drumize> = {}): Drumize => ({ ...drumizeOf("kick"), voice: 0, noise: 0, drive: 0, ...over });

describe("ドラム化", () => {
  it("off, or at 0, is the cut as it is, sample by sample", () => {
    const as = hit(engineOf(null));
    expect(hit(engineOf({ ...drumizeOf("kick"), amount: 0 }))).toEqual(as);
    // On and off again: nothing of it stays.
    const e = engineOf(drumizeOf("snare"));
    e.setDrumize(null);
    expect(hit(e)).toEqual(as);
  });

  it("a hit dies away in its own time, whatever the note's length and the cut's way of playing", () => {
    for (const over of [{}, { sustainMode: "none", transposeOnly: true, stopOnRelease: true }, { pitchMode: "resample", sustainMode: "none" }] as Partial<InstrumentParams>[]) {
      const short = engineOf(drumizeOf("tom"), over);
      const long = engineOf(drumizeOf("tom"), over);
      const a = hit(short, ROOT, 0.01);
      const b = hit(long, ROOT, 1.2);
      expect(a).toEqual(b);
      expect(rms(a, 0.1, 0.2)).toBeGreaterThan(0.01);
      expect(rms(a, 0.9, 1)).toBeLessThan(1e-3);
      expect(short.activeVoices()).toBe(0);
    }
  });

  it("音符の終わりで 止める ends it there", () => {
    const e = engineOf(drumizeOf("tom"));
    e.setStop(true);
    const x = hit(e, ROOT, 0.05);
    expect(rms(x, 0.02, 0.05)).toBeGreaterThan(0.01);
    expect(rms(x, 0.12, 0.3)).toBe(0);
  });

  it("the body falls onto its note, fixed or with the notes", () => {
    const x = hit(engineOf(bare({ drop: 12, dropSec: 0.03, bodyNote: 45, bodySec: 1.5 })), ROOT, 0.1);
    expect(crossings(x, 0, 0.02)).toBeGreaterThan(150);
    expect(crossings(x, 0.3, 0.8)).toBeCloseTo(110, 0);
    const up = hit(engineOf(bare({ drop: 0, bodyNote: 45, bodySec: 1.5 })), ROOT + 7);
    expect(crossings(up, 0.1, 0.6)).toBeCloseTo(110, 0);
    const knobs = bare({ drop: 0, bodyNote: 45, bodyFollow: true, bodySec: 1.5 });
    const sung = hit(engineOf(knobs), ROOT + 7);
    const want = 440 * 2 ** ((bodyPitch(knobs, ROOT + 7, analysis.root!.midi) - 69) / 12);
    expect(Math.abs(1200 * Math.log2(crossings(sung, 0.1, 0.6) / want))).toBeLessThan(10);
  });

  it("the amount goes from the cut to the knobs, and each knob keeps its place in a saved song", () => {
    expect(drumizeAt({ ...drumizeOf("kick"), amount: 1 })).toMatchObject({ body: 0.8, tune: -12, lp: 3500 });
    const half = drumizeAt({ ...drumizeOf("kick"), amount: 0.5 });
    expect(half).toMatchObject({ body: 0.4, tune: -6, voice: 0.75 });
    expect(half.lp).toBeGreaterThan(3500);
    const d = { ...drumizeOf("hat"), noise: 0.9, onset: false };
    expect(sanitizeDrumize(JSON.parse(JSON.stringify(d)))).toEqual(d);
    expect(drumizeAsKind(d)).toBe(false);
    expect(drumizeAsKind({ ...drumizeOf("hat"), amount: 0.3 })).toBe(true);
    expect(sanitizeDrumize({ kind: "gong" })).toBeNull();
    expect(sanitizeDrumize({ kind: "kick", drive: 99, hp: "x" })).toMatchObject({ drive: 1, hp: 20 });
  });

  it("the voice stays in every kind: another voice, another drum", () => {
    const other = synthOther();
    for (const kind of DRUMIZE_KINDS) {
      const d = drumizeOf(kind);
      const full = hit(engineOf(d));
      const without = hit(engineOf({ ...d, voice: 0 }));
      expect(rms(diff(full, without)), kind).toBeGreaterThan(0.15 * rms(full));
      const e = engineOf(d);
      e.setSource(other.source);
      e.setInstrument(other.markers, { ...DEFAULT_PARAMS, root: other.root });
      expect(rms(diff(hit(e), full)), kind).toBeGreaterThan(0.1 * rms(full));
    }
  });

  it("stays within the cut's own loudness, follows the velocity, and is silent for silence", () => {
    const loud = syllable.reduce((a, v) => Math.max(a, Math.abs(v)), 0);
    for (const kind of DRUMIZE_KINDS) {
      const x = hit(engineOf(drumizeOf(kind)));
      expect(x.every(Number.isFinite)).toBe(true);
      const peak = x.reduce((a, v) => Math.max(a, Math.abs(v)), 0);
      expect(peak, kind).toBeGreaterThan(0.2 * loud);
      expect(peak, kind).toBeLessThan(1.6 * loud);
      const soft = hit(engineOf(drumizeOf(kind), { amp: { ...DEFAULT_PARAMS.amp, velocitySens: 1 } }), ROOT, 0.1, 1.5, 0.5);
      expect(rms(soft) / rms(x), kind).toBeCloseTo(0.5, 1);
    }
    const silent = new Float32Array(SR);
    const none = analyzeMaterial([silent], SR);
    const e = new Engine(SR);
    e.setSource(prepareSource([silent], none, SR));
    e.setInstrument(none.markers, DEFAULT_PARAMS);
    e.setDrumize(drumizeOf("snare"));
    expect(rms(hit(e))).toBe(0);
  });

  it("turned off or changed while it sounds, nothing hangs", () => {
    const e = engineOf(drumizeOf("tom"));
    const l = new Float32Array(128);
    const r = new Float32Array(128);
    e.noteOn(ROOT, 1);
    for (let i = 0; i < 10; i++) e.render(l, r);
    e.setDrumize({ ...drumizeOf("tom"), length: 0.1, drive: 1 });
    e.render(l, r);
    expect(l.every(Number.isFinite) && e.activeVoices() === 1).toBe(true);
    e.noteOff(ROOT);
    e.setDrumize(null);
    for (let i = 0; i < 10; i++) e.render(l, r);
    expect(e.activeVoices()).toBe(0);
  });
});

describe("ドラム化 on a track", () => {
  const track = () => ({ ...newTrack("声", "m/1"), drumize: drumizeOf("kick") });
  it("is handed to the sound only where a cut plays, and an older song has none", () => {
    expect(playOf(track()).drumize).toEqual(drumizeOf("kick"));
    expect(drumizeOn({ ...track(), instrument: "backing" })).toBeNull();
    expect(drumizeOn({ ...track(), kind: "audio" })).toBeNull();
    expect(newTrack("x").drumize).toBeNull();
    const { drumize: _gone, ...old } = track();
    const back = sanitizeProject({ tracks: [old, track()], bpm: 120 })!;
    expect(back.tracks.map((t) => t.drumize)).toEqual([null, drumizeOf("kick")]);
  });

  it("makes the track the drums of the song, unless its role is set by hand", () => {
    const notes = [0, 1, 2, 3].map((i) => ({ id: i, start: i, length: 0.5, pitch: 40, velocity: 1 }));
    const role = (over: object) => trackRoles([{ ...track(), notes, ...over }])[0].role;
    expect(role({ drumize: null })).toBe("bass");
    expect(role({})).toBe("drum");
    expect(role({ role: "lead" })).toBe("lead");
  });

  it("the song's render: one cut and a 音階セット alike, and the same as the engine's", async () => {
    const instrument = { source, markers: analysis.markers, params: { ...DEFAULT_PARAMS, root: analysis.root!.midi }, hold: 1 };
    const base: RenderTrack = { id: "a", instrument, notes: [{ start: 0, end: 0.1, note: ROOT, velocity: 1 }], fx: null, gain: 1, pan: 0, mute: false, solo: false } as RenderTrack;
    const render = async (t: Partial<RenderTrack>) => (await renderSong({ sampleRate: SR, bpm: 120, tracks: [{ ...base, ...t }], masterFx: null, raw: true })).channels[0];
    const plain = await render({});
    const struck = await render({ drumize: drumizeOf("tom") });
    const chop = await render({ drumize: drumizeOf("tom"), instrument: null, chop: { parts: [instrument], plays: new Array(12).fill(0) } });
    expect(rms(diff(struck, plain), 0, 0.4)).toBeGreaterThan(0.01);
    const n = Math.min(struck.length, chop.length);
    expect(chop.subarray(0, n)).toEqual(struck.subarray(0, n));
    const direct = hit(engineOf(drumizeOf("tom")));
    const scale = struck[2000] / direct[2000];
    for (let i = 0; i < 20000; i += 97) expect(struck[i]).toBeCloseTo(direct[i] * scale, 4);
  });
});

function diff(a: Float32Array, b: Float32Array): Float32Array {
  return Float32Array.from({ length: 1.5 * SR }, (_, i) => (a[i] ?? 0) - (b[i] ?? 0));
}
function synthOther() {
  const x = demoSyllable(SR, 50);
  const y = x.map((v, i) => v * (1 + 0.5 * Math.sin(i / 9)));
  const a = analyzeMaterial([y], SR);
  return { source: prepareSource([y], a, SR), markers: a.markers, root: a.root!.midi };
}
