import { describe, expect, it } from "vitest";
import { widthFor } from "./autoMixRun";
import { airFor, balanceGains, drumGains, EMPHASIS_DB, cleanEq, kickDuck, madeByAuto, together, lowCutFor, maskingDip, roomFor, withoutEq, bareForClip, THICK, THICK_OVER_DB, thickClip, thickenable, withoutLaterAutos, bareTrack, chorusMixFor, WIDE, WIDE_REF_MIX, wideChorus, widenable, withoutAutoChorus, bareForEcho, ECHO, ECHO_REF_MIX, echoable, echoDelay, echoMixFor, withoutAutoDelay, toneLimits, withoutTone } from "./autoMix";
import { BAND_HZ } from "../fx/balance";
import { DEFAULT_FX } from "../instrument/types";
import type { Note } from "./model";
import { trackRoles } from "./roles";

const note = (pitch: number, start = 0): Note => ({ id: pitch * 1000 + start, start, length: 1, pitch, velocity: 0.8 });

describe("ドラムを整える (design.md 115)", () => {
  const song = [
    { role: "lead" as const, lufs: -14, gain: 1 },
    { role: "bass" as const, lufs: -20, gain: 1 },
    { role: "drum" as const, lufs: -23, gain: 0.5 },
    { role: "drum" as const, lufs: -30, gain: 0.5 },
  ];
  it("moves the drums alone, to where the whole song's volumes would put them", () => {
    const { gains, shortDb } = drumGains(song, 100, { drum: -4 });
    const all = balanceGains(song, 100, { drum: -4 }).gains;
    expect(gains).toEqual([null, null, all[2], all[3]]);
    expect(shortDb).toBeCloseTo(0, 9);
    // One dB under the lead, four more for 控えめ, shared by two.
    expect(-23 + 20 * Math.log10(gains[2]! / 0.5)).toBeCloseTo(-14 - 5 - 10 * Math.log10(2), 6);
  });
  it("stops at the fader's top, the drums still level with one another; alone, there is nothing to set them against", () => {
    const { gains, shortDb } = drumGains(song, 1, {});
    expect(Math.max(...gains.map((g) => g ?? 0))).toBeCloseTo(1, 9);
    expect(gains[3]! / gains[2]!).toBeCloseTo(10 ** (7 / 20), 6);
    expect(shortDb).toBeGreaterThan(0);
    expect(drumGains(song.slice(2), 2).reference).toBe(-1);
  });
  it("kept drums stay while the song is balanced, and only follow it down", () => {
    const kept = song.map((t) => ({ ...t, keep: t.role === "drum" }));
    expect(balanceGains(kept, 100).gains.slice(2)).toEqual([null, null]);
    const { gains, loweredDb } = balanceGains(kept, 1);
    expect(loweredDb).toBeCloseTo(6, 6);
    expect(gains[2]! / 0.5).toBeCloseTo(gains[0]!, 9);
  });
});

