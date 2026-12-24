// 原曲の波形 over a セリフ track in the real page (design.md 112): a song of clicks on the beats, placed whole, must show
// its clicks on the grid's beats while another audio track is edited — whose clips are still taken hold of as before.

import { chromium } from "playwright-core";
import { createServer } from "vite";
import { encodeWavBytes } from "../../src/audio/wav";

const SHOTS = process.argv[2];
const errors: string[] = [];
const RATE = 48000;
const wav = (x: Float32Array) => Buffer.from(encodeWavBytes([x], RATE));
const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: "error" });
await server.listen();
const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--autoplay-policy=no-user-gesture-required"] });
let failed = "";
try {
  const run = async (phone: boolean) => {
    const check = (ok: boolean, what: string) => {
      if (!ok) throw new Error(`${phone ? "phone" : "computer"}: ${what}`);
      console.log(`✓ ${phone ? "phone" : "computer"}: ${what}`);
    };
    const page = await (await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width: 1280, height: 1000 } })).newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });
    await page.addInitScript("window.__name = (f) => f;");
    await page.goto(server.resolvedUrls!.local[0]);
    const ready = () => page.waitForFunction(() => (window as any).__easysampler?.rollPanel.options.length >= 1, null, { timeout: 60_000 });
    await ready();
    await page.waitForTimeout(800);
    const song = () => page.locator("[role=tab]", { hasText: /^曲/ }).first().click();
    await song();
    const bpm = await page.evaluate(() => (window as any).__easysampler.rollPanel.project.bpm as number);
    // The song: a short burst on each beat, 32 beats.
    const beat = (60 / bpm) * RATE;
    const clicks = new Float32Array(Math.round(32 * beat));
    for (let b = 0; b < 32; b++) for (let i = 0; i < 0.06 * RATE; i++) clicks[Math.round(b * beat) + i] = 0.8 * Math.exp(-i / 700) * Math.sin(i / 8);
    let chooser = page.waitForEvent("filechooser");
    await page.locator("button", { hasText: "＋ 原曲・伴奏を置く" }).click();
    await (await chooser).setFiles({ name: "song.wav", mimeType: "audio/wav", buffer: wav(clicks) });
    await page.waitForFunction(() => (window as any).__easysampler.rollPanel.track.notes.length === 1, null, { timeout: 8_000 });
    const ref = () => page.evaluate(() => (window as any).__easysampler.rollPanel.roll.ref?.name ?? null);
    check((await ref()) === null, "none over the song's own track");
    await page.locator("button", { hasText: "＋ 音声トラックを追加" }).click();
    check((await ref()) === "song", "an empty audio track shows the song's waveform unasked");
    chooser = page.waitForEvent("filechooser");
    await page.locator(".clip-tools button", { hasText: "ファイルを置く" }).click();
    await (await chooser).setFiles({ name: "voice.wav", mimeType: "audio/wav", buffer: wav(Float32Array.from({ length: RATE }, (_, i) => 0.4 * Math.sin(i / 30) * Math.sin((Math.PI * i) / RATE))) });
    await page.waitForFunction(() => (window as any).__easysampler.rollPanel.track.notes.length === 1, null, { timeout: 8_000 });

    // What is drawn: how tall the strip's wave is in the columns around a beat's place.
    await page.evaluate(() => (window as any).__easysampler.rollPanel.roll.zoom(3, 0));
    const canvas = page.locator(".piano-roll-canvas");
    await canvas.evaluate((c) => c.scrollIntoView({ block: "center" }));
    const tall = (at: number) =>
      page.evaluate((at) => {
        const r = (window as any).__easysampler.rollPanel.roll;
        const c = document.querySelector<HTMLCanvasElement>(".piano-roll-canvas")!;
        const k = c.width / c.clientWidth;
        const g = c.getContext("2d")!;
        // (Beside the grid's own line, which is over the wave.)
        const x = Math.round((r.xOf(at) + 2) * k);
        const top = Math.round((24 + 16) * k);
        const px = g.getImageData(x, top, 1, Math.round((64 - 18) * k)).data;
        const ground = g.getImageData(x, Math.round((24 + 62) * k), 1, 1).data;
        let n = 0;
        for (let i = 0; i < px.length; i += 4) if (Math.abs(px[i] - ground[0]) + Math.abs(px[i + 1] - ground[1]) + Math.abs(px[i + 2] - ground[2]) > 60) n++;
        return n / k;
      }, at);
    const beats = phone ? [1] : [1, 2, 3];
    const on = await Promise.all(beats.map(tall));
    const off = await Promise.all(beats.map((b) => tall(b - 0.1)));
    if (SHOTS) await canvas.screenshot({ path: `${SHOTS}/ref${phone ? "-phone" : ""}.png` });
    check(on.every((h) => h > 15) && off.every((h) => h <= 2), `its clicks start on the grid's beats (${on.map((h) => h.toFixed(0))} px tall there, ${off.map((h) => h.toFixed(0))} just before)`);

    // Pointing: at the song's waveform (the position, exactly), and at the clip under it.
    const press = async (b: number, y: number) => {
      const box = (await canvas.boundingBox())!;
      const x = box.x + (await page.evaluate((b) => (window as any).__easysampler.rollPanel.roll.xOf(b), b));
      if (phone) await page.touchscreen.tap(x, box.y + y);
      else await page.mouse.click(x, box.y + y);
      await page.waitForTimeout(400);
      return page.evaluate(() => ({ at: (window as any).__easysampler.rollPanel.positionBeat as number, picked: (window as any).__easysampler.rollPanel.roll.selectionSize as number }));
    };
    let p = await press(1.1, 24 + 40);
    check(Math.abs(p.at - 1.1) < 0.02 && p.picked === 0, "a press on it: the position goes exactly there, no clip is chosen");
    p = await press(0.6, 24 + 64 + 60);
    check(Math.abs(p.at - 0.6) < 0.02 && p.picked === 1, "a press on the clip under it chooses the clip");

    // Chosen: none, kept, back by a step of undo.
    const select = page.locator('select[aria-label="上に出す波形"]');
    await select.selectOption("");
    check((await ref()) === null, "「なし」 takes it away");
    await page.locator(".roll-tools button", { hasText: /^元に戻す$/ }).first().click();
    check((await ref()) === "song", "and it is back with a step of undo");
    await select.selectOption({ label: "なし" });
    check((await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0, "nothing stands out of the page's width");
    await page.waitForTimeout(1200);
    await page.reload();
    await ready();
    await song();
    await page.locator(".track-row .track-count").nth(2).click();
    check((await page.evaluate(() => (window as any).__easysampler.rollPanel.track.name)) === "音声 2" && (await ref()) === null && (await select.inputValue()) === "", "the choice is there after a reload");
    await page.close();
  };
  await Promise.all([run(false), run(true)]);
  if (errors.length) throw new Error(`the page reported: ${errors.slice(0, 5).join(" | ")}`);
} catch (e) {
  failed = e instanceof Error ? e.message : String(e);
} finally {
  await browser.close();
  await server.close();
}
if (failed) {
  console.error(`✗ ${failed}`);
  process.exit(1);
}
process.exit(0);
