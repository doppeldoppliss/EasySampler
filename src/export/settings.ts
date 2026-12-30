// The settings file (design.md 5): everything the user decided about a
// material — the cuts with their markers and parameters, the export
// settings — and nothing of the audio. Small enough to keep in
// localStorage per material (so reopening the same file restores it) and
// to save / load as JSON by hand.

import type { PitchCorrection } from "../analysis/corrections";
import { normalizeRemoved } from "../instrument/layout";
import { clampMarkers } from "../instrument/markers";
import { DEFAULT_EXPORT, DEFAULT_FX, DEFAULT_PARAMS, FADE_BEATS_MAX, PATTERN_STEPS, type ExportSettings, type FxBeats, type FxSettings, type InstrumentParams, type Markers, type SliceBeats, type StepBeats } from "../instrument/types";

export interface CutSettings {
  /** Stable within its material: a track names the cut it plays by it. */
  id: string;
  name: string;
  markers: Markers;
  params: InstrumentParams;
  note: number;
  noteMode: "auto" | "manual";
}

export interface SettingsFile {
  app: "EasySampler" | "MADDAW";
  version: 1;
  savedAt: string;
  material: { name: string; durationSec: number; sampleRate: number; channels: number };
  export: ExportSettings;
  cuts: CutSettings[];
  currentCut: number;
  /** Hand corrections to the pitch analysis (applied to the original analysis, in order). */
  corrections: PitchCorrection[];
  /** The pitch search range the analysis was run with (探索範囲), when narrowed. */
  pitchRange?: { low: number; high: number };
}

