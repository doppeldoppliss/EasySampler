import { describe, expect, it } from "vitest";
import { BACKING, CHOP, soloOf, ampOf, cutsOf, fadesOf, hasFades, playOf, stopOf, newAudioTrack, newDrumTrack, newTrack, playsCut, emptyProject, estimateKey, fromSongNotes, harmonizePitch, withHarmony, sanitizeProject, setTimeSig, shifted, snap, snapDown, songEnd, toSeqNotes, type Note } from "./model";

const note = (start: number, length: number, pitch: number): Note => ({ id: 0, start, length, pitch, velocity: 0.8 });

describe("daw model", () => {
  it("snaps to the grid (and leaves values alone with no grid)", () => {
    expect(snap(1.13, 0.25)).toBe(1.25);
    expect(snapDown(1.24, 0.25)).toBe(1);
    expect(snapDown(1.25, 0.25)).toBe(1.25);
    expect(snap(1.13, 0)).toBe(1.13);
    expect(snap(0.34, 1 / 3)).toBeCloseTo(1 / 3);
  });

  it("turns beats into seconds at the tempo, and cuts a same-pitch overlap where the next note starts", () => {
    const seq = toSeqNotes([note(0, 2, 60), note(1, 1, 60), note(1, 1, 64)], 120);
    // (Each with its place in its phrase: the first starts it, the chord that follows ends it; E4 steps up from C4.)
    expect(seq).toEqual([
      { start: 0, end: 0.5, note: 60, velocity: 0.8, drum: false, phrase: 1 },
      { start: 0.5, end: 1, note: 60, velocity: 0.8, drum: false, phrase: 2 },
      { start: 0.5, end: 1, note: 64, velocity: 0.8, drum: false, phrase: 2, fromSemis: -4 },
    ]);
  });

  it("portamento: a note that ends where one of another pitch starts is held a little past it (not one of the same pitch)", () => {
    const notes = [note(0, 1, 60), note(1, 1, 67), note(2, 1, 67), note(4, 1, 60)];
    const plain = toSeqNotes(notes, 120);
    const legato = toSeqNotes(notes, 120, true);
    expect(plain[0].end).toBe(0.5);
    expect(legato[0].end).toBeCloseTo(0.502, 6); // 60 → 67 touch: overlap
    expect(legato[1].end).toBe(1); // 67 → 67: a re-strike, as without portamento
    expect(legato[2].end).toBe(1.5); // a gap after it: nothing to slide to
    expect(legato[3].end).toBe(2.5);
  });

  it("keeps a track's portamento time (and puts a missing or odd one right)", () => {
    expect(sanitizeProject({ tracks: [{ glide: 0.15 }] }).tracks[0].glide).toBe(0.15);
    expect(sanitizeProject({ tracks: [{ glide: 99 }] }).tracks[0].glide).toBe(2);
    expect(sanitizeProject({ tracks: [{}] }).tracks[0].glide).toBe(0);
  });

  it("takes a MIDI part in beats, and copies with fresh ids", () => {
    const notes = fromSongNotes([{ start: 9, end: 9.5, pitch: 62, velocity: 127, channel: 0, startBeat: 4, endBeat: 4.5 }]);
    expect(notes).toMatchObject([{ start: 4, length: 0.5, pitch: 62, velocity: 1 }]);
    const copy = shifted(notes, 2, 12);
    expect(copy[0]).toMatchObject({ start: 6, pitch: 74 });
    expect(copy[0].id).not.toBe(notes[0].id);
    expect(songEnd([...notes, ...copy])).toBe(6.5);
  });

  it("an earlier version's drum track (a note on a row) comes back with its notes on GM keys", () => {
    const p = sanitizeProject({
      tracks: [
        { kind: "drum", pads: [{ instrument: "backing", key: 36 }, { instrument: "m/snare" }, { instrument: null, key: 42 }], notes: [note(0, 1, 0), note(1, 1, 1), note(2, 1, 2)] },
        { kind: "drum", notes: [note(0, 1, 38)] },
      ],
    });
    // Row 1 had no key of its own: the old order's second key (snare, 38).
    expect(p.tracks[0].notes.map((n) => n.pitch)).toEqual([36, 38, 42]);
    // A drum track of this version is already on keys.
    expect(p.tracks[1].notes.map((n) => n.pitch)).toEqual([38]);
    expect(p.kit.slots).toEqual([]);
  });

  it("repairs a stored project", () => {
    const p = sanitizeProject({ bpm: 9999, tracks: [{ notes: [{ start: -1, length: 0, pitch: 300 }, "x"] }], loop: { start: 4, end: 2 } });
    expect(p.bpm).toBe(400);
    expect(p.tracks[0].notes).toMatchObject([{ start: 0, pitch: 127 }]);
    expect(p.tracks[0].notes[0].length).toBeGreaterThan(0);
    expect(p.loop).toEqual({ start: 0, end: 16, on: false });
    expect(sanitizeProject(null).tracks).toHaveLength(1);
  });
});

