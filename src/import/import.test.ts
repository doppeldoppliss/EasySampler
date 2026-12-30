import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { bakeHits, usualHit } from "../daw/kitBake";
import { newSlot, sanitizeKit, withoutPacks, packSampleIds, type Kit } from "../daw/kit";
import { hitLevelDb } from "../daw/kitBalance";
import { resample } from "../engine/prepare";
import { zipStore } from "../export/zip";
import { flacRate, readPcm } from "./audioFile";
import { aiff, packOf, range, RATE, sf2, tone, wav, type Gen } from "./fixtures";
import { makeKit, openKit, placeDrums } from "./kitImport";
import { makeDrum, strengthsOf, thin, type Region } from "./kitSource";
import { openPack, PackError, papersOf, refusal, zipFiles } from "./pack";
import { openSf2, readSf2, sf2Choices, withoutSide } from "./sf2";
import { noteOf, readHeaders, readSfz, sfzChoices, finder } from "./sfz";
import { nameParts, wavDrums } from "./wavNames";

const peak = (x: Float32Array) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const noDecode = async () => {
  throw new Error("not here");
};

describe("audio files", () => {
  const l = tone(0.8);
  const r = tone(0.3, 330);
  const near = (a: Float32Array, b: Float32Array, by: number) => expect(a.every((v, i) => Math.abs(v - b[i]) <= by)).toBe(true);
  it("reads WAV of every width, whole and float, plain and extensible", () => {
    for (const [bits, float, extensible] of [[8, false, false], [16, false, false], [24, false, true], [32, false, false], [32, true, true]] as const) {
      const a = readPcm(wav([l, r], { bits, float, extensible, rate: 44100 }))!;
      expect([a.sampleRate, a.channels.length, a.channels[0].length]).toEqual([44100, 2, l.length]);
      near(a.channels[0], l, 1.01 / 2 ** (float ? 23 : bits - 1));
      near(a.channels[1], r, 1.01 / 2 ** (float ? 23 : bits - 1));
    }
  });
  it("reads AIFF, and AIFC with its bytes the other way round", () => {
    for (const [bits, type] of [[8, ""], [16, ""], [24, ""], [16, "sowt"], [24, "sowt"]] as const) {
      const a = readPcm(aiff([l, r], { bits, type, rate: 44100 }))!;
      expect(a.sampleRate).toBe(44100);
      near(a.channels[1], r, 1.01 / 2 ** (bits - 1));
    }
  });
  it("does not open a protected one, and leaves what it does not know to the browser", () => {
    expect(() => readPcm(aiff([l], { type: "able" }))).toThrow(PackError);
    expect(readPcm(new TextEncoder().encode("fLaC and something more"))).toBeNull();
    // 44.1 kHz in a FLAC's header: 20 bits from byte 18.
    const flac = new Uint8Array(30);
    flac.set([0x66, 0x4c, 0x61, 0x43]);
    flac.set([44100 >> 12, (44100 >> 4) & 0xff, (44100 & 15) << 4], 18);
    expect(flacRate(flac)).toBe(44100);
  });
});

