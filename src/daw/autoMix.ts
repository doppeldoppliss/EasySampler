// Mixing done for you, from the tracks' roles (design.md 36): volumes to a
// balance (each track's loudness against the lead's), a clean-up EQ on each
// track (a low cut under its notes, a dip where it covers the lead), the bass
// and the accompaniment ducking to the kick, each track's octave brought
// toward its cut's recorded pitch, and a room on each by its part. Each is a
// starting point, undoable, for the ear to finish.

import { DEFAULT_FX, type FxSettings } from "../instrument/types";
import { BAND_HZ } from "../fx/balance";
import type { FinishLevel } from "../fx/finish";
import { MAX_TRACK_GAIN, type Note } from "./model";
import type { Role } from "./roles";

// ------------------------------------------------------------ volumes

/** How loud each part sits against the lead (dB, LUFS): the reference (an audio track, or the lead) at 0. */
// (The bass as loud as the lead, as electronic music and 音MAD have it: at −2 it was heard as weak.)
export const LEVEL_FROM_LEAD: Record<Role, number> = { audio: 0, lead: 0, bass: 0, drum: -1, chords: -5, backing: -6, harmony: -8 };

/**
 * 強調 (design.md 52): a track marked so sits this much over the others of its part (dB). A real song's two melodies
 * that play together at one level covered each other (each heard 6.6–8.1%); the one marked stands out of the other.
 * (At 3 dB the user brought the two tracks they marked up by hand to 5.3 and 6.6 dB over their parts.)
 */
export const EMPHASIS_DB = 6;

export interface LevelIn {
  role: Role;
  /** Its notes: tracks of one part share its level only where they play together (a melody passed from track to track by section does not). */
  notes?: readonly Note[];
  /**
   * Its share of its part's level against the others of the part (1 when absent): a synth bass under voice basses
   * is the floor of the lows, so it takes 2 — half the bass's power with one voice bass beside it, not a third.
   */
  weight?: number;
  /** 強調: dB over its part's level (EMPHASIS_DB when the track is marked; 0 or absent: none). */
  liftDb?: number;
  /** Its loudness as it plays now (integrated LUFS, with its gain), null when it was not measured (silent, muted). */
  lufs: number | null;
  gain: number;
  /** Not to be moved against the others (the drums, with ドラムも整える off): it only follows the whole song down. */
  keep?: boolean;
}

/**
 * New gains (null: leave it) bringing each measured track to its part's level. The reference keeps its gain: the
 * first audio track (原曲・伴奏), else the lead, else the loudest. Several tracks of one part share its level
 * (four accompaniments, each 6 dB under one).
 */
