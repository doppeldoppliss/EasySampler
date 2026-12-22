// The kit sets in the real page (design.md 99, 100): a set is chosen first and the drums are written after — each
// drum the song comes to strike must be the set's, with all its strengths and takes, and still be after a reload.
// (Once a set changed only the drums there were when it was chosen, and a tom added later played the plain one.)

import { chromium } from "playwright-core";
import { createServer } from "vite";

const errors: string[] = [];
const check = (ok: boolean, what: string) => {
  if (!ok) throw new Error(what);
  console.log(`✓ ${what}`);
};
const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: "error" });
await server.listen();
const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--autoplay-policy=no-user-gesture-required"] });
let failed = "";
try {
  // (A phone's width: what is too wide for it shows.)
  const page = await (await browser.newContext({ viewport: { width: 390, height: 1400 } })).newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.addInitScript("window.__name = (f) => f;");
  const open = async () => {
    await page.waitForFunction(() => (window as any).__easysampler?.rollPanel.options.length >= 1, null, { timeout: 60_000 });
    await page.waitForTimeout(1000);
    // What the engine is given for each key: how many hits (strengths × takes).
    await page.evaluate(() => {
      const { client } = (window as any).__easysampler;
      const hits: Record<string, number> = ((window as any).__hits = {});
      const set = client.setSample.bind(client);
      client.setSample = (id: string, s: any) => {
        hits[id] = s ? s.hits.flat().length : 0;
        set(id, s);
      };
    });
    await page.locator("[role=tab]", { hasText: /^ドラムキット/ }).first().click();
  };
  const shown = () => page.locator("select.kit-set").evaluate((s) => (s as HTMLSelectElement).selectedOptions[0].value);
  const row = (key: string) => page.locator(".kit-row", { has: page.locator(".kit-key", { hasText: new RegExp(`^${key}$`) }) });
  const kind = (key: string) => row(key).locator(".kit-type").inputValue();
  const hits = (key: number) => page.evaluate((k) => (window as any).__hits[`kit:${k}`] as number, key);
  const strike = (keys: number[]) =>
    page.evaluate((keys) => {
      const p = (window as any).__easysampler.rollPanel;
      let t = p.project.tracks.find((x: any) => x.id === "e2eDrums");
      if (!t) p.project.tracks.push((t = { ...structuredClone(p.project.tracks[0]), id: "e2eDrums", name: "ドラム", kind: "drum", notes: [] }));
      for (const pitch of keys) t.notes.push({ id: 90000 + t.notes.length, start: t.notes.length, length: 0.2, pitch, velocity: 0.8 });
      // (The song given to the engine again, as after any edit of the notes: the hits must follow from that alone.)
      p.reload();
      const made = keys.map((k) => (window as any).__hits[`kit:${k}`] as number);
      p.onKitChange();
      return made;
    }, keys);

  await page.goto(server.resolvedUrls!.local[0]);
  await open();
  const t0 = Date.now();
  await page.locator("select.kit-set").selectOption("real");
  await shown();
  console.log(`  (choosing a set: ${Date.now() - t0} ms)`);
  check((await shown()) === "real" && (await page.evaluate(() => (window as any).__easysampler.rollPanel.kit.slots.length)) === 0, "a set is chosen, and no drum counts as changed by hand for it");
  check((await hits(38)) === 12 && (await hits(41)) === 1, "the drums tried out have all their hits, one the song does not strike only one");
  check((await strike([36, 41, 63, 53])).join() === "12,12,12,3", "struck, they get the rest");
  check((await kind("F2")) === "real" && (await kind("D#4")) === "own" && (await kind("F3")) === "bell", "a low tom, a conga and a ride bell written after the set are the set's");
  check((await shown()) === "real", "and the set is still the one shown");
  // A row added by hand; one drum changed; the set's sound back.
  await page.locator("select[aria-label='鍵を追加']").selectOption("55");
  check((await kind("G3")) === "realSplash", "a key added in the kit view is the set's");
  await row("F2").locator(".kit-type").selectOption("808");
  check((await shown()) === "", "one drum of another kind: no set is shown");
  await row("F2").locator("button", { hasText: "×" }).click();
  check((await kind("F2")) === "real" && (await shown()) === "real", "its × goes back to the set's sound");
  await page.evaluate(() => (window as any).__easysampler.rollPanel.flush());
  await page.waitForTimeout(800);
  await page.reload();
  await open();
  await strike([43, 76]);
  check((await shown()) === "real" && (await kind("G2")) === "real" && (await kind("E5")) === "own", "after a reload, drums written then are the set's too");
  await page.locator("select.kit-set").selectOption("808");
  await page.locator("button", { hasText: "セットを元に戻す" }).click();
  check((await shown()) === "real" && (await kind("G2")) === "real", "セットを元に戻す brings the set before back, for every drum");
  await page.locator("select.kit-set").selectOption("standard");
  check(!(await page.evaluate(() => "base" in (window as any).__easysampler.rollPanel.kit)) && (await kind("G2")) === "standard", "標準 leaves nothing of a set");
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