describe("packs", () => {
  /** A zip as others write them: deflated, with the sizes only in the directory. */
  function deflated(name: Uint8Array, data: Uint8Array<ArrayBuffer>, flags = 0): Uint8Array<ArrayBuffer> {
    const packed = new Uint8Array(deflateRawSync(data));
    const z = zipStore([{ name: "x".repeat(name.length), data: packed }]);
    const v = new DataView(z.buffer);
    const crc = new DataView(zipStore([{ name: "x", data }]).buffer).getUint32(14, true);
    const dir = 30 + name.length + packed.length;
    z.set(name, 30);
    z.set(name, dir + 46);
    for (const at of [6, dir + 8]) v.setUint16(at, flags, true);
    for (const at of [8, dir + 10]) v.setUint16(at, 8, true);
    v.setUint32(dir + 16, crc, true);
    v.setUint32(dir + 24, data.length, true);
    v.setUint32(18, 0, true);
    return z;
  }
  const data = wav([tone(0.5)]);
  it("reads a zip, stored or deflated, with Japanese names of either kind", async () => {
    const [f] = await zipFiles(new Blob([deflated(new TextEncoder().encode("音/kick.wav"), data)]));
    expect(f.path).toBe("音/kick.wav");
    expect(await f.bytes()).toEqual(data);
    expect(await f.bytes(4, 8)).toEqual(data.slice(4, 8));
    // 音 in Shift_JIS.
    expect((await zipFiles(new Blob([deflated(new Uint8Array([0x89, 0xb9, 0x2f, 0x61]), data)])))[0].path).toBe("音/a");
    const pack = await openPack([{ file: new File([zipStore([{ name: "Kit/kick.wav", data }, { name: "__MACOSX/Kit/._kick.wav", data }])], "My Kit.zip") }]);
    expect([pack.name, pack.files.map((x) => x.path)]).toEqual(["My Kit", ["Kit/kick.wav"]]);
  });
  it("turns away a locked zip, a broken one and what is not one", async () => {
    await expect(zipFiles(new Blob([deflated(new Uint8Array([0x61]), data, 1)]))).rejects.toThrow("パスワード");
    await expect(zipFiles(new Blob([data]))).rejects.toThrow(PackError);
    const broken = deflated(new TextEncoder().encode("a.wav"), data);
    new DataView(broken.buffer).setUint32(broken.length - 22 - 51 + 16, 1, true);
    await expect((await zipFiles(new Blob([broken])))[0].bytes()).rejects.toThrow("壊れて");
  });
  it("names the products whose files it does not open, and stops at a protected one", () => {
    expect(refusal(packOf({ "Kit.nki": "", "Samples/a.ncw": "" }))).toContain("Kontakt");
    expect(refusal(packOf({ "a.obw": "" }))).toContain("Toontrack");
    expect(refusal(packOf({ "x.dsproduct": "", "a.wav": "" }))).toContain("コピー防止");
    expect(refusal(packOf({ "Kit.nki": "", "Samples/a.wav": "" }))).toBeNull();
    expect(refusal(packOf({ "a.pdf": "" }))).toContain("見つかりません");
  });
  it("finds the texts about its use, the licence first", async () => {
    const papers = await papersOf(packOf({ "Readme.txt": "how to", "doc/LICENSE": "CC0", "kick.wav": "x", "利用規約.txt": "再配布禁止" }));
    expect(papers.indexOf("再配布禁止")).toBeGreaterThan(0);
    expect(papers.indexOf("CC0")).toBeLessThan(papers.indexOf("how to"));
  });
});

describe("strengths and takes", () => {
  const region = (r: Partial<Region>): Region => ({ low: 0, high: 127, sample: "a", gain: () => 1, pan: 0, cents: 0, ...r });
  it("sorts regions that sound together into strengths, with their turns", () => {
    const list = [
      ...[1, 2].flatMap((at) => ["close", "room"].map((mic) => region({ low: 0, high: 63, seq: { at, of: 2 }, sample: `soft${at}${mic}` }))),
      ...["close", "room"].map((mic) => region({ low: 64, sample: `hard${mic}` })),
    ];
    const s = strengthsOf(list);
    expect(s.map((x) => [x.low, x.high, x.takes.map((t) => t.map((r) => r.sample).join("+"))])).toEqual([
      [1, 63, ["soft1close+soft1room", "soft2close+soft2room"]],
      [64, 127, ["hardclose+hardroom"]],
    ]);
  });
  it("takes a draw's parts as takes, alone and with turns", () => {
    const list = [0, 1].flatMap((d) => [1, 2].map((at) => region({ rand: [d / 2, (d + 1) / 2], seq: { at, of: 2 }, sample: `${d}${at}` })));
    expect(strengthsOf(list)[0].takes.map((t) => t[0].sample)).toEqual(["01", "02", "11", "12"]);
  });
  it("keeps the usual strength when there are more than are kept", () => {
    const many = Array.from({ length: 16 }, (_, i) => ({ low: i * 8 || 1, high: i * 8 + 7, takes: [] }));
    const kept = thin(many, 4);
    expect(kept.length).toBe(4);
    expect(kept[0]).toBe(many[0]);
    expect(kept.at(-1)).toBe(many[15]);
    expect(kept.some((s) => s.low <= 101.6 && s.high >= 101)).toBe(true);
  });
  it("makes one recording of the strikes: 2 ms before each, silence cut, its strength's loudness over the strength", async () => {
    const silence = new Float32Array(960);
    const file = (level: number) => ({ sampleRate: RATE, channels: [new Float32Array([...silence, ...tone(level), ...new Float32Array(4800)])] });
    const files: Record<string, ReturnType<typeof file>> = { soft: file(0.2), hard: file(0.8) };
    const made = (await makeDrum(
      [region({ high: 63, sample: "soft", gain: (v) => v * v, pan: -1 }), region({ low: 64, sample: "hard", gain: (v) => v * v, pan: -1 })],
      async (id) => files[id],
      { sampleRate: RATE, keep: { strengths: 4, takes: 4, seconds: 1 }, resample },
    ))!;
    expect(made.strikes!.map((s) => s.takes.length)).toEqual([1, 1]);
    expect(made.strikes![1].from).toBeCloseTo(0.5, 2);
    const [soft, hard] = made.strikes!.map((s) => made.channels[0].slice(Math.round(s.takes[0].start * RATE), Math.round(s.takes[0].end * RATE)));
    // (Played at v the engine multiplies by v: what sounds at a strength's middle is the player's v² × the recording.)
    expect(peak(soft)).toBeCloseTo(0.2 * (32 / 127), 3);
    expect(peak(hard)).toBeCloseTo(0.8 * 0.8, 3);
    expect(hard.findIndex((v) => Math.abs(v) > 0.1)).toBe(Math.round(0.004 * RATE));
    expect(made.start).toBe(made.strikes![1].takes[0].start);
    expect(hard.length).toBeLessThan(0.06 * RATE);
  });
});

