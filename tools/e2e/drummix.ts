// ドラムを整える in the kit view (design.md 115): the drums alone are mixed — their kit, their volume, the kick's
// attack — no other track moves; the way back and forth; the same again on a second run; and with ドラムも整える off
// the song's own automatic mixing leaves them. On a computer's and a phone's page at once.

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
    await page.goto(server.resolvedUrls!.local[0]);
    await page.waitForFunction(() => {
      const r = (window as any).__easysampler?.rollPanel;
      return !!r?.project.tracks[0]?.instrument && r.options.some((o: any) => o.id === r.project.tracks[0].instrument);
    }, null, { timeout: 60_000 });
    const mix = page.locator(".kit-panel button", { hasText: /^ドラムを整える$/ });
    const back = page.locator(".kit-panel button", { hasText: /^(整える前に戻す|整えたあとの音にする)$/ });
    const said = page.locator(".drum-mix-said");
    const press = async () => {
      await mix.click();
      await page.waitForFunction(() => /^ドラムを整えました/.test(document.querySelector(".drum-mix-said")!.textContent!) && ![...document.querySelectorAll<HTMLButtonElement>(".kit-panel button")].find((b) => b.textContent === "ドラムを整える")!.disabled, null, { timeout: 120_000 });
    };
    await page.locator("[role=tab]", { hasText: /^ドラムキット/ }).click();
    await press();
    check(/曲に鳴っているドラムの音符がない/.test((await said.textContent())!), "with no drums in the song: the kit alone, and it says so");
    check(await back.isHidden(), "nothing changed: no way back is offered");

    await page.evaluate(() => {
      const r = (window as any).__easysampler.rollPanel;
      const first = r.project.tracks[0];
      let id = 1;
      const note = (pitch: number, start: number, length: number) => ({ id: id++, pitch, start, length, velocity: 0.85 });
      const beats = Array.from({ length: 16 }, (_, i) => i);
      const track = (name: string, extra: object) => ({ ...structuredClone(first), id: `e2e-${name}`, name, ...extra });
      r.project.tracks = [
        track("メロディ", { notes: beats.map((i) => note([72, 74, 76, 79, 77, 76, 74, 72][i % 8], i, 0.9)) }),
        track("ベース", { notes: beats.map((i) => note(36, i, 0.9)), instrument: "backing" }),
        track("ドラム", { kind: "drum", instrument: null, gain: 0.2, notes: beats.flatMap((i) => [note(36, i, 0.25), ...(i % 2 ? [note(38, i, 0.25)] : []), note(42, i + 0.5, 0.25)]) }),
      ];
      const snare = { key: 38, sample: null, name: "snare", gain: 0.2, balanced: 0.2, start: 0, end: 0, fade: 0.01, tune: 0, decay: 1, attackDb: 0, bright: 0, low: 0, drive: 0, drop: 0, res: 0, resNote: 45, resSec: 0.3, pan: 0, velTone: 0, vary: 0, reverse: false, tone: {} };
      r.updateKit((k: any) => (k.slots = [snare]));
      r.selected = 0;
      r.renderTracks();
      r.renderMix();
      r.reload();
    });
    const state = () =>
      page.evaluate(() => {
        const r = (window as any).__easysampler.rollPanel;
        const p = r.snapshot();
        return { drums: JSON.stringify(r.drumState()), others: JSON.stringify([p.tracks.slice(0, 2), p.masterFx, p.masterAuto]), db: 20 * Math.log10(p.tracks[2].gain), lead: 20 * Math.log10(p.tracks[0].gain), leadTone: p.tracks[0].fx.eq.toneDb ?? 0, sounds: JSON.stringify([p.kit.slots, p.tracks[2].fx]), snare: p.kit.slots.find((s: any) => s.key === 38).gain as number };
      });
    const was = await state();
    await press();
    const mixed = await state();
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/drummix${phone ? "-phone" : ""}.png` });
    check(mixed.others === was.others, "no other track, nor the master, moved");
    check(mixed.snare > 0.6 && mixed.snare < 1.6 && mixed.db > was.db + 3, `the quiet snare and the quiet drums were brought up (snare ×${mixed.snare}, drums ${was.db.toFixed(1)} → ${mixed.db.toFixed(1)} dB)`);
    await back.click();
    check((await state()).drums === was.drums, "back to the drums as they were");
    await back.click();
    check((await state()).drums === mixed.drums, "and forth to the drums as mixed");
    await press();
    const again = await state();
    check(Math.abs(again.db - mixed.db) < 0.05 && again.snare === mixed.snare, "a second run leaves them");
    await page.locator("select[aria-label=ドラムの前後]").selectOption("-4");
    await press();
    const low = await state();
    check(Math.abs(low.db - again.db + 4) < 0.05, `控えめ: ${(low.db - again.db).toFixed(2)} dB`);

    // The song's own run, the drums left out of it.
    await page.locator("[role=tab]", { hasText: /^ミックス/ }).click();
    await page.locator("input[aria-label=ドラムも整える]").uncheck();
    await page.locator("button", { hasText: /^まとめて自動ミックス$/ }).click();
    await page.waitForFunction(() => /^まとめて自動ミックスをしました/.test((window as any).__easysampler.rollPanel.info.textContent), null, { timeout: 200_000 });
    const whole = await state();
    // (The whole song may come down together, the melody with it: the drums stay where they were against it.)
    // (What 音色を整える put on the melody's volume keeps it as loud, its bell counted: not a move against the drums.)
    const against = whole.db - (whole.lead - whole.leadTone) - (low.db - low.lead);
    check(whole.sounds === low.sounds && Math.abs(against) < 0.05 && whole.others !== low.others, "まとめて自動ミックス with ドラムも整える off: the rest is mixed, the drums keep their sound and their place against the melody" + ` (${against.toFixed(2)} dB; the melody's bell ${whole.leadTone.toFixed(2)} dB; sounds ${whole.sounds === low.sounds})`);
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
