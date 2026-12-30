import { describe, expect, it } from "vitest";
import { analyzeMaterial, prepareSource } from "../engine/prepare";
import { DEFAULT_FX, DEFAULT_PARAMS, type FxSettings } from "../instrument/types";
import { demoSyllable } from "../testsignals/synthVoice";
import { exchanged, MixKeeper, sameValue, sharedOut, type MixInput, type MixRenderer } from "./mixKeep";
import { measureSong, type MeasureAsk } from "./measureSong";
import { renderSong, type RenderTrack, type SongRenderInput } from "./songRender";

const SR = 44100;
const material = demoSyllable(SR);
const analysis = analyzeMaterial([material], SR);
const source = prepareSource([material], analysis, SR);
const plain = { gain: 1, pan: 0, mute: false, solo: false };
const note = (start: number, end: number, pitch: number, drum = false) => ({ start, end, note: pitch, velocity: 0.9, drum });
const fx = (set: (f: FxSettings) => void): FxSettings => {
  const f = structuredClone(DEFAULT_FX);
  set(f);
  return f;
};
const voice = (gain = 0.7): RenderTrack => ({
  ...plain, id: "voice", gain, pan: 0.2, fx: fx((f) => (f.reverb = { ...f.reverb, on: true, mix: 0.2 })),
  instrument: { source, markers: { ...analysis.markers }, params: { ...DEFAULT_PARAMS, root: analysis.root!.midi }, hold: 1 }, notes: [note(0, 0.4, 60), note(0.5, 1.3, 64)],
});
const drums = (gain = 0.8): RenderTrack => ({ ...plain, id: "drums", gain, fx: null, instrument: null, samples: Array.from({ length: 128 }, () => null), drumKeys: Array.from({ length: 128 }, (_, k) => k), notes: [note(0, 0.1, 36, true), note(0.5, 0.6, 38, true), note(1, 1.1, 36, true)] });
const input = (tracks: RenderTrack[]): MixInput => ({ sampleRate: SR, bpm: 120, tracks, room: null, tempoMap: [{ sec: 0, bpm: 120 }, { sec: 0.8, bpm: 90 }] });
const master = fx((f) => {
  f.compressor = { ...f.compressor, on: true, thresholdDb: -20 };
  f.stutter = { ...f.stutter, on: true };
  f.delay = { ...f.delay, on: true, mix: 0.3, feedback: 0.6 };
  f.limiter = { ...f.limiter, on: true, gainDb: 4 };
});
const masterAuto = [{ sec: 0, value: 0.5 }, { sec: 1, value: 1 }];

describe("a master put on a kept mix", () => {
  it("gives the very samples a render of the whole song gives, its tail and its volume line too", async () => {
    const song = input([voice(), drums()]);
    const whole = await renderSong({ ...song, masterFx: master, masterAuto, raw: true });
    const bare = await renderSong({ ...song, masterFx: null, raw: true });
    const over = await renderSong({ ...song, tracks: [], mixed: { channels: bare.channels, ...bare.ended! }, masterFx: master, masterAuto, raw: true });
    expect(over.channels[0].length).toBe(whole.channels[0].length);
    let most = 0;
    for (const side of [0, 1]) for (let i = 0; i < whole.channels[side].length; i++) most = Math.max(most, Math.abs(whole.channels[side][i] - over.channels[side][i]));
    // (Past where the bare mix was cut off, its rooms' last −60 dB: nothing before it differs at all.)
    expect(most).toBeLessThan(1e-4);
    const same = bare.channels[0].length;
    expect(whole.channels[0].slice(0, same)).toEqual(over.channels[0].slice(0, same));
  });

  it("one part exchanged for another take of it: the mix with that take", async () => {
    const raw = (tracks: RenderTrack[]) => renderSong({ ...input(tracks), masterFx: null, raw: true });
    const mix = await raw([voice(), drums(0.8)]);
    const made = exchanged({ channels: mix.channels, ...mix.ended! }, await raw([drums(0.8)]), await raw([drums(0.3)]));
    const want = await raw([voice(), drums(0.3)]);
    let most = 0;
    for (let i = 0; i < want.channels[0].length; i++) most = Math.max(most, Math.abs(want.channels[0][i] - made.channels[0][i]));
    expect(most).toBeLessThan(1e-5);
  });
});

