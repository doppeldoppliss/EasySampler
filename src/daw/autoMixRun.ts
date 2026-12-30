// The automatic mixing as the page runs it (design.md 36–38): the steps that render and measure — the master EQ
// toward a target, the volumes, the clean-up EQ, the one-shot run of all of them, the diagnosis — wired to the
// song panel's buttons. What they decide from the measurements is in autoMix.ts and fx/balance.ts; this file
// gathers the measurements (off the page, side by side) and applies the results through the panel.

import { DEFAULT_FX, type FxSettings } from "../instrument/types";
import { BAND_HZ, fitBalance, nearestStyle, topOf, type BalanceChoice, type BalanceStyle } from "../fx/balance";
import { SHAPERS } from "../fx/finish";
import { sourceTone, toneEq, TONE_NEAR_DB } from "../fx/tone";
import type { AutoPoint } from "../song/player";
import type { RollPanel } from "../ui/rollPanel";
import { AIR_FROM_DB, AIR_STEPS, airFor, balanceGains, drumGains, EMPHASIS_DB, cleanEq, lowCutFor, madeByAuto, maskingDip, PUNCH_DB, PUNCH_STEPS, punchAttack, withoutEq, bareForClip, THICK, THICK_OVER_DB, thickClip, thickenable, withoutLaterAutos, bareTrack, chorusMixFor, WIDE, WIDE_NEAR_DB, WIDE_REF_MIX, wideChorus, widenable, withoutAutoChorus, bareForEcho, ECHO, echoable, echoDelay, echoMixFor, medianLength, withoutAutoDelay, toneLimits, withoutTone } from "./autoMix";
import { KICK_KEYS } from "../song/player";
import { songEnd, type RenderedSong, type RenderTrack } from "./songRender";
import { BACKING, beatsToSec, MAX_TRACK_GAIN, roomOf, soloOf, tempoMapSec, withHarmony, type Tempo } from "./model";
import { exchanged, MixKeeper, type MixInput } from "./mixKeep";
import { POOL, renderOff, type RenderMeasure } from "./renderClient";
import type { MeasureAsk } from "./measureSong";
import { audibility } from "../audio/ear";
import { buriedPoints, heardCell } from "./buried";
import { drumKeysText } from "./drumGuess";
import { baseFor, ensureSlot, shapingKey, slotFor, type Kit } from "./kit";
import { hitLevelDb, kitBalance, kitTargetDb, type BalanceItem } from "./kitBalance";
import { drumName } from "../song/parts";
import { ROLE_NAMES } from "./roles";

type Snapshot = ReturnType<RollPanel["snapshot"]>;

/**
 * 広がりを寄せる: the side against the mid over 400 Hz it aims for (dB), the most the side is raised (×), the side
 * under which a mix is taken for mono (nothing to raise), and from where up the master's ステレオ幅 works (the lows
 * keep to the middle, as finished songs have them). And how wide the whole may end (the side against the mid over
 * all of it, dB): −8.5 dB is a correlation of about 0.75, the low end of finished mixes (0.66–0.92 measured) — past it
 * a song begins to thin on one speaker. (At 150% at most, a real song whose six melodies sit in the middle stopped
 * 3 dB short; 180% reaches it.)
 */
const WIDTH_SIDE_DB = -6.5;
const WIDTH_MOST = 1.8;
const WIDTH_MONO_DB = -20;
const WIDTH_WHOLE_MOST_DB = -8.5;
export const WIDTH_FROM_HZ = 400;

/**
 * The master's ステレオ幅 (the side's gain) for a mix with this much side over 400 Hz (`sideUpDb`) and over all of it
 * (`sideDb`; the raise is taken as all of it, the side under 400 Hz being little): null when it is wide enough, 0
 * when it is as good as mono.
 */
export function widthFor(sideUpDb: number, sideDb = -Infinity): number | null {
  if (!(sideUpDb > WIDTH_MONO_DB)) return 0;
  const gain = Math.min(10 ** ((WIDTH_SIDE_DB - sideUpDb) / 20), 10 ** ((WIDTH_WHOLE_MOST_DB - sideDb) / 20));
  if (gain < 1.05) return null;
  return Math.round(Math.min(WIDTH_MOST, gain) * 20) / 20;
}

/** 密度を上げる: the peak over the loudness it aims for (dB), and how far under the highest peak the rounding may start at most. */
const DENSITY_PLR = 12;
const DENSITY_MAX_DB = 5;

export interface AutoMixDeps {
  rollPanel: RollPanel;
  /** The rate the song is rendered at (the engine's). */
  sampleRate: () => number;
  /** The song's tracks as a render takes them (all, or one alone with what its sidechain needs). */
  songTracks: (project: Snapshot, only: string | null, range: { startSec: number; lengthSec: number } | null) => RenderTrack[];
  /** The hit a project's kit plays on a GM key (made for the asking when the kit is not the page's own). */
  drumHit: (project: Snapshot, key: number) => Float32Array[] | null;
  renderLine: (points: Snapshot["masterAuto"], tempo: Tempo, range: { startSec: number; lengthSec: number } | null) => AutoPoint[];
  /** One render-heavy job at a time, shared with the export. */
  lock: { busy: boolean };
}

/** The kick's attack the automatic mixing put on a kit's hits (design.md 65), taken off: the kit as measured without it. */
function withoutAutoAttack(kit: Kit): boolean {
  let any = false;
  for (const slot of kit.slots) {
    if (!slot.fx?.transient.auto) continue;
    slot.fx.transient = { ...DEFAULT_FX.transient };
    any = true;
  }
  return any;
}

