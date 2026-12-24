// What a song track plays its notes on (shared by the AudioWorklet and the
// offline song export, so the file sounds as the page does): an Engine on one
// cut, a drum track's rendered one-shots, or the plain backing.

import { Engine, type LongVibrato, type NoteBends, type NoteExpr, type PreparedSource } from "../engine/engine";
import { BackingSynth } from "./backing";
import { CHOP_NAMES, nameOf } from "./chop";
import type { TrackSound } from "./player";
import { StretchReader } from "./stretch";
import { sourceAt, stretches, type WarpMark } from "./warp";
import { fadeSec, type AmpOver, type NoteFades } from "../instrument/types";
import type { Drumize } from "../engine/drumize";

/** Drum keys that cut each other off (open / closed / pedal hi-hat). */
const CHOKE: ReadonlyMap<number, number> = new Map([
  [42, 1],
  [44, 1],
  [46, 1],
]);
/** How fast a choked hit fades (samples per step of its gain, about 5 ms). */
const CHOKE_FADE = 240;

/** An Engine as a track's sound, remembering which instrument and source it was set up with. */
/** A clip of an audio track: its material's recording (looked up when it starts), from offsetSec in, at `rate` times its speed (absent = 1; `tape`: its pitch going with it). */
export interface ClipSpec {
  material: string;
  offsetSec: number;
  rate?: number;
  tape?: boolean;
  /** Its stretch markers (design.md 97); `rate` is then its speed after the last. */
  marks?: WarpMark[];
  /** It starts this far inside itself (seconds): a loop that begins in the middle of it. */
  fromSec?: number;
  fadeIn?: ClipFade;
  fadeOut?: ClipFade;
}

/** A clip's fade (seconds from the clip's start: from where to where it runs). `even`: a crossfade between two different sounds (as loud in its middle as at its ends). */
export interface ClipFade {
  from: number;
  to: number;
  even?: boolean;
}

const CLIP_FADE_SEC = 0.004;
/** Samples read from a clip at a time. */
const CLIP_BLOCK = 128;

/**
 * An audio track: note i starts clip i (its recording from its offset, at its speed); the note's
 * end stops it. `resume` starts a clip part-way (playback that starts inside it).
 */
export class ClipSound implements TrackSound {
  clips: ClipSpec[] = [];
  private readonly sampleRate: number;
  /** The recordings by material id (at this sample rate), or null when not loaded. */
  private readonly lookup: (material: string) => Float32Array[] | null;
  /** (age: samples since the clip's own start; run: since this voice began; stopping of stopFrom: the fade where it is stopped.) */
  private voices: { clip: number; reader: StretchReader; rate: number; parts: { at: number; src: number; rate: number }[]; part: number; fades: { out: boolean; from: number; to: number; even: boolean }[]; length: number; gain: number; age: number; run: number; stopping: number; stopFrom: number }[] = [];
  private readonly l = new Float32Array(CLIP_BLOCK);
  private readonly r = new Float32Array(CLIP_BLOCK);
  private readonly fade: number;
  /** The track's own fades (design.md 75): a clip's start and after its end; null = the short ones against clicks. */
  private fades: NoteFades | null = null;
  private bpm = 120;

  constructor(sampleRate: number, lookup: (material: string) => Float32Array[] | null) {
    this.sampleRate = sampleRate;
    this.lookup = lookup;
    this.fade = Math.max(1, Math.round(CLIP_FADE_SEC * sampleRate));
  }

  setFades(fades: NoteFades | null): void {
    this.fades = fades;
  }
  setTempo(bpm: number): void {
    if (bpm > 0) this.bpm = bpm;
  }
  /** A fade of the track's in samples — never shorter than the one against clicks. */
  private fadeOf(side: "in" | "out"): number {
    const f = this.fades?.[side];
    return f ? Math.max(this.fade, Math.round(fadeSec(f.sec, f.beats, this.bpm) * this.sampleRate)) : this.fade;
  }

  noteOn(note: number, velocity: number): void {
    this.resume(note, 0, velocity);
  }