describe("time signature", () => {
  it("sets the bar length in quarter beats, and a saved song keeps it", () => {
    const p = emptyProject();
    setTimeSig(p, 6, 8);
    expect(p.beatsPerBar).toBe(3);
    setTimeSig(p, 7, 8);
    expect(p.beatsPerBar).toBe(3.5);
    const back = sanitizeProject(JSON.parse(JSON.stringify(p)));
    expect([back.timeSig, back.beatsPerBar]).toEqual([{ num: 7, den: 8 }, 3.5]);
    // An older save (beatsPerBar only): n/4.
    expect(sanitizeProject({ beatsPerBar: 3 }).timeSig).toEqual({ num: 3, den: 4 });
  });
});

describe("ハモリ", () => {
  it("moves a note along the key's scale: thirds major or minor as the key has them, fifths, octaves", () => {
    // C major: C→E (a major third), D→F (a minor third), B→D; a fifth up from E is B; an octave up is +12.
    expect(harmonizePitch(60, 2, 0, false)).toBe(64);
    expect(harmonizePitch(62, 2, 0, false)).toBe(65);
    expect(harmonizePitch(71, 2, 0, false)).toBe(74);
    expect(harmonizePitch(64, 4, 0, false)).toBe(71);
    expect(harmonizePitch(60, 7, 0, false)).toBe(72);
    // A third down from E is C; in A minor, a third up from A is C.
    expect(harmonizePitch(64, -2, 0, false)).toBe(60);
    expect(harmonizePitch(57, 2, 9, true)).toBe(60);
    // Off the scale (C# in C major): from the step under it, the same distance off.
    expect(harmonizePitch(61, 2, 0, false)).toBe(65);
  });

  it("adds a note per voice (as long, softer by the level), and nothing on a sliding track or when off", () => {
    const notes = [{ id: 1, start: 0, length: 1, pitch: 60, velocity: 1 }];
    const h = { on: true, key: 0, minor: false, voices: [2, 4], level: 0.5 };
    const out = withHarmony(notes, h);
    expect(out.map((n) => [n.pitch, n.start, n.length, n.velocity])).toEqual([
      [60, 0, 1, 1],
      [64, 0, 1, 0.5],
      [67, 0, 1, 0.5],
    ]);
    expect(withHarmony(notes, h, 0.1)).toHaveLength(1);
    expect(withHarmony(notes, { ...h, on: false })).toHaveLength(1);
  });

  it("estimates the key from the notes", () => {
    const scale = (root: number, steps: number[]) => steps.map((s, i) => ({ id: i, start: i, length: s === 0 || s === 7 ? 2 : 1, pitch: 60 + root + s, velocity: 0.8 }));
    expect(estimateKey(scale(7, [0, 2, 4, 5, 7, 9, 11, 0, 4, 7]))).toEqual({ key: 7, minor: false });
    expect(estimateKey(scale(9, [0, 2, 3, 5, 7, 8, 10, 0, 3, 7]))).toEqual({ key: 9, minor: true });
  });
});