/** A fresh id for a cut (or a material): short, random enough within a project. */
export function newCutId(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

export function serializeSettings(file: Omit<SettingsFile, "app" | "version" | "savedAt">): string {
  const full: SettingsFile = { app: "EasySampler", version: 1, savedAt: new Date().toISOString(), ...file };
  return JSON.stringify(full, null, 2);
}

/** Parses and sanitises a settings file; throws when it isn't one. Unknown fields are dropped, missing ones filled from the defaults. */
export function parseSettings(text: string): SettingsFile {
  const raw: unknown = JSON.parse(text);
  if (!isRecord(raw) || (raw.app !== "EasySampler" && raw.app !== "MADDAW") || raw.version !== 1) throw new Error("EasySampler の設定ファイルではありません");
  const material = isRecord(raw.material) ? raw.material : {};
  const cutsRaw = Array.isArray(raw.cuts) ? raw.cuts : [];
  const cuts = cutsRaw.map((c, i) => sanitizeCut(c, i)).filter((c): c is CutSettings => c !== null);
  if (cuts.length === 0) throw new Error("サンプリング済音源がありません");
  const exp = sanitizeExport(raw.export);
  return {
    app: "EasySampler",
    version: 1,
    savedAt: typeof raw.savedAt === "string" ? raw.savedAt : "",
    material: {
      name: typeof material.name === "string" ? material.name : "",
      durationSec: num(material.durationSec, 0),
      sampleRate: num(material.sampleRate, 0),
      channels: num(material.channels, 1),
    },
    export: exp,
    cuts,
    currentCut: Math.max(0, Math.min(cuts.length - 1, Math.round(num(raw.currentCut, 0)))),
    corrections: sanitizeCorrections(raw.corrections),
    pitchRange: sanitizeRange(raw.pitchRange),
  };
}

function sanitizeCorrections(raw: unknown): PitchCorrection[] {
  if (!Array.isArray(raw)) return [];
  const kinds = ["octave-up", "octave-down", "shift", "set", "unvoiced", "voiced"] as const;
  const out: PitchCorrection[] = [];
  for (const c of raw) {
    if (!isRecord(c) || !kinds.includes(c.kind as never)) continue;
    const start = num(c.start, Number.NaN);
    const end = num(c.end, Number.NaN);
    if (!(start >= 0) || !(end > start)) continue;
    const kind = c.kind as PitchCorrection["kind"];
    const correction: PitchCorrection = { start, end, kind };
    if (kind === "shift") correction.cents = clamp(num(c.cents, 0), -2400, 2400);
    if (kind === "set") correction.midi = clamp(num(c.midi, 60), 0, 127);
    out.push(correction);
  }
  return out;
}

/** The analysis's pitch search range (MIDI notes), when the user narrowed it. */
function sanitizeRange(raw: unknown): { low: number; high: number } | undefined {
  if (!isRecord(raw)) return undefined;
  const low = clamp(Math.round(num(raw.low, 24)), 12, 120);
  const high = clamp(Math.round(num(raw.high, 107)), 12, 120);
  return high > low ? { low, high } : undefined;
}

function sanitizeCut(raw: unknown, index: number): CutSettings | null {
  if (!isRecord(raw) || !isRecord(raw.markers)) return null;
  const m = raw.markers;
  const markers = clampMarkers({
    rangeStart: num(m.rangeStart, 0),
    rangeEnd: num(m.rangeEnd, 1),
    attack: num(m.attack, 0),
    sustainStart: num(m.sustainStart, 0),
    sustainEnd: num(m.sustainEnd, 1),
    // (No tail: its start is the sustain's end.)
    tailStart: num(m.sustainEnd, 1),
    removed: Array.isArray(m.removed)
      ? m.removed.filter((r): r is Record<string, unknown> => isRecord(r)).map((r) => ({ start: num(r.start, 0), end: num(r.end, 0) }))
      : undefined,
  });
  const removed = normalizeRemoved(markers.removed, markers.rangeStart, markers.rangeEnd);
  if (removed.length) markers.removed = removed;
  else delete markers.removed;
  return {
    id: typeof raw.id === "string" && raw.id ? raw.id : newCutId(),
    // (Named before 区間 became 音源: the default names follow.)
    name: typeof raw.name === "string" && raw.name.trim() ? raw.name.replace(/^区間 (\d+)$/, "音源 $1") : `音源 ${index + 1}`,
    markers,
    params: sanitizeParams(raw.params),
    note: Math.max(0, Math.min(127, Math.round(num(raw.note, 60)))),
    noteMode: raw.noteMode === "manual" ? "manual" : "auto",
  };
}

function sanitizeParams(raw: unknown): InstrumentParams {
  const p = readParams(raw);
  // The sustain switched off while drawn out (before 作り方): a one-shot of the head, its 伸ばし方 kept for 伸ばす.
  if (!p.sustainEnabled && p.sustainMode !== "none") {
    p.heldSustainMode = p.sustainMode;
    p.sustainMode = "none";
  }
  return p;
}

const HELD_MODES = ["pool", "loop", "wavetable", "stretch"] as const;

function readParams(raw: unknown): InstrumentParams {
  const d = DEFAULT_PARAMS;
  if (!isRecord(raw)) return structuredClone(d);
  const wobble = isRecord(raw.wobble) ? raw.wobble : {};
  const amp = isRecord(raw.amp) ? raw.amp : {};
  return {
    root: num(raw.root, d.root),
    rootMode: raw.rootMode === "manual" ? "manual" : "auto",
    pitchMode: raw.pitchMode === "resample" || raw.pitchMode === "wsola" ? raw.pitchMode : "preserve-length",
    flatten: clamp(num(raw.flatten, d.flatten), 0, 1),
    tune: sanitizeTune(raw.tune, d.tune),
    unvoicedFollow: typeof raw.unvoicedFollow === "boolean" ? raw.unvoicedFollow : d.unvoicedFollow,
    force: (() => {
      const f = (raw.force && typeof raw.force === "object" ? raw.force : {}) as Record<string, unknown>;
      return {
        mode: f.mode === "comb" || f.mode === "vocoder" ? f.mode : ("off" as const),
        scope: f.scope === "all" ? ("all" as const) : ("unvoiced" as const),
        amount: clamp(num(f.amount, d.force.amount), 0, 1),
      };
    })(),
    stopOnRelease: raw.stopOnRelease === true,
    transposeOnly: raw.transposeOnly === true,
    driftFix: raw.driftFix !== false,
    // (Named sustainOnlySynth and on by default until 2026-11-03: that old value is not read, so every cut starts off.)
    keepHeadContour: raw.keepHeadContour === true,
    levelEven: clamp(num(raw.levelEven, d.levelEven), 0, 1),
    formantSemitones: clamp(num(raw.formantSemitones, d.formantSemitones), -12, 12),
    // (Older files stored on / off.)
    formantFollow: typeof raw.formantFollow === "boolean" ? (raw.formantFollow ? 0.5 : 0) : clamp(num(raw.formantFollow, d.formantFollow), 0, 1),
    unvoicedGainDb: clamp(num(raw.unvoicedGainDb, d.unvoicedGainDb), -60, 12),
    sustainEnabled: typeof raw.sustainEnabled === "boolean" ? raw.sustainEnabled : d.sustainEnabled,
    sustainMode: raw.sustainMode === "loop" || raw.sustainMode === "none" || raw.sustainMode === "wavetable" || raw.sustainMode === "stretch" ? raw.sustainMode : "pool",
    heldSustainMode: HELD_MODES.find((m) => m === raw.heldSustainMode) ?? (HELD_MODES.find((m) => m === raw.sustainMode) ?? d.heldSustainMode),
    wavetableCycles: clamp(Math.round(num(raw.wavetableCycles, d.wavetableCycles)), 1, 16),
    stretch: {
      head: clamp(num(isRecord(raw.stretch) ? raw.stretch.head : undefined, d.stretch.head), 0.25, 4),
    },
    wobble: {
      vibratoCents: clamp(num(wobble.vibratoCents, d.wobble.vibratoCents), 0, 200),
      vibratoHz: clamp(num(wobble.vibratoHz, d.wobble.vibratoHz), 1, 12),
      vibratoDelaySec: clamp(num(wobble.vibratoDelaySec, d.wobble.vibratoDelaySec), 0, 5),
      vibratoAttackSec: clamp(num(wobble.vibratoAttackSec, d.wobble.vibratoAttackSec), 0, 5),
      vibratoReleaseSec: clamp(num(wobble.vibratoReleaseSec, d.wobble.vibratoReleaseSec), 0, 5),
      vibratoPhase: clamp(num(wobble.vibratoPhase, d.wobble.vibratoPhase), 0, 1),
      tremoloDepth: clamp(num(wobble.tremoloDepth, d.wobble.tremoloDepth), 0, 1),
      smoothSec: clamp(num(wobble.smoothSec, d.wobble.smoothSec), 0, 1),
      keepDrift: clamp(num(wobble.keepDrift, d.wobble.keepDrift), -1, 1),
      keepModulation: clamp(num(wobble.keepModulation, d.wobble.keepModulation), -1, 1),
      driftCents: clamp(num(wobble.driftCents, d.wobble.driftCents), 0, 100),
      micro: typeof wobble.micro === "boolean" ? wobble.micro : d.wobble.micro,
    },
    amp: {
      attack: clamp(num(amp.attack, d.amp.attack), 0, 5),
      decay: clamp(num(amp.decay, d.amp.decay), 0, 10),
      sustain: clamp(num(amp.sustain, d.amp.sustain), 0, 1),
      release: clamp(num(amp.release, d.amp.release), 0, 10),
      velocitySens: clamp(num(amp.velocitySens, d.amp.velocitySens), 0, 1),
      fadeOut: clamp(num(amp.fadeOut, d.amp.fadeOut), 0, 10),
      // (A fade set in beats; left out when it is not.)
      ...fadeBeats("attackBeats", amp.attackBeats),
      ...fadeBeats("releaseBeats", amp.releaseBeats),
      ...fadeBeats("fadeOutBeats", amp.fadeOutBeats),
    },
    maxVoices: d.maxVoices,
  };
}

const FX_BEATS: FxBeats[] = [0.25, 0.5, 1, 2, 4, 8];

/** The effect rack; anything missing or out of range falls back to the default (off). */
/** An effect rack read back (a track's or the master's): anything missing or odd is put right. */
export function sanitizeFx(raw: unknown): FxSettings {
  const d = DEFAULT_FX;
  const r = isRecord(raw) ? raw : {};
  const part = (key: keyof FxSettings) => (isRecord(r[key]) ? (r[key] as Record<string, unknown>) : {});
  const on = (p: Record<string, unknown>) => p.on === true;
  const beats = (v: unknown, fallback: FxBeats) => (FX_BEATS.includes(v as FxBeats) ? (v as FxBeats) : fallback);
  const t = part("transient");
  const co = part("compressor");
  const de = part("delay");
  const rv = part("reverb");
  const DELAY_BEATS = [0.25, 0.5, 0.75, 1, 1.5, 2];
  const e = part("eq");
  const sa = part("saturation");
  const a = part("air");
  const fi = part("filter");
  const c = part("crush");
  const ch = part("chorus");
  const w = part("width");
  const sp = part("spread");
  const p = part("pan");
  const l = part("limiter");
  const cl = part("clip");
  const g = part("gate");
  const du = part("duck");
  const st = part("stutter");
  const steps = (v: unknown, fallback: boolean[]) => (Array.isArray(v) && v.length === PATTERN_STEPS ? v.map((x) => x === true) : [...fallback]);
  const stepBeats = (v: unknown, fallback: StepBeats): StepBeats => (v === 0.25 || v === 0.5 ? v : fallback);
  const sliceBeats = (v: unknown): SliceBeats => (v === 0.0625 || v === 0.125 || v === 0.25 || v === 0.5 ? v : d.stutter.sliceBeats);
  return {
    stutter: { on: on(st), steps: steps(st.steps, d.stutter.steps), stepBeats: stepBeats(st.stepBeats, d.stutter.stepBeats), sliceBeats: sliceBeats(st.sliceBeats), fade: clamp(num(st.fade, d.stutter.fade), 0, 0.9) },
    duck: {
      on: on(du),
      ...(typeof du.auto === "boolean" ? { auto: du.auto } : {}),
      source: typeof du.source === "string" && du.source ? du.source : "beat",
      beats: du.beats === 0.5 || du.beats === 2 ? du.beats : 1,
      depthDb: clamp(num(du.depthDb, d.duck.depthDb), -40, 0),
      releaseMs: clamp(num(du.releaseMs, d.duck.releaseMs), 20, 1000),
      thresholdDb: clamp(num(du.thresholdDb, d.duck.thresholdDb), -60, 0),
    },
    gate: { on: on(g), steps: steps(g.steps, d.gate.steps), stepBeats: stepBeats(g.stepBeats, d.gate.stepBeats), depth: clamp(num(g.depth, d.gate.depth), 0, 1), smoothMs: clamp(num(g.smoothMs, d.gate.smoothMs), 2, 50) },
    transient: { on: on(t), ...(t.auto === true ? { auto: true } : {}), attackDb: clamp(num(t.attackDb, d.transient.attackDb), -24, 24), sustainDb: clamp(num(t.sustainDb, d.transient.sustainDb), -24, 24) },
    compressor: {
      on: on(co),
      ...(co.auto === true ? { auto: true } : {}),
      thresholdDb: clamp(num(co.thresholdDb, d.compressor.thresholdDb), -60, 0),
      ratio: clamp(num(co.ratio, d.compressor.ratio), 1, 20),
      attackMs: clamp(num(co.attackMs, d.compressor.attackMs), 0.1, 200),
      releaseMs: clamp(num(co.releaseMs, d.compressor.releaseMs), 10, 2000),
      makeupDb: clamp(num(co.makeupDb, d.compressor.makeupDb), 0, 24),
    },
    delay: {
      on: on(de),
      beats: (DELAY_BEATS.includes(de.beats as number) ? de.beats : d.delay.beats) as FxSettings["delay"]["beats"],
      feedback: clamp(num(de.feedback, d.delay.feedback), 0, 0.9),
      highCutHz: clamp(num(de.highCutHz, d.delay.highCutHz), 500, 20000),
      pingPong: typeof de.pingPong === "boolean" ? de.pingPong : d.delay.pingPong,
      mix: clamp(num(de.mix, d.delay.mix), 0, 1),
      ...(de.auto === true ? { auto: true } : {}),
    },
    reverb: {
      on: on(rv),
      ...(typeof rv.auto === "boolean" ? { auto: rv.auto } : {}),
      size: clamp(num(rv.size, d.reverb.size), 0, 1),
      damping: clamp(num(rv.damping, d.reverb.damping), 0, 1),
      preDelayMs: clamp(num(rv.preDelayMs, d.reverb.preDelayMs), 0, 200),
      mix: clamp(num(rv.mix, d.reverb.mix), 0, 1),
    },
    eq: {
      on: on(e),
      ...(typeof e.auto === "boolean" ? { auto: e.auto } : {}),
      ...(e.auto === true && Number.isFinite(e.toneDb) ? { toneDb: clamp(num(e.toneDb, 0), -24, 24) } : {}),
      lowCutHz: clamp(num(e.lowCutHz, d.eq.lowCutHz), 0, 2000),
      lowDb: clamp(num(e.lowDb, d.eq.lowDb), -24, 24),
      lowHz: clamp(num(e.lowHz, d.eq.lowHz), 20, 1000),
      midDb: clamp(num(e.midDb, d.eq.midDb), -24, 24),
      midHz: clamp(num(e.midHz, d.eq.midHz), 100, 10000),
      midQ: clamp(num(e.midQ, d.eq.midQ), 0.2, 10),
      mid2Db: clamp(num(e.mid2Db, 0), -24, 24),
      mid2Hz: clamp(num(e.mid2Hz, 300), 100, 10000),
      mid2Q: clamp(num(e.mid2Q, 1), 0.2, 10),
      highDb: clamp(num(e.highDb, d.eq.highDb), -24, 24),
      highHz: clamp(num(e.highHz, d.eq.highHz), 1000, 18000),
      highCutHz: clamp(num(e.highCutHz, d.eq.highCutHz), 500, 20000),
    },
    saturation: { on: on(sa), ...(sa.auto === true ? { auto: true } : {}), drive: clamp(num(sa.drive, d.saturation.drive), 0, 1), mix: clamp(num(sa.mix, d.saturation.mix), 0, 1) },
    air: { on: on(a), ...(a.auto === true ? { auto: true } : {}), amount: clamp(num(a.amount, d.air.amount), 0, 1) },
    filter: {
      on: on(fi),
      type: fi.type === "highpass" || fi.type === "bandpass" ? fi.type : "lowpass",
      cutoffHz: clamp(num(fi.cutoffHz, d.filter.cutoffHz), 40, 18000),
      resonance: clamp(num(fi.resonance, d.filter.resonance), 0, 1),
      lfoOctaves: clamp(num(fi.lfoOctaves, d.filter.lfoOctaves), 0, 6),
      lfoBeats: beats(fi.lfoBeats, d.filter.lfoBeats),
    },
    crush: { on: on(c), bits: clamp(Math.round(num(c.bits, d.crush.bits)), 1, 16), downsample: clamp(Math.round(num(c.downsample, d.crush.downsample)), 1, 64), mix: clamp(num(c.mix, d.crush.mix), 0, 1) },
    chorus: { on: on(ch), ...(ch.auto === true ? { auto: true } : {}), rateHz: clamp(num(ch.rateHz, d.chorus.rateHz), 0.05, 8), depthMs: clamp(num(ch.depthMs, d.chorus.depthMs), 0, 15), mix: clamp(num(ch.mix, d.chorus.mix), 0, 1) },
    spread: { on: on(sp), amount: clamp(num(sp.amount, d.spread.amount), 0, 1), fromHz: clamp(num(sp.fromHz, d.spread.fromHz), 0, 2000), ms: clamp(num(sp.ms, d.spread.ms), 3, 30) },
    width: { on: on(w), side: clamp(num(w.side, d.width.side), 0, 3), midDb: clamp(num(w.midDb, d.width.midDb), -24, 12), fromHz: clamp(num(w.fromHz, d.width.fromHz), 0, 8000) },
    pan: { on: on(p), depth: clamp(num(p.depth, d.pan.depth), 0, 1), beats: beats(p.beats, d.pan.beats) },
    clip: { on: on(cl), ...(cl.auto === true ? { auto: true } : {}), thresholdDb: clamp(num(cl.thresholdDb, d.clip.thresholdDb), -36, 0) },
    limiter: { on: on(l), ...(l.auto === true ? { auto: true } : {}), gainDb: clamp(num(l.gainDb, d.limiter.gainDb), 0, 24), ceilingDb: clamp(num(l.ceilingDb, d.limiter.ceilingDb), -24, 0), releaseMs: clamp(num(l.releaseMs, d.limiter.releaseMs), 5, 1000) },
  };
}

function sanitizeTune(raw: unknown, d: InstrumentParams["tune"]): InstrumentParams["tune"] {
  const r = isRecord(raw) ? raw : {};
  return { retuneSec: clamp(num(r.retuneSec, d.retuneSec), 0, 1) };
}

function sanitizeExport(raw: unknown): ExportSettings {
  const d = DEFAULT_EXPORT;
  if (!isRecord(raw)) return structuredClone(d);
  const destinations = ["generic", "garageband", "vital", "decent"] as const;
  const formats = ["single", "loop", "multisample", "wavetable"] as const;
  return {
    lengthMode: raw.lengthMode === "seconds" ? "seconds" : "beats",
    beats: clamp(num(raw.beats, d.beats), 0.25, 64),
    bpm: clamp(num(raw.bpm, d.bpm), 20, 400),
    seconds: clamp(num(raw.seconds, d.seconds), 0.1, 60),
    destination: destinations.includes(raw.destination as never) ? (raw.destination as ExportSettings["destination"]) : d.destination,
    format: formats.includes(raw.format as never) ? (raw.format as ExportSettings["format"]) : d.format,
  };
}


function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** A fade's length in beats as a setting's own key — nothing when it is not set in beats. */
function fadeBeats<K extends string>(key: K, v: unknown): { [P in K]?: number } {
  const beats = typeof v === "number" && Number.isFinite(v) ? Math.min(FADE_BEATS_MAX, v) : 0;
  return (beats > 0 ? { [key]: beats } : {}) as { [P in K]?: number };
}

function num(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * A material's settings after its recording is cut down to [from, from + lengthSec) (素材を切り詰める): every
 * cut's markers and removed stretches and every hand correction move back by `from`, kept within the new length
 * (what lay outside is gone).
 */
export function trimSettings<T extends Pick<SettingsFile, "cuts" | "corrections" | "material">>(s: T, from: number, lengthSec: number): T {
  const at = (t: number) => Math.min(lengthSec, Math.max(0, t - from));
  const span = <R extends { start: number; end: number }>(r: R): R => ({ ...r, start: at(r.start), end: at(r.end) });
  return {
    ...s,
    material: { ...s.material, durationSec: lengthSec },
    cuts: s.cuts.map((c) => ({
      ...c,
      markers: clampMarkers({
        ...c.markers,
        rangeStart: at(c.markers.rangeStart),
        rangeEnd: at(c.markers.rangeEnd),
        attack: at(c.markers.attack),
        sustainStart: at(c.markers.sustainStart),
        sustainEnd: at(c.markers.sustainEnd),
        tailStart: at(c.markers.tailStart),
        removed: (c.markers.removed ?? []).map(span).filter((r) => r.end > r.start),
      }),
    })),
    corrections: s.corrections.map(span).filter((c) => c.end > c.start),
  };
}