describe("a kit key with many strikes", () => {
  const audio = { sampleRate: RATE, channels: [new Float32Array([...tone(0.2, 100), ...tone(0.25, 150), ...tone(0.8, 300)])] };
  const strikes = [{ from: 0, takes: [{ start: 0, end: 0.05 }, { start: 0.05, end: 0.1 }] }, { from: 0.5, takes: [{ start: 0.1, end: 0.15 }] }];
  const slot = { ...newSlot(38, "x", "S"), start: 0.1, end: 0.15, strikes, pack: "K" };
  it("bakes each as its own hit, the strengths never mixed", () => {
    const set = bakeHits(38, slot, audio, RATE, resample, 120);
    expect([set.switched, set.velocities, set.hits.map((h) => h.length)]).toEqual([true, [0, 0.5], [2, 1]]);
    // (The 2 ms fade-in takes some of a tone that starts at its peak.)
    expect(peak(usualHit(set)[0])).toBeGreaterThan(0.6);
    expect(peak(set.hits[0][0][0])).toBeLessThan(0.21);
    expect(set.hits[0][0][0].length).toBe(0.05 * RATE);
  });
  it("is kept with the project, and left out of one handed on", () => {
    const kit = sanitizeKit(JSON.parse(JSON.stringify({ slots: [slot, newSlot(36, "mine", "自分の声")], packs: [{ name: "K", licence: "CC0" }] }))) as Kit;
    expect(kit.slots.find((s) => s.key === 38)!.strikes).toEqual(strikes);
    expect(kit.packs).toEqual([{ name: "K", licence: "CC0" }]);
    expect(packSampleIds(kit)).toEqual(["x"]);
    const out = sanitizeKit(JSON.parse(JSON.stringify(withoutPacks(kit))));
    const [mine, theirs] = [36, 38].map((k) => out.slots.find((s) => s.key === k)!);
    expect([theirs.sample, theirs.pack, "strikes" in theirs, mine.sample]).toEqual([null, "K", false, "mine"]);
    // (Nothing new is written into a kit that has none of it.)
    expect(Object.keys(sanitizeKit({ slots: [newSlot(36, "a", "b")] }).slots[0])).not.toContain("pack");
  });
});