describe("自動ミックス", () => {
  it("volumes: the lead stays, the rest go to their parts' levels; parts shared by several tracks share the level", () => {
    const { gains, reference } = balanceGains(
      [
        { role: "lead", lufs: -14, gain: 1 },
        { role: "bass", lufs: -20, gain: 1 },
        { role: "backing", lufs: -14, gain: 1 },
        { role: "backing", lufs: -14, gain: 1 },
        { role: "chords", lufs: null, gain: 1 },
      ],
      4,
    );
    expect(reference).toBe(0);
    expect(gains[0]).toBeNull();
    expect(gains[4]).toBeNull();
    const db = (g: number | null) => 20 * Math.log10(g!);
    // Bass: −20 → −14 (as loud as the lead).
    expect(db(gains[1])).toBeCloseTo(6, 5);
    // Two accompaniments: each −6 − 3 = −9 under the lead.
    expect(db(gains[2])).toBeCloseTo(-9, 1);
    expect(db(gains[3])).toBeCloseTo(-9, 1);
  });

  it("volumes: a track marked 強調 sits EMPHASIS_DB over the others of its part, the reference marked or not", () => {
    const db = (g: number | null) => 20 * Math.log10(g!);
    // Two melodies together, the second marked: it comes out 3 dB over the first (the reference, which stays).
    const second = balanceGains(
      [
        { role: "lead", lufs: -14, gain: 1, notes: [note(60)] },
        { role: "lead", lufs: -14, gain: 1, notes: [note(64)], liftDb: EMPHASIS_DB },
        { role: "chords", lufs: -14, gain: 1, notes: [note(48)] },
      ],
      4,
    ).gains;
    expect(db(second[1])).toBeCloseTo(EMPHASIS_DB, 5);
    // The reference itself marked: the others come down by it instead.
    const first = balanceGains(
      [
        { role: "lead", lufs: -14, gain: 1, notes: [note(60)], liftDb: EMPHASIS_DB },
        { role: "lead", lufs: -14, gain: 1, notes: [note(64)] },
        { role: "chords", lufs: -14, gain: 1, notes: [note(48)] },
      ],
      4,
    ).gains;
    expect(first[0]).toBeNull();
    expect(db(first[1])).toBeCloseTo(-EMPHASIS_DB, 5);
    expect(db(first[2]) - db(second[2])).toBeCloseTo(-EMPHASIS_DB, 5);
  });

  it("volumes: an audio track (原曲) is the reference when there is one; no gain past the fader", () => {
    const { gains, reference } = balanceGains(
      [
        { role: "lead", lufs: -30, gain: 1 },
        { role: "audio", lufs: -12, gain: 1 },
      ],
      2,
    );
    expect(reference).toBe(1);
    expect(gains[0]).toBeCloseTo(2, 6);
    // (The lead wanted far more: the audio track came down instead of the lead stopping short.)
    expect(20 * Math.log10(gains[1]!)).toBeCloseTo(-12, 1);
  });

  it("the low cut sits a little under a track's low notes", () => {
    expect(lowCutFor([note(60), note(64), note(67)])).toBe(183); // 0.7 × C4
    expect(lowCutFor([note(36)])).toBe(46);
    expect(lowCutFor([note(84)])).toBe(250);
  });

  it("dips a track where it is strong and so is the lead; nothing when the lead is not strong there", () => {
    const flat = BAND_HZ.map(() => 0);
    const bump = (hz: number, db: number) => BAND_HZ.map((b) => db * Math.exp(-((Math.log2(b / hz) / 0.4) ** 2)));
    const dip = maskingDip(bump(1000, 6), bump(1000, 6).map((x, j) => x + flat[j]));
    expect(dip?.hz).toBeGreaterThan(800);
    expect(dip?.hz).toBeLessThan(1300);
    expect(dip?.db).toBe(-3);
    expect(maskingDip(bump(2500, 6), bump(400, 6))).toBeNull();
  });

  it("ducks the bass and the held chords to the kick, gently; not short chords, the lead or the drums", () => {
    expect(kickDuck("bass", 120, DEFAULT_FX.duck, 0.25)).toMatchObject({ on: true, source: "kick", depthDb: -3, releaseMs: 125 });
    expect(kickDuck("chords", 120, DEFAULT_FX.duck, 2)?.releaseMs).toBe(250);
    expect(kickDuck("chords", 120, DEFAULT_FX.duck, 2)?.depthDb).toBe(-2);
    expect(kickDuck("chords", 120, DEFAULT_FX.duck, 0.5)).toBeNull();
    expect(kickDuck("lead", 120, DEFAULT_FX.duck, 2)).toBeNull();
    expect(kickDuck("drum", 120, DEFAULT_FX.duck, 2)).toBeNull();
  });

  it("puts the least air that is enough on a song short of highs, none on one that is not", () => {
    const t = (amount: number, highsDb: number, edgeDb = 0) => ({ amount, highsDb, edgeDb });
    expect(airFor({ highsDb: -3.5 }, [])).toBe(0);
    expect(airFor({ highsDb: -7 }, [t(0.2, -5), t(0.6, -1.5), t(0.4, -2.8)])).toBe(0.4);
    // Not reached: the most there is; none where it brings nothing, or bites at 5–8 kHz.
    expect(airFor({ highsDb: -12 }, [t(0.2, -10), t(0.6, -7)])).toBe(0.6);
    expect(airFor({ highsDb: -12 }, [t(0.2, -11.8), t(0.6, -11.5)])).toBe(0);
    expect(airFor({ highsDb: -7 }, [t(0.2, -5, 2), t(0.4, -2.8, 3.5)])).toBe(0.2);
  });

  it("rooms by part and tempo: none on the bass, more on the accompaniment than the lead, longer when slower", () => {
    expect(roomFor("bass", 120, DEFAULT_FX.reverb, 1)).toBeNull();
    const lead = roomFor("lead", 120, DEFAULT_FX.reverb, 1)!;
    const backing = roomFor("backing", 120, DEFAULT_FX.reverb, 1)!;
    expect(backing.mix).toBeGreaterThan(lead.mix);
    expect(roomFor("lead", 70, DEFAULT_FX.reverb, 1)!.size).toBeGreaterThan(roomFor("lead", 170, DEFAULT_FX.reverb, 1)!.size);
    expect(lead.preDelayMs).toBe(31);
    expect(lead.mix).toBe(0.06);
    // A fast part of sixteenths: no room.
    expect(roomFor("backing", 120, DEFAULT_FX.reverb, 0.13)).toBeNull();
  });

  it("a role set by hand wins, and a lead set by hand stops another being found", () => {
    const tracks = [
      { kind: "melodic" as const, notes: [note(72), note(74, 1), note(76, 2)], role: null },
      { kind: "melodic" as const, notes: [note(40), note(43, 1)], role: "lead" as const },
      { kind: "melodic" as const, notes: [note(64), note(65, 1)], role: "harmony" as const },
    ];
    expect(trackRoles(tracks).map((r) => r.role)).toEqual(["backing", "lead", "harmony"]);
  });

  it("a track that would need more than the fader gives brings everything down instead (the balance holds)", () => {
    const { gains, loweredDb } = balanceGains(
      [
        { role: "lead", lufs: -14, gain: 1 },
        { role: "drum", lufs: -30, gain: 1 },
      ],
      2,
    );
    const db = (g: number | null) => 20 * Math.log10(g!);
    // The kit wants +15 dB, the fader stops at +6: all 9 dB down, the lead too.
    expect(loweredDb).toBeCloseTo(9, 1);
    expect(db(gains[1])).toBeCloseTo(6, 1);
    expect(db(gains[0])).toBeCloseTo(-9, 1);
  });

  it("the clean-up EQ starts flat: a switched-off EQ's old shelves do not come back with it", () => {
    const eq = cleanEq(120, { hz: 800, db: -3 });
    expect(eq).toMatchObject({ on: true, lowCutHz: 120, lowDb: 0, highDb: 0, midHz: 800, midDb: -3 });
  });

  it("a bass line copied an octave up is the bass, not the lead", () => {
    const line = [36, 38, 40, 43, 41, 40, 38, 36];
    const bass = line.map((p, k) => note(p, k));
    const up = line.map((p, k) => note(p + 12, k));
    const melody = [72, 71, 69, 67].map((p, k) => note(p, k * 2));
    const roles = trackRoles([
      { kind: "melodic", notes: bass },
      { kind: "melodic", notes: up },
      { kind: "melodic", notes: melody },
    ]);
    expect(roles.map((r) => r.role)).toEqual(["bass", "bass", "lead"]);
  });

  it("a melody passed between tracks by section keeps its full level on each; tracks playing at once share it", () => {
    const bars = (from: number, to: number) => Array.from({ length: (to - from) * 4 }, (_, k) => note(72, from * 4 + k));
    // Three melody tracks, one after another (bars 0–4, 4–8, 8–12).
    expect(together([bars(0, 4), bars(4, 8), bars(8, 12)])).toBeCloseTo(1, 5);
    expect(together([bars(0, 4), bars(0, 4)])).toBeCloseTo(2, 5);
    const { gains, reference } = balanceGains(
      [
        { role: "lead", lufs: -14, gain: 1, notes: bars(0, 4) },
        { role: "lead", lufs: -20, gain: 1, notes: bars(4, 12) },
      ],
      4,
    );
    // The lead with the most notes is the reference; the other comes up to it, not 3 dB under.
    expect(reference).toBe(1);
    expect(20 * Math.log10(gains[0]!)).toBeCloseTo(-6, 1);
  });

  it("tells what the automatic mixing put in from what was set by hand (marked, or exactly its own, or nothing at all)", () => {
    const fx = structuredClone(DEFAULT_FX);
    expect(madeByAuto(fx, "reverb", 150)).toBe(true); // off: free
    fx.reverb = roomFor("chords", 150, fx.reverb, 1)!;
    expect(madeByAuto(fx, "reverb", 150)).toBe(true);
    delete fx.reverb.auto; // made before the mark: still its own formula
    expect(madeByAuto(fx, "reverb", 150)).toBe(true);
    fx.reverb.size = 0.15; // changed by hand
    expect(madeByAuto(fx, "reverb", 150)).toBe(false);
    fx.eq = { ...fx.eq, on: true, lowDb: -7 };
    expect(madeByAuto(fx, "eq", 150)).toBe(false);
    fx.eq = { ...DEFAULT_FX.eq, on: true, lowCutHz: 0 }; // on, doing nothing
    expect(madeByAuto(fx, "eq", 150)).toBe(true);
    fx.eq = { ...DEFAULT_FX.eq, on: true, lowCutHz: 163, midHz: 1000, midDb: -3, midQ: 1.4, lowDb: 5.5 }; // an old clean-up EQ
    expect(madeByAuto(fx, "eq", 150)).toBe(true);
    // Turned by hand since the automation put it in: said outright, though it still looks like one of its own.
    fx.eq.auto = false;
    expect(madeByAuto(fx, "eq", 150)).toBe(false);
    fx.reverb = { ...roomFor("chords", 150, DEFAULT_FX.reverb, 1)!, auto: false };
    expect(madeByAuto(fx, "reverb", 150)).toBe(false);
    fx.duck = { ...kickDuck("bass", 150, DEFAULT_FX.duck, 0.25)!, depthDb: -6, auto: false };
    expect(madeByAuto(fx, "duck", 150)).toBe(false);
    delete fx.duck.auto;
    fx.duck = { ...fx.duck, on: true, source: "trackA" };
    expect(madeByAuto(fx, "duck", 150)).toBe(false);
    fx.duck.source = "kick";
    expect(madeByAuto(fx, "duck", 150)).toBe(true);
  });

  it("a synth bass (weight 2) under two voice basses takes half the bass's power, the voices a quarter each", () => {
    const bars = Array.from({ length: 16 }, (_, k) => note(40, k));
    const { gains } = balanceGains(
      [
        { role: "lead", lufs: -14, gain: 1, notes: bars.map((n) => ({ ...n, pitch: 72 })) },
        { role: "bass", lufs: -20, gain: 1, notes: bars, weight: 2 },
        { role: "bass", lufs: -20, gain: 1, notes: bars },
        { role: "bass", lufs: -20, gain: 1, notes: bars },
      ],
      4,
    );
    const lufs = gains.slice(1).map((g) => -20 + 20 * Math.log10(g!));
    // The bass's level is the lead's (−14); in power: ½, ¼, ¼ of it.
    expect(lufs[0]).toBeCloseTo(-14 - 3.01, 1);
    expect(lufs[1]).toBeCloseTo(-14 - 6.02, 1);
    const sum = 10 * Math.log10(lufs.reduce((a, l) => a + 10 ** (l / 10), 0));
    expect(sum).toBeCloseTo(-14, 1);
  });

  it("ベースの強さ: +3 puts the bass 3 dB over the lead", () => {
    const { gains } = balanceGains(
      [
        { role: "lead", lufs: -14, gain: 1 },
        { role: "bass", lufs: -20, gain: 1 },
      ],
      4,
      { bass: 3 },
    );
    expect(20 * Math.log10(gains[1]!)).toBeCloseTo(9, 5);
  });

  it("和音・伴奏の強さ: +3 puts the chords 3 dB nearer the lead", () => {
    const { gains } = balanceGains(
      [
        { role: "lead", lufs: -14, gain: 1 },
        { role: "chords", lufs: -20, gain: 1 },
      ],
      4,
      { chords: 3 },
    );
    // −5 under the lead, +3: −16 from −20.
    expect(20 * Math.log10(gains[1]!)).toBeCloseTo(4, 5);
  });
});

