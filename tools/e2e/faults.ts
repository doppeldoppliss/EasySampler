// What a hunt for faults found (design.md 118), in the real page: a song with recordings on an audio track opened from
// its file elsewhere, notes and clips pasted where they do not belong, a cut's settings started over or the cut removed
// and brought back, and a track removed while the automatic mixing measures.

import { chromium, type Page } from "playwright-core";
import { createServer } from "vite";
import { encodeWavBytes } from "../../src/audio/wav";

const errors: string[] = [];
const check = (ok: boolean, what: string) => {
  if (!ok) throw new Error(what);
  console.log(`✓ ${what}`);
};
const tone = [...new Uint8Array(encodeWavBytes([Float32Array.from({ length: 48000 }, (_, i) => 0.4 * Math.sin((2 * Math.PI * 220 * i) / 48000) * Math.sin((Math.PI * i) / 48000))], 48000))];
const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: "error" });
await server.listen();
const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--autoplay-policy=no-user-gesture-required"] });
/** A browser of its own (nothing kept from the other's), with the app open. */
const open = async () => {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 1000 }, acceptDownloads: true })).newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript("window.__name = (f) => f; delete window.showSaveFilePicker;");
  await page.goto(server.resolvedUrls!.local[0]);
  await ready(page);
  return page;
};
const ready = async (page: Page) => {
  await page.waitForFunction(() => (window as any).__easysampler?.rollPanel.options.length >= 1, null, { timeout: 60_000 });
  await page.waitForTimeout(800);
};
let failed = "";
const files = async () => {
  const page = await open();
  await page.locator("[role=tab]", { hasText: /^曲/ }).first().click();
  await page.locator("button", { hasText: "＋ 音声トラックを追加" }).click();
  await page.locator(".piano-roll-canvas").scrollIntoViewIfNeeded();
  await page.evaluate((bytes) => {
    const r = (window as any).__easysampler.rollPanel;
    const box = document.querySelector(".piano-roll-canvas")!.getBoundingClientRect();
    const p = { clientX: box.x + r.roll.xOf(2), clientY: box.y + 90 };
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array(bytes)], "line.wav", { type: "audio/wav" }));
    for (const type of ["dragover", "drop"]) document.elementFromPoint(p.clientX, p.clientY)!.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, ...p }));
  }, tone);
  await page.waitForFunction(() => (window as any).__easysampler.rollPanel.track.notes.length === 1, null, { timeout: 8_000 });

  const pasted = await page.evaluate(() => {
    const r = (window as any).__easysampler.rollPanel;
    const counts = () => r.project.tracks.map((t: any) => t.notes.length).join();
    const before = counts();
    const audio = r.selected;
    r.roll.selectAll();
    r.roll.copy();
    r.selected = 0;
    r.showTrackInRoll();
    r.roll.paste();
    const said = r.info.textContent as string;
    const after = counts();
    r.selected = audio;
    r.showTrackInRoll();
    r.roll.paste();
    const here = counts();
    r.undo();
    return { before, after, here, said };
  });
  check(pasted.before === pasted.after && /音声のクリップ/.test(pasted.said) && pasted.here !== pasted.before, "a clip is not pasted onto a track of notes (said why), and is onto its own");

  await page.locator("header button", { hasText: "📁" }).first().click();
  const [download] = await Promise.all([page.waitForEvent("download", { timeout: 30_000 }), page.locator("button", { hasText: "ファイルに保存" }).first().click()]);
  const path = await download.path();
  const other = await open();
  await other.locator("header button", { hasText: "📁" }).first().click();
  const reload = other.waitForEvent("load", { timeout: 60_000 });
  await other.locator('input[type=file][accept^=".easysampler"]').setInputFiles({ name: "song.easysampler", mimeType: "application/octet-stream", buffer: await (await import("node:fs/promises")).readFile(path) });
  await reload;
  await ready(other);
  const heard = await other.evaluate(async () => {
    const { rollPanel, songTracks, renderOff } = (window as any).__easysampler;
    const p = rollPanel.snapshot();
    const t = p.tracks.find((x: any) => x.kind === "audio");
    const m = await renderOff({ sampleRate: 48000, bpm: p.bpm, tracks: songTracks(p, t.id, null), masterFx: null, raw: true }, "measure");
    return { listed: p.materials.some((x: any) => x.id === t.notes[0].clip.material), peak: m.peakDb as number };
  });
  check(heard.listed && heard.peak > -20, `a song opened from its file in another browser plays its recordings (${heard.peak.toFixed(1)} dB)`);
};
const cuts = async () => {
  const page = await open();
  await page.evaluate(() => {
    const r = (window as any).__easysampler.rollPanel;
    r.track.notes = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => ({ id: 900 + k, start: k * 2, length: 1.5, pitch: 60 + k, velocity: 0.8 }));
    r.showTrackInRoll();
    r.commit();
  });
  const plays = () => page.evaluate(() => (window as any).__easysampler.rollPanel.project.tracks[0].instrument as string | null);
  const was = await plays();
  const press = (text: string) => page.evaluate((text) => [...document.querySelectorAll("button")].find((b) => b.textContent === text)!.click(), text);
  await press("設定を捨てて最初から");
  await page.waitForTimeout(500);
  check(was !== null && (await plays()) === was, "a cut's settings started over: its track still plays it");
  // A second cut, the first removed, and back.
  await page.evaluate(() => [...document.querySelectorAll("button")].find((b) => /^＋ ?(音源|区間)/.test(b.textContent!))!.click());
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    const s = [...document.querySelectorAll("select")].find((x) => x.options.length === 2 && /音源/.test(x.ariaLabel ?? ""))!;
    s.selectedIndex = 0;
    s.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await page.waitForTimeout(700);
  await press("この音源を削除");
  await page.waitForTimeout(700);
  const gone = await plays();
  await page.locator("[role=tab]", { hasText: /^素材/ }).first().click();
  await page.keyboard.press("Control+z");
  await page.waitForTimeout(700);
  check(gone === null && (await plays()) === was, "a cut removed and brought back: its track plays it again");
};
const removed = async () => {
  const page = await open();
  const out = await page.evaluate(async () => {
    const r = (window as any).__easysampler.rollPanel;
    const notes = (pitch: number) => [0, 1, 2, 3, 4, 5, 6, 7].map((k) => ({ id: pitch * 10 + k, start: k * 2, length: 1.5, pitch: pitch + (k % 3), velocity: 0.8 }));
    for (const [name, pitch, role] of [["あ", 72, "lead"], ["い", 60, "chords"], ["う", 38, "bass"]] as const) {
      r.addTrack("melodic");
      Object.assign(r.track, { name, instrument: "backing", notes: notes(pitch), role });
    }
    r.commit();
    r.reload();
    const gain = (name: string) => r.project.tracks.find((t: any) => t.name === name).gain as number;
    const wait = async (test: () => boolean) => { for (let k = 0; k < 400 && !test(); k++) await new Promise((q) => setTimeout(q, 50)); };
    const done = () => /役割ごとの目安に|音量を動かすトラックは/.test(r.info.textContent);
    const was = { い: gain("い"), う: gain("う") };
    r.info.textContent = "";
    r.onAutoLevels();
    await wait(done);
    const alone = { い: gain("い"), う: gain("う") };
    r.undo();
    r.info.textContent = "";
    r.onAutoLevels();
    r.onAutoLevels();
    const said = r.info.textContent as string;
    r.removeTrack(r.project.tracks.findIndex((t: any) => t.kind === "melodic" && t.name !== "い" && t.name !== "う" && t.name !== "あ"));
    r.info.textContent = "";
    await wait(done);
    return { was, alone, now: { い: gain("い"), う: gain("う") }, said, back: r.info.textContent };
  });
  check(JSON.stringify(out.alone) !== JSON.stringify(out.was) && JSON.stringify(out.now) === JSON.stringify(out.alone), `a track removed while the volumes are measured: each other track gets its own (${JSON.stringify(out.now)})`);
  check(/途中です/.test(out.said), "a second press while measuring says so");
};
try {
  await Promise.all([files(), cuts(), removed()]);
  if (errors.length) throw new Error(`page errors: ${errors.join(" | ")}`);
} catch (error) {
  failed = error instanceof Error ? error.message : String(error);
} finally {
  await browser.close();
  await server.close();
}
if (failed) {
  console.error(`✗ ${failed}`);
  process.exit(1);
}