export function balanceGains(tracks: readonly LevelIn[], maxGain: number, extraDb: Partial<Record<Role, number>> = {}): { gains: (number | null)[]; reference: number; loweredDb: number } {
  const levelOf = (role: Role) => LEVEL_FROM_LEAD[role] + (extraDb[role] ?? 0);
  const measured = tracks.map((t, i) => ({ ...t, i })).filter((t): t is LevelIn & { i: number; lufs: number } => t.lufs !== null && Number.isFinite(t.lufs));
  if (!measured.length) return { gains: tracks.map(() => null), reference: -1, loweredDb: 0 };
  const leads = measured.filter((t) => t.role === "lead");
  const ref =
    measured.find((t) => t.role === "audio") ??
    (leads.length ? leads.reduce((a, b) => ((b.notes?.length ?? 0) > (a.notes?.length ?? 0) ? b : a)) : undefined) ??
    measured.reduce((a, b) => (b.lufs > a.lufs ? b : a));
  const groups = new Map<Role, (LevelIn & { i: number; lufs: number })[]>();
  for (const t of measured) groups.set(t.role, [...(groups.get(t.role) ?? []), t]);
  const at = new Map([...groups].map(([role, g]) => [role, g.every((t) => t.notes) ? together(g.map((t) => t.notes!)) : g.length]));
  const share = (role: Role) => 10 * Math.log10(at.get(role) ?? 1);
  // (Weighted within the part: a track's dB against the part's mean weight; the powers still add up to the part's.)
  const meanWeight = new Map([...groups].map(([role, g]) => [role, g.reduce((a, t) => a + (t.weight ?? 1), 0) / g.length]));
  const tilt = (t: LevelIn) => 10 * Math.log10((t.weight ?? 1) / (meanWeight.get(t.role) ?? 1));
  // The lead's level, from the reference's (which is where its part says it is).
  const lift = (t: LevelIn) => t.liftDb ?? 0;
  const lead = ref.lufs - levelOf(ref.role) + share(ref.role) - tilt(ref) - lift(ref);
  const wanted = tracks.map(() => null as number | null);
  for (const t of measured) {
    if (t === ref) continue;
    const want = lead + levelOf(t.role) - share(t.role) + tilt(t) + lift(t);
    if (!t.keep) wanted[t.i] = t.gain * 10 ** ((want - t.lufs) / 20);
  }
  // A track that would need more than the fader gives: everything (the reference too) comes down by the
  // difference instead, so the balance holds (a quiet kit would otherwise stop at the top, under its level).
  const most = Math.max(...wanted.map((g) => g ?? 0));
  const lower = most > maxGain ? maxGain / most : 1;
  const gains = wanted.map((g) => (g === null ? null : Math.max(0.01, g * lower)));
  if (lower < 1) for (const t of measured) if (t === ref || t.keep) gains[t.i] = Math.max(0.01, t.gain * lower);
  return { gains, reference: ref.i, loweredDb: -20 * Math.log10(lower) };
}

/**
 * ドラムを整える (design.md 115): the drums alone brought to their level, as balanceGains would, the other tracks left
 * (null). Drums that would need more than the fader gives stop at its top together, `shortDb` under their level —
 * nothing else comes down for them. With the drums themselves the reference (nothing to set them against): none.
 */
export function drumGains(tracks: readonly LevelIn[], maxGain: number, extraDb: Partial<Record<Role, number>> = {}): { gains: (number | null)[]; reference: number; shortDb: number } {
  const { gains, reference } = balanceGains(tracks, Infinity, extraDb);
  if (reference < 0 || tracks[reference].role === "drum") return { gains: tracks.map(() => null), reference: -1, shortDb: 0 };
  const drums = gains.map((g, i) => (tracks[i].role === "drum" ? g : null));
  const most = Math.max(0, ...drums.map((g) => g ?? 0));
  const held = most > maxGain ? maxGain / most : 1;
  return { gains: drums.map((g) => (g === null ? null : g * held)), reference, shortDb: -20 * Math.log10(held) };
}

/** How many of these tracks sound at once, on average, wherever any of them does (in quarter-beat steps). */
export function together(tracks: readonly (readonly Note[])[]): number {
  const count = new Map<number, number>();
  for (const notes of tracks) {
    const steps = new Set<number>();
    for (const n of notes) for (let k = Math.floor(n.start * 4); k < Math.ceil((n.start + n.length) * 4); k++) steps.add(k);
    for (const k of steps) count.set(k, (count.get(k) ?? 0) + 1);
  }
  if (!count.size) return 1;
  let sum = 0;
  for (const c of count.values()) sum += c;
  return Math.max(1, sum / count.size);
}

// ------------------------------------------------------------ what the automatic mixing put in

/**
 * Whether a track's EQ / sidechain / reverb is the automatic mixing's (so it may replace or take it out) rather than
 * set by hand: marked so; or, made before the mark was kept, exactly what it makes (a sidechain to the kick; a room
 * by its formula; a clean-up EQ); an EQ switched on but doing nothing counts as unset. One changed by hand since says
 * so (`auto: false`): an automatic dip whose second bell the user had turned, or a sidechain to the kick whose depth
 * they had set, still looked like an early automatic one and was set over by the next run.
 */