describe("the clean-up EQ measures without the EQ it set before (design.md 80)", () => {
  it("the tracks it is about to set are measured flat; the others, and the tracks given, are left as they are", () => {
    const fx = (eq: Partial<typeof DEFAULT_FX.eq>) => ({ ...structuredClone(DEFAULT_FX), eq: { ...DEFAULT_FX.eq, ...eq } });
    const tracks = [{ name: "auto", fx: fx({ on: true, auto: true, midHz: 315, midDb: -3 }) }, { name: "hand", fx: fx({ on: true, lowDb: 4 }) }, { name: "off", fx: fx({}) }];
    const flat = withoutEq(tracks, [0, 2]);
    expect(flat[0].fx.eq.on).toBe(false);
    expect(flat[0].fx.eq.midHz).toBe(315); // only switched off: nothing else of the track changes
    expect(flat[0].name).toBe("auto");
    expect(flat[1]).toBe(tracks[1]); // an EQ set by hand is part of the track's sound
    expect(flat[2]).toBe(tracks[2]);
    expect(tracks[0].fx.eq.on).toBe(true);
  });

  it("a dip left in while measuring would move the next one: the oscillation this stops", () => {
    // The lead strong at 315 Hz and 1 kHz; the track a little stronger at 315 than at 1 kHz.
    const lead = BAND_HZ.map((hz) => (Math.abs(Math.log2(hz / 315)) < 0.2 || Math.abs(Math.log2(hz / 1000)) < 0.2 ? 6 : 0));
    const track = BAND_HZ.map((hz) => (Math.abs(Math.log2(hz / 315)) < 0.2 ? 5 : Math.abs(Math.log2(hz / 1000)) < 0.2 ? 4 : 0));
    const first = maskingDip(lead, track)!;
    expect(first.hz).toBe(315);
    // Measured with that dip in (3 dB down at 315 Hz), the next one goes to 1 kHz — and with that one in, back.
    const dipped = track.map((x, j) => (Math.abs(Math.log2(BAND_HZ[j] / first.hz)) < 0.2 ? x - 3 : x));
    expect(maskingDip(lead, dipped)!.hz).toBe(1000);
    // Measured flat, every run picks the same band.
    expect(maskingDip(lead, track)!.hz).toBe(315);
  });
});