describe("SFZ", () => {
  const hit = (level: number, hz = 200) => wav([tone(level, hz)]);
  it("reads includes, variables, the levels of headers, and paths of any spelling", async () => {
    const pack = packOf({
      "Kit/main.sfz": `// a kit
<control> default_path=Samples\\ set_cc20=0
#define $KICK 36
#define $EXT wav
#include "maps/kick.sfz"
<control> default_path=samples/snare/
<group> key=38 lovel=64 seq_length=2 // two takes
<region> sample=Sn 1.wav seq_position=1 <region> sample=Sn 2.wav seq_position=2`,
      "Kit/maps/kick.sfz": `<global> volume=-6 /* a
comment */ <group> key=$KICK loop_mode=one_shot
<region> sample=kick_$KICK.$EXT hivel=63
<region> sample=kick_$KICK.$EXT lovel=64 volume=0
<region> sample=room.wav locc20=1`,
      "Kit/samples/KICK_36.wav": hit(0.5),
      "Kit/Samples/snare/sn 1.WAV": hit(0.5),
      "Kit/Samples/snare/sn 2.wav": hit(0.4),
      "Kit/Samples/room.wav": hit(0.4),
    });
    expect((await sfzChoices(pack)).map((c) => c.id)).toEqual(["Kit/main.sfz"]);
    const kit = await readSfz(pack, "Kit/main.sfz");
    expect(kit.notes).toEqual([]);
    expect(kit.drums.map((d) => [d.key, d.regions.length])).toEqual([[36, 2], [38, 2]]);
    expect(kit.drums.map((d) => d.label)).toEqual(["KICK", "sn"]);
    // −6 dB from the global, and the kit's square law.
    expect(kit.drums[0].regions[0].gain(1)).toBeCloseTo(0.501, 3);
    expect(kit.drums[0].regions[1].gain(0.5)).toBeCloseTo(0.25, 6);
    expect(kit.drums[1].regions.map((r) => [r.low, r.high, r.seq])).toEqual([[64, 127, { at: 1, of: 2 }], [64, 127, { at: 2, of: 2 }]]);
  });
  it("a region's key goes over a range handed down, a range over a key handed down", async () => {
    const text = `<group> lokey=0 hikey=127 pitch_keycenter=60 <region> key=36 sample=k.wav <region> key=38 sample=s.wav
<group> key=42 <region> sample=h.wav <region> lokey=41 pitch_keycenter=42 sample=h.wav`;
    const { drums } = await readSfz(packOf({ "a.sfz": text, "k.wav": hit(0.5), "s.wav": hit(0.5), "h.wav": hit(0.5) }), "a.sfz");
    expect(drums.map((d) => [d.key, d.regions.map((r) => `${r.sample} ${r.cents}`).join()])).toEqual([[36, "k.wav 0"], [38, "s.wav 0"], [41, "h.wav -100"], [42, "h.wav 0,h.wav 0"]]);
  });
  it("finds the recordings of a zip whose own paths begin with ./ or ../", async () => {
    for (const at of ["./Kit/", "../Kit/"]) {
      const { drums, notes } = await readSfz(packOf({ [`${at}a.sfz`]: "<region> key=36 sample=samples/k.wav", [`${at}samples/k.wav`]: hit(0.5) }), `${at}a.sfz`);
      expect([drums.length, notes]).toEqual([1, []]);
    }
  });
  it("tells what is missing, and leaves out what a key does not strike", async () => {
    const pack = packOf({ "a.sfz": `#include "no.sfz"\n<region> key=36 sample=gone.wav <region> key=36 sample=*sine <region> key=42 trigger=release sample=k.wav <region> key=42 on_locc64=127 on_hicc64=127 sample=k.wav <region> key=42 end=-1 sample=k.wav <region> key=c2 sample=k.wav`, "k.wav": hit(0.5) });
    const kit = await readSfz(pack, "a.sfz");
    expect(kit.drums.map((d) => d.key)).toEqual([36]);
    expect(kit.notes.join()).toContain("no.sfz");
    expect(kit.notes.join()).toContain("gone.wav");
  });
  it("sets the loudness as the kit's controllers, curves and fades stand", async () => {
    const gains = async (ops: string, at = 1) => {
      const { drums } = await readSfz(packOf({ "a.sfz": `<control> set_cc20=127 set_cc21=0\n<curve> curve_index=17 v000=0 v064=1 v127=0.5\n<region> key=36 sample=k.wav ${ops}`, "k.wav": hit(0.5) }), "a.sfz");
      return drums[0]?.regions[0].gain(at);
    };
    expect(await gains("amp_veltrack=0", 0.1)).toBeCloseTo(1, 6);
    expect(await gains("amp_velcurve_64=1", 64 / 127)).toBeCloseTo(1, 6);
    expect(await gains("volume_oncc20=-6")).toBeCloseTo(0.501, 3);
    expect(await gains("amplitude=50 amplitude_oncc20=50 amplitude_curvecc20=17")).toBeCloseTo(0.125, 6);
    // (A microphone the kit leaves turned off is not there at all.)
    const off = await gains("amplitude_oncc21=100");
    expect(off).toBeCloseTo(0, 9);
    expect(await gains("xfin_lovel=0 xfin_hivel=127 amp_veltrack=0", 0.25)).toBeCloseTo(0.5, 6);
  });
  it("finds a layer that is only faded in", async () => {
    const { drums } = await readSfz(packOf({ "a.sfz": "<region> key=36 sample=k.wav xfout_lovel=40 xfout_hivel=60 <region> key=36 sample=h.wav xfin_lovel=40 xfin_hivel=60", "k.wav": hit(0.2), "h.wav": hit(0.5) }), "a.sfz");
    expect(strengthsOf(drums[0].regions).map((s) => s.takes[0].map((r) => r.sample).join("+"))).toEqual(["k.wav", "k.wav+h.wav", "h.wav"]);
  });
  it("makes two drums of a hat that opens with the pedal, and leaves a clap's key to claps", async () => {
    const text = `<control> set_cc4=0
<region> key=42 hicc4=63 sample=hh_open.wav <region> key=42 locc4=64 sample=hh_closed.wav
<region> key=38 sample=oh_snare_center_vl1.wav hivel=63 <region> key=38 lovel=64 sample=oh_snare_center_vl2.wav <region> key=38 sample=kickmic_snare_center_vl1.wav
<region> key=39 sample=snare_offcenter.wav <region> key=37 sample=snare_stick.wav <region> key=47 sample=ltom_crossstick.wav`;
    const { drums } = await readSfz(packOf({ "a.sfz": text, ...Object.fromEntries([...text.matchAll(/sample=(\S+)/g)].map((m) => [m[1], "x"])) }), "a.sfz");
    const label = (id: string) => drums.find((d) => d.id === id)!.label;
    expect([...placeDrums(drums)].map(([id, key]) => [key, label(id)])).toEqual([
      [37, "snare stick"],
      [38, "snare center"],
      [42, "hh closed(閉じた音)"],
      [46, "hh open(開いた音)"],
    ]);
  });
  it("tells a pedal that works the other way by the recordings' names", async () => {
    const text = "<region> key=46 hicc4=63 sample=ht_cl.wav <region> key=46 locc4=64 sample=ht_open.wav <region> key=42 sample=ht_tc.wav <region> key=50 sample=cr_choke.wav <region> key=54 sample=ht_x.wav";
    const { drums } = await readSfz(packOf({ "a.sfz": text, ...Object.fromEntries([...text.matchAll(/sample=(\S+)/g)].map((m) => [m[1], "x"])) }), "a.sfz");
    expect([...placeDrums(drums)]).toEqual([["key42", 42], ["key46wide", 46]]);
    expect(drums.find((d) => d.id === "key46wide")!.regions[0].sample).toBe("ht_open.wav");
  });
  it("knows a key by its name, and a long variable from a short one", async () => {
    expect([noteOf("c4"), noteOf("C-1"), noteOf("f#2"), noteOf("Bb1"), noteOf("36"), noteOf("x")]).toEqual([60, 0, 42, 34, 36, null]);
    const pack = packOf({ "a.sfz": "#define $K 36\n#define $KEY 38\n<region> key=$KEY sample=$Kx.wav" });
    const { headers } = await readHeaders("a.sfz", finder(pack));
    expect([...headers[0].ops]).toEqual([["key", "38"], ["sample", "36x.wav"]]);
  });
});

