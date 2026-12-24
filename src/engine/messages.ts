// What the page and the engine's AudioWorklet say to each other.
//
// Materials (prepared sources) and instruments (a cut of a material: markers
// and voice settings) are named by ids; tracks of a song play an instrument
// (or the plain backing); the "live" channel is what the keyboard plays.

import type { AmpOver, FxSettings, InstrumentParams, Markers, NoteFades } from "../instrument/types";
import type { Drumize } from "./drumize";
import type { SeqNote } from "../song/parts";
import type { AutoPoint, MixSettings, Room } from "../song/player";
import type { ClipSpec, DrumHits } from "../song/sounds";
import type { LongVibrato, NoteBends, PreparedSource } from "./engine";

/** 音階セット: the instrument each note name plays. */
export interface ChopSpec {
  slots: (string | null)[];
  fill: boolean;
}

export interface TrackSpec extends MixSettings {
  id: string;
  /** The instrument the notes play on, "backing" for the plain backing synth, "drum" for rendered one-shots, "audio" for clips, or "chop" for a cut per note name (`chop`). */
  instrument: string | "backing" | "drum" | "audio" | "chop";
  /** 音階セット (design.md 71): the instrument of each note name (C = 0 … B = 11; null: none of its own), and whether a name without one plays the nearest. */
  chop?: ChopSpec;
  /** An audio track: note i plays clip i (a material's recording from an offset). */
  clips?: ClipSpec[];
  notes: SeqNote[];
  /** A drum track: the one-shot (by sample id) each row plays; a note's pitch is its row. */
  samples?: (string | null)[];
  /** A drum track: the GM key of each row on the plain drum sound (null where a one-shot plays). */
  drumKeys?: (number | null)[];
  /** Portamento (seconds; 0 or absent = off). */
  glide?: number;
  /** The track's own fades, in place of its cuts' — on an audio track, its clips' (null or absent = none of its own). */
  fades?: NoteFades | null;
  /** The track's own 離したら止める, in place of its cuts' (null or absent = each cut's own). */
  stop?: boolean | null;
  /** The track's own 強弱の効き方 and 音の消え方, in place of its cuts' (null or absent = each cut's own). */
  amp?: AmpOver | null;
  /** ドラム化 (null or absent = none). */
  drumize?: Drumize | null;
  /** 長い音にビブラート (null or absent = off). */
  vibrato?: LongVibrato | null;
  /** しゃくり・フォール (null or absent = off). */
  bends?: NoteBends | null;
  /** On the plain backing: its tones' 音色 (SYNTH_PRESETS; absent = the default). */
  synth?: string;
}

export type ToEngine =
  | { type: "source"; material: string; source: PreparedSource | null }
  // hold: the note length a "stretch" sustain fills for this instrument when a note has none (the keyboard).
  | { type: "instrument"; id: string; material: string; markers: Markers; params: InstrumentParams; hold?: number }
  | { type: "dropInstrument"; id: string }
  // The note length the "stretch" sustain fills when a note has none (the keyboard; seconds).
  | { type: "hold"; sec: number }
  | { type: "tempo"; bpm: number }
  // The keyboard: which instrument it plays, through which effects.
  // master: the keyboard goes through the master effects too (the 曲 view: heard as in the song); otherwise it bypasses them.
  // chop: the keyboard on a 音階セット track — each key plays its name's instrument.
  | { type: "live"; instrument: string | null; fx: FxSettings | null; master?: boolean; chop?: ChopSpec | null; fades?: NoteFades | null; stop?: boolean | null; amp?: AmpOver | null; drumize?: Drumize | null }
  | { type: "noteOn"; note: number; velocity: number }
  | { type: "noteOff"; note: number }
  | { type: "allOff" }
  // A rendered one-shot (a drum row's sound), kept by id; null forgets it.
  | { type: "sample"; id: string; channels: DrumHits | null }
  | { type: "previewSample"; id: string }
  // A short note on an instrument (placing a note on a track's roll), apart from the keyboard.
  | { type: "preview"; instrument: string; note: number; sec: number; fades?: NoteFades | null; stop?: boolean | null; amp?: AmpOver | null; drumize?: Drumize | null }
  // A short note on the plain backing, in a 音色 (a 簡易シンセ track: placing a note, choosing its 音色).
  | { type: "previewSynth"; preset: string; note: number; sec: number }
  // A song: its tracks (replacing any), then play from `fromSec` at context frame `atFrame`.
  // The kit (design.md 13.2) on the keyboard: on, the keys play the kit's sounds (by sample id, per GM key) instead of the instrument.
  | { type: "liveKit"; on: boolean; samples: (string | null)[]; keys: (number | null)[] }
  // One hit of the kit (a drum row's name tapped), whatever the keyboard plays.
  | { type: "kitHit"; key: number; velocity?: number }
  | { type: "song"; tracks: TrackSpec[] }
  | { type: "songMix"; id: string; mix: MixSettings }
  | { type: "master"; fx: FxSettings | null }
  // The master volume line (song seconds; empty = none).
  | { type: "masterAuto"; points: AutoPoint[] }
  // The song's shared room (null: each track's own reverb).
  | { type: "room"; room: Room | null }
  // The song's tempo map (where each tempo starts, song seconds).
  | { type: "tempoMap"; points: { sec: number; bpm: number }[] }
  | { type: "songPlay"; atFrame: number; fromSec: number }
  | { type: "songStop" }
  | { type: "songLoop"; loop: { startSec: number; endSec: number } | null };

export type FromEngine =
  | { type: "status"; voices: number }
  // The meters (about 20 a second while anything sounds): each track's loudest sample since the last reading (after
  // its volume and pan), the output's per side, and its loudness (LUFS, momentary 400 ms and short-term 3 s).
  | { type: "meters"; tracks: [string, number][]; peakL: number; peakR: number; momentary: number; shortTerm: number };