describe("厚みを出す (design.md 81)", () => {
  const fx = (change: (f: typeof DEFAULT_FX) => void = () => {}) => {
    const f = structuredClone(DEFAULT_FX);
    change(f);
    return f;
  };

  it("sets a part of notes; not the drums or a long recording, nor a track whose peaks are worked by hand", () => {
    expect(thickenable("chords", "melodic", fx())).toBe("yes");
    expect(thickenable("chords", "drum", fx())).toBe("kind");
    expect(thickenable("chords", "audio", fx())).toBe("kind");
    expect(thickenable("drum", "melodic", fx())).toBe("kind"); // (a cut struck like a drum)
    expect(thickenable("chords", "melodic", fx((f) => (f.compressor.on = true)))).toBe("own");
    expect(thickenable("chords", "melodic", fx((f) => (f.limiter.on = true)))).toBe("own");
    expect(thickenable("chords", "melodic", fx((f) => (f.clip.on = true)))).toBe("own");
    // Its own rounding from last time is set again; a saturation is a colour, not a hold on the peaks.
    expect(thickenable("chords", "melodic", fx((f) => (f.clip = { on: true, auto: true, thresholdDb: -9 })))).toBe("yes");
    expect(thickenable("chords", "melodic", fx((f) => (f.saturation.on = true)))).toBe("yes");
  });

  it("measures the track at its rounding: nothing after it in the chain or on the way to the mix", () => {
    const t = { name: "a", gain: 0.2, pan: -0.5, volumeAuto: [{ beat: 0, value: 0.5 }], panAuto: [{ beat: 0, value: 1 }], fx: fx((f) => { f.clip = { on: true, auto: true, thresholdDb: -9 }; f.duck.on = true; f.reverb.on = true; f.eq.on = true; }) };
    const bare = bareForClip(t, true);
    expect([bare.gain, bare.pan, bare.volumeAuto, bare.panAuto]).toEqual([1, 0, [], []]);
    expect([bare.fx.clip.on, bare.fx.duck.on, bare.fx.limiter.on, bare.fx.reverb.on]).toEqual([false, false, false, false]);
    expect(bare.fx.eq.on).toBe(true); // what comes before the rounding stays
    expect(bareForClip(t, false).fx.reverb.on).toBe(true); // a room of its own is in the chain before the rounding
    expect([t.gain, t.fx.clip.on, t.fx.duck.on]).toEqual([0.2, true, true]);
  });

  it("rounds only a part whose peak stands clearly over the aim, and only within the effect's range", () => {
    const { plr } = THICK.light;
    expect(thickClip({ thresholdDb: -8.5, beforePlr: 15.5, afterPlr: 12.3 }, plr)).toEqual({ on: true, auto: true, thresholdDb: -8.5 });
    expect(thickClip({ thresholdDb: -3, beforePlr: plr + THICK_OVER_DB - 0.1, afterPlr: 12 }, plr)).toBeNull();
    // 強め reaches a part 控えめ leaves.
    expect(thickClip({ thresholdDb: -3, beforePlr: plr + THICK_OVER_DB - 0.1, afterPlr: 10 }, THICK.strong.plr)).not.toBeNull();
    expect(thickClip(null, plr)).toBeNull(); // (measured at or under the aim)
    expect(thickClip({ thresholdDb: -40, beforePlr: 16, afterPlr: 12 }, plr)).toBeNull();
    expect(thickClip({ thresholdDb: 1.5, beforePlr: 16, afterPlr: 12 }, plr)).toBeNull();
  });

  it("the clean-up EQ measures without it, and leaves a rounding set by hand", () => {
    const tracks = [{ fx: fx((f) => (f.clip = { on: true, auto: true, thresholdDb: -9 })) }, { fx: fx((f) => (f.clip = { on: true, thresholdDb: -4 })) }, { fx: fx() }, { fx: fx((f) => (f.chorus = wideChorus(0.3))) }, { fx: fx((f) => (f.chorus.on = true)) }];
    const out = withoutLaterAutos(tracks);
    expect(out[0].fx.clip.on).toBe(false);
    expect(out[1]).toBe(tracks[1]);
    expect(out[2]).toBe(tracks[2]);
    expect(out[3].fx.chorus.on).toBe(false); // 広げる's chorus likewise
    expect(out[4]).toBe(tracks[4]); // a chorus of the user's own is the track's sound
    expect(tracks[0].fx.clip.on).toBe(true);
    expect(tracks[3].fx.chorus.on).toBe(true);
  });
});