describe("SF2", () => {
  const kick = tone(0.9, 60);
  const soft = tone(0.3, 200);
  const hard = tone(0.9, 220);
  const loop = Float32Array.from({ length: 480 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * i) / 48));
  const file = sf2({
    samples: [{ name: "Kick", data: kick, key: 36 }, { name: "Snare soft", data: soft, key: 38 }, { name: "Snare hard", data: hard, key: 38 }, { name: "Ring", data: loop, key: 60, loop: [0, 480] }],
    instruments: [
      { name: "Drums", zones: [
        { gens: [[48, 100]] },
        { gens: [[43, range(36, 36)]], sample: 0 },
        { gens: [[43, range(38, 38)], [44, range(0, 79)], [17, -500 & 0xffff]], sample: 1 },
        { gens: [[43, range(38, 38)], [44, range(80, 127)]] as Gen[], sample: 2 },
        // (Looped, falling 100 dB in a second, on a key an octave under its own.)
        { gens: [[43, range(48, 48)], [54, 1], [36, 0], [37, 1000]] as Gen[], sample: 3 },
      ] },
    ],
    presets: [{ name: "Piano", bank: 0, program: 0, zones: [{ gens: [], instrument: 0 }] }, { name: "Standard", bank: 128, program: 0, zones: [{ gens: [[48, 50]] }, { gens: [], instrument: 0 }] }],
    info: { ICOP: "Public domain" },
  });
  it("reads its drum bank: keys, strengths, levels and places", async () => {
    const bank = await openSf2(packOf({ "a.sf2": file }).files[0]);
    expect(sf2Choices(bank)).toEqual([{ id: "1", label: "Standard" }]);
    expect(bank.licence).toContain("Public domain");
    const { drums } = readSf2(bank, "1");
    expect(drums.map((d) => [d.key, d.label])).toEqual([[36, "Kick"], [38, "Snare soft"], [48, "Ring"]]);
    // 10 dB in the instrument and 5 in the preset, at four tenths.
    expect(20 * Math.log10(drums[0].regions[0].gain(1))).toBeCloseTo(-6, 3);
    expect(drums[1].regions.map((r) => [r.low, r.high, r.pan])).toEqual([[0, 79, -1], [80, 127, 0]]);
    expect(drums[0].regions[0].cents).toBe(0);
  });
  it("plays its samples: as recorded, and round a loop while its envelope falls", async () => {
    const source = readSf2(await openSf2(packOf({ "a.sf2": file }).files[0]), "1");
    const options = { sampleRate: RATE, keep: { strengths: 4, takes: 4, seconds: 2 }, resample };
    const k = (await makeDrum(source.drums[0].regions, source.read, options))!;
    expect(k.strikes).toBeUndefined();
    expect(k.channels.length).toBe(1);
    const ring = (await makeDrum(source.drums[2].regions, source.read, options))!;
    // (−60 dB of a fall of 100 dB a second: 0.6 s, from 10 ms of sound.)
    expect(ring.end).toBeGreaterThan(0.55);
    expect(ring.end).toBeLessThan(0.65);
    // An octave down: 1 kHz as 500 Hz.
    const x = ring.channels[0].subarray(480, 480 + 4800);
    expect(x.reduce((n, v, i) => n + (i && x[i - 1] < 0 && v >= 0 ? 1 : 0), 0)).toBeCloseTo(50, -1);
  });
  it("is refused when it is something else", async () => {
    await expect(openSf2(packOf({ "a.sf2": wav([kick]) }).files[0])).rejects.toThrow(PackError);
  });
});