export function madeByAuto(fx: FxSettings, kind: "eq" | "duck" | "reverb", bpm: number): boolean {
  if (!fx[kind].on || fx[kind].auto) return true;
  const own = fx[kind].auto === false;
  if (own && kind !== "eq") return false;
  if (kind === "duck") return fx.duck.source === "kick";
  if (kind === "reverb") {
    const r = fx.reverb;
    return (r.damping === 0.45 || r.damping === 0.6) && r.preDelayMs === preDelayFor(bpm) && r.size === roomSize(bpm);
  }
  const e = fx.eq;
  const flat = e.lowDb === 0 && e.highDb === 0 && e.highCutHz >= 20000 && !e.mid2Db;
  if (flat && e.lowCutHz === 0 && e.midDb === 0) return true;
  if (own) return false;
  return e.midQ === 1.4 && (e.midDb === -2 || e.midDb === -3) ? true : flat && e.lowCutHz >= 40 && e.midDb === 0 && e.midHz === 1500 && e.midQ === 1;
}

// ------------------------------------------------------------ the clean-up EQ

const hzOf = (pitch: number) => 440 * 2 ** ((pitch - 69) / 12);

/** The low cut for a track: a little under its lowest notes (the 5th percentile), between 40 and 250 Hz. */
export function lowCutFor(notes: readonly Note[]): number {
  if (!notes.length) return 0;
  const sorted = notes.map((n) => n.pitch).sort((a, b) => a - b);
  const low = sorted[Math.floor(sorted.length * 0.05)];
  return Math.round(Math.min(250, Math.max(40, 0.7 * hzOf(low))));
}

/** A band spectrum (BAND_HZ, dB) against its own mean over 200 Hz – 5 kHz: where it is stronger than itself on average. */
function relative(db: readonly number[]): number[] {
  let sum = 0;
  let n = 0;
  BAND_HZ.forEach((hz, j) => {
    if (hz >= 200 && hz <= 5000) {
      sum += db[j];
      n++;
    }
  });
  return db.map((x) => x - sum / n);
}

/**
 * Where a track covers the lead: the band between 300 Hz and 4 kHz where both are strongest against themselves,
 * and how much to dip it there (2–3 dB); null when they do not meet (the lead not strong anywhere the track is).
 */
export function maskingDip(lead: readonly number[], track: readonly number[]): { hz: number; db: number } | null {
  const l = relative(lead);
  const t = relative(track);
  let best = -1;
  let score = 0;
  BAND_HZ.forEach((hz, j) => {
    if (hz < 300 || hz > 4000 || l[j] < 1 || t[j] < 0) return;
    const s = l[j] + t[j];
    if (s > score) {
      score = s;
      best = j;
    }
  });
  if (best < 0) return null;
  return { hz: Math.round(BAND_HZ[best]), db: score > 8 ? -3 : -2 };
}

/**
 * The tracks as the clean-up EQ measures them: those whose EQ it is about to set (`indices`) with that EQ off. A
 * dip it put in last time, left in while measuring, lowers its own band and sends the next dip to another — and
 * the run after that back again (design.md 80: one track's dip went between 315 Hz and 1 kHz, run after run).
 */
export function withoutEq<T extends { fx: FxSettings }>(tracks: readonly T[], indices: readonly number[]): T[] {
  return tracks.map((t, i) => (indices.includes(i) && t.fx.eq.on ? { ...t, fx: { ...t.fx, eq: { ...t.fx.eq, on: false } } } : t));
}

// ------------------------------------------------------------ 厚みを出す (design.md 81)

/**
 * 厚みを出す: a part whose peak stands THICK_OVER_DB or more over the aim (`plr`: its peak over its loudness, dB)
 * gets the track's ピークを丸める where the peak comes down to the aim, no further than `maxDb` under its highest
 * peak. 控えめ aims where the master's 密度を上げる does; 強め near where the user had brought parts by hand
 * (compressor, saturation, limiter: 9 to 11 dB, the bare voice parts standing 12 to 16). Which of them — or none —
 * is the song's own setting (`Project.thick`): on the song it was tried on neither moved the mix's loudness, peak
 * or what is heard of each part, so it is a matter of the parts' colour, for the ear.
 */