/** Wires the panel's automatic-mixing buttons. */
export function installAutoMix(deps: AutoMixDeps): void {
  const { rollPanel, songTracks, renderLine, lock } = deps;

  const BUSY = "ほかの書き出しや計測の途中です。終わってからもう一度押してください。";
  /** A step by its own button: said when it has to wait, and when it stops half-way (the browser out of memory, say). */
  /**
   * The tracks as 音量を合わせる measured them in this run, for 音色を整える after it: what they were (but their volume),
   * and their bands. (Not past the run: a cut's own settings may be changed after it, and do not show in the track.)
   */
  let levelled: { of: string; gain: number; bands: number[]; frames: number }[] = [];
  const start = (step: () => Promise<void>, say: (text: string) => void = (text) => (rollPanel.info.textContent = text)): void => {
    if (lock.busy) return say(BUSY);
    levelled = [];
    mixes.during(step).finally(() => (levelled = [])).catch((error: unknown) => say(`途中で止まりました: ${error instanceof Error ? error.message : error}。もう一度押してみてください。`));
  };

  /** The song's own mix, kept while a run lasts: the steps that only try masters do not play the tracks again. */
  const mixes = new MixKeeper(renderOff, POOL);
  const mixInput = (project: Snapshot): MixInput => ({ sampleRate: deps.sampleRate(), bpm: project.bpm, tracks: songTracks(project, null, null), room: roomOf(project), tempoMap: tempoMapSec(project) });

  /** What the master is brought toward (参照曲: its own bands; without one loaded, the standard style). */
  const targetOf = (style: BalanceChoice): BalanceStyle | readonly number[] => (style === "reference" ? (rollPanel.reference?.bands ?? "standard") : style);

  /**
   * 音域のバランス: the song rendered without the master (offline, as the WAV would be), its long-term spectrum
   * measured, and the master EQ set toward the style's target (design.md 35).
   */
  async function balanceMaster(style: BalanceChoice): Promise<void> {
    if (lock.busy) return;
    const project = rollPanel.snapshot();
    if (!project.tracks.some((t) => t.notes.length)) {
      rollPanel.balanceSays("測る音符がありません。");
      return;
    }
    lock.busy = true;
    try {
      const rate = deps.sampleRate();
      const song = await mixes.measure({ ...mixInput(project), sampleRate: rate }, { masterFx: null }, (share) =>
        rollPanel.balanceSays(share >= 1 ? "周波数の分布を調べています…" : `曲を測っています… ${Math.round(share * 100)}%`),
      );
      const measured = song.bands;
      if (!measured) {
        rollPanel.balanceSays("曲に音がありませんでした(ミュートやソロも確かめてください)。");
        return;
      }
      const reference = style === "reference" ? rollPanel.reference : null;
      const toward = targetOf(style);
      rollPanel.applyBalance(fitBalance(measured, toward, rate, project.masterFx.eq), reference ? "reference" : style === "reference" ? "standard" : style, nearestStyle(measured));
    } finally {
      lock.busy = false;
    }
  }
  rollPanel.onBalance = (style) => start(() => balanceMaster(style), (text) => rollPanel.balanceSays(text));
  // The lows-short notice's refit: the volumes, then the master EQ, then what came of it under the notice.
  rollPanel.onRefitLows = () =>
    void mixes.during(async () => {
      await autoLevels();
      await balanceMaster(rollPanel.balanceStyle());
      rollPanel.refitDone();
    });

  /**
   * 高音を足す (design.md 117): the song through the master as it is but for the エア itself, the width and what holds
   * the peaks, its top read against the target; where it falls well short, again with each of AIR_STEPS, side by
   * side, and the least that is enough goes on the master (marked automatic). One set by hand is kept.
   */
  async function autoAir(): Promise<void> {
    if (lock.busy) return;
    const project = rollPanel.snapshot();
    if (!heardTracks(project).length) {
      rollPanel.info.textContent = "測れるトラック(音符があり、ミュートしていないもの)がありません。";
      return;
    }
    if (project.masterFx.air.on && !project.masterFx.air.auto) {
      rollPanel.info.textContent = `マスターのエアは自分で入れてあるので(${Math.round(project.masterFx.air.amount * 100)}%)、そのままにしました。`;
      return;
    }
    lock.busy = true;
    try {
      const toward = targetOf(rollPanel.balanceStyle());
      const base = structuredClone(project.masterFx);
      for (const k of ["width", "clip", "limiter"] as const) base[k].on = false;
      const top = async (amount: number) => {
        const masterFx = { ...base, air: { on: amount > 0, amount } };
        const m = await mixes.measure(mixInput(project), { masterFx });
        return m.bands ? { amount, ...topOf(m.bands, toward) } : null;
      };
      rollPanel.info.textContent = "高い音の量を測っています…";
      const bare = await top(0);
      if (!bare) {
        rollPanel.info.textContent = "曲に音がありませんでした(ミュートやソロも確かめてください)。";
        return;
      }
      let tried: { amount: number; highsDb: number; edgeDb: number }[] = [];
      if (bare.highsDb < -AIR_FROM_DB) {
        rollPanel.info.textContent = "エアの効き方を測っています…";
        tried = (await Promise.all(AIR_STEPS.map(top))).filter((t) => t !== null);
      }
      const amount = airFor(bare, tried);
      rollPanel.applyAir(amount, bare.highsDb, tried.find((t) => t.amount === amount)?.highsDb ?? null);
    } finally {
      lock.busy = false;
    }
  }
  rollPanel.onAir = () => start(autoAir);

  /**
   * マスターを仕上げる (design.md 119), its first half: the master's transient, compressor and saturation set from the
   * song without its master (fx/finish.ts) by the song's 仕上げ setting. Those set by hand are kept, but for
   * `tidy` (自分で入れた FX も整える). Off: what it had put in comes out.
   */
  async function shapeMaster(tidy: boolean): Promise<void> {
    if (lock.busy) return;
    const project = rollPanel.snapshot();
    const level = project.finish;
    if (level === "off") return rollPanel.takeFinishOff();
    if (!heardTracks(project).length) {
      rollPanel.info.textContent = "測れるトラック(音符があり、ミュートしていないもの)がありません。";
      return;
    }
    const fx = project.masterFx;
    const set = SHAPERS.filter((g) => tidy || !fx[g].on || fx[g].auto);
    lock.busy = true;
    try {
      const m = await mixes.measure(
        mixInput(project),
        { masterFx: null },
        (share) => (rollPanel.info.textContent = share >= 1 ? "マスターの効き方を調べています…" : `曲を測っています… ${Math.round(share * 100)}%`),
        { shape: { fx, level, set } },
      );
      rollPanel.applyShape(Number.isFinite(m.lufs) ? (m.shape ?? null) : null, set, fx);
    } finally {
      lock.busy = false;
    }
  }

  /** Its second half, last of what changes the peaks: the master's limiter, from the song through the rest of the master. */
  async function limitMaster(tidy: boolean): Promise<void> {
    if (lock.busy) return;
    const project = rollPanel.snapshot();
    const level = project.finish;
    if (level === "off" || !heardTracks(project).length) return;
    const own = project.masterFx.limiter;
    if (own.on && !own.auto && !tidy) {
      rollPanel.info.textContent = "マスターのリミッターは自分で入れてあるので、そのままにしました。";
      return;
    }
    lock.busy = true;
    try {
      const masterFx = structuredClone(project.masterFx);
      masterFx.limiter.on = false;
      const m = await mixes.measure(
        mixInput(project),
        { masterFx },
        (share) => (rollPanel.info.textContent = share >= 1 ? "リミッターの効き方を調べています…" : `曲を測っています… ${Math.round(share * 100)}%`),
        { limit: level },
      );
      rollPanel.applyLimiter(m.limit ?? null, project.masterFx.limiter);
    } finally {
      lock.busy = false;
    }
  }

  /** マスターを仕上げる by its own button: both halves, and 密度を上げる between them (the level it is set at has moved). */
  async function finishMaster(): Promise<void> {
    if (lock.busy) return;
    const tidy = rollPanel.tidyOwn();
    await shapeMaster(tidy);
    const project = rollPanel.snapshot();
    if (project.finish === "off" || !heardTracks(project).length) return;
    const said = [rollPanel.info.textContent];
    const { clip } = project.masterFx;
    if (!clip.on || clip.auto) {
      await densify();
      said.push(rollPanel.info.textContent);
    }
    await limitMaster(tidy);
    said.push(rollPanel.info.textContent);
    rollPanel.info.textContent = said.join(" ");
  }
  rollPanel.onFinish = () => start(finishMaster);

  // 場面の強弱: each scene's own loudness, through the master without its volume line.
  rollPanel.onMeasureScenes = async (list) => {
    if (lock.busy) return "busy";
    const project = rollPanel.snapshot();
    lock.busy = true;
    try {
      const sec = (bar: number) => beatsToSec(bar * project.beatsPerBar, project);
      const m = await mixes.measure(
        mixInput(project),
        { masterFx: project.masterFx },
        (share) => (rollPanel.info.textContent = `場面ごとの大きさを測っています… ${Math.round(share * 100)}%`),
        { spans: list.map((s) => [sec(s.from), sec(s.to)] as const) },
      );
      return m.spanLufs ?? null;
    } finally {
      lock.busy = false;
    }
  };

  /**
   * 広がりを寄せる (design.md 46): the song through the master without its ステレオ幅, how much side it has
   * measured, and the master's ステレオ幅 set to bring it toward WIDTH_SIDE_DB — no more than WIDTH_MOST, and only
   * for a mix that has some width to bring up (panning is what makes it; this only raises what is there).
   */
  async function autoWidth(): Promise<void> {
    if (lock.busy) return;
    const project = rollPanel.snapshot();
    if (!heardTracks(project).length) {
      rollPanel.info.textContent = "測れるトラック(音符があり、ミュートしていないもの)がありません。";
      return;
    }
    // (A width set by hand — its middle moved too — is kept.)
    if (project.masterFx.width.on && project.masterFx.width.midDb !== 0) {
      rollPanel.info.textContent = "マスターのステレオ幅は自分で入れてあるので、そのままにしました。";
      return;
    }
    lock.busy = true;
    try {
      const masterFx = structuredClone(project.masterFx);
      masterFx.width = { ...masterFx.width, on: false };
      const song = await mixes.measure(mixInput(project), { masterFx }, (share) => (rollPanel.info.textContent = `広がりを測っています… ${Math.round(share * 100)}%`));
      rollPanel.applyWidth(widthFor(song.sideUpDb, song.sideDb), song.sideUpDb, WIDTH_SIDE_DB, WIDTH_FROM_HZ);
    } finally {
      lock.busy = false;
    }
  }
  rollPanel.onAutoWidth = () => start(autoWidth);

  /**
   * 密度を上げる (design.md 45): the song rendered through the master as it is but for the rounding itself and the
   * limiter after it, and the master's ピークを丸める set where the peak comes down to DENSITY_PLR over the loudness.
   */
  async function densify(): Promise<void> {
    if (lock.busy) return;
    const project = rollPanel.snapshot();
    if (!heardTracks(project).length) {
      rollPanel.info.textContent = "測れるトラック(音符があり、ミュートしていないもの)がありません。";
      return;
    }
    lock.busy = true;
    try {
      const masterFx = structuredClone(project.masterFx);
      masterFx.clip = { ...masterFx.clip, on: false };
      masterFx.limiter = { ...masterFx.limiter, on: false };
      const song = await mixes.measure(
        mixInput(project),
        { masterFx },
        (share) => (rollPanel.info.textContent = share >= 1 ? "ピークの出方を調べています…" : `曲を測っています… ${Math.round(share * 100)}%`),
        { rounding: { targetPlr: DENSITY_PLR, maxUnderPeakDb: DENSITY_MAX_DB } },
      );
      rollPanel.applyDensity(song.rounding ?? null, Number.isFinite(song.lufs) ? song.peakDb - song.lufs : null, DENSITY_PLR);
    } finally {
      lock.busy = false;
    }
  }
  rollPanel.onDensify = () => start(densify);

  /**
   * キックの芯を残す (design.md 51, 65): the song through the master (as 密度を上げる measures it) with the kick's own
   * hit given a transient attack of 0 and each of PUNCH_STEPS, side by side; the least that brings the kick's punch
   * up to PUNCH_DB goes on the kick's slot in the kit (marked automatic) — the snare and the hats on the same track
   * keep their own attack. One set by hand (on the kick, or on the drum track) is kept; the one this step used to
   * put on the whole drum track comes off.
   */
  async function keepPunch(): Promise<void> {
    if (lock.busy) return;
    const project = rollPanel.snapshot();
    const heard = new Set(heardTracks(project));
    const drums = project.tracks.flatMap((t, i) => (heard.has(i) && t.kind === "drum" && t.notes.some((n) => KICK_KEYS.includes(n.pitch)) ? [i] : []));
    if (!drums.length) {
      rollPanel.info.textContent = "キック(ドラムトラックの 35・36 番の音符)がないので、キックの立ち上がりは見ていません。";
      return;
    }
    if (drums.some((i) => project.tracks[i].fx.transient.on && !project.tracks[i].fx.transient.auto)) {
      rollPanel.info.textContent = "ドラムのトランジェントは自分で入れてあるので、そのままにしました。";
      return;
    }
    // The slots that govern the kick keys the song strikes (35 may play 36's recording, or take its settings).
    const struck = KICK_KEYS.filter((k) => drums.some((i) => project.tracks[i].notes.some((n) => n.pitch === k)));
    const kickKeys = (kit: Kit) => [...new Set(struck.map((k) => shapingKey(kit, k)))];
    const own = kickKeys(project.kit).map((k) => slotFor(project.kit, k));
    if (own.some((slot) => slot && (slot.attackDb !== 0 || (slot.fx?.transient.on && !slot.fx.transient.auto)))) {
      rollPanel.info.textContent = "キックのアタックは、ドラムキットの音作りで自分で入れてあるので、そのままにしました。";
      return;
    }
    lock.busy = true;
    try {
      const masterFx = structuredClone(project.masterFx);
      masterFx.clip = { ...masterFx.clip, on: false };
      masterFx.limiter = { ...masterFx.limiter, on: false };
      const transient = (attackDb: number): FxSettings["transient"] => (attackDb ? { on: true, auto: true, attackDb, sustainDb: 0 } : { ...DEFAULT_FX.transient });
      /** The kick's attack set on a kit (0: taken off; a slot is made only to carry one). */
      const setAttack = (kit: Kit, attackDb: number) => {
        for (const key of kickKeys(kit)) {
          const slot = attackDb ? ensureSlot(kit, key) : slotFor(kit, key);
          if (!slot || (!attackDb && !slot.fx?.transient.auto)) continue;
          slot.fx = { ...structuredClone(slot.fx ?? DEFAULT_FX), transient: transient(attackDb) };
        }
      };
      const withAttack = (attackDb: number): Snapshot => {
        const p = structuredClone(project);
        // (The attack this step once put on the whole drum track: measured without it, and taken off below.)
        for (const i of drums) if (p.tracks[i].fx.transient.auto) p.tracks[i].fx.transient = transient(0);
        setAttack(p.kit, attackDb);
        return p;
      };
      // Only the drums change from one attack to the next: they are played alone and exchanged in the mix — but where
      // something listens to them, or they to something (a ducking by sound), the whole song is played again.
      const ids = new Set(drums.map((i) => project.tracks[i].id));
      const apart = project.tracks.every((t) => !t.fx.duck.on || t.fx.duck.source === "beat" || (!ids.has(t.id) && !ids.has(t.fx.duck.source)));
      const drumsAlone = (input: MixInput) => renderOff({ ...input, tracks: input.tracks.filter((t) => ids.has(t.id)), until: songEnd(input), masterFx: null, raw: true }, "song");
      const steps = [0, ...PUNCH_STEPS];
      const says = (done: number) => (rollPanel.info.textContent = `キックの立ち上がりを測っています… ${done} / ${steps.length}`);
      says(0);
      const plain = mixInput(withAttack(0));
      const mix = await mixes.mix(plain);
      // (The drums as the kept mix has them now: exchanged where it lies, there is one mix and two of the drums at most.)
      let inMix: RenderedSong | null = apart ? await drumsAlone(plain) : null;
      const exchange = async (input: MixInput) => {
        const next = await drumsAlone(input);
        mixes.put(input, exchanged(mix, inMix!, next));
        inMix = next;
      };
      // One after the other, the least first: the first that is enough ends it (most songs need none, or 2 dB).
      const tried: { attackDb: number; punchDb: number }[] = [];
      for (const attackDb of steps) {
        const input = attackDb ? mixInput(withAttack(attackDb)) : plain;
        if (attackDb && inMix) await exchange(input);
        const punchDb = (await mixes.measure(input, { masterFx }, undefined, { punch: true })).punchDb ?? NaN;
        tried.push({ attackDb, punchDb });
        says(tried.length);
        if (!(punchDb < PUNCH_DB)) break;
      }
      const attack = punchAttack(tried);
      // (Tried in vain: the steps after this one want the mix as it was.)
      if (!attack && tried.length > 1) {
        if (inMix) await exchange(plain);
        else mixes.put(plain, mix);
      }
      const at = (a: number) => tried.find((t) => t.attackDb === a)!.punchDb.toFixed(1);
      const names = kickKeys(project.kit).map((k) => `「${drumName(k)}」`).join("・");
      const said = attack
        ? `ドラムキットの${names}だけに、トランジェントのアタック +${attack} dB を入れました(低音でのキックの立ち上がり ${at(0)} → ${at(attack)} dB、目安 ${PUNCH_DB} dB 以上)。スネアやハットの立ち上がりはそのままです。ドラムキットの「音作り」→「FX」で変えられます。`
        : Number(at(0)) >= PUNCH_DB
          ? `キックの立ち上がりは ${at(0)} dB で、目安(${PUNCH_DB} dB 以上)に届いています。`
          : `キックの立ち上がりは ${at(0)} dB で目安(${PUNCH_DB} dB)より弱めですが、キックのアタックを上げてもほとんど変わらないので入れていません(ベースを少し下げると出ます)。`;
      // (On the kit as it is now: a sound put in while this was measuring stays.)
      const kit = rollPanel.snapshot().kit;
      const before = JSON.stringify(kit);
      setAttack(kit, attack);
      if (JSON.stringify(kit) !== before) rollPanel.updateKit((k) => setAttack(k, attack));
      // (What an earlier version put on the drum tracks themselves comes off: the kick carries it now.)
      const fxs = project.tracks.map((t, i) => (drums.includes(i) && t.fx.transient.auto ? { ...structuredClone(t.fx), transient: transient(0) } : null));
      if (fxs.some(Boolean)) rollPanel.applyTrackFx(fxs, said, project.tracks);
      else rollPanel.info.textContent = said;
    } finally {
      lock.busy = false;
    }
  }

  /**
   * キットの音量バランス (design.md 65): the hit of every drum the song's heard drum tracks strike, measured as it
   * plays (without the attack キックの立ち上がり put in), and the 音量 of those far from their place against the
   * kick set (kitBalance). One moved by hand is left. Nothing is rendered: the hits are made ahead.
   */
  function balanceKit(): string {
    const project = rollPanel.snapshot();
    const heard = new Set(heardTracks(project));
    const struck = new Set(project.tracks.flatMap((t, i) => (heard.has(i) && t.kind === "drum" ? t.notes.map((n) => n.pitch) : [])));
    // (A kit made before its song: the sounds put in it, beside the kick, the snare and the hats.)
    if (!project.tracks.some((t) => t.kind === "drum" && t.notes.length)) for (const key of [36, 38, 42, 46, ...project.kit.slots.map((s) => s.key)]) struck.add(key);
    const plain = structuredClone(project);
    withoutAutoAttack(plain.kit);
    // One entry per governing slot (the electric snare on the snare's recording is the snare).
    const items = new Map<number, BalanceItem>();
    for (const key of [...struck].sort((a, b) => a - b)) {
      const governs = shapingKey(project.kit, key);
      if (items.has(governs)) continue;
      const hit = deps.drumHit(plain, struck.has(governs) ? governs : key);
      if (!hit) continue;
      // (With no slot of its own, a drum is as the chosen set makes it: design.md 100.)
      const slot = slotFor(project.kit, governs) ?? baseFor(project.kit, governs);
      const gain = slot?.gain ?? 1;
      items.set(governs, { key: governs, levelDb: hitLevelDb(hit, deps.sampleRate()), gain, free: !slot?.pack && (gain === 1 || slot?.balanced === gain), ...(slot?.sample ? {} : { targetDb: kitTargetDb(governs, slot?.tone) }) });
    }
    const say = (text: string) => (rollPanel.info.textContent = text);
    if (items.size < 2) return say("ドラムトラックで鳴っている楽器が 2 つ以上ないので、キットの音量バランスは見ていません。");
    const { gains, anchor, downDb } = kitBalance([...items.values()]);
    const imported = (it: BalanceItem) => !!slotFor(project.kit, it.key)?.pack;
    const kept = [...items.values()].filter((it) => !it.free && !imported(it)).map((it) => `「${drumName(it.key)}」`);
    // (An imported kit's drums are balanced by whoever made it: design.md 101.)
    const keptSays = (kept.length ? ` 自分で音量を決めてある${kept.join("・")}はそのままです。` : "") + ([...items.values()].some(imported) ? " 取り込んだ音源の楽器は、その音源の音量のつり合いのままです。" : "");
    if (!gains.size) return say(`ドラムキットの楽器どうしの音量は、「${drumName(anchor!)}」を基準に目安の範囲に入っています(${items.size} 個を測りました)。${keptSays}`);
    rollPanel.updateKit((kit) => {
      // (One set by hand moves only with the whole kit, and stays the user's.)
      for (const [key, gain] of gains) Object.assign(ensureSlot(kit, key), items.get(key)!.free ? { gain, balanced: gain } : { gain });
    });
    // What moved against the others (the whole kit's step down is said apart).
    const moved = [...gains].flatMap(([key, gain]) => {
      const d = 20 * Math.log10(gain / items.get(key)!.gain) + downDb;
      return Math.abs(d) > 0.3 ? [`「${drumName(key)}」${d > 0 ? "+" : "−"}${Math.abs(d).toFixed(1)} dB`] : [];
    });
    const downSays = downDb ? `(音量のつまみの上限を超えるので、キット全体を ${downDb.toFixed(1)} dB 下げて合わせました。ドラムトラックの音量は「音量を合わせる」が決め直します)` : "";
    return say(`ドラムキットの音量を「${drumName(anchor!)}」を基準にそろえました: ${moved.join("、")}${downSays}。${keptSays}ドラムキットの「音作り」の「音量」で変えられます。`);
  }
  rollPanel.onBalanceKit = balanceKit;

  /** One track as the song plays it (its effects, its volume; no master), offline: what the automatic mixing measures. */
  async function renderTrackAlone(project: Snapshot, id: string, say: (share: number) => void, ask: MeasureAsk = {}): Promise<RenderMeasure> {
    return renderOff({ sampleRate: deps.sampleRate(), bpm: project.bpm, tracks: songTracks(project, id, null), masterFx: null, room: roomOf(project), tempoMap: tempoMapSec(project), raw: true }, "measure", say, ask);
  }

  /**
   * These tracks each measured alone, side by side (the render workers share them out): `says` is the line shown
   * with how many are done; `ask`: what else to work out (the excitation in both ears for the 埋もれ diagnosis; a rounding).
   */
  async function measureTracks(project: Snapshot, indices: readonly number[], says: string, ask: MeasureAsk = {}): Promise<Map<number, RenderMeasure>> {
    const out = new Map<number, RenderMeasure>();
    let done = 0;
    const show = () => (rollPanel.info.textContent = `${says}… ${done} / ${indices.length} 本`);
    show();
    await Promise.all(
      indices.map(async (i) => {
        out.set(i, await renderTrackAlone(project, project.tracks[i].id, () => {}, ask));
        done++;
        show();
      }),
    );
    return out;
  }

  /** The tracks the mix lets through (not muted, not outside a solo) that have notes: what the automatic mixing works on. */
  function heardTracks(project: Snapshot): number[] {
    const soloing = project.tracks.some((t) => soloOf(project, t));
    return project.tracks.flatMap((t, i) => (t.notes.length && !t.mute && (!soloing || soloOf(project, t)) ? [i] : []));
  }

  /**
   * 広げる (design.md 82): each chord and backing part measured alone, in the middle — as it is but for the chorus
   * this step put in before, and, where that is narrow, again with the reference chorus — and a chorus set with
   * the amount that brings its side to the aim of the song's 広がり setting. One step to undo. (広がり: なし —
   * the choruses it put in before come out.)
   */
  async function widen(): Promise<void> {
    if (lock.busy) return;
    const project = rollPanel.snapshot();
    if (project.wide === "off") {
      const had = project.tracks.filter((t) => t.fx.chorus.on && t.fx.chorus.auto).length;
      rollPanel.applyTrackFx(
        project.tracks.map((t) => (t.fx.chorus.on && t.fx.chorus.auto ? withoutAutoChorus(structuredClone(t.fx)) : null)),
        `「広がり」が「なし」なので、コーラスは入れていません${had ? `(前に自動で入れたコーラスを ${had} 本から外しました)` : ""}。`,
      );
      return;
    }
    const aim = WIDE[project.wide].sideDb;
    const roles = rollPanel.roles();
    const heard = heardTracks(project);
    const may = (i: number) => widenable(roles[i], project.tracks[i].kind, project.tracks[i].fx);
    const can = heard.filter((i) => may(i) === "yes");
    const own = heard.filter((i) => may(i) === "own").length;
    const ownSaid = own ? `自分でコーラス・オートパン・モノラルを広げるを入れてあるトラック ${own} 本はそのままにしました。` : "";
    if (!can.length) {
      rollPanel.info.textContent = `広げるトラック(和音・伴奏・ハモリで、音符があり、ミュートしていないもの)がありませんでした。${ownSaid}`;
      return;
    }
    lock.busy = true;
    try {
      const shared = roomOf(project) !== null;
      const f = (x: number) => (Number.isFinite(x) ? x.toFixed(1).replace("-", "−") : "−∞");
      // As it is without this step's chorus: a part wide already (a stereo recording, a ping-pong delay) is left.
      // (And without the rounding 厚みを出す puts in after it: with it the second run measured another width — a
      // chorus of 30% became 29%, and the rounding moved with it.)
      const later = withoutLaterAutos(project.tracks);
      const plain = project.tracks.map((t, i) => (can.includes(i) ? bareTrack(later[i], shared) : t));
      const now = await measureTracks({ ...project, tracks: plain }, can, "広がりを測っています");
      const narrow = can.filter((i) => !(now.get(i)!.sideUpDb > aim - WIDE_NEAR_DB));
      const withRef = plain.map((t, i) => (narrow.includes(i) ? { ...t, fx: { ...t.fx, chorus: wideChorus(WIDE_REF_MIX) } } : t));
      const ref = narrow.length ? await measureTracks({ ...project, tracks: withRef }, narrow, "コーラスの効き方を測っています") : new Map<number, RenderMeasure>();
      const done: string[] = [];
      let removed = 0;
      const fxs = project.tracks.map((t, i) => {
        if (!can.includes(i)) return null;
        const mix = narrow.includes(i) ? chorusMixFor(aim, ref.get(i)!.sideUpDb) : null;
        if (mix === null) {
          if (!t.fx.chorus.on) return null;
          removed++;
          return withoutAutoChorus(structuredClone(t.fx));
        }
        done.push(`「${t.name}」${Math.round(mix * 100)}%`);
        return t.fx.chorus.on && t.fx.chorus.mix === mix ? null : { ...structuredClone(t.fx), chorus: wideChorus(mix) };
      });
      const wide = can.length - narrow.length;
      const rest = `${wide ? `すでに広いトラック ${wide} 本には入れていません。` : ""}${removed ? `前に自動で入れたコーラスを ${removed} 本から外しました。` : ""}${ownSaid}`;
      rollPanel.applyTrackFx(
        fxs,
        done.length
          ? `和音・伴奏にコーラスを入れました(混ぜる量。そのトラックだけで聞いた中高域の横の成分を ${f(aim)} dB に): ${done.join("、")}。${rest}再生して、音程の揺れが気になったら「広がり」を控えめ・なしにしてください。「元に戻す」で戻せます。`
          : `コーラスを入れるトラックはありませんでした。${rest}`,
        project.tracks,
      );
    } finally {
      lock.busy = false;
    }
  }
  rollPanel.onWiden = () => start(widen);

  /**
   * メロディにディレイ (design.md 83): a melody too fast for a room, measured alone with the reference delay
   * (bareForEcho), gets a delay whose echoes stand as far under the voice as the song's ディレイ setting says. One
   * step to undo. (ディレイ: なし — the delays it put in before come out.)
   */
  async function echo(): Promise<void> {
    if (lock.busy) return;
    const project = rollPanel.snapshot();
    const had = project.tracks.filter((t) => t.fx.delay.on && t.fx.delay.auto).length;
    const takeOut = (keep: (i: number) => boolean) => project.tracks.map((t, i) => (t.fx.delay.on && t.fx.delay.auto && !keep(i) ? withoutAutoDelay(structuredClone(t.fx)) : null));
    if (project.echo === "off") {
      rollPanel.applyTrackFx(takeOut(() => false), `「ディレイ」が「なし」なので、メロディにディレイは入れていません${had ? `(前に自動で入れたディレイを ${had} 本から外しました)` : ""}。`);
      return;
    }
    const aim = ECHO[project.echo].sideDb;
    const roles = rollPanel.roles();
    const heard = heardTracks(project);
    const may = (i: number) => echoable(roles[i], project.tracks[i].kind, project.tracks[i].fx, medianLength(project.tracks[i].notes));
    const can = heard.filter((i) => may(i) === "yes");
    const slow = heard.filter((i) => may(i) === "room").length;
    const own = heard.filter((i) => may(i) === "own").length;
    const rest = `${slow ? `16 分音符より長い音が中心のメロディ ${slow} 本は、残響の段が受け持ちます。` : ""}${own ? `自分でディレイやリバーブを入れてあるメロディ ${own} 本はそのままにしました。` : ""}`;
    if (!can.length) {
      // (A delay put in before on a melody that is no longer one, or no longer fast, comes out.)
      rollPanel.applyTrackFx(takeOut(() => false), `ディレイを入れるメロディ(16 分音符以下の短い音が中心で、残響の付かないもの)がありませんでした。${rest}`);
      return;
    }
    lock.busy = true;
    try {
      const shared = roomOf(project) !== null;
      const later = withoutLaterAutos(project.tracks);
      const bare = project.tracks.map((t, i) => (can.includes(i) ? bareForEcho(later[i], shared) : t));
      const ref = await measureTracks({ ...project, tracks: bare }, can, "ディレイの効き方を測っています");
      const done: string[] = [];
      const fxs = project.tracks.map((t, i) => {
        if (!can.includes(i)) return t.fx.delay.on && t.fx.delay.auto ? withoutAutoDelay(structuredClone(t.fx)) : null;
        const mix = echoMixFor(aim, ref.get(i)!.sideUpDb);
        if (mix === null) return t.fx.delay.on ? withoutAutoDelay(structuredClone(t.fx)) : null;
        done.push(`「${t.name}」${Math.round(mix * 100)}%`);
        return t.fx.delay.on && t.fx.delay.mix === mix ? null : { ...structuredClone(t.fx), delay: echoDelay(mix) };
      });
      rollPanel.applyTrackFx(
        fxs,
        done.length
          ? `速いメロディにディレイを入れました(8 分音符・左右に行き来・混ぜる量。こだまが声の ${Math.abs(aim)} dB 下になる量): ${done.join("、")}。${rest}再生して、こだまが邪魔なら「ディレイ」を控えめ・なしにしてください。「元に戻す」で戻せます。`
          : `ディレイを入れるメロディはありませんでした。${rest}`,
        project.tracks,
      );
    } finally {
      lock.busy = false;
    }
  }
  rollPanel.onEcho = () => start(echo);

  /**
   * 厚みを出す (design.md 81): each part of notes measured alone at its rounding (bareForClip), and the track's
   * ピークを丸める set where its peak comes down to the aim of the song's 厚み setting — the peaks rounded, the
   * level's movement left as it is. One step to undo. (厚み: なし — the roundings it put in before come out.)
   */
  async function thicken(): Promise<void> {
    if (lock.busy) return;
    const project = rollPanel.snapshot();
    const roles = rollPanel.roles();
    const heard = heardTracks(project);
    const may = (i: number) => thickenable(roles[i], project.tracks[i].kind, project.tracks[i].fx);
    const can = heard.filter((i) => may(i) === "yes");
    if (project.thick === "off") {
      const had = project.tracks.filter((t) => t.fx.clip.on && t.fx.clip.auto).length;
      rollPanel.applyTrackFx(
        project.tracks.map((t) => (t.fx.clip.on && t.fx.clip.auto ? { ...structuredClone(t.fx), clip: { on: false, thresholdDb: t.fx.clip.thresholdDb } } : null)),
        `「厚み」が「なし」なので、トラックのピークは丸めていません${had ? `(前に自動で入れた丸めを ${had} 本から外しました)` : ""}。`,
      );
      return;
    }
    const aim = THICK[project.thick];
    const own = heard.filter((i) => may(i) === "own").length;
    const ownSaid = own ? `自分でコンプ・リミッター・ピークを丸めるを入れてあるトラック ${own} 本はそのままにしました。` : "";
    // (One it put in before on a track that has since been made a drum — ドラム化: comes out, the drums being minded at all.)
    const struck = project.tracks.map((t, i) => (project.drumsAuto && roles[i] === "drum" && t.fx.clip.on && t.fx.clip.auto ? { ...structuredClone(t.fx), clip: { on: false, thresholdDb: t.fx.clip.thresholdDb } } : null));
    if (!can.length) {
      rollPanel.applyTrackFx(struck, "");
      rollPanel.info.textContent = `厚みを出すトラック(音源や簡易シンセで鳴らすパートで、音符があり、ミュートしていないもの)がありませんでした。${ownSaid}`;
      return;
    }
    lock.busy = true;
    try {
      const shared = roomOf(project) !== null;
      const bare = { ...project, tracks: project.tracks.map((t, i) => (can.includes(i) ? bareForClip(t, shared) : t)) };
      const measured = await measureTracks(bare, can, "ピークの出方を測っています", { rounding: { targetPlr: aim.plr, maxUnderPeakDb: aim.maxDb } });
      const f = (x: number) => x.toFixed(1);
      const done: string[] = [];
      let near = 0;
      let removed = 0;
      const fxs = project.tracks.map((t, i) => {
        if (!can.includes(i)) return struck[i];
        const clip = thickClip(measured.get(i)!.rounding, aim.plr);
        if (!clip) {
          near++;
          if (!t.fx.clip.on) return null;
          removed++;
          return { ...structuredClone(t.fx), clip: { on: false, thresholdDb: t.fx.clip.thresholdDb } };
        }
        const r = measured.get(i)!.rounding!;
        done.push(`「${t.name}」${f(r.beforePlr)} → ${f(r.afterPlr)} dB`);
        return t.fx.clip.on && t.fx.clip.thresholdDb === clip.thresholdDb ? null : { ...structuredClone(t.fx), clip };
      });
      const rest = `${near ? `差が ${aim.plr + THICK_OVER_DB} dB 未満のトラック ${near} 本には入れていません${removed ? `(前に自動で入れた丸めを ${removed} 本から外しました)` : ""}。` : ""}${ownSaid}`;
      rollPanel.applyTrackFx(
        fxs,
        done.length
          ? `トラックの「ピークを丸める」を入れました(ピークと聞こえの大きさの差。目安 ${aim.plr} dB、いちばん高いピークの ${aim.maxDb} dB 下まで): ${done.join("、")}。${rest}音量の動きは変えず、飛び出したピークだけを丸めます。再生して、歪んで聞こえたら「厚み」を控えめ・なしにしてください。「元に戻す」で戻せます。`
          : `ピークと聞こえの大きさの差が大きいトラックはありませんでした。${rest}`,
        project.tracks,
      );
    } finally {
      lock.busy = false;
    }
  }
  rollPanel.onThicken = () => start(thicken);

  /**
   * 音量を合わせる (design.md 36): each heard track measured alone (LUFS), then brought to its part's level.
   * `drumsOnly`: ドラムを整える — the drums alone are moved (and only what they are set against is measured with them).
   */
  const asMeasured = (project: Snapshot, i: number) => JSON.stringify([{ ...project.tracks[i], gain: 0 }, project.bpm, project.tempos, project.tracks[i].kind === "drum" ? project.kit : null, roomOf(project)]);

  async function autoLevels(drumsOnly = false): Promise<void> {
    if (lock.busy) return;
    const project = rollPanel.snapshot();
    const roles = rollPanel.roles();
    const all = heardTracks(project);
    const against = all.filter((i) => roles[i] === "audio" || roles[i] === "lead");
    const heard = drumsOnly && against.length ? all.filter((i) => against.includes(i) || roles[i] === "drum") : all;
    if (!heard.length) {
      rollPanel.info.textContent = "測れるトラック(音符があり、ミュートしていないもの)がありません。";
      return;
    }
    lock.busy = true;
    try {
      const lufs: (number | null)[] = project.tracks.map(() => null);
      // (Measured without the transient キックの立ち上がり put in: it sets it again after the volumes, and measured
      // with it the drums came down a dB more on each run of まとめて自動ミックス — +1.0, −0.2, −1.1 dB on a real song.)
      const plain = structuredClone(project);
      for (const t of plain.tracks) if (t.fx.transient.auto) t.fx.transient = { ...DEFAULT_FX.transient };
      withoutAutoAttack(plain.kit);
      const measured = await measureTracks(plain, heard, "音量を測っています");
      levelled = heard.flatMap((i) => {
        const { bands, bandFrames: frames } = measured.get(i)!;
        return bands ? [{ of: asMeasured(plain, i), gain: plain.tracks[i].gain, bands, frames }] : [];
      });
      for (const i of heard) {
        const l = measured.get(i)!.lufs;
        lufs[i] = Number.isFinite(l) && l > -70 ? l : null;
      }
      const keep = (i: number) => !project.drumsAuto && (roles[i] === "drum" || project.tracks[i].kind === "drum");
      const levels = [
        // (The bass set as the main one takes three times a plain voice bass's share; a bass on the 簡易シンセ, the
        // floor of the lows, twice.)
        ...project.tracks.map((t, i) => ({ role: roles[i], lufs: lufs[i], gain: t.gain, notes: t.notes, weight: roles[i] !== "bass" ? 1 : t.main ? 3 : t.instrument === BACKING ? 2 : 1, liftDb: t.emphasis ? EMPHASIS_DB : 0, keep: !drumsOnly && keep(i) })),
      ];
      const extra = { bass: project.bassLevelDb, chords: project.chordsLevelDb, backing: project.chordsLevelDb, harmony: project.chordsLevelDb, drum: project.drumsLevelDb };
      if (drumsOnly) {
        const { gains, reference, shortDb } = drumGains(levels, MAX_TRACK_GAIN, extra);
        rollPanel.applyGains(gains, reference, 0, project.tracks);
        const db = (g: number) => 20 * Math.log10(Math.max(1e-6, g));
        const moved = gains.flatMap((g, i) => (g !== null && Math.abs(db(g) - db(project.tracks[i].gain)) >= 0.1 ? [`「${project.tracks[i].name}」${db(g) > db(project.tracks[i].gain) ? "+" : "−"}${Math.abs(db(g) - db(project.tracks[i].gain)).toFixed(1)} dB`] : []));
        rollPanel.info.textContent =
          reference < 0
            ? "ドラムの音量を比べる相手が測れなかったので、ドラム全体の音量は変えていません。"
            : `${moved.length ? `ドラム全体の音量を、「${project.tracks[reference].name}」に対する目安に合わせました: ${moved.join("、")}。` : `ドラム全体の音量は、「${project.tracks[reference].name}」に対する目安どおりです。`}${shortDb > 0.05 ? `音量の上限に当たったので、目安より ${shortDb.toFixed(1)} dB 小さめです。` : ""}`;
        return;
      }
      const { gains, reference, loweredDb } = balanceGains(levels, MAX_TRACK_GAIN, extra);
      rollPanel.applyGains(gains, reference, loweredDb, project.tracks);
    } finally {
      lock.busy = false;
    }
  }
  rollPanel.onAutoLevels = () => start(autoLevels);

  /**
   * The song without the bells 音色を整える put in and the volume that went with them: what it, and the clean-up EQ,
   * start from. Nothing is changed yet — each sets them with its own result, as one step to undo.
   */
  function withoutTones(was: Snapshot): { project: Snapshot; belled: number[] } {
    const project = structuredClone(was);
    const belled = project.tracks.flatMap((t, i) => {
      const bare = withoutTone(t.fx, t.gain);
      return bare ? [Object.assign(t, bare) && i] : [];
    });
    return { project, belled };
  }

  /**
   * 音色を整える (design.md 122): where the song would still stand off the target with the master EQ on, the track
   * most of that range comes from gets a wide bell there, its loudness kept (fx/tone.ts). One step to undo.
   */
  async function autoTone(): Promise<void> {
    if (lock.busy) return;
    const was = rollPanel.snapshot();
    const { project, belled } = withoutTones(was);
    const roles = rollPanel.roles();
    const heard = heardTracks(project);
    if (!heard.length) {
      rollPanel.info.textContent = "測れるトラック(音符があり、ミュートしていないもの)がありません。";
      return;
    }
    lock.busy = true;
    try {
      // (Right after the volumes were set, the tracks are as they were measured then, but for those volumes.)
      const known = new Map(levelled.map((l) => [l.of, l]));
      const plain = structuredClone(project);
      for (const t of plain.tracks) if (t.fx.transient.auto) t.fx.transient = { ...DEFAULT_FX.transient };
      withoutAutoAttack(plain.kit);
      const kept = new Map(heard.map((i) => [i, known.get(asMeasured(plain, i))]));
      const missing = heard.filter((i) => !kept.get(i));
      const fresh = missing.length ? await measureTracks(plain, missing, "音色を測っています") : new Map<number, RenderMeasure>();
      const parts = heard.flatMap((i) => {
        const k = kept.get(i);
        const m = fresh.get(i);
        const bands = k ? k.bands.map((b) => b + 20 * Math.log10(Math.max(1e-6, project.tracks[i].gain) / Math.max(1e-6, k.gain))) : m?.bands;
        const t = project.tracks[i];
        return bands ? [{ i, bands, frames: k?.frames ?? m!.bandFrames, ...toneLimits(roles[i], t.kind, t.fx, project.bpm) }] : [];
      });
      const { moves, before, after } = sourceTone(parts, targetOf(rollPanel.balanceStyle()), deps.sampleRate(), project.masterFx.eq);
      const fxs: (FxSettings | null)[] = project.tracks.map(() => null);
      const gains: (number | null)[] = project.tracks.map(() => null);
      for (const i of belled) [fxs[i], gains[i]] = [project.tracks[i].fx, project.tracks[i].gain];
      const signed = (x: number, digits = 1) => `${x < 0 ? "−" : "+"}${Math.abs(x).toFixed(digits)}`;
      const said = moves.map((m) => {
        const { i } = parts[m.track];
        const t = project.tracks[i];
        const gain = Math.min(MAX_TRACK_GAIN, t.gain * 10 ** (m.gainDb / 20));
        const eq = toneEq(t.fx.eq.on ? t.fx.eq : DEFAULT_FX.eq, m);
        fxs[i] = { ...structuredClone(t.fx), eq: { ...eq, toneDb: 20 * Math.log10(gain / t.gain) } };
        gains[i] = gain;
        const j = BAND_HZ.indexOf(m.hz);
        const hz = m.hz >= 1000 ? `${(m.hz / 1000).toFixed(1)} kHz` : `${Math.round(m.hz / 10) * 10} Hz`;
        return `「${t.name}」を ${hz} あたりで ${signed(m.db)} dB(曲のその高さは目安から ${signed(before[j])} → ${signed(after[j])} dB)`;
      });
      rollPanel.applyTrackFx(
        fxs,
        said.length
          ? `マスターの EQ だけでは目安に届かない高さを、もとのトラックの EQ(中域 2)で整えました: ${said.join("、")}。トラックの聞こえの大きさは変えていません。「元に戻す」で戻せます。`
          : `目安から ${TONE_NEAR_DB} dB より外れていて、1 本のトラックで直せる高さはなかったので、${belled.length ? "前に自動で入れた調整を外しました" : "トラックの音色は変えていません"}。`,
        was.tracks,
        gains,
      );
    } finally {
      lock.busy = false;
    }
  }
  rollPanel.onTone = () => start(autoTone);

  /**
   * トラックの EQ (design.md 36): on the leads, the chords, the accompaniment and the harmonies, a low cut a little
   * under their notes; on all but the leads, a dip where the leads (measured together: a melody passed between tracks
   * by section) are strong and so are they. An EQ set by hand is kept; one the automatic mixing put in before is
   * replaced, or taken out where the track's part no longer wants one.
   */
  async function autoEq(tidy = false): Promise<void> {
    if (lock.busy) return;
    const was = rollPanel.snapshot();
    const { project, belled } = withoutTones(was);
    const roles = rollPanel.roles();
    const heard = new Set(heardTracks(project));
    const wanted = new Set(["lead", "chords", "backing", "harmony"]);
    const mine = (i: number) => madeByAuto(project.tracks[i].fx, "eq", project.bpm);
    const targets = project.tracks.flatMap((t, i) => (heard.has(i) && t.kind === "melodic" && wanted.has(roles[i]) ? [i] : []));
    // (Tidying: an EQ set by hand keeps its knobs and gets a low cut where it has none; a bass's cut over its lowest
    // note comes down under it.)
    const handTidy: (FxSettings | null)[] = project.tracks.map((t, i) => {
      if (!tidy || !t.fx.eq.on) return null;
      const notes = withHarmony(t.notes, t.harmony, t.glide);
      if (targets.includes(i)) return !mine(i) && t.fx.eq.lowCutHz === 0 && notes.length ? { ...structuredClone(t.fx), eq: { ...t.fx.eq, lowCutHz: lowCutFor(notes) } } : null;
      // (A bass's cut, set by hand or taken for an old automatic one, never over its lowest note.)
      if (roles[i] === "bass" && notes.length) {
        const lowest = 440 * 2 ** ((Math.min(...notes.map((n) => n.pitch)) - 69) / 12);
        if (t.fx.eq.lowCutHz > lowest) return { ...structuredClone(t.fx), eq: { ...t.fx.eq, lowCutHz: Math.round(lowest * 0.7) } };
      }
      return null;
    });
    const tidiedEq = handTidy.filter(Boolean).length;
    const kept = targets.filter((i) => !mine(i) && !handTidy[i]);
    const work = targets.filter(mine);
    // (An automatic EQ on a track whose part wants none now — the bass, say: taken out.)
    const off = project.tracks.flatMap((t, i) => (!targets.includes(i) && t.fx.eq.on && t.fx.eq.auto ? [i] : []));
    if (!work.length && !off.length && !tidiedEq && !belled.length) {
      rollPanel.info.textContent = targets.length
        ? `EQ を入れるトラックはありませんでした(対象の ${targets.length} 本はどれも EQ を自分で入れてあります)。`
        : "EQ を入れるトラック(メロディ・和音・伴奏・ハモリ)がありませんでした。";
      return;
    }
    lock.busy = true;
    try {
      const leads = roles.flatMap((r, i) => (r === "lead" && heard.has(i) ? [i] : []));
      const dipped = work.filter((i) => roles[i] !== "lead");
      // (All measured side by side first: the leads, and the tracks that may be dipped under them.)
      // (Without the EQ this step set before — it sets it again from what it measures: the same from run to run.)
      // (Nor with the chorus and the rounding the later steps put in: those are set again from the sound this EQ leaves.)
      const flat = { ...project, tracks: withoutLaterAutos(withoutEq(project.tracks, work)) };
      const measured = dipped.length ? await measureTracks(flat, [...leads, ...dipped], "周波数の分布を測っています") : new Map<number, RenderMeasure>();
      const measure = async (i: number, _k: number, _n: number) => measured.get(i)?.bands ?? null;
      const total = dipped.length ? dipped.length + leads.length : 0;
      let step = 0;
      // The leads together: their band powers added.
      let leadSpectrum: number[] | null = null;
      if (dipped.length) {
        for (const i of leads) {
          const s = await measure(i, ++step, total);
          if (!s) continue;
          leadSpectrum = leadSpectrum ? leadSpectrum.map((x, j) => 10 * Math.log10(10 ** (x / 10) + 10 ** (s[j] / 10))) : s;
        }
      }
      const fxs: (FxSettings | null)[] = project.tracks.map(() => null);
      const gains: (number | null)[] = project.tracks.map(() => null);
      for (const i of belled) [fxs[i], gains[i]] = [project.tracks[i].fx, project.tracks[i].gain];
      const said: string[] = [];
      const hz = (v: number) => (v >= 1000 ? `${+(v / 1000).toFixed(1)} kHz` : `${Math.round(v)} Hz`);
      for (const i of work) {
        const t = project.tracks[i];
        const notes = withHarmony(t.notes, t.harmony, t.glide);
        const spectrum = roles[i] !== "lead" && leadSpectrum ? await measure(i, ++step, total) : null;
        const dip = leadSpectrum && spectrum ? maskingDip(leadSpectrum, spectrum) : null;
        const fx = structuredClone(t.fx);
        fx.eq = cleanEq(lowCutFor(notes), dip);
        fxs[i] = fx;
        said.push(`「${t.name}」ローカット ${hz(fx.eq.lowCutHz)}${dip ? `・${hz(dip.hz)} ${dip.db} dB` : ""}`);
      }
      for (const i of off) {
        const fx = structuredClone(project.tracks[i].fx);
        fx.eq = { ...DEFAULT_FX.eq };
        fxs[i] = fx;
      }
      handTidy.forEach((fx, i) => {
        if (fx) fxs[i] = fx;
      });
      rollPanel.applyTrackFx(
        fxs,
        `${said.length ? `トラックの EQ を入れました: ${said.join("、")}。` : ""}${off.length ? `前に自動で入れた EQ を ${off.length} 本から外しました。` : ""}${!leads.length && dipped.length ? "メロディのトラックがないので、ぶつかりを削る EQ は入れていません。" : ""}${tidiedEq ? `自分で入れていた EQ ${tidiedEq} 本のローカットを整えました(つまみはそのまま)。` : ""}${kept.length ? `EQ を自分で入れていた ${kept.length} 本はそのままです。` : ""}${belled.length ? "「音色を整える」で入れていた分は外しました。" : ""}「元に戻す」で戻せます。`,
        was.tracks,
        gains,
      );
    } finally {
      lock.busy = false;
    }
  }
  rollPanel.onAutoEq = () => start(autoEq);

  /**
   * まとめて自動ミックス (design.md 37): the automatic steps in the order they build on — the clean-up EQ, the ducking,
   * the rooms (what the volumes are then measured through), the volumes, and the master EQ (on the mix as it now
   * is), マスターを仕上げる, the air, the width, and 密度を上げる and the limiter last (their heights are in dBFS: everything before changes them). Each stays its
   * own step to undo. 場面の強弱 comes after them all (design.md 86): its scenes are read from the notes, and no step
   * measures through its line (only the diagnosis, which says what the song came out as).
   */
  async function autoMixAll(): Promise<void> {
    if (lock.busy) return;
    // (With a solo left on, the whole song's EQ, volumes and master were set from that one track.)
    const { tracks, kit } = rollPanel.snapshot();
    const alone = [...tracks.filter((t) => t.solo).map((t) => t.name), ...(kit.solo?.length ? ["ドラムキットの楽器"] : [])];
    if (alone.length) {
      rollPanel.info.textContent = `ソロ(S)になっているので、まとめて自動ミックスを始めていません(${alone.map((n) => `「${n}」`).join("")})。このまま行うと、その音だけで曲全体のマスターまで決まってしまいます。ソロを外してから、もう一度押してください。`;
      return;
    }
    // ドラムも整える (design.md 115): off, the drums stay as they are — their kit, their volume, their effects.
    const withDrums = rollPanel.snapshot().drumsAuto;
    const said: string[] = [];
    const note = (label: string) => said.push(`${label}: ${rollPanel.info.textContent}`);
    // (The transient キックの立ち上がり put in last time comes out first: it puts it back near the end, and left in,
    // the master EQ, the width and the punch were measured with it — a second run set a stronger attack, another
    // master EQ and another rounding.)
    if (withDrums) takeAttackOff();
    rollPanel.nameTracks();
    note("トラック名");
    // (First of what changes the sound: the EQ and the volumes measure the drum track as its kit then is.)
    if (withDrums) {
      balanceKit();
      note("キットの音量");
    } else said.push("ドラム: 「ドラムも整える」がオフなので、ドラムはそのままにしました(曲全体を下げるときだけ、一緒に下げます)。");
    rollPanel.spreadPans(true);
    note("パン(真ん中のトラックだけ)");
    const tidy = rollPanel.tidyOwn();
    await autoEq(tidy);
    note("EQ");
    rollPanel.autoDuck(tidy);
    note("沈め");
    rollPanel.autoRooms(tidy);
    note("残響");
    if (tidy) {
      rollPanel.tidyOwnEffects();
      note("FX の整理");
      // (A compressor on the master widens the gap between the peak and the loudness that 密度を上げる narrows.)
      // (With 仕上げ on, マスターを仕上げる sets it instead, as far as it does not widen that gap.)
      if (rollPanel.snapshot().finish === "off" && rollPanel.masterCompressorOff()) said.push("マスターのコンプ: 自分で入れていたマスターのコンプを外しました(ドラムの頭を通してほかを下げ、ピークと聞こえの大きさの差を広げるため。密度は最後の「密度を上げる」で詰めます)。");
    }
    // (Before 厚みを出す: the chorus comes before the rounding in the chain and changes the peaks it rounds.)
    await widen();
    note("広がり(和音・伴奏)");
    // (After 残響, which says which melodies get a room; before 厚みを出す, for the same reason as the chorus.)
    await echo();
    note("ディレイ(メロディ)");
    // (After the EQ, which changes the peaks it rounds; before the volumes, which then measure the part as it sounds.)
    await thicken();
    note("厚み");
    await autoLevels();
    note("音量");
    // (Between the volumes, which it keeps, and the master EQ, which then takes what is left.)
    await autoTone();
    note("音色");
    await balanceMaster(rollPanel.balanceStyle());
    said.push("マスター EQ: 下の「音域のバランス」に結果があります。");
    // (Before the air: the saturation's overtones are part of the top it measures.)
    await shapeMaster(tidy);
    note("仕上げ");
    // (After the EQ, whose shelf has done what it can; before the width and the rounding, which it changes.)
    await autoAir();
    note("高音");
    await autoWidth();
    note("広がり");
    // (Before 密度を上げる: a sharper kick moves the peaks it rounds.)
    if (withDrums) {
      await keepPunch();
      note("キックの立ち上がり");
    }
    await densify();
    note("密度");
    // (Last of what holds the peaks; the rounding before it takes the few highest.)
    if (rollPanel.snapshot().finish !== "off") {
      await limitMaster(tidy);
      note("音圧");
    }
    // (A line the user drew is left: `true`.)
    await rollPanel.autoDynamics(true);
    note("強弱(場面)");
    // Last, the diagnosis of what came out (it changes nothing).
    await diagnoseMix();
    said.push(`診断: ${rollPanel.info.textContent}`);
    rollPanel.info.textContent = `まとめて自動ミックスをしました。${said.map((s, k) => `${k + 1}. ${s}`).join(" ")}`;
  }
  rollPanel.onAutoMixAll = () => start(autoMixAll);

  /** The attack キックの立ち上がり put in, off the kit and the drum tracks (it is measured, and set, without it). */
  function takeAttackOff(): void {
    const project = rollPanel.snapshot();
    if (project.tracks.some((t) => t.fx.transient.on && t.fx.transient.auto))
      rollPanel.applyTrackFx(
        project.tracks.map((t) => (t.fx.transient.on && t.fx.transient.auto ? { ...structuredClone(t.fx), transient: { ...DEFAULT_FX.transient } } : null)),
        "",
      );
    if (withoutAutoAttack(project.kit)) rollPanel.updateKit((k) => (k.slots = project.kit.slots));
  }

  /**
   * ドラムを整える (design.md 115), the kit view's own run: the drums against one another, then — with something else in
   * the song to set them against — their volume (ドラムの前後) and the kick's punch, as まとめて自動ミックス does them.
   * No other track changes. What it did, in words.
   */
  async function mixDrums(): Promise<string> {
    if (lock.busy) return BUSY;
    const said: string[] = [];
    takeAttackOff();
    said.push(balanceKit());
    const project = rollPanel.snapshot();
    const roles = rollPanel.roles();
    const heard = heardTracks(project);
    if (!heard.some((i) => roles[i] === "drum")) said.push("曲に鳴っているドラムの音符がないので、曲に合わせる調整はしていません。");
    else if (!heard.some((i) => roles[i] !== "drum")) said.push("ほかに鳴っているトラックがないので、曲に合わせる調整はしていません。");
    else {
      await autoLevels(true);
      said.push(rollPanel.info.textContent ?? "");
      await keepPunch();
      said.push(rollPanel.info.textContent ?? "");
    }
    const text = `ドラムを整えました。\n${said.map((s, k) => `${k + 1}. ${s}`).join("\n")}`;
    rollPanel.info.textContent = text;
    return text;
  }
  rollPanel.onMixDrums = () => mixes.during(mixDrums);

  /**
   * ミックスを診断する (design.md 37): each heard track alone and the whole song (through the master, before the
   * playback's safety limiter) rendered and measured, and what stands out listed. Changes nothing.
   */
  async function diagnoseMix(): Promise<void> {
    if (lock.busy) return;
    const project = rollPanel.snapshot();
    const roles = rollPanel.roles();
    const heard = new Set(heardTracks(project));
    if (!heard.size) {
      rollPanel.info.textContent = "診断するトラック(音符があり、ミュートしていないもの)がありません。";
      return;
    }
    lock.busy = true;
    try {
      const rows: { name: string; role: string; lufs: number | null; peakDb: number | null; heard: string; notes: string[] }[] = [];
      const lufsOf = new Map<number, number>();
      // The whole song and every heard track alone, side by side.
      const wholeJob = mixes.measure(
        mixInput(project),
        { masterFx: project.masterFx, masterAuto: renderLine(project.masterAuto, project, null) },
        undefined,
        { punch: true },
      );
      const measured = await measureTracks(project, [...heard], "診断しています", { ear: true });
      rollPanel.info.textContent = "診断しています…(曲全体)";
      const whole = await wholeJob;
      // How much of each is heard among the others (the ear model; the whole at its own loudness).
      rollPanel.info.textContent = "診断しています…(聞こえ方)";
      await new Promise((resolve) => setTimeout(resolve, 0));
      const order = [...heard];
      const ears = audibility(order.map((i) => measured.get(i)?.ear ?? null), whole.lufs);
      const listened = project.tracks.map((t, i) => ({ name: t.name, role: roles[i], heard: ears[order.indexOf(i)] ?? null, emphasis: t.emphasis }));
      // (Its cover named by track: the ear model counts among the heard ones only.)
      for (const h of listened) if (h.heard && h.heard.coveredBy !== null) h.heard = { ...h.heard, coveredBy: order[h.heard.coveredBy] };
      for (const [i, t] of project.tracks.entries()) {
        if (!t.notes.length) continue;
        const notes = rollPanel.trackWarnings(i);
        if (!heard.has(i)) {
          rows.push({ name: t.name, role: ROLE_NAMES[roles[i]], lufs: null, peakDb: null, heard: "—", notes: [t.mute ? "ミュート中" : "ソロの外", ...notes] });
          continue;
        }
        const song = measured.get(i)!;
        const l = song.lufs;
        if (Number.isFinite(l) && l > -70) lufsOf.set(i, l);
        rows.push({ name: t.name, role: ROLE_NAMES[roles[i]], lufs: lufsOf.get(i) ?? null, peakDb: song.peakDb, heard: heardCell(listened[i], listened), notes });
      }
      const song = { lufs: whole.lufs, peakDb: whole.truePeakDb, correlation: whole.correlation, sideDb: whole.sideDb, balanceDb: whole.balanceDb };
      // How wide: nearly mono, or so wide it falls apart on one speaker.
      const wide = `左右の相関 ${whole.correlation.toFixed(2)}・横の成分 ${whole.sideDb.toFixed(1)} dB`;
      // What stands out.
      const points: string[] = [];
      if (whole.correlation > 0.95) points.push(`左右の広がりがほとんどありません(${wide})。和音・伴奏を左右に振るか、リバーブを少し足すと広がります。目安は相関 0.7〜0.9。`);
      else if (whole.correlation < 0.5) points.push(`左右が広がりすぎています(${wide})。スマホのスピーカーなど 1 つで鳴らすと音が痩せます。ステレオ幅の FX やパンを控えめにしてください。`);
      // Leaning to one side (over 400 Hz, where the ear places a sound): the panned tracks are not shared out.
      if (Math.abs(whole.balanceDb) > 1.5) {
        const to = whole.balanceDb > 0 ? "左" : "右";
        const other = whole.balanceDb > 0 ? "右" : "左";
        points.push(`音が${to}に寄っています(中高域で${to}が ${Math.abs(whole.balanceDb).toFixed(1)} dB 大きい)。${to}に振ったトラックのうち大きいものを${other}へ移すと釣り合います。目安は 1 dB 以内。`);
      }
      // A compressor of the user's own on the master (the automatic one is held to what does not widen the gap).
      if (project.masterFx.compressor.on && !project.masterFx.compressor.auto) points.push(`マスターにコンプが入っています(レシオ ${project.masterFx.compressor.ratio}:1)。マスターのコンプはドラムの頭を通してほかを下げるので、ピークと聞こえの大きさの差を広げがちです(2 曲で測って 0.1〜1.0 dB 広がりました)。音を詰めたいなら、外して「密度を上げる」を使ってください(「自分で入れた FX も整える」をオンにした「まとめて自動ミックス」は、曲に合わせて軽くかけ直します。「仕上げ」が「なし」なら外します)。`);
      if (song.peakDb > 0) points.push(`曲全体が 0 dB を超えます(トゥルーピーク +${song.peakDb.toFixed(1)} dB)。再生と書き出しでは抑えますが、そのぶん潰れます。全体の音量(フェーダー)かマスターのコンプのメイクアップを下げると素直な音になります。`);
      const leads = [...lufsOf].filter(([i]) => roles[i] === "lead" || roles[i] === "audio").map(([, l]) => l);
      const lead = leads.length ? Math.max(...leads) : null;
      if (lead !== null) {
        for (const [i, l] of lufsOf) {
          const t = project.tracks[i];
          // (The bass may sit over the lead by what ベースの強さ asks for.)
          const allowed = lead + 1 + (roles[i] === "bass" ? project.bassLevelDb : roles[i] === "chords" || roles[i] === "backing" || roles[i] === "harmony" ? project.chordsLevelDb : 0);
          if (roles[i] !== "lead" && roles[i] !== "audio" && roles[i] !== "drum" && l > allowed) points.push(`「${t.name}」(${ROLE_NAMES[roles[i]]})がメロディより ${(l - lead).toFixed(1)} dB 大きく、メロディを隠しがちです。`);
          // (Unheard by the ear model is said below, with what covers it; this is for where it could not be measured.)
          if (l < lead - 24 && !listened[i].heard) points.push(`「${t.name}」はメロディより ${(lead - l).toFixed(0)} dB 小さく、ほとんど聞こえません(要らなければミュート、要るなら音量を上げる)。`);
        }
      } else points.push("メロディのトラックがありません。ミックスの列で役割を「メロディ」にすると、自動の音量・EQ の基準になります。");
      points.push(...buriedPoints(listened));
      // A drum part on a melodic track (design.md 59): its keys sound as pitches of the cut.
      for (const [i, t] of project.tracks.entries()) {
        const g = rollPanel.drumGuessOf(i);
        if (g) points.push(`「${t.name}」は${g.sure ? "ドラムの打ち込みのようです" : "キックの 4 つ打ちかもしれません"}(${drumKeysText(g)})が、素材の音源で鳴るトラックなので、ドラムの鍵がそのまま音の高さになっています。ミックスの列の「⚠ ドラム?」か、トラックの「ドラムトラックにする」でドラムトラックに変えられます${g.sure ? "(自動の役割はドラムとして扱っています)" : ""}。`);
      }
      // The kick through the bass (only with a kick to hit: a song without one has no punch to lose).
      const kicks = project.tracks.some((t, i) => heard.has(i) && t.kind === "drum" && t.notes.some((n) => KICK_KEYS.includes(n.pitch)));
      if (kicks && whole.punchDb !== undefined && whole.punchDb < PUNCH_DB - 1)
        points.push(`キックの立ち上がりが弱めです(低音で ${whole.punchDb.toFixed(1)} dB、目安 ${PUNCH_DB} dB 以上)。ベースに埋もれて「ドン」が丸く聞こえやすいので、ドラムのトランジェントでアタックを上げるか、ベースを少し下げてください(「まとめて自動ミックス」はトランジェントを自動で入れます)。`);
      const wet = project.tracks.filter((t, i) => heard.has(i) && t.fx.reverb.on);
      // (Many rooms at a little each are fine: counted only when they are also heavy on average.)
      const meanWet = wet.reduce((x, t) => x + t.fx.reverb.mix, 0) / Math.max(1, wet.length);
      if (wet.length >= 3 && wet.length > (heard.size * 2) / 3 && meanWet >= 0.15) points.push(`${heard.size} 本中 ${wet.length} 本にリバーブがかかっていて、量も平均 ${Math.round(meanWet * 100)}% と多めです。全体がぼやけやすいので、速いパートや低いパートからは外すか、「自分で入れた FX も整える」をオンにして「まとめて自動ミックス」を試してください。`);
      // (Only when the lows were still short after the fit: a shelf at its top that got there is fine.)
      if (project.masterFx.eq.on && project.masterFx.eq.lowDb >= 6 && (rollPanel.lowsShortDb ?? -Infinity) < -6) points.push("マスター EQ の低音が上限(+6 dB)です。低音が足りない曲は、EQ よりシンセベースを重ねるほうが効果的です(「マスター EQ を目安に寄せる」のあと、足りなければ下にボタンが出ます)。");
      // The top short (the automatic mixing puts エア there): said while none is on.
      const top = whole.bands ? topOf(whole.bands, targetOf(rollPanel.balanceStyle())) : null;
      if (top && top.highsDb < -AIR_FROM_DB && !project.masterFx.air.on) points.push(`高い音(8 kHz より上)が目安より約 ${(-top.highsDb).toFixed(0)} dB 足りず、こもって聞こえるかもしれません。「高音を足す」(「まとめて自動ミックス」にも入っています)で、マスターの「エア」を必要なだけ入れられます。`);
      // The bass's lows worked against (a low cut over them, a swaying pan), and names given twice: said up top too.
      for (const r of rows) for (const n of r.notes) if (/ローカット|左右に揺れる|低音が削れて/.test(n)) points.push(`「${r.name}」: ${n}。ベースは低い音が仕事なので、FX の EQ のローカット・オートパン・フィルターを外すのが目安です。`);
      const names = rows.map((r) => r.name);
      const twice = [...new Set(names.filter((n, k) => names.indexOf(n) !== k))];
      if (twice.length) points.push(`同じ名前のトラックがあります(${twice.map((n) => `「${n}」`).join("、")})。見分けやすいように名前を変えてください。`);
      for (const r of rows) if (r.peakDb !== null && r.peakDb > 0) points.push(`「${r.name}」だけで 0 dB を超えています(+${r.peakDb.toFixed(1)} dB)。トラックの音量か FX(コンプのメイクアップなど)を下げてください。`);
      rollPanel.showDiagnosis(rows, song, points);
      // (A track's own remarks sit in the table's last column: said here too, so 0 件 never hides one.)
      const noted = rows.filter((r) => r.notes.length).length;
      rollPanel.info.textContent = `診断しました: 曲全体 ${song.lufs.toFixed(1)} LUFS・ピーク ${song.peakDb.toFixed(1)} dBTP、気になる点 ${points.length} 件${noted ? `・トラックごとの注意 ${noted} 本` : ""}(下の「診断の結果」)。`;
    } finally {
      lock.busy = false;
    }
  }
  rollPanel.onDiagnose = () => void mixes.during(diagnoseMix);
}