describe("WAV names", () => {
  it("reads marks of strength and turn, and not a plain number", () => {
    expect(nameParts("Kit/Snare_vl3_rr2.wav")).toMatchObject({ base: "Snare", strength: 3, take: 2 });
    expect(nameParts("Snare-vel 64-rr1.wav")).toMatchObject({ base: "Snare", strength: 64, take: 1 });
    expect(nameParts("Kick 01.wav")).toMatchObject({ base: "Kick 01", strength: null, take: 0 });
    expect(nameParts("Hard Kick.wav")).toMatchObject({ base: "Hard Kick", strength: null });
    expect(nameParts("tom_key45_ff.wav")).toMatchObject({ base: "tom", key: 45, strength: 6 });
  });
  it("makes drums of them, and keeps other sounds apart", () => {
    const names = ["Kick 01", "Kick 02", "Snare_vl1_rr1", "Snare_vl1_rr2", "Snare_vl2_rr1", "Clap v1", "Clap v2", "Hat_vel40", "Hat_vel127"];
    const drums = wavDrums(packOf(Object.fromEntries(names.map((n) => [`Kit/${n}.wav`, "x"]))), null);
    expect(drums.map((d) => [d.label, d.key, d.regions.length])).toEqual([["Clap v1", 39, 1], ["Clap v2", 39, 1], ["Hat", 42, 2], ["Kick 01", 36, 1], ["Kick 02", 36, 1], ["Snare", 38, 3]]);
    expect(drums[2].regions.map((r) => [r.low, r.high])).toEqual([[1, 40], [41, 127]]);
    expect([...placeDrums(drums).values()]).toEqual([39, 42, 36, 38]);
  });
});