export type Thick = "off" | "light" | "strong";
export const THICK: Record<Exclude<Thick, "off">, { plr: number; maxDb: number }> = { light: { plr: 12, maxDb: 6 }, strong: { plr: 10, maxDb: 8 } };
export const THICK_OVER_DB = 1;
/** The lowest height a track's ピークを丸める takes (its range in the FX panel and in what is kept). */
const CLIP_LOWEST_DB = -36;

/**
 * Whether 厚みを出す may set this track's rounding: a part of notes on a cut or the 簡易シンセ — not the drums (their
 * first milliseconds are the punch キックの立ち上がり keeps, and the master rounds what stands out of the mix), not a
 * long recording (it is a finished sound) — and one whose peaks are not already worked by hand (a compressor, a
 * limiter, or a rounding of the user's own).
 */
export function thickenable(role: Role, kind: "melodic" | "drum" | "audio", fx: FxSettings): "yes" | "kind" | "own" {
  // (A cut struck like a drum — ドラム化 — is the drums' too.)
  if (kind !== "melodic" || role === "drum") return "kind";
  return fx.compressor.on || fx.limiter.on || (fx.clip.on && !fx.clip.auto) ? "own" : "yes";
}

/**
 * The track as 厚みを出す measures it: without the rounding itself, without what comes after it in the chain (the
 * ducking, the limiter) and on the way to the mix (volume, pan and their lines; the shared room's send), so the
 * height the measurement finds is the height at the rounding.
 */
export function bareForClip<T extends BareTrack>(t: T, sharedRoom: boolean): T {
  const bare = bareTrack(t, sharedRoom);
  return { ...bare, fx: { ...bare.fx, clip: { ...bare.fx.clip, on: false }, duck: { ...bare.fx.duck, on: false }, limiter: { ...bare.fx.limiter, on: false } } };
}

type BareTrack = { fx: FxSettings; gain: number; pan: number; volumeAuto: unknown[]; panAuto: unknown[] };

/**
 * A track as its own chain gives it, before the way to the mix: volume 1, in the middle, no volume or pan lines, and
 * nothing sent to the shared room (a room of its own is in the chain and stays).
 */
export function bareTrack<T extends BareTrack>(t: T, sharedRoom: boolean): T {
  return { ...t, gain: 1, pan: 0, volumeAuto: [], panAuto: [], fx: sharedRoom ? { ...t.fx, reverb: { ...t.fx.reverb, on: false } } : t.fx };
}

/** The rounding 厚みを出す sets from what was measured (null: none — near enough already, or out of the effect's range). */
export function thickClip(found: { thresholdDb: number; beforePlr: number; afterPlr: number } | null | undefined, plr: number): FxSettings["clip"] | null {
  if (!found || found.beforePlr < plr + THICK_OVER_DB || !(found.afterPlr < found.beforePlr)) return null;
  if (found.thresholdDb < CLIP_LOWEST_DB || found.thresholdDb > 0) return null;
  return { on: true, auto: true, thresholdDb: found.thresholdDb };
}

/**
 * The tracks without what the later steps put in — 広げる's chorus, the melody's delay and 厚みを出す's rounding: what the clean-up EQ
 * measures (it is set first, and they are set again from the sound it leaves).
 */
export function withoutLaterAutos<T extends { fx: FxSettings }>(tracks: readonly T[]): T[] {
  return tracks.map((t) => {
    const clip = t.fx.clip.on && !!t.fx.clip.auto;
    const chorus = t.fx.chorus.on && !!t.fx.chorus.auto;
    const delay = t.fx.delay.on && !!t.fx.delay.auto;
    if (!clip && !chorus && !delay) return t;
    return { ...t, fx: { ...withoutAutoDelay(t.fx), ...(clip ? { clip: { on: false, thresholdDb: t.fx.clip.thresholdDb } } : {}), ...(chorus ? { chorus: withoutAuto(t.fx.chorus) } : {}) } };
  });
}