describe("広げる (design.md 82)", () => {
  const fx = (change: (f: typeof DEFAULT_FX) => void = () => {}) => {
    const f = structuredClone(DEFAULT_FX);
    change(f);
    return f;
  };

  it("widens the chords, the accompaniment and the harmonies; the melody, the bass and the drums keep the middle", () => {
    for (const role of ["chords", "backing", "harmony"] as const) expect(widenable(role, "melodic", fx())).toBe("yes");
    for (const role of ["lead", "bass", "drum", "audio"] as const) expect(widenable(role, "melodic", fx())).toBe("kind");
    expect(widenable("chords", "audio", fx())).toBe("kind");
    // What the user widened themself is left; this step's own chorus is set again.
    expect(widenable("chords", "melodic", fx((f) => (f.chorus.on = true)))).toBe("own");
    expect(widenable("chords", "melodic", fx((f) => (f.pan.on = true)))).toBe("own");
    expect(widenable("chords", "melodic", fx((f) => (f.spread.on = true)))).toBe("own");
    expect(widenable("chords", "melodic", fx((f) => (f.chorus = wideChorus(0.3))))).toBe("yes");
    expect(widenable("chords", "melodic", fx((f) => (f.width.on = true)))).toBe("yes"); // (on a mono sound it has nothing to scale)
  });

  it("fits the chorus amount to the aim from one measurement, within what a chorus should be", () => {
    // Measured on the user's song: the default chorus (40%) puts a mono part's side at −12.5 dB.
    expect(chorusMixFor(WIDE.strong.sideDb, -12.5)).toBeCloseTo(0.42, 2);
    expect(chorusMixFor(WIDE.light.sideDb, -12.5)).toBeCloseTo(0.3, 2);
    expect(chorusMixFor(-12, -12)).toBe(WIDE_REF_MIX);
    expect(chorusMixFor(-12, -40)).toBe(0.6); // never more than 60%
    expect(chorusMixFor(-15, 0)).toBe(0.1); // nor under 10%
    expect(chorusMixFor(-15, -Infinity)).toBeNull(); // silent: nothing to fit
  });

  it("its chorus carries the mark; taken out, the track's other effects and the settings stay", () => {
    const c = wideChorus(0.3);
    expect(c).toEqual({ on: true, auto: true, rateHz: DEFAULT_FX.chorus.rateHz, depthMs: DEFAULT_FX.chorus.depthMs, mix: 0.3 });
    const f = fx((x) => { x.chorus = c; x.eq.on = true; });
    const out = withoutAutoChorus(f);
    expect(out.chorus).toEqual({ on: false, rateHz: c.rateHz, depthMs: c.depthMs, mix: 0.3 });
    expect(out.eq.on).toBe(true);
    const own = fx((x) => (x.chorus.on = true));
    expect(withoutAutoChorus(own)).toBe(own);
  });

  it("measures the part in the middle, at volume 1, without the shared room", () => {
    const t = { gain: 0.3, pan: 0.45, volumeAuto: [1], panAuto: [1], fx: fx((f) => { f.reverb.on = true; f.clip.on = true; }) };
    const bare = bareTrack(t, true);
    expect([bare.gain, bare.pan, bare.volumeAuto, bare.panAuto, bare.fx.reverb.on, bare.fx.clip.on]).toEqual([1, 0, [], [], false, true]);
    expect(bareTrack(t, false).fx).toBe(t.fx);
  });
});