describe("files that are damaged", () => {
  const options = { keep: { strengths: 4, takes: 4, seconds: 2 }, sampleRate: RATE, resample, plainDb: () => -20, most: 1e8, progress: () => {}, stopped: () => false };
  it("are told and left out when something else can be read, and refused when nothing can", async () => {
    const good = wav([tone(0.5, 60, 0.2)]);
    const whole = await openPack([{ file: new File([good], "kick.wav") }, { file: new File([new Uint8Array(300)], "cut.zip") }]);
    expect((await (await openKit(whole, noDecode, RATE)).read("wav")).notes.join()).toContain("cut.zip");
    await expect(openPack([{ file: new File([new Uint8Array(300)], "cut.zip") }])).rejects.toThrow("zip");
    const beside = await openKit(packOf({ "a.sfz": "<region> key=36 sample=k.wav", "k.wav": good, "bad.sf2": "RIFFxxxx" }), noDecode, RATE);
    expect((await beside.read("sfz:a.sfz")).notes.join()).toContain("bad.sf2");
    await expect(openKit(packOf({ "bad.sf2": "RIFFxxxx" }), noDecode, RATE)).rejects.toThrow();
  });
  it("do not ask for more than a hit's worth", async () => {
    const kit = await openKit(packOf({ "a.sfz": "<region> key=36 sample=x.wav <region> key=38 sample=x.wav <region> key=38 delay=1000000 sample=x.wav <region> key=42 tune=9999999 sample=x.wav", "x.wav": wav([tone(0.5, 60, 0.2)]) }), noDecode, RATE);
    const source = await kit.read("sfz:a.sfz");
    const t0 = performance.now();
    const { drums } = await makeKit(source, placeDrums(source.drums), options);
    expect(drums.map((d) => d.key)).toEqual(expect.arrayContaining([36, 38]));
    // (Struck once at the beat, not a second time as far off as a hit is kept.)
    expect(drums.find((d) => d.key === 38)!.made.channels[0].length).toBeLessThan(0.5 * RATE);
    expect(performance.now() - t0).toBeLessThan(5000);
  });
  it("a side's letter goes from a name, a word's last letter stays", () => {
    expect(["Snare L", "Snare_R", "Snare (L)", "SnareL", "Kick left", "Cowbell", "Floor", "COWBELL", "Kick"].map(withoutSide)).toEqual(["Snare", "Snare", "Snare", "Snare", "Kick", "Cowbell", "Floor", "COWBELL", "Kick"]);
  });
});

describe("a kit made", () => {
  it("keeps its own balance, as loud as the plain drums, and tells what it could not read", async () => {
    const pack = packOf({ "Kit/kick.wav": wav([tone(0.8, 60, 0.2)]), "Kit/snare.wav": wav([tone(0.2, 300, 0.2)]), "Kit/hat.wav": wav([tone(0.1, 3000, 0.2)]), "Kit/crash.flac": "fLaC……………………………", "Kit/License.txt": "free" });
    const kit = await openKit(pack, noDecode, RATE);
    expect(kit.choices.map((c) => c.label)).toEqual(["すべての録音(4 個)"]);
    expect(kit.papers).toContain("free");
    const source = await kit.read("wav");
    const { drums, failed } = await makeKit(source, placeDrums(source.drums), { keep: { strengths: 4, takes: 4, seconds: 2 }, sampleRate: RATE, resample, plainDb: () => -20, most: 1e8, progress: () => {}, stopped: () => false });
    expect(failed).toEqual(["crash(録音「crash.flac」は、このブラウザでは読めませんでした。)"]);
    const db = drums.map((d) => hitLevelDb(d.made.channels, RATE)).sort((a, b) => a - b);
    expect(db[1]).toBeCloseTo(-20, 1);
    const by = (key: number) => peak(drums.find((d) => d.key === key)!.made.channels[0]);
    expect(by(36) / by(38)).toBeCloseTo(4, 2);
    await expect(makeKit(source, placeDrums(source.drums), { keep: { strengths: 4, takes: 4, seconds: 2 }, sampleRate: RATE, resample, plainDb: () => -20, most: 1000, progress: () => {}, stopped: () => false })).rejects.toThrow("大きすぎ");
  });
});
