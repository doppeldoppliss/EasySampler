// The song's BPM and bars fitted to a recording in the real page (design.md 113): a song whose tempo and first bar are
// known, two bar heads pointed at a little off, then one far away — every bar's head must be on the grid's bar line,
// and a line spoken over the song must still be where it was over it.

import { chromium } from "playwright-core";
import { createServer } from "vite";
import { encodeWavBytes } from "../../src/audio/wav";

const SHOTS = process.argv[2];
const errors: string[] = [];
const RATE = 44100;
/** Where the first bar's head is in the recording (seconds), and how many bars there are. */
const INTRO = 3.2;
const BARS = 40;
const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: "error" });
await server.listen();
const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--autoplay-policy=no-user-gesture-required"] });
let failed = "";
try {
  const run = async (phone: boolean) => {
    const BPM = phone ? 130.73 : 131;
    const check = (ok: boolean, what: string) => {
      if (!ok) throw new Error(`${phone ? "phone" : "computer"}: ${what}`);
      console.log(`✓ ${phone ? "phone" : "computer"}: ${what}`);
    };
    const barSec = 240 / BPM;
    const head = (bar: number) => INTRO + bar * barSec;
    // A pad and a bass all along, a struck sound on every beat, the bar's head the loudest.
    let seed = 7;
    const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
    const x = new Float32Array(Math.round((INTRO + BARS * barSec) * RATE));
    for (let i = 0; i < x.length; i++) x[i] = 0.2 * Math.sin((2 * Math.PI * 55 * i) / RATE) + 0.05 * Math.sin((2 * Math.PI * 330 * i) / RATE);
    for (let b = 0; b < BARS * 4; b++) {
      const from = Math.round((INTRO + (b * 60) / BPM) * RATE);
      for (let i = 0; i < 0.12 * RATE && from + i < x.length; i++) x[from + i] += (b % 4 ? 0.2 : 0.45) * noise() * Math.exp(-i / 1500);
    }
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
    const place = async (button: string, name: string, samples: Float32Array) => {
      const chooser = page.waitForEvent("filechooser");
      await page.locator("button", { hasText: button }).click();
      await (await chooser).setFiles({ name, mimeType: "audio/wav", buffer: Buffer.from(encodeWavBytes([samples], RATE)) });
      await page.waitForFunction(() => (window as any).__easysampler.rollPanel.track.notes.length === 1, null, { timeout: 10_000 });
    };
    /** The clips' places (seconds), and the tempo. */
    const state = () =>
      page.evaluate(() => {
        const p = (window as any).__easysampler.rollPanel;
        const { bpm, tracks } = p.project;
        const at = (t: any) => t.notes.map((n: any) => ({ start: (n.start * 60) / bpm, sec: (n.length * 60) / bpm, offset: n.clip.offset }))[0] as { start: number; sec: number; offset: number };
        const audio = tracks.filter((t: any) => t.kind === "audio");
        return { bpm: bpm as number, song: at(audio[0]), voice: at(audio[1]), info: p.info.textContent as string, lead: tracks[0].notes.length as number };
      });
    /** The position put at a place of the recording (seconds), as a click on its waveform does. */
    const go = (sec: number) =>
      page.evaluate((sec) => {
        const p = (window as any).__easysampler.rollPanel;
        const { bpm, tracks } = p.project;
        const n = tracks.find((t: any) => t.kind === "audio").notes[0];
        const beat = n.start + ((sec - n.clip.offset) * bpm) / 60;
        p.roll.show(beat);
        p.roll.onCursor(beat);
      }, sec);
    const pin = (n: number) => page.locator(".fit-row button", { hasText: n === 1 ? "①" : "②" }).click();
    const apply = page.locator(".fit-row button.primary");
    const says = () => page.locator(".fit-row strong").innerText();
    /** How far each bar's head is from the grid's bar line (ms): the first and the last. */
    const off = async () => {
      const s = await state();
      const bar = 240 / s.bpm;
      return [0, BARS - 1].map((b) => {
        const at = s.song.start + head(b) - s.song.offset;
        return Math.abs(at - Math.round(at / bar) * bar) * 1000;
      });
    };

    await place("＋ 原曲・伴奏を置く", "song.wav", x);
    await page.locator("button", { hasText: "＋ 音声トラックを追加" }).click();
    await page.evaluate(() => (window as any).__easysampler.rollPanel.roll.onCursor(24));
    await place("ファイルを置く", "voice.wav", x.slice(0, RATE));
    const was = await state();

    // A BPM typed in (design.md 114): the recordings as long as they were, on the beats they were on; and as drawn.
    const bpm = page.locator('input[aria-label="BPM"]');
    const beatOfVoice = () => page.evaluate(() => (window as any).__easysampler.rollPanel.roll.notes[0] as { start: number; length: number });
    const beats = await beatOfVoice();
    await bpm.fill(String(was.bpm * 1.5));
    await page.keyboard.press("Enter");
    const typed = await state();
    const shown = await beatOfVoice();
    check(typed.bpm === was.bpm * 1.5 && Math.abs(typed.song.sec - was.song.sec) < 1e-6 && Math.abs(typed.voice.sec - was.voice.sec) < 1e-6, "a faster BPM typed in cuts nothing off the recordings");
    check(shown.start === beats.start && Math.abs(shown.length - beats.length * 1.5) < 1e-6, "they start on the beats they did, and are drawn so");
    await page.locator(".roll-tools button", { hasText: /^元に戻す$/ }).first().click();
    check(JSON.stringify(await state().then(({ info: _, ...s }) => s)) === JSON.stringify((({ info: _, ...s }) => s)(was)), "one step to undo");

    await page.locator("button", { hasText: "BPM と小節を原曲に合わせる" }).click();
    check(await page.locator(".fit-row button", { hasText: "②" }).isDisabled(), "② waits for ①");
    // (A hand's precision: some hundredths off.)
    await go(head(0) + 0.012);
    await pin(1);
    check((await apply.innerText()) === "位置だけ合わせる", "with ① alone, the place alone can be fitted");
    await go(head(4) - 0.017);
    await pin(2);
    const bars = await page.locator(".fit-row input[type=number]").evaluateAll((xs) => xs.map((q) => Number((q as HTMLInputElement).value)));
    check(bars[1] - bars[0] === 4, `the bars between are counted from the tempo there is (${bars.join(" → ")})`);
    check((await says()).startsWith(phone ? "130." : "131 BPM") && Math.abs(parseFloat(await says()) - BPM) < 0.06, `the tempo they make is said: ${await says()}`);
    if (SHOTS) {
      await page.locator(".fit-row").evaluate((r) => r.scrollIntoView({ block: "center" }));
      await page.screenshot({ path: `${SHOTS}/fit${phone ? "-phone" : ""}.png` });
    }
    await apply.click();
    let now = await state();
    // (A second fit that comes to the same is no step to undo.)
    const first = now.bpm;
    check(Math.abs(now.bpm - BPM) < 0.06 && (await off())[0] < 2, `fitted: ${now.info}`);
    check(Math.abs(now.voice.start - now.song.start - (was.voice.start - was.song.start)) < 1e-6 && Math.abs(now.voice.sec - was.voice.sec) < 1e-6 && Math.abs(now.song.sec - was.song.sec) < 1e-6 && now.song.offset === 0, "the line over the song is where it was over it, and nothing is cut");

    // ② again, far away: what four bars could not tell.
    await go(head(BARS - 1) + 0.01);
    await pin(2);
    if (phone) {
      check((await says()).startsWith("130.7"), `from ${BARS - 1} bars, the tempo as it is: ${await says()}`);
      await apply.click();
    }
    const left = await off();
    check(left.every((ms) => ms < 2.5), `the first and the last bar's heads are on the bar lines (${left.map((v) => v.toFixed(1)).join(" and ")} ms off)`);
    if (SHOTS) {
      await go(head(BARS - 2));
      await page.locator(".piano-roll-canvas").screenshot({ path: `${SHOTS}/fitted${phone ? "-phone" : ""}.png` });
    }
    check((await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0, "nothing stands out of the page's width");

    // Back, one step for each time.
    const steps = (await state()).bpm === first ? 1 : 2;
    for (let i = 0; i < steps; i++) await page.locator(".roll-tools button", { hasText: /^元に戻す$/ }).first().click();
    now = await state();
    check(now.bpm === was.bpm && Math.abs(now.song.start - was.song.start) < 1e-9 && Math.abs(now.voice.start - was.voice.start) < 1e-9 && (await page.locator(".fit-row button", { hasText: "②" }).isDisabled()), "undone: as it was, the places pointed at gone");

    // A bar that would push the spoken line out of the song: refused, said why. The song itself may lose its beginning.
    await go(head(8));
    await pin(1);
    await page.locator('input[aria-label="① は何小節目の頭か"]').fill("1");
    await page.keyboard.press("Enter");
    await apply.click();
    now = await state();
    check(now.info.includes("曲の頭より前に出ます") && Math.abs(now.voice.start - was.voice.start) < 1e-9, "a bar that would push the line out of the song is refused");
    await go(head(0));
    await pin(1);
    await page.locator('input[aria-label="① は何小節目の頭か"]').fill("1");
    await page.keyboard.press("Enter");
    await apply.click();
    now = await state();
    check(now.bpm === was.bpm && now.song.start === 0 && Math.abs(now.song.offset - INTRO) < 0.002 && now.info.includes("切り詰めました"), "the first bar at the song's start, the tempo as it was: the song's beginning is cut, and it is said");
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