describe("a delay on a fast melody (design.md 83)", () => {
  const fx = (change: (f: typeof DEFAULT_FX) => void = () => {}) => {
    const f = structuredClone(DEFAULT_FX);
    change(f);
    return f;
  };

  it("goes on a melody too fast for a room, and only there", () => {
    expect(echoable("lead", "melodic", fx(), 0.2)).toBe("yes");
    expect(echoable("lead", "melodic", fx(), 0.25)).toBe("room"); // a sixteenth and longer: 残響 gives it a room
    expect(roomFor("lead", 130, DEFAULT_FX.reverb, 0.2)).toBeNull(); // (the same line the rooms draw)
    expect(roomFor("lead", 130, DEFAULT_FX.reverb, 0.25)).not.toBeNull();
    for (const role of ["chords", "backing", "harmony", "bass", "drum", "audio"] as const) expect(echoable(role, "melodic", fx(), 0.2)).toBe("kind");
    expect(echoable("lead", "audio", fx(), 0.2)).toBe("kind");
    expect(echoable("lead", "melodic", fx((f) => (f.delay.on = true)), 0.2)).toBe("own");
    expect(echoable("lead", "melodic", fx((f) => (f.reverb.on = true)), 0.2)).toBe("own");
    expect(echoable("lead", "melodic", fx((f) => (f.delay = echoDelay(0.1))), 0.2)).toBe("yes"); // its own from last time
  });

  it("fits the amount so the echoes stand where the setting says, within 5–30%", () => {
    expect(echoMixFor(ECHO.light.sideDb, -20)).toBe(ECHO_REF_MIX);
    expect(echoMixFor(ECHO.strong.sideDb, -20)).toBeCloseTo(0.3, 2); // (+5 dB would be 44%: held at 30%)
    expect(echoMixFor(-20, -14)).toBeCloseTo(0.13, 2);
    expect(echoMixFor(-20, 0)).toBe(0.05);
    expect(echoMixFor(-20, -Infinity)).toBeNull();
  });

  it("measures the echoes alone: nothing else that gives a mono voice a side", () => {
    const t = { gain: 0.5, pan: 0.2, volumeAuto: [1], panAuto: [], fx: fx((f) => { f.chorus.on = true; f.spread.on = true; f.pan.on = true; f.reverb.on = true; f.width.on = true; f.eq.on = true; }) };
    const bare = bareForEcho(t, false);
    expect([bare.gain, bare.pan, bare.fx.chorus.on, bare.fx.spread.on, bare.fx.pan.on, bare.fx.reverb.on]).toEqual([1, 0, false, false, false, false]);
    expect([bare.fx.width.on, bare.fx.eq.on]).toEqual([true, true]); // the width scales the echoes that are heard
    expect(bare.fx.delay).toEqual(echoDelay(ECHO_REF_MIX));
    expect(t.fx.chorus.on).toBe(true);
  });

  it("its delay carries the mark; taken out, the settings stay and the mark goes; the clean-up EQ measures without it", () => {
    const f = fx((x) => (x.delay = echoDelay(0.12)));
    const out = withoutAutoDelay(f);
    expect(out.delay).toEqual({ on: false, beats: 0.5, feedback: 0.25, highCutHz: 4000, pingPong: true, mix: 0.12 });
    const own = fx((x) => (x.delay.on = true));
    expect(withoutAutoDelay(own)).toBe(own);
    const tracks = [{ fx: f }, { fx: own }];
    const flat = withoutLaterAutos(tracks);
    expect(flat[0].fx.delay.on).toBe(false);
    expect(flat[1]).toBe(tracks[1]);
  });
});

