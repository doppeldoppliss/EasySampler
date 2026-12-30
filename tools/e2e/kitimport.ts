// A drum kit of another maker brought into the real page (design.md 101): a zip with an .sfz (one drum in FLAC, which
// the browser decodes), an SF2 and loose WAVs, all made here; its licence shown and the question asked before
// anything changes; the import taken back; the project handed on without the sounds, and they come back with the kit.

import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { createServer } from "vite";
import { crc32, zipStore } from "../../src/export/zip";
import { parseProjectFile } from "../../src/audio/projectFile";
import { range, sf2, tone, wav } from "../../src/import/fixtures";

const errors: string[] = [];
const check = (ok: boolean, what: string) => {
  if (!ok) throw new Error(what);
  console.log(`✓ ${what}`);
};

/** A FLAC of 16-bit samples written as they are (one channel, 44.1 kHz). */
function flac(x: Float32Array): Uint8Array<ArrayBuffer> {
  const crc = (bytes: number[], poly: number, width: number) => {
    let c = 0;
    for (const b of bytes) {
      c ^= b << (width - 8);
      for (let i = 0; i < 8; i++) c = c & (1 << (width - 1)) ? ((c << 1) ^ poly) & (2 ** width - 1) : (c << 1) & (2 ** width - 1);
    }
    return c;
  };
  const size = 4096;
  const out = [0x66, 0x4c, 0x61, 0x43, 0x80, 0, 0, 34, size >> 8, size & 255, size >> 8, size & 255, 0, 0, 0, 0, 0, 0];
  // (Rate 20 bits, channels − 1 3, bits − 1 5, samples 36, then a checksum left out.)
  out.push(44100 >> 12, (44100 >> 4) & 255, ((44100 & 15) << 4) | 0, 15 << 4, 0, 0, x.length >> 8, x.length & 255, ...new Array(16).fill(0));
  for (let f = 0; f * size < x.length; f++) {
    const n = Math.min(size, x.length - f * size);
    const frame = [0xff, 0xf8, 0x70, 0x08, f, (n - 1) >> 8, (n - 1) & 255];
    frame.push(crc(frame, 0x07, 8), 0x02);
    for (let i = 0; i < n; i++) {
      const v = Math.round(x[f * size + i] * 32767) & 0xffff;
      frame.push(v >> 8, v & 255);
    }
    const c = crc(frame, 0x8005, 16);
    out.push(...frame, c >> 8, c & 255);
  }
  return new Uint8Array(out);
}

const text = (s: string) => new TextEncoder().encode(s);
const kitZip = (() => {
  const files: Record<string, Uint8Array<ArrayBuffer>> = {
    "Test Kit/Test Kit.sfz": text(`<control> default_path=Samples/
<global> loop_mode=one_shot
<group> key=36 seq_length=2 hivel=80 amp_veltrack=0 volume=-12
<region> sample=kick_soft_1.wav seq_position=1 <region> sample=kick_soft_2.wav seq_position=2
<group> key=36 seq_length=2 lovel=81 amp_veltrack=0
<region> sample=kick_hard_1.wav seq_position=1 <region> sample=kick_hard_2.wav seq_position=2
<group> key=38 <region> sample=snare.flac offset=4410
<group> key=42 <region> sample=hat.wav
<group> key=99 <region> sample=shaker.wav`),
    "Test Kit/License.txt": text("この音源は検査のために作ったものです。CC0。"),
    "Test Kit/Samples/snare.flac": flac(new Float32Array([...tone(0.9, 3000, 0.1, 44100), ...tone(0.5, 250, 0.2, 44100)])),
    "Test Kit/Samples/hat.wav": wav([tone(0.3, 6000, 0.08), tone(0.25, 6100, 0.08)], { bits: 24 }),
    "Test Kit/Samples/shaker.wav": wav([tone(0.3, 5000, 0.08)]),
  };
  for (const [i, n] of [["soft_1", 60], ["soft_2", 62], ["hard_1", 64], ["hard_2", 66]].entries()) files[`Test Kit/Samples/kick_${n[0]}.wav`] = wav([tone(i < 2 ? 0.8 : 0.9, n[1] as number, 0.3)]);
  return Buffer.from(zipStore(Object.entries(files).map(([name, data]) => ({ name, data }))));
})();
const bank = Buffer.from(
  sf2({
    samples: [{ name: "Tom", data: tone(0.8, 110, 0.3), key: 45 }],
    instruments: [{ name: "Drums", zones: [{ gens: [[43, range(45, 45)]], sample: 0 }] }],
    presets: [{ name: "Room", bank: 128, program: 8, zones: [{ gens: [], instrument: 0 }] }],
    info: { ICOP: "made for a test" },
  }),
);
if (crc32(text("a")) !== 0xe8b7be43) throw new Error("crc");