  /** Starts clip `note` `into` seconds in. */
  resume(note: number, into: number, velocity: number): void {
    const clip = this.clips[note];
    const channels = clip ? this.lookup(clip.material) : null;
    if (!clip || !channels?.length) return;
    this.stop(note);
    const intoSec = into + (clip.fromSec ?? 0);
    const sr = this.sampleRate;
    const pos = Math.round(sourceAt(clip, intoSec) * sr);
    if (pos >= channels[0].length) return;
    const age = Math.max(0, Math.round(intoSec * sr));
    const parts = stretches(clip).map((s) => ({ at: Math.round(s.sec * sr), src: s.src * sr, rate: s.rate }));
    let part = 0;
    while (part + 1 < parts.length && parts[part + 1].at <= age) part++;
    const rate = parts[part].rate;
    const fades = [
      ...(clip.fadeIn ? [{ out: false, from: clip.fadeIn.from * sr, to: clip.fadeIn.to * sr, even: !!clip.fadeIn.even }] : []),
      ...(clip.fadeOut ? [{ out: true, from: clip.fadeOut.from * sr, to: clip.fadeOut.to * sr, even: !!clip.fadeOut.even }] : []),
    ].filter((f) => f.to > f.from);
    this.voices.push({ clip: note, reader: new StretchReader(channels, sr, pos, rate, !clip.tape, (clip.marks ?? []).map((m) => Math.round(m.src * sr))), rate, parts, part, fades, length: channels[0].length, gain: velocity, age, run: 0, stopping: -1, stopFrom: 1 });
  }

  /** The clip's end: it fades over the track's 終わり (the short fade without one). */
  private stop(note: number): void {
    const fade = this.fadeOf("out");
    for (const v of this.voices) if (v.clip === note && v.stopping < 0) v.stopping = v.stopFrom = fade;
  }

  noteOff(note: number): void {
    this.stop(note);
  }

  /** (A stop, a loop's wrap: at once, whatever the track's fade.) */
  allOff(): void {
    for (const v of this.voices) if (v.stopping < 0 || v.stopping > this.fade) {
      v.stopFrom = v.stopping < 0 ? this.fade : (v.stopFrom * this.fade) / v.stopping;
      v.stopping = this.fade;
    }
  }

  render(left: Float32Array, right: Float32Array, frames: number): void {
    left.fill(0, 0, frames);
    right.fill(0, 0, frames);
    const fadeIn = this.fadeOf("in");
    for (const v of this.voices) {
      for (let at = 0, count = 0; at < frames && v.stopping !== 0; at += count) {
        count = Math.min(CLIP_BLOCK, frames - at);
        // A stretch marker reached: on from there at the next stretch's speed.
        while (v.part + 1 < v.parts.length && v.parts[v.part + 1].at <= v.age) {
          const p = v.parts[++v.part];
          v.rate = p.rate;
          v.reader.turn(p.src + (v.age - p.at) * p.rate, p.rate);
        }
        if (v.part + 1 < v.parts.length) count = Math.min(count, v.parts[v.part + 1].at - v.age);
        let pos = v.reader.pos;
        v.reader.read(this.l, this.r, count);
        for (let i = 0; i < count; i++) {
          if (pos >= v.length || v.stopping === 0) {
            v.stopping = 0;
            break;
          }
          // Short fades where it starts (also part-way) and where it is stopped or the recording ends: no clicks.
          // (The track's 入り counts from the clip's own start: playback that starts inside it is not faded in again.)
          let g = v.gain * Math.min(1, (v.run + 1) / this.fade, (v.age + 1) / fadeIn, (v.length - pos) / v.rate / this.fade);
          for (const f of v.fades) {
            const t = Math.max(0, Math.min(1, (v.age - f.from) / (f.to - f.from)));
            const up = f.out ? 1 - t : t;
            if (up < 1) g *= f.even ? Math.sin((up * Math.PI) / 2) : up;
          }
          if (v.stopping > 0) {
            g *= v.stopping / v.stopFrom;
            v.stopping--;
          }
          left[at + i] += this.l[i] * g;
          right[at + i] += this.r[i] * g;
          pos += v.rate;
          v.age++;
          v.run++;
        }
      }
    }
    this.voices = this.voices.filter((v) => v.stopping !== 0);
  }

  idle(): boolean {
    return this.voices.length === 0;
  }
}