describe("広がりを寄せる", () => {
  it("raises the side of a narrow mix toward the target, no further than 180% nor past a correlation of about 0.75 as a whole, and leaves a wide or a mono one", () => {
    // −8.5 dB of side over 400 Hz (the automatic mixing's result on a real song): 2 dB short of −6.5.
    expect(widthFor(-8.5)).toBe(1.25);
    expect(widthFor(-8)).toBe(1.2);
    expect(widthFor(-15)).toBe(1.8);
    expect(widthFor(-6.5)).toBeNull();
    expect(widthFor(-4)).toBeNull();
    expect(widthFor(-40)).toBe(0);
    // The real song with six melodies in the middle: −11.7 dB over 400 Hz, −14.5 over all — 180% reaches it.
    expect(widthFor(-11.7, -14.5)).toBe(1.8);
    // Already wide as a whole (−10 dB: correlation about 0.82): only up to −8.5 dB as a whole.
    expect(widthFor(-11.7, -10)).toBe(1.2);
    expect(widthFor(-11.7, -8)).toBeNull();
    expect(widthFor(-Infinity)).toBe(0);
  });
});

describe("音色を整える's bell on a track (design.md 122)", () => {
  const bell = { mid2Hz: 220, mid2Db: 4, mid2Q: 0.9, toneDb: -2 };

  it("comes out with the volume that went with it, the clean-up EQ left; on a bass the whole EQ goes", () => {
    const clean = { ...cleanEq(160, { hz: 800, db: -3 }) };
    const off = withoutTone({ ...structuredClone(DEFAULT_FX), eq: { ...clean, ...bell } }, 0.5)!;
    expect(off.fx.eq).toMatchObject({ on: true, auto: true, lowCutHz: 160, midDb: -3, mid2Db: 0 });
    expect("toneDb" in off.fx.eq).toBe(false);
    expect(20 * Math.log10(off.gain / 0.5)).toBeCloseTo(2, 6);
    expect(withoutTone({ ...structuredClone(DEFAULT_FX), eq: { ...DEFAULT_FX.eq, on: true, auto: true, ...bell } }, 1)!.fx.eq).toEqual(DEFAULT_FX.eq);
    // (Its volume never over the fader's top.)
    expect(withoutTone({ ...structuredClone(DEFAULT_FX), eq: { ...clean, ...bell } }, 1.9)!.gain).toBeLessThan(1.9953);
    // One turned by hand since (no longer marked) is the user's.
    expect(withoutTone({ ...structuredClone(DEFAULT_FX), eq: { ...clean, ...bell, auto: undefined } }, 1)).toBeNull();
    expect(withoutTone(structuredClone(DEFAULT_FX), 1)).toBeNull();
  });

  it("goes on parts of notes whose EQ is not the user's: not the drums, not a long recording", () => {
    const fx = structuredClone(DEFAULT_FX);
    expect(toneLimits("lead", "melodic", fx, 120).cutDb).toBe(3);
    expect(toneLimits("bass", "melodic", fx, 120).liftDb).toBe(4);
    for (const [role, kind] of [["drum", "drum"], ["drum", "melodic"], ["audio", "audio"]] as const) expect(toneLimits(role, kind, fx, 120)).toEqual({ cutDb: 0, liftDb: 0 });
    fx.eq = { ...fx.eq, on: true, highDb: 3 };
    expect(toneLimits("lead", "melodic", fx, 120)).toEqual({ cutDb: 0, liftDb: 0 });
  });
});