describe("ハモリ: no pitch twice", () => {
  it("leaves out an added note on a pitch already sounding (written, or added for another note of the chord)", () => {
    const chord = [60, 64, 67].map((p, i) => ({ id: i, start: 0, length: 1, pitch: p, velocity: 0.8 }));
    const out = withHarmony(chord, { on: true, key: 0, minor: false, voices: [2], level: 0.8 });
    // C→E (written already), E→G (written), G→B (new): only B is added.
    expect(out.map((n) => n.pitch).sort((a, b) => a - b)).toEqual([60, 64, 67, 71]);
  });
});

describe("音階セット (design.md 71)", () => {
  it("a saved set comes back as it was; a missing or odd one is empty, filling from the nearest name", () => {
    const slots = [null, "m1/c2", null, null, "m2/c1", null, null, null, null, null, null, "m1/c2"];
    const p = sanitizeProject({ tracks: [{ instrument: CHOP, chop: { slots, fill: false } }, { instrument: "m1/c1" }, { instrument: CHOP, chop: { slots: ["x", 3, "m1/c1"] } }] });
    expect(p.tracks[0].instrument).toBe(CHOP);
    expect(p.tracks[0].chop).toEqual({ slots, fill: false });
    expect(p.tracks[1].chop).toEqual({ slots: new Array(12).fill(null), fill: true });
    expect(p.tracks[2].chop.slots).toEqual([null, null, "m1/c1", ...new Array(9).fill(null)]);
    expect(p.tracks[2].chop.fill).toBe(true);
  });

  it("the cuts a track plays: its one cut, or its set's (each once); none on the plain synth or a drum track", () => {
    const p = sanitizeProject({
      tracks: [{ instrument: CHOP, chop: { slots: [null, "m1/c2", null, null, "m2/c1", null, null, null, null, null, null, "m1/c2"] } }, { instrument: "m1/c1" }, { instrument: BACKING }, { kind: "drum" }, {}],
    });
    expect(p.tracks.map(cutsOf)).toEqual([["m1/c2", "m2/c1"], ["m1/c1"], [], [], []]);
    expect(p.tracks.map(playsCut)).toEqual([false, true, false, false, false]);
  });
});

describe("トラックのフェード (design.md 75)", () => {
  it("a track has none of its own until it is given one; a saved one is read back, within its limits", () => {
    expect(newTrack("a").fades).toEqual({ in: null, out: null });
    expect(sanitizeProject({ tracks: [{}] }).tracks[0].fades).toEqual({ in: null, out: null });
    expect(sanitizeProject({ tracks: [{ fades: { in: { sec: 0.02, beats: 0.25 }, out: null } }] }).tracks[0].fades).toEqual({ in: { sec: 0.02, beats: 0.25 }, out: null });
    expect(sanitizeProject({ tracks: [{ fades: { in: "x", out: { sec: 99, beats: -1 } } }] }).tracks[0].fades).toEqual({ in: null, out: { sec: 10, beats: 0 } });
    expect(sanitizeProject({ tracks: [{ fades: { out: { beats: 99 } } }] }).tracks[0].fades).toEqual({ in: null, out: { sec: 0, beats: 16 } });
  });

  it("the tracks that have fades to set: cuts (one or a 音階セット) and clips — not the plain synth, not drums", () => {
    const f = { in: { sec: 0.01, beats: 0 }, out: null };
    expect(hasFades(newTrack("a", "m/c"))).toBe(true);
    expect(hasFades({ ...newTrack("a"), instrument: CHOP })).toBe(true);
    expect(hasFades(newAudioTrack("a"))).toBe(true);
    expect(hasFades({ ...newTrack("a"), instrument: BACKING })).toBe(false);
    expect(hasFades(newDrumTrack("d"))).toBe(false);
    expect(fadesOf({ ...newTrack("a", "m/c"), fades: f })).toEqual(f);
    expect(fadesOf(newTrack("a", "m/c"))).toBeNull();
    expect(fadesOf({ ...newDrumTrack("d"), fades: f })).toBeNull();
    expect(fadesOf({ ...newTrack("a"), instrument: BACKING, fades: f })).toBeNull();
  });
});