export class EngineSound implements TrackSound {
  readonly engine: Engine;
  constructor(sampleRate: number) {
    this.engine = new Engine(sampleRate);
  }
  instrument: string | null = null;
  source: PreparedSource | null = null;
  setGlide(sec: number): void {
    this.engine.setGlide(sec);
  }
  /** The tempo: a fade set in beats follows it. */
  setTempo(bpm: number): void {
    this.engine.setTempo(bpm);
  }
  /** The track's own fades, in place of the cut's (design.md 75). */
  setFades(fades: NoteFades | null): void {
    this.engine.setFades(fades);
  }
  /** The track's own 離したら止める, in place of the cut's (design.md 76). */
  setStop(stop: boolean | null): void {
    this.engine.setStop(stop);
  }
  /** The track's own 強弱の効き方 and 音の消え方, in place of the cut's (design.md 78). */
  setAmp(over: AmpOver | null): void {
    this.engine.setAmp(over);
  }
  /** The track's ドラム化 (design.md 116). */
  setDrumize(d: Drumize | null): void {
    this.engine.setDrumize(d);
  }
  setLongVibrato(v: LongVibrato | null): void {
    this.engine.setLongVibrato(v);
  }
  setNoteBends(b: NoteBends | null): void {
    this.engine.setNoteBends(b);
  }
  /** A song's note hands its length on: a "stretch" sustain fills it (and a long one gets 長い音にビブラート); and its place in its phrase (しゃくり・フォール). */
  noteOn(note: number, velocity: number, _drum = false, lengthSec?: number, expr?: NoteExpr): void {
    this.engine.noteOn(note, velocity, lengthSec, expr);
  }
  /** ブレス before a phrase (when the track has it). */
  breath(lengthSec: number): void {
    this.engine.breath(lengthSec);
  }
  noteOff(note: number): void {
    this.engine.noteOff(note);
  }
  allOff(): void {
    this.engine.allOff();
  }
  render(left: Float32Array, right: Float32Array, frames: number): void {
    this.engine.render(left, right, frames);
  }
  idle(): boolean {
    return this.engine.activeVoices() === 0;
  }
}

/**
 * 音階セット (design.md 71): a track whose notes play a different cut by their name — each cut an Engine of its own,
 * a note going to the one its name plays (`plays`: name → index into `parts`, −1 for none). A note is moved by
 * what lies between it and that cut's recorded pitch, as on a track of one cut.
 */
export class ChopSound implements TrackSound {
  /** The cuts' engines (one per cut, however many names play it). */
  parts: EngineSound[] = [];
  /** Name (0–11) → the part that plays it, or −1. */
  plays: number[] = new Array(CHOP_NAMES).fill(-1);
  /** The part each sounding note went to (its note-off goes there, whatever the names play by then). */
  private readonly held = new Map<number, EngineSound>();
  private bpm = 120;
  private fades: NoteFades | null = null;
  private stop: boolean | null = null;
  private amp: AmpOver | null = null;
  private drumize: Drumize | null = null;
  private bufL = new Float32Array(128);
  private bufR = new Float32Array(128);

  /** The parts and what each name plays; a part that is gone lets go of its notes. */
  set(parts: EngineSound[], plays: readonly number[]): void {
    for (const p of this.parts) if (!parts.includes(p)) p.allOff();
    for (const p of parts) {
      p.setTempo(this.bpm);
      p.setFades(this.fades);
      p.setStop(this.stop);
      p.setAmp(this.amp);
      p.setDrumize(this.drumize);
    }
    for (const [note, p] of this.held) if (!parts.includes(p)) this.held.delete(note);
    this.parts = parts;
    this.plays = Array.from({ length: CHOP_NAMES }, (_, i) => plays[i] ?? -1);
  }
  setLongVibrato(v: LongVibrato | null): void {
    for (const p of this.parts) p.setLongVibrato(v);
  }
  setNoteBends(b: NoteBends | null): void {
    for (const p of this.parts) p.setNoteBends(b);
  }
  private partOf(note: number): EngineSound | null {
    return this.parts[this.plays[nameOf(note)]] ?? null;
  }
  noteOn(note: number, velocity: number, _drum = false, lengthSec?: number, expr?: NoteExpr): void {
    const part = this.partOf(note);
    const was = this.held.get(note);
    if (was && was !== part) was.noteOff(note);
    if (!part) {
      this.held.delete(note);
      return;
    }
    this.held.set(note, part);
    part.noteOn(note, velocity, false, lengthSec, expr);
  }
  noteOff(note: number): void {
    this.held.get(note)?.noteOff(note);
    this.held.delete(note);
  }
  allOff(): void {
    for (const p of this.parts) p.allOff();
    this.held.clear();
  }
  render(left: Float32Array, right: Float32Array, frames: number): void {
    left.fill(0, 0, frames);
    if (right !== left) right.fill(0, 0, frames);
    if (this.bufL.length < frames) {
      this.bufL = new Float32Array(frames);
      this.bufR = new Float32Array(frames);
    }
    for (const p of this.parts) {
      if (p.idle()) continue;
      p.render(this.bufL, this.bufR, frames);
      for (let i = 0; i < frames; i++) left[i] += this.bufL[i];
      if (right !== left) for (let i = 0; i < frames; i++) right[i] += this.bufR[i];
    }
  }
  idle(): boolean {
    return this.parts.every((p) => p.idle());
  }
  setTempo(bpm: number): void {
    this.bpm = bpm;
    for (const p of this.parts) p.setTempo(bpm);
  }
  /** The track's own fades: every cut of the set gets them. */
  setFades(fades: NoteFades | null): void {
    this.fades = fades;
    for (const p of this.parts) p.setFades(fades);
  }
  /** The track's own 離したら止める: every cut of the set. */
  setStop(stop: boolean | null): void {
    this.stop = stop;
    for (const p of this.parts) p.setStop(stop);
  }
  /** The track's own 強弱の効き方 and 音の消え方: every cut of the set. */
  setAmp(over: AmpOver | null): void {
    this.amp = over;
    for (const p of this.parts) p.setAmp(over);
  }
  /** The track's ドラム化: every cut of the set. */
  setDrumize(d: Drumize | null): void {
    this.drumize = d;
    for (const p of this.parts) p.setDrumize(d);
  }
  /** Voices sounding, over all its cuts. */
  get sounding(): number {
    let n = 0;
    for (const p of this.parts) n += p.engine.activeVoices();
    return n;
  }
}

