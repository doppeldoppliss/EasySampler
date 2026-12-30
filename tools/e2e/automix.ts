// The automatic mixing's regression test (design.md 53): a made-up song of four parts — a melody on the built-in
// piano, a bass and chords, a drum track with kicks — mixed by まとめて自動ミックス twice in the real page. The second
// run must leave what the first one set (the volumes, the automatic effects, the master), as a run done again by the
// user does; and what comes out must sit where the steps aim. Once each run brought the drums a dB further down
// (design.md 51), and nothing caught it.
// The kit too (design.md 65): a snare left far too quiet is brought to its place, the kick's attack goes on the kick's
// own hit, and the attack an earlier version put on the whole drum track comes off.
//
//   npm run e2e            (after the smoke test; a dev server on a free port, headless Chrome)

import { chromium } from "playwright-core";
import { createServer } from "vite";

const fail = (why: string): never => {
  console.error(`✗ ${why}`);
  process.exit(1);
};

const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: "error" });
await server.listen();
const url = server.resolvedUrls?.local[0];
if (!url) fail("the dev server did not start");

const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--autoplay-policy=no-user-gesture-required"] });
const errors: string[] = [];
try {
  const page = await browser.newPage();
  page.on("pageerror", (e) => errors.push(`page: ${e.message}`));
  // (tsx keeps function names with a helper the page does not have.)
  await page.addInitScript("window.__name = (f) => f;");
  await page.goto(url!);
  await page.waitForFunction(() => !!(window as unknown as { __easysampler?: unknown }).__easysampler, null, { timeout: 30_000 });
  // (The built-in piano is made after the page comes up: until its cut is offered, its tracks render silent.)
  await page.waitForFunction(
    () => {
      const { rollPanel: r } = (window as unknown as { __easysampler: { rollPanel: any } }).__easysampler;
      const first = r.project.tracks[0];
      return !!first?.instrument && (r.options as { id: string }[]).some((o) => o.id === first.instrument);
    },
    null,
    { timeout: 60_000 },
  );

  // The song: 16 bars at 120.
  const made = await page.evaluate(() => {
    const { rollPanel: r } = (window as unknown as { __easysampler: { rollPanel: any } }).__easysampler;
    const first = r.project.tracks[0];
    let id = 1;
    const note = (pitch: number, start: number, length: number, velocity = 0.85) => ({ id: id++, pitch, start, length, velocity });
    const bars = 16;
    const melody = Array.from({ length: bars * 4 }, (_, i) => note([72, 74, 76, 79, 77, 76, 74, 72][i % 8], i, 0.9));
    const roots = [48, 45, 41, 43];
    const bass = Array.from({ length: bars * 4 }, (_, i) => note(roots[Math.floor(i / 4) % 4] - 12, i, 0.9));
    const chords = Array.from({ length: bars }, (_, b) => [0, 4, 7].map((k) => note(roots[b % 4] + 12 + k, b * 4, 4, 0.7))).flat();
    const drums = Array.from({ length: bars * 4 }, (_, i) => [note(36, i, 0.25), ...(i % 2 ? [note(38, i, 0.25)] : []), note(42, i + 0.5, 0.25, 0.6)]).flat();
    const track = (name: string, extra: Record<string, unknown>) => ({ ...structuredClone(first), id: `e2e-${name}`, name, mute: false, solo: false, gain: 1, pan: 0, role: null, main: false, emphasis: false, volumeAuto: [], panAuto: [], ...extra });
    r.project.bpm = 120;
    r.project.tempos = [];
    r.project.masterAuto = [];
    r.project.tracks = [
      track("メロディ", { notes: melody }),
      track("ベース", { notes: bass, instrument: "backing" }),
      track("和音", { notes: chords }),
      track("ドラム", { notes: drums, kind: "drum", instrument: null }),
    ];
    // The kit: a snare 14 dB down (as a balance once set it: free to be set again); the drum track with the attack
    // an earlier version put on all of it.
    const snare = { key: 38, sample: null, name: "snare", gain: 0.2, balanced: 0.2, start: 0, end: 0, fade: 0.01, tune: 0, decay: 1, attackDb: 0, bright: 0, drive: 0, pan: 0, reverse: false, tone: {} };
    r.updateKit((k: { slots: unknown[] }) => (k.slots = [snare]));
    r.project.tracks[3].fx.transient = { on: true, auto: true, attackDb: 3, sustainDb: 0 };
    r.selected = 0;
    r.renderTracks();
    r.renderMix();
    r.reload();
    return r.roles();
  });
  if (made.join() !== "lead,bass,chords,drum") fail(`the parts were not read as meant: ${made.join(", ")}`);
  console.log(`✓ a song of four parts: ${made.join(", ")}`);

  const run = () =>
    page.evaluate(async () => {
      const { rollPanel: r } = (window as unknown as { __easysampler: { rollPanel: any } }).__easysampler;
      r.info.textContent = "";
      r.onAutoMixAll();
      const t0 = performance.now();
      while (!/^まとめて自動ミックスをしました/.test(r.info.textContent) && performance.now() - t0 < 300_000) await new Promise((resolve) => setTimeout(resolve, 250));
      const p = r.snapshot();
      return {
        said: r.info.textContent as string,
        seconds: (performance.now() - t0) / 1000,
        tracks: p.tracks.map((t: any) => ({ echo: t.fx.delay.on && t.fx.delay.auto ? t.fx.delay.mix : null, wide: t.fx.chorus.on && t.fx.chorus.auto ? t.fx.chorus.mix : null, thick: t.fx.clip.on && t.fx.clip.auto ? t.fx.clip.thresholdDb : null, name: t.name, db: 20 * Math.log10(t.gain), pan: t.pan, eq: t.fx.eq.on ? `${t.fx.eq.lowCutHz}/${t.fx.eq.midDb}@${Math.round(t.fx.eq.midHz)}` : "off", duck: t.fx.duck.on ? t.fx.duck.depthDb : 0, room: t.fx.reverb.on ? t.fx.reverb.mix : 0, attack: t.fx.transient.on ? t.fx.transient.attackDb : 0 })),
        kit: p.kit.slots.map((k: any) => `${k.key} ×${k.gain}${k.fx?.transient.on ? ` attack +${k.fx.transient.attackDb}${k.fx.transient.auto ? " (auto)" : ""}` : ""}`).join(", "),
        master: { eq: `cut ${p.masterFx.eq.lowCutHz}/${p.masterFx.eq.lowDb}@${p.masterFx.eq.lowHz}/${p.masterFx.eq.midDb}@${Math.round(p.masterFx.eq.midHz)}/${p.masterFx.eq.highDb}`, width: p.masterFx.width.on ? p.masterFx.width.side : 1, clip: p.masterFx.clip.on ? p.masterFx.clip.thresholdDb : null, finish: ["transient", "compressor", "saturation", "limiter"].map((g) => { const { on, auto, ...v } = p.masterFx[g]; return on ? `${g}${auto ? " auto" : ""} ${Object.values(v).join("/")}` : `${g} off`; }).join(", "), air: p.masterFx.air.on ? `${p.masterFx.air.amount}${p.masterFx.air.auto ? " auto" : ""}` : "off", line: `${p.masterAutoScenes ? "auto " : ""}${JSON.stringify(p.masterAuto)}` },
      };
    });
  // A solo left on: it says so and changes nothing.
  const soloed = await page.evaluate(async () => {
    const { rollPanel: r } = (window as unknown as { __easysampler: { rollPanel: any } }).__easysampler;
    const before = JSON.stringify(r.snapshot());
    r.project.tracks[1].solo = true;
    r.onAutoMixAll();
    await new Promise((resolve) => setTimeout(resolve, 500));
    r.project.tracks[1].solo = false;
    return { said: r.info.textContent as string, same: JSON.stringify(r.snapshot()) === before };
  });
  if (!/^ソロ/.test(soloed.said) || !/ベース/.test(soloed.said) || !soloed.same) fail(`with a solo on: "${soloed.said.slice(0, 200)}", unchanged: ${soloed.same}`);
  const once = await run();
  if (!/^まとめて自動ミックスをしました/.test(once.said)) fail(`the automatic mixing did not finish: "${once.said.slice(0, 200)}"`);
  console.log(`✓ まとめて自動ミックス ran (${once.seconds.toFixed(0)} s)`);

  // Where it aims: the melody the reference, the bass as loud as it, the chords under it; the kick's punch reached;
  // the song under full scale; nothing buried.
  const step = (label: string) => new RegExp(`\\d+\\. ${label}: ([^]*?)(?= \\d+\\. |$)`).exec(once.said)?.[1] ?? "";
  const diagnosis = step("診断");
  const whole = /曲全体 ([−-]?[\d.]+) LUFS・ピーク ([−-]?[\d.]+) dBTP、気になる点 (\d+) 件/.exec(diagnosis);
  if (!whole) fail(`no diagnosis at the end: "${diagnosis}"`);
  const [lufs, peak, points] = [Number(whole![1]), Number(whole![2]), Number(whole![3])];
  if (!(lufs > -30 && lufs < -5)) fail(`the song's loudness is off: ${lufs} LUFS`);
  if (!(peak <= 0)) fail(`the song goes over full scale: ${peak} dBTP`);
  const punch = step("キックの立ち上がり");
  const reached = /→ ([\d.]+) dB、目安 8 dB 以上/.exec(punch) ?? /立ち上がりは ([\d.]+) dB で、目安/.exec(punch);
  if (!reached || Number(reached[1]) < 8) fail(`the kick's punch was not brought to 8 dB (master EQ ${once.master.eq}): "${punch}"`);
  // The kit: the snare back up (at 20% it sat 14 dB under its place), the kick's attack on the kick alone.
  const snareGain = Number(/38 ×([\d.]+)/.exec(once.kit)?.[1]);
  if (!(snareGain > 0.6 && snareGain < 1.6)) fail(`the quiet snare was not brought to its place: ${once.kit} ("${step("キットの音量")}")`);
  const drumTrack = (once.tracks as { name: string; attack: number }[]).find((t) => t.name === "ドラム")!;
  if (drumTrack.attack !== 0) fail(`the attack on the whole drum track was left on: +${drumTrack.attack} dB`);
  if (/入れました/.test(punch) && !/36 ×[\d.]+ attack \+\d \(auto\)/.test(once.kit)) fail(`the kick's attack is not on the kick's own hit: ${once.kit}`);
  console.log(`✓ the kit: ${once.kit}`);
  // 広げる (design.md 82): a chorus on the chords (mono on their own), and on nothing that keeps the middle.
  const wideSaid = step("広がり\\(和音・伴奏\\)");
  if (!wideSaid) fail("the 広げる step said nothing");
  const widened = (once.tracks as { name: string; wide: number | null }[]).filter((t) => t.wide !== null);
  if (widened.map((t) => t.name).join() !== "和音") fail(`the chorus went on: ${widened.map((t) => t.name).join(", ") || "nothing"} (meant: the chords alone) — "${wideSaid}"`);
  if (!(widened[0].wide! >= 0.1 && widened[0].wide! <= 0.6)) fail(`the chorus amount is out of range: ${widened[0].wide}`);
  console.log(`✓ 広げる: ${widened.map((t) => `${t.name} chorus ${Math.round(t.wide! * 100)}%`).join(", ")}`);
  // The melody's delay (design.md 83): this melody is slow enough for a room, so it gets the room and no delay.
  // 場面の強弱 (design.md 86): in the run, after the mix; its line is the automatic one or there is none.
  const sceneSaid = step("強弱\\(場面\\)");
  if (!/線を引きました|線は引きませんでした/.test(sceneSaid)) fail(`the scene dynamics said: "${sceneSaid}"`);
  if (/線を引きました/.test(sceneSaid) !== once.master.line.startsWith("auto ")) fail(`the master volume line does not match what was said: ${once.master.line}`);
  console.log(`✓ 場面の強弱: ${/線を引きました/.test(sceneSaid) ? "a line drawn" : "no line (the scenes are of one thickness)"}`);
  // 高音を足す (design.md 117): it ran, and what is on the master is what it said.
  const airSaid = step("高音");
  if (!/「エア」を \d+% で入れました|目安の範囲です|入れていません/.test(airSaid)) fail(`the air step said: "${airSaid}"`);
  if (/で入れました/.test(airSaid) !== / auto$/.test(once.master.air)) fail(`the master's air (${once.master.air}) does not match what was said: "${airSaid}"`);
  console.log(`✓ 高音: air ${once.master.air} — ${airSaid.slice(0, 60)}`);
  // マスターを仕上げる (design.md 119): what it says it put on is on, marked its own, with the limiter last.
  const finishSaid = step("仕上げ");
  const pressSaid = step("音圧");
  for (const [g, word] of [["transient", "トランジェント: アタック"], ["compressor", "コンプ: \\d"], ["saturation", "サチュレーション\\(真空管\\): \\d"]])
    if (new RegExp(word).test(finishSaid) !== once.master.finish.includes(`${g} auto`)) fail(`the master's ${g} does not match what was said: ${once.master.finish} — "${finishSaid}"`);
  if (!/saturation auto/.test(once.master.finish) || !/limiter auto/.test(once.master.finish)) fail(`the master was not finished: ${once.master.finish} — "${finishSaid}" "${pressSaid}"`);
  console.log(`✓ 仕上げ: ${once.master.finish}`);
  const echoSaid = step("ディレイ\\(メロディ\\)");
  if (!echoSaid) fail("the delay step said nothing");
  const echoed = (once.tracks as { name: string; echo: number | null; room: number }[]).filter((t) => t.echo !== null);
  const lead = (once.tracks as { name: string; echo: number | null; room: number }[]).find((t) => t.name === "メロディ")!;
  if (echoed.some((t) => t.name !== "メロディ")) fail(`a delay went on a part that is not the melody: ${echoed.map((t) => t.name).join(", ")}`);
  if (lead.room && lead.echo !== null) fail("the melody got both a room and a delay");
  if (!lead.room && lead.echo === null) fail(`the melody got neither a room nor a delay: "${echoSaid}"`);
  console.log(`✓ the melody's space: ${lead.room ? `a room (${lead.room})` : `a delay at ${Math.round(lead.echo! * 100)}%`}`);
  // 厚み (design.md 81): the step ran, on the parts of notes only — never on the drum track.
  const thick = step("厚み");
  if (!thick) fail("the 厚み step said nothing");
  const rounded = (once.tracks as { name: string; thick: number | null }[]).filter((t) => t.thick !== null);
  if (rounded.some((t) => t.name === "ドラム")) fail("the drum track's peaks were rounded");
  console.log(`✓ 厚み: ${rounded.length ? rounded.map((t) => `${t.name} from ${t.thick} dBFS`).join(", ") : "no part stood far enough over its loudness"}`);
  const rows = await page.evaluate(() => {
    const d = [...document.querySelectorAll("details")].find((x) => /^診断の結果/.test(x.querySelector("summary")?.textContent ?? ""));
    return [...(d?.querySelectorAll("tr") ?? [])].slice(1).map((tr) => [...tr.children].map((c) => c.textContent ?? ""));
  });
  const said = await page.evaluate(() => {
    const d = [...document.querySelectorAll("details")].find((x) => /^診断の結果/.test(x.querySelector("summary")?.textContent ?? ""));
    return [...(d?.querySelectorAll("li") ?? [])].map((li) => (li.textContent ?? "").slice(0, 70));
  });
  const lufsOf = (name: string) => Number(rows.find((r) => r[0] === name)?.[2].replace("−", "-").replace(" LUFS", ""));
  const melody = lufsOf("メロディ"), bass = lufsOf("ベース"), chords = lufsOf("和音");
  if (!(Math.abs(bass - melody) < 1)) fail(`the bass is not as loud as the melody: ${bass} against ${melody} LUFS\n  ${rows.map((r) => r.join(" | ")).join("\n  ")}`);
  if (!(chords < melody - 2 && chords > melody - 8)) fail(`the chords are not a little under the melody: ${chords} against ${melody} LUFS`);
  const heard = rows.map((r) => ({ name: r[0], share: Number(/^([\d.]+)%/.exec(r[4])?.[1]) }));
  if (heard.some((h) => !(h.share >= 1.5))) fail(`a track is buried: ${heard.map((h) => `${h.name} ${h.share}%`).join(", ")}`);
  console.log(`✓ it lands where it aims: ${lufs} LUFS, peak ${peak} dBTP, kick ${reached![1]} dB, bass ${(bass - melody).toFixed(1)} and chords ${(chords - melody).toFixed(1)} dB from the melody, heard ${heard.map((h) => `${h.share}%`).join(" / ")}, ${points} point(s)${said.length ? `: ${said.join(" / ")}…` : ""}`);

  // Again: nothing moves.
  const twice = await run();
  const moved: string[] = [];
  type Row = { name: string; db: number; pan: number; eq: string; duck: number; room: number; attack: number; thick: number | null; wide: number | null; echo: number | null };
  (once.tracks as Row[]).forEach((a, i) => {
    const b = (twice.tracks as Row[])[i];
    if (Math.abs(a.db - b.db) > 0.05) moved.push(`${a.name} volume ${a.db.toFixed(2)} → ${b.db.toFixed(2)} dB`);
    for (const k of ["pan", "eq", "duck", "room", "attack", "thick", "wide", "echo"] as const) if (a[k] !== b[k]) moved.push(`${a.name} ${k} ${a[k]} → ${b[k]}`);
  });
  if (once.kit !== twice.kit) moved.push(`kit ${once.kit} → ${twice.kit}`);
  if (once.master.eq !== twice.master.eq) moved.push(`master EQ ${once.master.eq} → ${twice.master.eq}`);
  if (once.master.line !== twice.master.line) moved.push(`master volume line ${once.master.line} → ${twice.master.line}`);
  if (once.master.air !== twice.master.air) moved.push(`air ${once.master.air} → ${twice.master.air}`);
  if (once.master.finish !== twice.master.finish) moved.push(`the finish ${once.master.finish} → ${twice.master.finish}`);
  if (once.master.width !== twice.master.width) moved.push(`width ${once.master.width} → ${twice.master.width}`);
  if (Math.abs((once.master.clip ?? 0) - (twice.master.clip ?? 0)) > 0.25 || (once.master.clip === null) !== (twice.master.clip === null)) moved.push(`rounding ${once.master.clip} → ${twice.master.clip} dBFS`);
  if (moved.length) fail(`a second run changed what the first set:\n  ${moved.join("\n  ")}`);
  console.log("✓ a second run leaves it as it was");

  // 音色を整える (design.md 122), pressed by itself: the bell it puts on a track goes with a volume that makes up for it;
  // a second press changes nothing; the clean-up EQ takes both out; one turned by hand stays as the user has it.
  const tone = await page.evaluate(async () => {
    const { rollPanel: r } = (window as unknown as { __easysampler: { rollPanel: any } }).__easysampler;
    const now = () => r.project.tracks.map((t: any) => ({ name: t.name, eq: structuredClone(t.fx.eq), db: 20 * Math.log10(t.gain) }));
    const press = async (go: () => void) => {
      r.info.textContent = "";
      go();
      const t0 = performance.now();
      while ((!r.info.textContent || /ています…/.test(r.info.textContent)) && performance.now() - t0 < 60_000) await new Promise((resolve) => setTimeout(resolve, 100));
      return { said: r.info.textContent as string, tracks: now() };
    };
    const kept = r.project.tracks.map((t: any) => ({ fx: structuredClone(t.fx), gain: t.gain }));
    // (The chords without their low cut and thinned under 400 Hz by a filter: a hole at the source.)
    r.project.tracks[2].fx.filter = { ...r.project.tracks[2].fx.filter, on: true, type: "highpass", cutoffHz: 330, resonance: 0, lfoOctaves: 0 };
    const bare = await press(() => r.onAutoEq());
    const first = await press(() => r.onTone());
    const again = await press(() => r.onTone());
    // (One 元に戻す is the bell and its volume together; やり直す brings both back.)
    const steps = r.undoStack.length;
    const cleaned = await press(() => r.onAutoEq());
    const stepsTaken = r.undoStack.length - steps;
    r.undo();
    const undone = now();
    r.redo();
    // A fader moved while it measures: neither the bell nor its volume goes on that track.
    const at0 = first.tracks.findIndex((t: any) => t.eq.toneDb !== undefined);
    const moved = r.project.tracks[at0].gain;
    const measuring = press(() => r.onTone());
    r.project.tracks[at0].gain = moved * 0.9;
    const meanwhile = (await measuring).tracks[at0];
    const left = { bell: meanwhile.eq.toneDb, off: meanwhile.db - 20 * Math.log10(moved * 0.9) };
    r.project.tracks[at0].gain = moved;
    const second = await press(() => r.onTone());
    const at = second.tracks.findIndex((t: any) => t.eq.toneDb !== undefined);
    r.selected = Math.max(0, at);
    r.updateTrackFx((fx: any) => (fx.eq.mid2Db = 1.5));
    const own = await press(() => r.onTone());
    // (As it was, for what follows.)
    r.project.tracks.forEach((t: any, i: number) => ((t.fx = kept[i].fx), (t.gain = kept[i].gain)));
    r.selected = 0;
    return { bare, first, again, cleaned, own, at, stepsTaken, undone, left };
  });
  const toned = tone.first.tracks.filter((t: any) => t.eq.toneDb !== undefined);
  if (!toned.length || !/中域 2/.test(tone.first.said)) fail(`no bell was put on: "${tone.first.said}"`);
  if (toned.some((t: any) => t.name === "ドラム" || !t.eq.auto || Math.abs(t.eq.mid2Db) < 1 || Math.abs(t.eq.mid2Db) > 4)) fail(`a bell is out of place: ${JSON.stringify(toned)}`);
  tone.first.tracks.forEach((t: any, i: number) => {
    if (Math.abs(t.db - tone.bare.tracks[i].db - (t.eq.toneDb ?? 0)) > 0.01) fail(`the volume did not go with the bell: ${JSON.stringify([tone.bare.tracks[i], t])}`);
  });
  const eqOf = (t: any) => JSON.stringify(Object.entries(t.eq).sort()).replace(/(\.\d{6})\d+/g, "$1");
  const same = (a: any[], b: any[]) => a.every((t, i) => eqOf(t) === eqOf(b[i]) && Math.abs(t.db - b[i].db) < 0.01);
  if (!same(tone.first.tracks, tone.again.tracks)) fail(`a second press moved the tone: ${JSON.stringify([tone.first.tracks, tone.again.tracks])}`);
  if (!same(tone.bare.tracks, tone.cleaned.tracks)) fail(`トラックの EQ left a bell or its volume: ${JSON.stringify([tone.bare.tracks, tone.cleaned.tracks])}`);
  if (tone.stepsTaken !== 1 || !same(tone.first.tracks, tone.undone)) fail(`taking the bell out is not one step to undo: ${tone.stepsTaken} ${JSON.stringify([tone.first.tracks, tone.undone])}`);
  if (tone.left.bell !== undefined || Math.abs(tone.left.off) > 0.01) fail(`a fader moved meanwhile: ${JSON.stringify(tone.left)}`);
  const mine = tone.own.tracks[tone.at];
  if (mine.eq.auto || mine.eq.toneDb !== undefined || mine.eq.mid2Db !== 1.5) fail(`a bell turned by hand was not kept: ${JSON.stringify(mine)}`);
  console.log(`✓ 音色を整える: ${toned.map((t: any) => `${t.name} ${t.eq.mid2Db} dB at ${t.eq.mid2Hz} Hz, volume ${t.eq.toneDb.toFixed(1)}`).join(", ")} / the same again / out with its volume / the user's own kept`);

  // 高音を足す on the same song with its top taken off every track: air goes on, a second press leaves it, the user's own
  // amount is kept, and with the top back the automatic one comes off. Then the scenes: half the song on two tracks.
  const air = await page.evaluate(async () => {
    const { rollPanel: r } = (window as unknown as { __easysampler: { rollPanel: any } }).__easysampler;
    const press = async (go: () => void) => {
      r.info.textContent = "";
      go();
      const t0 = performance.now();
      while ((!r.info.textContent || /ています…/.test(r.info.textContent)) && performance.now() - t0 < 60_000) await new Promise((resolve) => setTimeout(resolve, 100));
      return { said: r.info.textContent as string, air: { ...r.project.masterFx.air } };
    };
    const dull = (on: boolean) => r.project.tracks.forEach((t: any) => (t.fx = { ...t.fx, filter: { ...t.fx.filter, on, type: "lowpass", cutoffHz: 4500, resonance: 0, lfoOctaves: 0 } }));
    dull(true);
    const first = await press(() => r.onAir());
    const again = await press(() => r.onAir());
    r.updateMasterFx((fx: any) => (fx.air.amount = 0.33));
    const own = await press(() => r.onAir());
    r.updateMasterFx((fx: any) => (fx.air = { on: true, auto: true, amount: 0.4 }), true);
    dull(false);
    const bright = await press(() => r.onAir());
    // (Bars 9–16: the chords and the drums rest.)
    for (const name of ["和音", "ドラム"]) { const t = r.project.tracks.find((x: any) => x.name === name); t.notes = t.notes.filter((n: any) => n.start < 32); }
    const scenes = await press(() => void r.autoDynamics());
    return { first, again, own, bright, scenes: { said: scenes.said, line: JSON.stringify(r.project.masterAuto) } };
  });
  if (!(air.first.air.on && air.first.air.auto && air.first.air.amount >= 0.2)) fail(`a dull song got no air: ${JSON.stringify(air.first)}`);
  if (JSON.stringify(air.first.air) !== JSON.stringify(air.again.air)) fail(`a second press moved the air: ${JSON.stringify(air.again)}`);
  if (air.own.air.auto || air.own.air.amount !== 0.33 || !/自分で入れてある/.test(air.own.said)) fail(`the user's own air was not kept: ${JSON.stringify(air.own)}`);
  if (air.bright.air.on) fail(`the automatic air stayed on a song with its top: ${JSON.stringify(air.bright)}`);
  console.log(`✓ 高音を足す: ${air.first.said.slice(0, 70)} / the user's own kept / off again when not needed`);
  if (!/線を引きました|線は引きませんでした/.test(air.scenes.said)) fail(`the scenes said: "${air.scenes.said}"`);
  console.log(`✓ the thin half: ${air.scenes.said.slice(0, 110)} ${air.scenes.line}`);

  // マスターを仕上げる by its own button (design.md 119): the user's own is kept, set again with 自分で入れた FX も整える, and
  // 仕上げ なし takes out what it had put in — each press one the user can undo.
  const finish = await page.evaluate(async () => {
    const { rollPanel: r } = (window as unknown as { __easysampler: { rollPanel: any } }).__easysampler;
    const press = async (end: RegExp) => {
      r.info.textContent = "";
      r.onFinish();
      const t0 = performance.now();
      while (!end.test(r.info.textContent) && performance.now() - t0 < 60_000) await new Promise((resolve) => setTimeout(resolve, 100));
      const { transient, compressor, saturation, limiter } = r.project.masterFx;
      return { said: r.info.textContent as string, fx: structuredClone({ transient, compressor, saturation, limiter }) };
    };
    const limited = /リミッター: |リミッターは自分で|リミッターだけでは/;
    r.updateMasterFx((fx: any) => { fx.saturation = { on: true, drive: 0.4, mix: 0.5 }; fx.limiter = { on: true, gainDb: 6, ceilingDb: -2, releaseMs: 50 }; });
    const own = await press(limited);
    r.tidyOwnBox.checked = true;
    const tidied = await press(limited);
    r.tidyOwnBox.checked = false;
    r.project.finish = "off";
    const off = await press(/「仕上げ」が「なし」/);
    return { own, tidied, off };
  });
  if (finish.own.fx.saturation.drive !== 0.4 || finish.own.fx.limiter.gainDb !== 6 || !/自分で入れてあるサチュレーション/.test(finish.own.said)) fail(`the user's own on the master was not kept: ${JSON.stringify(finish.own)}`);
  if (!finish.tidied.fx.saturation.auto || !finish.tidied.fx.limiter.auto) fail(`整える did not set the user's own again: ${JSON.stringify(finish.tidied)}`);
  if (Object.values(finish.off.fx).some((g: any) => g.on)) fail(`仕上げ なし left something on: ${JSON.stringify(finish.off)}`);
  console.log(`✓ マスターを仕上げる: the user's own kept / set again when asked / off with なし — ${finish.tidied.said.slice(0, 120)}`);

  if (errors.length) fail(`errors were thrown:\n  ${errors.join("\n  ")}`);
  console.log("✓ no errors in the page or the workers");
} finally {
  await browser.close();
  await server.close();
}