// ------------------------------------------------------------ 広げる (design.md 82)

/**
 * 広げる: a chord or backing part that is mono on its own (a cut is) gets a chorus, its amount fitted so that the
 * part's side stands `sideDb` under its mid from 400 Hz up (the width stereoImage measures). 強め is where the
 * user's own chorus (the effect's defaults) put a part: −12.5 dB; 控えめ a little under it. Which — or none — is
 * the song's setting (`Project.wide`).
 */
export type Wide = "off" | "light" | "strong";
export const WIDE: Record<Exclude<Wide, "off">, { sideDb: number }> = { light: { sideDb: -15 }, strong: { sideDb: -12 } };
/** A part whose side is within this of the aim, or over it, is wide enough as it is. */
export const WIDE_NEAR_DB = 3;
/** The chorus the fit measures with (the effect's own defaults), and the amounts it may come out at. */
export const WIDE_REF_MIX = DEFAULT_FX.chorus.mix;
const WIDE_MIX_LEAST = 0.1;
const WIDE_MIX_MOST = 0.6;

/**
 * Whether 広げる may set this track's chorus: a part of notes that plays chords, the accompaniment or a harmony (the
 * melody, the bass and the drums keep the middle; a long recording is a finished sound), and one the user has not
 * widened themself (a chorus, an auto-pan or モノラルを広げる of their own).
 */
export function widenable(role: Role, kind: "melodic" | "drum" | "audio", fx: FxSettings): "yes" | "kind" | "own" {
  if (kind !== "melodic" || (role !== "chords" && role !== "backing" && role !== "harmony")) return "kind";
  return (fx.chorus.on && !fx.chorus.auto) || fx.pan.on || fx.spread.on ? "own" : "yes";
}

/** The chorus 広げる measures with and sets (the effect's default speed and depth; `mix` is what it fits). */
export function wideChorus(mix: number): FxSettings["chorus"] {
  return { on: true, auto: true, rateHz: DEFAULT_FX.chorus.rateHz, depthMs: DEFAULT_FX.chorus.depthMs, mix };
}

/**
 * The chorus amount that brings a part's side to `aimDb`, from the side measured with the reference amount (the
 * side grows in step with the amount: 25% and 40% measured 4.4 dB apart, 4.1 by the ratio). Null: nothing measured.
 */
export function chorusMixFor(aimDb: number, sideAtRefDb: number): number | null {
  if (!Number.isFinite(sideAtRefDb)) return null;
  const mix = WIDE_REF_MIX * 10 ** ((aimDb - sideAtRefDb) / 20);
  return Math.round(Math.min(WIDE_MIX_MOST, Math.max(WIDE_MIX_LEAST, mix)) * 100) / 100;
}

const withoutAuto = (c: FxSettings["chorus"]): FxSettings["chorus"] => ({ on: false, rateHz: c.rateHz, depthMs: c.depthMs, mix: c.mix });

// ------------------------------------------------------------ a delay on a fast melody (design.md 83)

/**
 * A melody too fast for a room (残響 gives none to notes under a sixteenth: it would only blur them) gets a delay
 * instead: an eighth note, darkened, crossing from side to side, its amount fitted so that the echoes stand
 * `sideDb` under the voice (measured as the part's side against its mid from 400 Hz up: with the part in the
 * middle, the side is the echoes alone). Which — or none — is the song's setting (`Project.echo`).
 */
/**
 * 強弱 (design.md 86): how far 場面の強弱を付ける — in まとめて自動ミックス too — brings the song's thinnest scenes
 * down on the master volume line (dB); "off": no line.
 */
export type Dynamics = "off" | "light" | "strong";
export const DYNAMICS_DB: Record<Exclude<Dynamics, "off">, number> = { light: 3, strong: 5 };

