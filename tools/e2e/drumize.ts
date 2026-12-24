// ドラム化 (design.md 116) on the page: a track's cut struck like a drum — the kind sets the knobs, the hand moves them,
// the cut stays as it is; what is heard through the page's own audio thread changes with it, and is back as it was with
// しない; undone and redone; kept over a reload; not offered where no cut plays. On a computer's and a phone's page at once.

import { chromium } from "playwright-core";
import { createServer } from "vite";

const SHOTS = process.argv[2];
const errors: string[] = [];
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
    const page = await (await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width: 1280, height: 900 } })).newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });
    await page.addInitScript("window.__name = (f) => f;");
    const open = async () => {
      await page.goto(server.resolvedUrls!.local[0]);
      await page.waitForFunction(() => {
        const r = (window as any).__easysampler?.rollPanel;
        return !!r?.project.tracks[0]?.instrument && r.options.some((o: any) => o.id === r.project.tracks[0].instrument);
      }, null, { timeout: 60_000 });
      await page.locator("[role=tab]", { hasText: /^曲/ }).click();
    };
    await open();
    const kind = page.locator("select[aria-label=ドラム化]");
    const amount = page.locator("input[aria-label=ドラム化のかかり具合]");
    const back = page.locator("button", { hasText: /^この種類の値に戻す$/ });
    const knob = (k: string) => page.locator(`[data-drumize=${k}]`);
    const track = () => page.evaluate(() => (window as any).__easysampler.rollPanel.snapshot().tracks[0].drumize);
    const cut = () => page.evaluate(() => JSON.stringify((window as any).__easysampler.rollPanel.options));
    const set = (l: ReturnType<typeof knob>, v: number) =>
      l.evaluate((e: HTMLInputElement, value) => {
        e.value = String(value);
        e.dispatchEvent(new Event("input", { bubbles: true }));
        e.dispatchEvent(new Event("change", { bubbles: true }));
      }, v);
    // What the audio thread plays for a key of the keyboard: the loudest it gets in the lows (45–75 Hz: the kick's body)
    // and elsewhere (200 Hz–4 kHz: the voice), dB; and how loud it still is held for 0.9 s.
    const heard = () =>
      page.evaluate(async () => {
        const { client, rollPanel } = (window as any).__easysampler;
        const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
        client.unlock();
        await wait(700);
        const a: AnalyserNode = client.analyser;
        const smooth = a.smoothingTimeConstant;
        a.smoothingTimeConstant = 0;
        const bins = new Float32Array(a.frequencyBinCount);
        const hz = a.context.sampleRate / a.fftSize;
        const top = (lo: number, hi: number) => {
          let m = -200;
          for (let i = Math.floor(lo / hz); i <= hi / hz; i++) m = Math.max(m, bins[i]);
          return m;
        };
        const note = Math.round(rollPanel.options.find((o: any) => o.id === rollPanel.project.tracks[0].instrument).root ?? 60);
        client.noteOn(note, 1);
        let low = -200;
        let voice = -200;
        for (let i = 0; i < 12; i++) {
          await wait(25);
          a.getFloatFrequencyData(bins);
          low = Math.max(low, top(45, 75));
          voice = Math.max(voice, top(200, 4000));
        }
        await wait(700);
        a.getFloatFrequencyData(bins);
        const held = top(45, 4000);
        client.noteOff(note);
        a.smoothingTimeConstant = smooth;
        return { low, voice, held };
      });

    check((await kind.inputValue()) === "" && (await amount.isHidden()) && (await track()) === null, "off to begin with: only the choice is shown");
    const cuts = await cut();
    const plain = await heard();
    await kind.selectOption("kick");
    const kick = await track();
    check(kick?.kind === "kick" && kick.amount === 1 && kick.body === 0.8, "キック sets the knobs");
    check((await amount.isVisible()) && (await back.isHidden()), "the amount is there; nothing to put back");
    const struck = await heard();
    const says = (h: typeof plain) => `lows ${h.low.toFixed(0)}, voice ${h.voice.toFixed(0)}, held ${h.held.toFixed(0)} dB`;
    check(struck.low > plain.low + 12, `the keyboard plays a kick's lows (${says(plain)} → ${says(struck)})`);
    check(struck.voice > struck.low - 40 && struck.held < plain.held - 25, "with the voice still in it, and it dies away though the key is held");

    await page.locator(".drumize-knobs > summary").click();
    check((await knob("body").inputValue()) === "0.8" && (await knob("onset").isChecked()), "the knobs, open: as the kick set them");
    if (SHOTS) {
      await page.locator(".track-drumize").scrollIntoViewIfNeeded();
      await page.locator(".track-drumize").screenshot({ path: `${SHOTS}/drumize${phone ? "-phone" : ""}.png` });
    }
    await set(knob("body"), 0);
    await set(knob("lp"), 1000);
    check((await track()).body === 0 && (await track()).lp === 20000, "a level and a frequency moved by hand");
    const noBody = await heard();
    check(noBody.low < struck.low - 10, `without its body the lows are gone (${says(noBody)})`);
    check(await back.isVisible(), "and a way back to the kick's");
    await back.click();
    check(JSON.stringify(await track()) === JSON.stringify(kick), "which puts them all back");
    await set(amount, 0.5);
    await kind.selectOption("tom");
    const tom = await track();
    check(tom.kind === "tom" && tom.amount === 0.5 && tom.bodyFollow === true, "another kind keeps the amount");
    await page.evaluate(() => (window as any).__easysampler.rollPanel.undo());
    check((await track()).kind === "kick" && (await kind.inputValue()) === "kick", "undone");
    await page.evaluate(() => (window as any).__easysampler.rollPanel.redo());
    check((await kind.inputValue()) === "tom", "redone");
    check((await cut()) === cuts, "the cuts are as they were");

    await page.waitForTimeout(700);
    await open();
    check(JSON.stringify(await track()) === JSON.stringify(tom) && (await kind.inputValue()) === "tom", "kept over a reload");
    await kind.selectOption("");
    const again = await heard();
    check((await track()) === null && again.low < struck.low - 10 && again.held > struck.held + 20, `しない: the cut as it was (${says(again)})`);

    // Where no cut plays there is nothing to strike.
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(wide <= 0, "nothing wider than the screen");
    await page.evaluate(() => {
      const r = (window as any).__easysampler.rollPanel;
      r.project.tracks[0].instrument = "backing";
      r.renderTracks();
      r.showFades();
    });
    check(await kind.isHidden(), "not on the 簡易シンセ");
  };
  const done = await Promise.allSettled([run(false), run(true)]);
  failed = done.flatMap((d) => (d.status === "rejected" ? [String(d.reason?.message ?? d.reason)] : [])).join("\n");
  if (errors.length) failed += `\nerrors: ${errors.join("\n")}`;
} finally {
  await browser.close();
  await server.close();
}
if (failed.trim()) {
  console.error(`✗ ${failed}`);
  process.exit(1);
}
console.log("✓ no errors in the page");
process.exit(0);