describe("MixKeeper", () => {
  const counting = () => {
    const did = { songs: 0, masters: 0 };
    const render = (async (i: SongRenderInput, want: "song" | "measure", _p?: (share: number) => void, ask?: MeasureAsk) => {
      if (want === "song") did.songs++;
      else did.masters++;
      // (As a worker gets it: its own copy.)
      const song = await renderSong(i.mixed ? { ...i, mixed: structuredClone(i.mixed) } : i);
      return want === "song" ? song : measureSong(song, ask);
    }) as MixRenderer;
    return { did, keeper: new MixKeeper(render) };
  };

  it("plays the tracks once for many masters while a run lasts, again when one of them changed", async () => {
    const { did, keeper } = counting();
    await keeper.during(async () => {
      const a = await keeper.measure(input([voice(), drums()]), { masterFx: null });
      const b = await keeper.measure(input([voice(), drums()]), { masterFx: master });
      expect(b.lufs).toBeGreaterThan(a.lufs);
      expect((await keeper.measure(input([voice(), drums()]), { masterFx: null })).lufs).toBe(a.lufs);
      expect(did).toEqual({ songs: 1, masters: 3 });
      await keeper.measure(input([voice(0.5), drums()]), { masterFx: null });
      expect(did.songs).toBe(2);
    });
    // The run over, nothing is kept.
    await keeper.measure(input([voice(0.5), drums()]), { masterFx: null });
    expect(did.songs).toBe(3);
  });

  it("shared out among renders side by side: the same mix, what ducks to another track ducking as before", async () => {
    const low: RenderTrack = { ...voice(0.5), id: "low", pan: -0.4, fx: fx((f) => (f.duck = { ...f.duck, on: true, source: "kick", depthDb: -12 })), notes: [note(0, 1.4, 48)] };
    const under: RenderTrack = { ...voice(0.4), id: "under", fx: fx((f) => (f.duck = { ...f.duck, on: true, source: "voice", depthDb: -12 })), notes: [note(0.2, 1.2, 55)] };
    const still: RenderTrack = { ...voice(), id: "still", mute: true };
    const tracks = [voice(), low, under, still, drums()];
    const shares = sharedOut(tracks, 3);
    expect(shares.flatMap((s) => s.filter((t) => !t.mute).map((t) => t.id)).sort()).toEqual(["drums", "low", "under", "voice"]);
    expect(shares.every((s) => s.every((t) => t.id !== "still"))).toBe(true);
    const song = { ...input(tracks), room: { size: 0.5, damping: 0.5, preDelayMs: 20 } as MixInput["room"] };
    const want = await renderSong({ ...song, masterFx: null, raw: true });
    const render = ((i: SongRenderInput) => renderSong(i)) as unknown as MixRenderer;
    const got = await new MixKeeper(render, 3).mix(song);
    let most = 0;
    for (const side of [0, 1]) for (let i = 0; i < want.channels[side].length; i++) most = Math.max(most, Math.abs(want.channels[side][i] - (got.channels[side][i] ?? 0)));
    expect(most).toBeLessThan(1e-5);
    // One soloed: that alone.
    expect(sharedOut([voice(), { ...drums(), solo: true }], 3).map((s) => s.map((t) => t.id))).toEqual([["drums"]]);
    // Nothing to hear: one share of nothing.
    expect(sharedOut([still], 3)).toEqual([[]]);
  });

  it("a long sound struck early and a wide room's tail ring on in their share as they do in the song", async () => {
    // A crash of 14 s, once at the start, under a beat of 16 s (played alone it was cut 10 s after its last note).
    const crash = Float32Array.from({ length: 14 * SR }, (_, i) => 0.4 * Math.sin(i * 0.05) * (1 - i / (14 * SR)));
    const long: RenderTrack = { ...drums(), id: "long", samples: Array.from({ length: 128 }, (_, k) => (k === 49 ? [crash] : null)), drumKeys: Array.from({ length: 128 }, () => null), notes: [note(0, 0.1, 49, true)] };
    const roomy: RenderTrack = { ...voice(), fx: fx((f) => (f.reverb = { ...f.reverb, on: true, mix: 0.6, size: 0.1 })) };
    const beat: RenderTrack = { ...drums(), notes: Array.from({ length: 32 }, (_, i) => note(i / 2, i / 2 + 0.05, 42, true)) };
    const song = { ...input([long, roomy, beat]), room: { size: 0.95, damping: 0.2, preDelayMs: 20 } as MixInput["room"] };
    const want = await renderSong({ ...song, masterFx: null, raw: true });
    const got = await new MixKeeper(((i: SongRenderInput) => renderSong(i)) as unknown as MixRenderer, 3).mix(song);
    const crashing = want.channels[0].slice(12 * SR, 13 * SR).reduce((a, x) => Math.max(a, Math.abs(x)), 0);
    expect(crashing).toBeGreaterThan(0.02);
    expect(got.channels[0].length).toBe(want.channels[0].length);
    let most = 0;
    for (const side of [0, 1]) for (let i = 0; i < want.channels[side].length; i++) most = Math.max(most, Math.abs(want.channels[side][i] - got.channels[side][i]));
    expect(most).toBeLessThan(1e-4);
  });

  it("a chorus sways the same in the song and in its track alone, whatever the others play through its rests", async () => {
    const swaying: RenderTrack = { ...voice(), fx: fx((f) => (f.chorus = { ...f.chorus, on: true, mix: 0.5 })), notes: [note(0, 0.3, 60), note(4, 4.6, 64)] };
    const busy: RenderTrack = { ...drums(), notes: Array.from({ length: 40 }, (_, i) => note(i / 8, i / 8 + 0.05, 42, true)) };
    const raw = (tracks: RenderTrack[]) => renderSong({ ...input(tracks), masterFx: null, raw: true });
    const [mix, a, b] = [await raw([swaying, busy]), await raw([swaying]), await raw([busy])];
    let most = 0;
    for (let i = 0; i < mix.channels[0].length; i++) most = Math.max(most, Math.abs(mix.channels[0][i] - (a.channels[0][i] ?? 0) - (b.channels[0][i] ?? 0)));
    expect(most).toBeLessThan(1e-5);
  });

  it("a knob of a cut turned in place while it is kept is seen", async () => {
    const { did, keeper } = counting();
    await keeper.during(async () => {
      const song = input([voice()]);
      await keeper.mix(song);
      song.tracks[0].instrument!.markers.rangeStart += 0.01;
      await keeper.mix(song);
    });
    expect(did.songs).toBe(2);
  });
});

it("sameValue: the same all through, samples and left-out keys too", () => {
  const hit = [Float32Array.of(0, 1, 2)];
  expect(sameValue({ a: [1, { b: hit }], c: undefined }, { a: [1, { b: [Float32Array.of(0, 1, 2)] }] })).toBe(true);
  expect(sameValue({ b: hit }, { b: [Float32Array.of(0, 1, 3)] })).toBe(false);
  expect(sameValue([1, 2], [1, 2, 3])).toBe(false);
  expect(sameValue({ a: null }, { a: {} })).toBe(false);
});