export type Echo = "off" | "light" | "strong";
export const ECHO: Record<Exclude<Echo, "off">, { sideDb: number }> = { light: { sideDb: -20 }, strong: { sideDb: -15 } };
export const ECHO_REF_MIX = DEFAULT_FX.delay.mix;
const ECHO_MIX_LEAST = 0.05;
/** (No more than 自分で入れた FX も整える leaves a delay at.) */
const ECHO_MIX_MOST = 0.3;

/**
 * Whether the melody's delay may go on this track: "kind" — not a melody of notes; "room" — slow enough for a room
 * (残響 sees to it); "own" — the user gave it a delay or a room themself; "yes".
 */
export function echoable(role: Role, kind: "melodic" | "drum" | "audio", fx: FxSettings, lengthBeats: number): "yes" | "kind" | "room" | "own" {
  if (kind !== "melodic" || role !== "lead") return "kind";
  if ((fx.delay.on && !fx.delay.auto) || (fx.reverb.on && !fx.reverb.auto)) return "own";
  return lengthBeats < SHORT_BEATS ? "yes" : "room";
}

/** The delay the step measures with and sets (`mix` is what it fits). */
export function echoDelay(mix: number): FxSettings["delay"] {
  return { on: true, auto: true, beats: 0.5, feedback: 0.25, highCutHz: 4000, pingPong: true, mix };
}

/** The delay amount that brings the echoes to `aimDb` under the voice, from the side measured with the reference amount. */
export function echoMixFor(aimDb: number, sideAtRefDb: number): number | null {
  if (!Number.isFinite(sideAtRefDb)) return null;
  const mix = ECHO_REF_MIX * 10 ** ((aimDb - sideAtRefDb) / 20);
  return Math.round(Math.min(ECHO_MIX_MOST, Math.max(ECHO_MIX_LEAST, mix)) * 100) / 100;
}

/**
 * The track as the delay's fit measures it: in the middle at volume 1 (bareTrack), with the reference delay, and
 * without anything else that gives a mono voice a side — a chorus, モノラルを広げる, an auto-pan, a room — so the
 * side that is measured is the echoes. (ステレオ幅 stays: it scales the echoes that are heard.)
 */
export function bareForEcho<T extends BareTrack>(t: T, sharedRoom: boolean): T {
  const bare = bareTrack(t, sharedRoom);
  const fx = bare.fx;
  return {
    ...bare,
    fx: { ...fx, chorus: { ...fx.chorus, on: false }, spread: { ...fx.spread, on: false }, pan: { ...fx.pan, on: false }, reverb: { ...fx.reverb, on: false }, delay: echoDelay(ECHO_REF_MIX) },
  };
}

/** A track's effects with the delay the automatic mixing put in taken out (its settings kept). */
export function withoutAutoDelay(fx: FxSettings): FxSettings {
  if (!(fx.delay.on && fx.delay.auto)) return fx;
  const { auto: _auto, ...rest } = fx.delay;
  return { ...fx, delay: { ...rest, on: false } };
}

/** A track's effects with the chorus 広げる put in taken out (its other settings kept). */
export function withoutAutoChorus(fx: FxSettings): FxSettings {
  return fx.chorus.on && fx.chorus.auto ? { ...fx, chorus: withoutAuto(fx.chorus) } : fx;
}

/**
 * The clean-up EQ: its low cut and the dip (when there is one), on an EQ otherwise flat — not on what the track's
 * switched-off EQ was left at (its shelves would come back on with it).
 */
export function cleanEq(lowCutHz: number, dip: { hz: number; db: number } | null): FxSettings["eq"] {
  return { ...DEFAULT_FX.eq, on: true, auto: true, lowCutHz, ...(dip ? { midHz: dip.hz, midDb: dip.db, midQ: 1.4 } : {}) };
}

// ------------------------------------------------------------ 音色を整える (design.md 122)

