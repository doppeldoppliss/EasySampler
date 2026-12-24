// Recordings dropped onto an audio track in the real page (design.md 111): files onto the waveforms and onto the
// track's row, a recording of the song's dragged from the list, a click beside the clips that only moves the position.

import { chromium } from "playwright-core";
import { createServer } from "vite";
import { encodeWavBytes } from "../../src/audio/wav";

const SHOTS = process.argv[2];
const errors: string[] = [];
const near = (a: number, b: number) => Math.abs(a - b) < 1e-3;
/** A second-long tone, faded, as a file. */
const wav = (sec: number, hz: number) => {
  const x = Float32Array.from({ length: Math.round(sec * 48000) }, (_, i) => 0.4 * Math.sin((2 * Math.PI * hz * i) / 48000) * Math.sin((Math.PI * i) / (sec * 48000)));
  return [...new Uint8Array(encodeWavBytes([x], 48000))];
};
const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: "error" });
await server.listen();
const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--autoplay-policy=no-user-gesture-required"] });
let failed = "";
try {
  // (Both at once, each a browser of its own as far as the page can tell.)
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
    await page.waitForFunction(() => (window as any).__easysampler?.rollPanel.options.length >= 1, null, { timeout: 60_000 });
    await page.waitForTimeout(800);
    await page.locator("[role=tab]", { hasText: /^曲/ }).first().click();
    await page.locator("button", { hasText: "＋ 音声トラックを追加" }).click();
    const canvas = page.locator(".piano-roll-canvas");
    const clips = () => page.evaluate(() => (window as any).__easysampler.rollPanel.track.notes.map((n: any) => ({ start: n.start, length: n.length, material: n.clip.material, offset: n.clip.offset })) as { start: number; length: number; material: string; offset: number }[]);
    const bpm = await page.evaluate(() => (window as any).__easysampler.rollPanel.project.bpm as number);
    /** A page position on the waveforms at a beat. */
    const at = async (beat: number) => {
      const box = (await canvas.boundingBox())!;
      return { x: box.x + (await page.evaluate((b) => (window as any).__easysampler.rollPanel.roll.xOf(b), beat)), y: box.y + 90 };
    };
    /** Files held over a page position and let go. */
    const drop = async (files: { name: string; bytes: number[] }[], p: { x: number; y: number }, shift = false) => {
      const held = await page.evaluate(
        ({ files, p, shift }) => {
          const dt = new DataTransfer();
          for (const f of files) dt.items.add(new File([new Uint8Array(f.bytes)], f.name, { type: "audio/wav" }));
          const on = document.elementFromPoint(p.x, p.y)!;
          const fire = (type: string) => on.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, clientX: p.x, clientY: p.y, shiftKey: shift }));
          fire("dragover");
          const mark = (window as any).__easysampler.rollPanel.roll.dropMark;
          const row = document.querySelector(".track-row.drop") !== null;
          fire("drop");
          return { mark, row };
        },
        { files, p, shift },
      );
      return held as { mark: { beat: number } | null; row: boolean };
    };
    const count = (n: number) => page.waitForFunction((n) => (window as any).__easysampler.rollPanel.track.notes.length === n, n, { timeout: 8_000 });

    check((await page.locator('select[aria-label="置く素材"]').count()) === 0 && (await clips()).length === 0, "a new audio track asks for no recording and is empty");
    await canvas.scrollIntoViewIfNeeded();

    // Beside the clips: only the position.
    let p = await at(2.03);
    if (phone) await page.touchscreen.tap(p.x, p.y);
    else await page.mouse.click(p.x, p.y);
    await page.waitForTimeout(300);
    const pos = await page.evaluate(() => (window as any).__easysampler.rollPanel.positionBeat as number);
    check((await clips()).length === 0 && near(pos, 2), "a click on the empty track puts nothing there: the position goes to the nearest line");

    // Two files onto the waveforms: at the grid line by the pointer, one after the other.
    const held = await drop([{ name: "a.wav", bytes: wav(0.5, 220) }, { name: "b.wav", bytes: wav(0.75, 330) }], await at(4.04));
    check(near(held.mark!.beat, 4) && held.row, "held over the waveforms, it shows where it would go");
    await count(2);
    let c = await clips();
    check(near(c[0].start, 4) && near(c[0].length, (0.5 * bpm) / 60) && near(c[1].start, c[0].start + c[0].length) && near(c[1].length, (0.75 * bpm) / 60), "two files dropped at beat 4: whole, one after the other");
    check((await page.evaluate(() => (window as any).__easysampler.rollPanel.roll.dropMark)) === null && (await page.locator(".track-row.drop").count()) === 0, "nothing is shown as held any more");
    check((await page.evaluate(() => (window as any).__easysampler.rollPanel.project.tracks.length)) === 2, "on the track there is, not on new ones");

    // Off the grid with Shift.
    await drop([{ name: "c.wav", bytes: wav(0.25, 440) }], await at(1.1), true);
    await count(3);
    check(Math.abs((await clips())[0].start - 1.1) < 0.03, "with Shift, exactly where it was let go of");

    // Onto the row: at the position.
    const row = (await page.locator(".track-row.selected .track-count").boundingBox())!;
    await page.locator(".track-row.selected").scrollIntoViewIfNeeded();
    const r = (await page.locator(".track-row.selected .track-count").boundingBox()) ?? row;
    await drop([{ name: "d.wav", bytes: wav(0.25, 550) }], { x: r.x + 3, y: r.y + r.height / 2 });
    await count(4);
    check((await clips()).some((n) => near(n.start, 2)), "onto the track's row: at the position");

    // From the list: dragged, then only pressed.
    await canvas.scrollIntoViewIfNeeded();
    const chip = page.locator(".clip-source", { hasText: "a.wav" });
    // (In the middle: the bar that follows the scroll covers the top.)
    await chip.evaluate((x) => x.scrollIntoView({ block: "center" }));
    const b = (await chip.boundingBox())!;
    // (Within a phone's width too.)
    const to = phone ? 3 : 7;
    p = await at(to + 0.02);
    check(p.y < (phone ? 844 : 1000), "the list and the waveforms are on the screen together");
    if (phone) {
      const cdp = await page.context().newCDPSession(page);
      const touch = (type: string, x?: number, y?: number) => cdp.send("Input.dispatchTouchEvent", { type: type as "touchStart", touchPoints: x === undefined ? [] : [{ x, y: y! }] });
      await touch("touchStart", b.x + 5, b.y + 5);
      for (let i = 1; i <= 8; i++) await touch("touchMove", b.x + 5 + ((p.x - b.x - 5) * i) / 8, b.y + 5 + ((p.y - b.y - 5) * i) / 8);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/clipdrop-phone.png` });
      await touch("touchEnd");
    } else {
      await page.mouse.move(b.x + 5, b.y + 5);
      await page.mouse.down();
      await page.mouse.move(p.x, p.y, { steps: 8 });
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/clipdrop.png` });
      await page.mouse.up();
    }
    await count(5);
    c = await clips();
    const a = c.find((n) => near(n.start, 4))!;
    check(c.some((n) => near(n.start, to) && n.material === a.material && near(n.length, a.length)), "a recording of the song's dragged from the list: where it was let go of, no second copy of it");
    if (phone) await chip.tap();
    else await chip.click();
    await count(6);
    check((await clips()).filter((n) => near(n.start, 2)).length === 2, "only pressed: at the position");
    await page.locator(".roll-tools button", { hasText: /^元に戻す$/ }).first().click();
    await count(5);
    check(true, "one step to undo");
    await chip.focus();
    await page.keyboard.press("Enter");
    await count(6);
    await page.locator(".roll-tools button", { hasText: /^元に戻す$/ }).first().click();
    await count(5);
    check(true, "Enter on it does the same, once");
    check((await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0, "nothing stands out of the page's width");

    // Kept: still there after a reload.
    await page.waitForTimeout(1200);
    await page.reload();
    await page.waitForFunction(() => (window as any).__easysampler?.rollPanel.project.tracks.some((t: any) => t.kind === "audio" && t.notes.length === 5), null, { timeout: 60_000 });
    check(true, "all five are there after a reload");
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