describe("音符の終わりで (design.md 76)", () => {
  it("a track leaves it to its cuts until told; a saved choice is read back, anything else is the cut's own", () => {
    expect(newTrack("a").noteEnd).toBe("cut");
    expect(sanitizeProject({ tracks: [{}] }).tracks[0].noteEnd).toBe("cut");
    expect(sanitizeProject({ tracks: [{ noteEnd: "stop" }, { noteEnd: "ring" }, { noteEnd: "x" }] }).tracks.map((t) => t.noteEnd)).toEqual(["stop", "ring", "cut"]);
  });

  it("what the sound is told: stop, play out, or nothing — nothing on a track that plays no cuts", () => {
    expect(stopOf(newTrack("a", "m/c"))).toBeNull();
    expect(stopOf({ ...newTrack("a", "m/c"), noteEnd: "stop" })).toBe(true);
    expect(stopOf({ ...newTrack("a", "m/c"), noteEnd: "ring" })).toBe(false);
    expect(stopOf({ ...newTrack("a"), instrument: CHOP, noteEnd: "stop" })).toBe(true);
    expect(stopOf({ ...newTrack("a"), instrument: BACKING, noteEnd: "stop" })).toBeNull();
    expect(stopOf({ ...newDrumTrack("d"), noteEnd: "stop" })).toBeNull();
    expect(stopOf({ ...newAudioTrack("a"), noteEnd: "ring" })).toBeNull();
  });
});

describe("強弱の効き方・音の消え方 on the track (design.md 78)", () => {
  it("a track leaves both to its cuts until told; saved choices are read back, anything else is the cut's own", () => {
    expect(newTrack("a").amp).toEqual({ velocitySens: null, decay: null });
    expect(sanitizeProject({ tracks: [{}] }).tracks[0].amp).toEqual({ velocitySens: null, decay: null });
    const read = sanitizeProject({ tracks: [{ amp: { velocitySens: 0.5, decay: "piano" } }, { amp: { velocitySens: 7, decay: "custom" } }, { amp: { velocitySens: "x", decay: "none" } }, { amp: 3 }] }).tracks.map((t) => t.amp);
    expect(read).toEqual([{ velocitySens: 0.5, decay: "piano" }, { velocitySens: 1, decay: null }, { velocitySens: null, decay: "none" }, { velocitySens: null, decay: null }]);
  });

  it("what the sound is told: nothing with neither set, or on a track that plays no cuts", () => {
    expect(ampOf(newTrack("a", "m/c"))).toBeNull();
    expect(ampOf({ ...newTrack("a", "m/c"), amp: { velocitySens: 0, decay: null } })).toEqual({ velocitySens: 0, decay: null });
    expect(ampOf({ ...newTrack("a"), instrument: CHOP, amp: { velocitySens: null, decay: "short" } })).toEqual({ velocitySens: null, decay: "short" });
    expect(ampOf({ ...newTrack("a"), instrument: BACKING, amp: { velocitySens: 0, decay: "short" } })).toBeNull();
    expect(ampOf({ ...newDrumTrack("d"), amp: { velocitySens: 0, decay: "short" } })).toBeNull();
    expect(ampOf({ ...newAudioTrack("a"), amp: { velocitySens: 0, decay: "short" } })).toBeNull();
    expect(playOf(newTrack("a", "m/c"))).toEqual({ fades: null, stop: null, amp: null, drumize: null });
  });
});