/** How far 音色を整える may move each part (dB): the melody the least — its sound is what the song is known by. */
const TONE_LIMITS: Partial<Record<Role, { cutDb: number; liftDb: number }>> = {
  lead: { cutDb: 3, liftDb: 2 },
  bass: { cutDb: 4, liftDb: 4 },
  chords: { cutDb: 4, liftDb: 3 },
  backing: { cutDb: 4, liftDb: 3 },
  harmony: { cutDb: 4, liftDb: 3 },
};

/** What may be done to this track's tone (0 / 0: listened to only — drums, long recordings, an EQ set by hand). */
export function toneLimits(role: Role, kind: "melodic" | "drum" | "audio", fx: FxSettings, bpm: number): { cutDb: number; liftDb: number } {
  return (kind === "melodic" && madeByAuto(fx, "eq", bpm) && TONE_LIMITS[role]) || { cutDb: 0, liftDb: 0 };
}

/** A track's effects without the bell 音色を整える put in, and the volume without what went with it (null: it has none). */
export function withoutTone(fx: FxSettings, gain: number): { fx: FxSettings; gain: number } | null {
  const { toneDb, ...eq } = fx.eq;
  if (!eq.auto || toneDb === undefined) return null;
  const rest = { ...eq, mid2Db: 0, mid2Hz: DEFAULT_FX.eq.mid2Hz, mid2Q: DEFAULT_FX.eq.mid2Q };
  // (On a track the clean-up EQ leaves alone — a bass — the bell was all there was.)
  const bare = rest.lowCutHz === 0 && rest.midDb === 0;
  return { fx: { ...fx, eq: bare ? { ...DEFAULT_FX.eq } : rest }, gain: Math.min(MAX_TRACK_GAIN, gain / 10 ** (toneDb / 20)) };
}

// ------------------------------------------------------------ ducking to the kick

/** How far each part ducks to the kick (dB); the lead, the drums and the audio do not. */
const DUCK_DB: Partial<Record<Role, number>> = { bass: -3, chords: -2, backing: -2, harmony: -2 };

/** Notes at least this long (beats, the median) make a part one that is held: only those duck, besides the bass. */
const HELD_BEATS = 1;

/** The middle of a track's note lengths (beats); 0 without notes. */
export function medianLength(notes: readonly Note[]): number {
  if (!notes.length) return 0;
  const s = notes.map((n) => n.length).sort((a, b) => a - b);
  return s[s.length >> 1];
}

/**
 * A track's ducking to the kick (null: it does not duck), gently (the whole song pumping is too much): the bass
 * (−4 dB), and chords or accompaniment that are held (notes a beat or longer, −2 dB); back up over about an
 * eighth note.
 */
export function kickDuck(role: Role, bpm: number, duck: FxSettings["duck"], lengthBeats: number): FxSettings["duck"] | null {
  const depthDb = DUCK_DB[role];
  if (depthDb === undefined || (role !== "bass" && lengthBeats < HELD_BEATS)) return null;
  // (The bass is back up within a sixteenth — down for half of each beat it lost body; the held parts take an eighth.)
  const releaseMs = role === "bass" ? Math.round(Math.min(200, Math.max(60, 15000 / bpm))) : Math.round(Math.min(300, Math.max(80, 30000 / bpm)));
  return { ...duck, on: true, auto: true, source: "kick", depthDb, releaseMs };
}

// ------------------------------------------------------------ the kick's punch

/**
 * キックの芯を残す (design.md 51): the kick's punch under 150 Hz (audio/punch.ts) a mix should have at least (dB) —
 * finished songs 8.5 and 10.7, a very loud one 6.6; a real song's hand mix 8.6 and its automatic mix 6.9 — and the
 * drum track's transient attacks tried to get there.
 */
export const PUNCH_DB = 8;
export const PUNCH_STEPS: readonly number[] = [2, 3, 4, 5];