const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: "error" });
await server.listen();
const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--autoplay-policy=no-user-gesture-required"] });
let failed = "";
try {
  const page = await (await browser.newContext({ viewport: { width: 390, height: 1400 }, acceptDownloads: true })).newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.addInitScript("window.__name = (f) => f;");
  const ready = async () => {
    await page.waitForFunction(() => (window as any).__easysampler?.rollPanel.options.length >= 1, null, { timeout: 60_000 });
    await page.waitForTimeout(800);
    await page.evaluate(() => {
      const { client, rollPanel } = (window as any).__easysampler;
      const hits: Record<string, any> = ((window as any).__hits = {});
      const set = client.setSample.bind(client);
      client.setSample = (id: string, s: any) => {
        hits[id] = s && { switched: !!s.switched, from: s.velocities, takes: s.hits.map((h: any) => h.length), sides: s.hits[0][0].length, seconds: s.hits.at(-1)[0][0].length / client.sampleRate, peaks: s.hits.map((h: any) => h[0][0].reduce((m: number, v: number) => Math.max(m, Math.abs(v)), 0)) };
        set(id, s);
      };
      void rollPanel;
    });
    await page.locator("[role=tab]", { hasText: /^ドラムキット/ }).first().click();
  };
  const kit = () => page.evaluate(() => structuredClone((window as any).__easysampler.rollPanel.kit));
  const slot = async (key: number) => (await kit()).slots.find((s: any) => s.key === key);
  const hits = (key: number) => page.evaluate((k) => (window as any).__hits[`kit:${k}`], key);
  const stored = () =>
    page.evaluate(
      () =>
        new Promise<string[]>((ok) => {
          const open = indexedDB.open("easysampler", 1);
          open.onsuccess = () => {
            const all = open.result.transaction("last").objectStore("last").getAllKeys();
            all.onsuccess = () => (open.result.close(), ok(all.result.map(String).filter((k) => k.startsWith("audio:"))));
          };
        }),
    );
  const settle = async () => {
    await page.evaluate(() => (window as any).__easysampler.rollPanel.flush());
    await page.waitForTimeout(500);
  };
  const row = (key: string) => page.locator(".kit-panel > .kit-list > .kit-row", { has: page.locator(".kit-key", { hasText: new RegExp(`^${key}$`) }) });
  const panel = page.locator(".kit-import");
  const go = panel.locator("button", { hasText: /^取り込む$/ });
  const give = async (files: { name: string; buffer: Buffer }[]) => {
    if (!(await panel.isVisible())) await page.locator("button", { hasText: "音源を取り込む(SFZ" }).click();
    await panel.locator("input[aria-label='取り込む音源のファイル']").setInputFiles(files.map((f) => ({ ...f, mimeType: "application/octet-stream" })));
  };
  const bringIn = async () => {
    await panel.locator("input[type=checkbox]").check();
    await go.click();
    await panel.locator("[role=status]", { hasText: "個の楽器を入れました" }).waitFor({ timeout: 30_000 });
  };

  await page.goto(server.resolvedUrls!.local[0]);
  await ready();
  // A sound of the person's own on the snare: what an import puts away, and gives back.
  await row("D2").locator("button", { hasText: /^ファイル$/ }).click();
  await page.locator(".kit-panel input[type=file]").nth(1).setInputFiles({ name: "my snare.wav", mimeType: "audio/wav", buffer: Buffer.from(wav([tone(0.5, 180, 0.2)])) });
  await row("D2").locator(".kit-name", { hasText: "my snare" }).waitFor();
  const mine = (await slot(38)).sample as string;

  await give([{ name: "Contakt.nki", buffer: Buffer.from("x") }]);
  await panel.locator("[role=status]", { hasText: "Kontakt" }).waitFor();
  check((await go.count()) === 0, "a closed format is named and turned away");

  await give([{ name: "Test Kit.zip", buffer: kitZip }]);
  await panel.locator(".kit-row").nth(3).waitFor();
  check((await panel.locator("pre").textContent())!.includes("CC0"), "the licence that came with the kit is shown");
  check(await go.isDisabled(), "nothing can be brought in before the terms are said to be read");
  const listed = await panel.locator(".kit-row").evaluateAll((rows) => rows.map((r) => `${r.querySelector(".kit-name")!.textContent}|${r.querySelector(".fine")!.textContent}|${(r.querySelector("select") as HTMLSelectElement).value}`));
  check(listed.join() === "kick|強さ 2 段・2 回ぶん|36,snare||38,hat||42,shaker||", `its drums, strengths and takes are read, each on its key (${listed.join()})`);
  await panel.locator("button[aria-label='「snare」を聴く']").click();
  await panel.locator("select[aria-label='「shaker」を入れる鍵']").selectOption("70");
  await panel.screenshot({ path: `${process.env.E2E_SHOTS ?? "node_modules/.cache"}/kitimport-panel.png` });
  check((await slot(38)).sample === mine, "looked at and heard, the kit is as it was");
  await bringIn();
  const kick = await hits(36);
  check(kick.switched && kick.takes.join() === "2,2" && Math.abs(kick.from[1] - 80.5 / 127) < 1e-6, "the engine has the kick's two strengths, two takes each");
  // −12 dB and 0.8/0.9 between the strengths, each over the middle of its range (soft 40.5, hard 80%).
  const between = kick.peaks[1] / kick.peaks[0];
  check(Math.abs(between / ((0.9 * 4) / 0.8 / (101.6 / 40.5)) - 1) < 0.05, `as loud against each other as the kit has them (${between.toFixed(2)})`);
  const snare = await hits(38);
  check(Math.abs(snare.seconds - 0.2) < 0.02, `the FLAC snare starts where the kit says, in the file's own samples (${snare.seconds.toFixed(3)} s)`);
  check((await hits(42)).sides === 2 && (await slot(70)).name === "shaker", "a stereo hat stays stereo, and a drum put on a key by hand is there");
  await page.locator("button", { hasText: "音量バランスだけそろえる" }).click();
  check((await kit()).slots.every((s: any) => s.gain === 1), "音量バランスだけそろえる leaves the maker's balance");
  check((await row("C2").locator("canvas").count()) === 0 && (await row("C2").locator(".kit-name").textContent())!.includes("強さ 2 段・2 回ぶん"), "the row says what it holds, and offers no cut to move");
  await settle();
  check((await stored()).includes(`audio:${mine}`), "the sound it replaced is still held");
  const back = page.locator("button", { hasText: "取り込みを元に戻す" });
  // (Another tab opened since lets the replaced recording go: taking the import back keeps it again.)
  await page.evaluate((key) => new Promise<void>((ok) => {
    const open = indexedDB.open("easysampler", 1);
    open.onsuccess = () => {
      const t = open.result.transaction("last", "readwrite");
      t.objectStore("last").delete(key);
      t.oncomplete = () => (open.result.close(), ok());
    };
  }), `audio:${mine}`);
  await back.click();
  await page.locator("button", { hasText: "もう一度押すと戻す" }).click();
  await row("D2").locator(".kit-name", { hasText: "my snare" }).waitFor();
  await settle();
  check((await slot(38)).sample === mine && !(await kit()).packs && (await stored()).includes(`audio:${mine}`) && (await stored()).filter((k) => k !== `audio:${mine}`).length <= 1, "取り込みを元に戻す: the own snare is back, and nothing of the kit is kept");

  await give([{ name: "Test Kit.zip", buffer: kitZip }]);
  await bringIn();
  await settle();
  await page.reload();
  await ready();
  await page.waitForTimeout(500);
  check((await hits(36))?.takes.join() === "2,2" || (await slot(36)).strikes.length === 2, "after a reload the kit is there");
  check(!(await stored()).includes(`audio:${mine}`), "and the sound it replaced is let go");

  // A drum the song strikes only on the key beside it (59, which plays 51's recording): all its strengths, as in the export.
  const partner = await page.evaluate(() => {
    const r = (window as any).__easysampler.rollPanel;
    const kick = r.kit.slots.find((s: any) => s.key === 36);
    r.updateKit((k: any) => k.slots.push({ ...structuredClone(kick), key: 51 }));
    const lite = (window as any).__hits["kit:51"].takes.join();
    r.addTrack("drum");
    r.track.notes = [{ id: 7001, start: 0, length: 0.5, pitch: 59, velocity: 0.5 }];
    r.showTrackInRoll();
    r.commit();
    r.reload();
    const full = (window as any).__hits["kit:51"].takes.join();
    r.updateKit((k: any) => (k.slots = k.slots.filter((s: any) => s.key !== 51)));
    return { lite, full };
  });
  check(partner.lite === "1" && partner.full === "2,2", `a note on 59, which plays 51's recording, has every strength of it (${partner.lite} → ${partner.full})`);

  // The project as a file: asked, and without the sounds.
  await row("C2").locator("summary", { hasText: "音作り" }).click();
  await row("C2").locator("input[aria-label$='の明るさ']").evaluate((i: HTMLInputElement) => ((i.value = "5"), i.dispatchEvent(new Event("change"))));
  await page.locator(".project-button").click();
  const save = async (which: string) => {
    await page.locator("button", { hasText: "ファイルに保存(.easysampler)" }).click();
    const [d] = await Promise.all([page.waitForEvent("download"), page.locator(".pack-choice button", { hasText: which }).click()]);
    return readFileSync(await d.path());
  };
  const out = await save("音を入れずに保存");
  const given = parseProjectFile(new Uint8Array(out));
  const theirs = (given.project as any).kit;
  check(!given.materials.some((m) => /kick|snare|hat|shaker/.test(m.name)) && theirs.slots.every((s: any) => !s.sample && !s.strikes) && theirs.packs[0].licence.includes("CC0"), "handed on, the file has none of the kit's sounds, only which kit it was");
  const whole = parseProjectFile(new Uint8Array(await save("音も入れて保存")));
  check(whole.materials.filter((m) => /kick|snare|hat|shaker/.test(m.name)).length === 3, `kept for oneself, it has them all (${whole.materials.map((m) => m.name).join()})`);
  await page.locator("input[type=file][accept^='.easysampler']").setInputFiles({ name: "x.easysampler", mimeType: "application/octet-stream", buffer: out });
  await page.waitForNavigation();
  await ready();
  check((await row("C2").locator(".kit-name").textContent())!.includes("このプロジェクトに入っていません"), "opened, it says which sounds are not there");
  await give([{ name: "Test Kit.zip", buffer: kitZip }]);
  await bringIn();
  check((await slot(36)).strikes.length === 2 && (await slot(36)).bright === 5, "the same kit brought in, they sound again, 音作り and all");

  await give([{ name: "Bank.sf2", buffer: bank }]);
  await panel.locator(".kit-row").first().waitFor();
  check((await panel.locator("pre").textContent())!.includes("made for a test"), "an SF2's own words about its use are shown");
  await bringIn();
  check((await slot(45)).pack === "Bank(Room)" && (await kit()).packs.length === 2, "its drum is on its key, beside the other kit's");
  await give(["Clap_vl1_rr1", "Clap_vl1_rr2", "Clap_vl2_rr1"].map((n) => ({ name: `${n}.wav`, buffer: Buffer.from(wav([tone(0.5, 900, 0.1)])) })));
  await panel.locator(".kit-row").first().waitFor();
  check((await panel.locator("body, .kit-import-body").textContent())!.includes("見つかりませんでした。配布元"), "recordings with no licence say so");
  await bringIn();
  check((await slot(39)).strikes.map((s: any) => s.takes.length).join() === "2,1", "loose recordings are put together by their names");
  await page.screenshot({ path: `${process.env.E2E_SHOTS ?? "node_modules/.cache"}/kitimport-kit.png` });
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  check(width <= 390, `the kit view fits a phone (${width} of 390)`);
  check(errors.length === 0, `no errors in the page${errors.length ? `: ${errors.join(" / ")}` : ""}`);
} catch (e) {
  failed = e instanceof Error ? e.message : String(e);
} finally {
  await browser.close();
  await server.close();
}
if (failed) {
  console.error(`✗ ${failed}`);
  if (errors.length) console.error(errors.join("\n"));
  process.exit(1);
}