/**
 * A drum's hits made ahead for more than one way of striking it (design.md 68): `hits[layer][take]`, each the
 * channels of one hit. The layers go from soft to hard, each made for its velocity in `velocities` — a strike
 * between two plays both, mixed. A layer's takes differ a little and follow one another, so a run of hits is not
 * the same hit over and over.
 */
export interface HitSet {
  velocities: number[];
  hits: Float32Array[][][];
  /**
   * The layers are recordings of their own (design.md 101): `velocities` are where each begins, and a strike plays
   * the one it falls in, alone.
   */
  switched?: boolean;
}
/** What a drum row plays: one hit (its channels), or a set of them. */
export type DrumHits = Float32Array[] | HitSet;

/** A drum track: each row a rendered one-shot, played as it is (no pitch change, no note-off), or the plain drum sound of a GM key. */
export class SampleSound implements TrackSound {
  /** Row → sample, as the track was loaded. */
  rows: (DrumHits | null)[] = [];
  /** Row → GM drum key, for a row on the plain drum sound (簡易ドラム). */
  keys: (number | null)[] = [];
  /** (`other`: the next layer up, mixed in by `mix` — a strike between two layers.) */
  private voices: { sample: Float32Array[]; other: Float32Array[] | null; mix: number; at: number; gain: number; row: number; fade: number }[] = [];
  /** Per row, how many strikes of a set with takes there were and the take the last one got. */
  private readonly turns = new Map<number, { count: number; last: number }>();
  /** Rows are GM drum keys (a kit): an open hi-hat is cut off by a closed one and the other way round. */
  chokes = false;
  private readonly synth: BackingSynth | null;
  /** (A crash rings over a second while the kick, the snare and the hats go on: 16 cut it short.) */
  private static readonly MAX_VOICES = 48;
  constructor(sampleRate?: number) {
    this.synth = sampleRate ? new BackingSynth(sampleRate) : null;
  }
  noteOn(row: number, velocity: number): void {
    if (this.chokes) {
      const group = CHOKE.get(row);
      if (group !== undefined) for (const v of this.voices) if (v.row !== row && CHOKE.get(v.row) === group && v.fade === 0) v.fade = CHOKE_FADE;
    }
    const hits = this.rows[row];
    if (!hits) {
      const key = this.keys[row];
      if (key !== null && key !== undefined) this.synth?.noteOn(key, velocity, true);
      return;
    }
    // Too many at once: the oldest still at full fades out (no click), and makes room once it has.
    if (this.voices.length >= SampleSound.MAX_VOICES) {
      const oldest = this.voices.find((v) => v.fade === 0);
      if (oldest) oldest.fade = CHOKE_FADE;
      if (this.voices.length >= 2 * SampleSound.MAX_VOICES) this.voices.shift();
    }
    if (Array.isArray(hits)) {
      this.voices.push({ sample: hits, other: null, mix: 0, at: 0, gain: velocity, row, fade: 0 });
      return;
    }
    // A set: the layers on either side of how hard it is struck (the nearest one past the ends), and the take whose turn it is.
    const v = hits.velocities;
    let low = 0;
    while (low < v.length - 1 && velocity >= v[low + 1]) low++;
    const mix = !hits.switched && low < v.length - 1 && velocity > v[low] ? (velocity - v[low]) / (v[low + 1] - v[low]) : 0;
    const take = this.take(row, hits.hits[low].length);
    const sample = hits.hits[low][take];
    if (!sample) return;
    this.voices.push({ sample, other: mix > 0 ? (hits.hits[low + 1][take] ?? null) : null, mix, at: 0, gain: velocity, row, fade: 0 });
  }
  /**
   * The take a strike gets: not the one before it, otherwise without a pattern (a hat on every sixteenth would get
   * the same take on every beat if they went round in order) — and the same from the song's start every time, so
   * a file rendered twice is the same file.
   */
  private take(row: number, takes: number): number {
    if (takes <= 1) return 0;
    const turn = this.turns.get(row) ?? { count: 0, last: -1 };
    let x = (Math.imul(row + 1, 0x9e3779b1) ^ Math.imul(turn.count + 1, 0x85ebca6b)) >>> 0;
    x ^= x >>> 15;
    x = Math.imul(x, 0x2c1b3c6d) >>> 0;
    x ^= x >>> 12;
    let take = (x >>> 0) % takes;
    if (take === turn.last) take = (take + 1) % takes;
    this.turns.set(row, { count: turn.count + 1, last: take });
    return take;
  }
  noteOff(): void {
    // a one-shot plays to its end
  }
  /** Everything fades out over a few ms (a loop's wrap, a stop): no click. */
  allOff(): void {
    for (const v of this.voices) if (v.fade === 0) v.fade = CHOKE_FADE;
    this.synth?.allOff();
  }
  render(left: Float32Array, right: Float32Array, frames: number): void {
    left.fill(0, 0, frames);
    if (right !== left) right.fill(0, 0, frames);
    this.synth?.renderAdd(left, right, frames, 1);
    for (const v of this.voices) {
      const l = v.sample[0];
      const r = v.sample[1] ?? l;
      // (A strike between two layers: both, by their shares — the same take, so one hit shaped two ways.)
      const ol = v.other ? v.other[0] : null;
      const or = v.other ? (v.other[1] ?? v.other[0]) : null;
      const length = ol ? Math.max(l.length, ol.length) : l.length;
      const n = Math.min(frames, length - v.at);
      for (let i = 0; i < n; i++) {
        let g = v.gain;
        if (v.fade > 0) {
          g *= v.fade / CHOKE_FADE;
          v.fade = Math.max(1e-9, v.fade - 1);
        }
        const at = v.at + i;
        if (ol && or) {
          const a = 1 - v.mix;
          left[i] += ((at < l.length ? l[at] * a : 0) + (at < ol.length ? ol[at] * v.mix : 0)) * g;
          if (right !== left) right[i] += ((at < r.length ? r[at] * a : 0) + (at < or.length ? or[at] * v.mix : 0)) * g;
        } else {
          left[i] += l[at] * g;
          if (right !== left) right[i] += r[at] * g;
        }
      }
      v.at += n;
    }
    // (A choked hit is done once its fade has run out.)
    this.voices = this.voices.filter((v) => v.at < Math.max(v.sample[0].length, v.other ? v.other[0].length : 0) && !(v.fade > 0 && v.fade < 1));
  }
  idle(): boolean {
    return this.voices.length === 0 && (this.synth?.idle() ?? true);
  }

  get sounding(): number {
    return this.voices.length;
  }
}

export class BackingSound implements TrackSound {
  private readonly synth: BackingSynth;
  constructor(sampleRate: number) {
    this.synth = new BackingSynth(sampleRate);
  }
  /** The tones' 音色 (SYNTH_PRESETS). */
  setPreset(id: string | undefined): void {
    this.synth.setPreset(id);
  }
  noteOn(note: number, velocity: number, drum: boolean): void {
    this.synth.noteOn(note, velocity, drum);
  }
  noteOff(note: number, drum: boolean): void {
    this.synth.noteOff(note, drum);
  }
  allOff(): void {
    this.synth.allOff();
  }
  render(left: Float32Array, right: Float32Array, frames: number): void {
    left.fill(0, 0, frames);
    if (right !== left) right.fill(0, 0, frames);
    this.synth.renderAdd(left, right, frames, 1);
  }
  idle(): boolean {
    return this.synth.idle();
  }
}