/**
 * The attack (dB, 0 = none) from what each one gave (`tried` holds 0 too): none when the mix has the punch already,
 * else the least that reaches it, else the most tried if it brings at least half a dB.
 */
export function punchAttack(tried: readonly { attackDb: number; punchDb: number }[]): number {
  const none = tried.find((t) => t.attackDb === 0);
  if (!none || !Number.isFinite(none.punchDb) || none.punchDb >= PUNCH_DB) return 0;
  const up = tried.filter((t) => t.attackDb > 0 && Number.isFinite(t.punchDb)).sort((a, b) => a.attackDb - b.attackDb);
  const enough = up.find((t) => t.punchDb >= PUNCH_DB);
  if (enough) return enough.attackDb;
  const most = up[up.length - 1];
  return most && most.punchDb >= none.punchDb + 0.5 ? most.attackDb : 0;
}

/** 仕上げ (design.md 119): how much of the master's compressor, saturation, transient and limiter is asked for (fx/finish.ts). */
export type Finish = "off" | FinishLevel;

// ------------------------------------------------------------ air on the master (design.md 117)

/**
 * 高音を足す: where a song still falls short from 8 kHz up after the master EQ — sung by materials that have little
 * there, which a shelf at its +6 dB cannot raise far enough — the master's エア (a shelf and a little made of the
 * top) at the least amount tried that brings it within AIR_NEAR_DB of the target. A song short by less than
 * AIR_FROM_DB is left; no amount is taken that puts 5–8 kHz over the target by more than AIR_EDGE_DB.
 */
export const AIR_STEPS = [0.2, 0.3, 0.4, 0.5, 0.6];
export const AIR_FROM_DB = 4;
export const AIR_NEAR_DB = 3;
export const AIR_EDGE_DB = 3;
/** An amount that brings less than this (dB) is not worth its sound. */
const AIR_GAIN_DB = 1;

/** The amount for what was measured with none (`bare`) and with each of AIR_STEPS (0: none). */
export function airFor(bare: { highsDb: number }, tried: readonly { amount: number; highsDb: number; edgeDb: number }[]): number {
  if (!(bare.highsDb < -AIR_FROM_DB)) return 0;
  const can = tried.filter((t) => t.edgeDb <= AIR_EDGE_DB && t.highsDb >= bare.highsDb + AIR_GAIN_DB).sort((a, b) => a.amount - b.amount);
  return (can.find((t) => t.highsDb >= -AIR_NEAR_DB) ?? can[can.length - 1])?.amount ?? 0;
}

// ------------------------------------------------------------ rooms

/** How much room each part gets (the reverb's dry/wet); the bass, the drums and the audio get none. */
const ROOM_MIX: Partial<Record<Role, number>> = { lead: 0.06, chords: 0.11, backing: 0.12, harmony: 0.14 };

/** Notes shorter than this (beats, the median) make a part fast and short: it gets no room (it would only blur). */
const SHORT_BEATS = 0.25;

/**
 * A track's room by its part (null: none): its tail about two beats long at the tempo, its pre-delay a 64th note (31 ms at 120)
 * (so the note stays clear in front of it), the accompaniment a little darker (further back).
 */
export function roomFor(role: Role, bpm: number, reverb: FxSettings["reverb"], lengthBeats: number): FxSettings["reverb"] | null {
  const mix = ROOM_MIX[role];
  if (mix === undefined || lengthBeats < SHORT_BEATS) return null;
  return { ...reverb, on: true, auto: true, mix, size: roomSize(bpm), damping: role === "lead" ? 0.45 : 0.6, preDelayMs: preDelayFor(bpm) };
}

/** The room's size for a tail about two beats long. */
const roomSize = (bpm: number) => Math.round(Math.min(0.85, Math.max(0.35, 0.35 + (120 / bpm - 0.6) * 0.35)) * 100) / 100;
/** The pre-delay: a 64th note (10–60 ms). */
const preDelayFor = (bpm: number) => Math.round(Math.min(60, Math.max(10, 3750 / bpm)));