describe("仕上げ (design.md 119)", () => {
  it("a song kept before it takes 控えめ; the setting and the marks on the master survive", () => {
    const base = JSON.parse(JSON.stringify(emptyProject()));
    delete base.finish;
    expect(sanitizeProject(base).finish).toBe("light");
    expect(sanitizeProject({ ...base, finish: "off" }).finish).toBe("off");
    expect(sanitizeProject({ ...base, finish: "strong" }).finish).toBe("strong");
    expect(sanitizeProject({ ...base, finish: 3 }).finish).toBe("light");
    for (const g of ["transient", "compressor", "saturation", "limiter"]) base.masterFx[g] = { ...base.masterFx[g], on: true, auto: true };
    const fx = sanitizeProject(base).masterFx;
    expect([fx.transient.auto, fx.compressor.auto, fx.saturation.auto, fx.limiter.auto]).toEqual([true, true, true, true]);
  });
});

describe("厚み (design.md 81)", () => {
  it("a song kept before it takes 控えめ; the setting survives, and anything else is 控えめ", () => {
    const base = JSON.parse(JSON.stringify(emptyProject()));
    delete base.thick;
    expect(sanitizeProject(base).thick).toBe("light");
    expect(sanitizeProject({ ...base, thick: "off" }).thick).toBe("off");
    expect(sanitizeProject({ ...base, thick: "strong" }).thick).toBe("strong");
    expect(sanitizeProject({ ...base, thick: "loud" }).thick).toBe("light");
  });

  it("a track rounding keeps the mark that says the automatic mixing put it in", () => {
    const base = JSON.parse(JSON.stringify(emptyProject()));
    base.tracks[0].fx.clip = { on: true, auto: true, thresholdDb: -9 };
    expect(sanitizeProject(base).tracks[0].fx.clip).toEqual({ on: true, auto: true, thresholdDb: -9 });
    base.tracks[0].fx.clip = { on: true, thresholdDb: -9 };
    expect(sanitizeProject(base).tracks[0].fx.clip).toEqual({ on: true, thresholdDb: -9 });
  });
});

describe("強弱 (design.md 86)", () => {
  it("a song kept before it takes 控えめ, and its master volume line is taken for the user's own", () => {
    const base = JSON.parse(JSON.stringify(emptyProject()));
    delete base.dynamics;
    delete base.masterAutoScenes;
    base.masterAuto = [{ beat: 0, value: 0.7 }, { beat: 8, value: 1 }];
    const kept = sanitizeProject(base);
    expect(kept.dynamics).toBe("light");
    expect(kept.masterAutoScenes).toBe(false);
    expect(kept.masterAuto.length).toBe(2);
    expect(sanitizeProject({ ...base, dynamics: "off" }).dynamics).toBe("off");
    expect(sanitizeProject({ ...base, dynamics: "strong" }).dynamics).toBe("strong");
    expect(sanitizeProject({ ...base, dynamics: "more" }).dynamics).toBe("light");
    // The mark survives with its line, and means nothing without one.
    expect(sanitizeProject({ ...base, masterAutoScenes: true }).masterAutoScenes).toBe(true);
    expect(sanitizeProject({ ...base, masterAutoScenes: true, masterAuto: [] }).masterAutoScenes).toBe(false);
    expect(emptyProject().masterAutoScenes).toBe(false);
  });
});

describe("the kit's solo and the tracks (design.md 88)", () => {
  it("an instrument of the kit soloed solos the drum tracks: the other tracks fall silent like under a track's solo", () => {
    const melody = { solo: false, kind: "melodic" };
    const drums = { solo: false, kind: "drum" };
    expect(soloOf({ kit: { solo: [38] } }, drums)).toBe(true);
    expect(soloOf({ kit: { solo: [38] } }, melody)).toBe(false);
    expect(soloOf({ kit: {} }, drums)).toBe(false);
    expect(soloOf({ kit: { solo: [] } }, drums)).toBe(false);
    // A track's own solo is as it was, with the kit's or without.
    expect(soloOf({ kit: {} }, { ...melody, solo: true })).toBe(true);
    expect(soloOf({ kit: { solo: [38] } }, { ...melody, solo: true })).toBe(true);
  });
});
