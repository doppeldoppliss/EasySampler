// The song as a file (design.md 13, phase 3): the same mixer and sounds the
// page plays through, run offline over the whole song, then the master
// effects. What you hear is what is written.

import { matchLoudness } from "../audio/loudness";
import type { LongVibrato, NoteBends, PreparedSource } from "../engine/engine";
import { FxChain } from "../fx/chain";
import type { AmpOver, FxSettings, InstrumentParams, Markers, NoteFades } from "../instrument/types";
import type { Drumize } from "../engine/drumize";
import type { SeqNote } from "../song/parts";
import { SongPlayer, type AutoPoint, type PlayerTrack, type Room, type TrackSound } from "../song/player";
import { BackingSound, ChopSound, ClipSound, EngineSound, SampleSound, type ClipSpec, type DrumHits } from "../song/sounds";

export interface RenderInstrument {
  source: PreparedSource;
  markers: Markers;
  params: InstrumentParams;
  /** The note length a "stretch" sustain fills when a note has none (a song's notes give their own). */
  hold: number;
}

export interface RenderTrack {
  id: string;
  /** A melodic track's cut, or null for a drum track (or one that plays nothing). */
  instrument: RenderInstrument | null;
  /** 音階セット (design.md 71): its cuts, and for each note name (C = 0 … B = 11) the one it plays (an index into them, −1: none). */
  chop?: { parts: RenderInstrument[]; plays: number[] };
  /** A drum track's rows: the one-shot each plays (or its hits by strength and take: design.md 68). */
  samples?: (DrumHits | null)[];
  /** A drum track: the GM key of each row on the plain drum sound (null where a one-shot plays). */
  drumKeys?: (number | null)[];
  /** A track on the plain backing synth (簡易シンセ), and its 音色. */
  backing?: boolean;
  synth?: string;
  /** An audio track: note i plays clip i (a recording at this sample rate, from offsetSec in, at its speed). */
  clips?: (Omit<ClipSpec, "material"> & { channels: Float32Array[] | null })[];
  notes: SeqNote[];
  /** Portamento (seconds; 0 or absent = off). */
  glide?: number;
  /** The track's own fades, in place of its cuts' — its clips' on an audio track (null or absent = none of its own). */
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
  fx: FxSettings | null;
  gain: number;
  pan: number;
  mute: boolean;
  solo: boolean;
  /** The volume / pan lines (song seconds). */
  volumeAuto?: AutoPoint[];
  panAuto?: AutoPoint[];
}

/** The tracks' own mix, before the master: what a raw render without master effects gave, and where its song ended. */
export interface MixedSong {
  channels: [Float32Array, Float32Array];
  /** Its last note's end, and where every sound had fallen silent (frames; −1: never within the render). */
  endFrame: number;
  quietFrame: number;
  /** How long its tracks' effects may ring on (seconds), and whether any has effects. */
  tailSec: number;
  trackFx: boolean;
}

export interface SongRenderInput {
  sampleRate: number;
  bpm: number;
  tracks: RenderTrack[];
  /**
   * The mix to put the master on, in place of playing the tracks (design.md 121): the automatic mixing puts one mix
   * through many masters, and the master is a fifth of the work. Its samples are written over.
   */
  mixed?: MixedSong;
  /**
   * The song this is a part of (`songEnd`): played as long as the whole is, so a long sound struck early or a tail
   * rings on here as it does under the other tracks — parts cut at their own ends do not add up to the mix.
   */
  until?: { endFrame: number; tailSec: number };
  masterFx: FxSettings | null;
  /** The tempo map (seconds) the tempo-synced effects follow; absent = `bpm` throughout. */
  tempoMap?: { sec: number; bpm: number }[];
  /** The song's shared room (absent / null: each track's own reverb). */
  room?: Room | null;
  /** The master volume line (song seconds; after the master effects). */
  masterAuto?: AutoPoint[];
  /**
   * Only this stretch of the output, exactly (no ring-out, no silence trimmed): for a loop, the notes are
   * given twice and the second pass is kept, so what rings past the loop's end is heard at its start.
   */
  window?: { fromSec: number; lengthSec: number };
  /** A stem: left at its level (no gain against clipping) and untrimmed, so the stems can be brought to one gain and one length. */
  raw?: boolean;
  /**
   * The song's beat at the render's time 0 (the effects that keep to the bars — gate, stutter, the beat-led ducking —
   * follow it): for a loop range rendered twice from its start, the loop's start less its length in beats.
   */
  beatOffset?: number;
  /** 書き出す音量: brought to this loudness (LUFS) under a true-peak ceiling (dBTP), instead of only kept under full scale. */
  loudness?: { targetLufs: number; ceilingDb: number };
}

export interface RenderedSong {
  channels: [Float32Array, Float32Array];
  sampleRate: number;
  /** Gain applied to keep the mix under full scale (1 = none). */
  gain: number;
  /** With `loudness`: the loudness before and after, the gain (dB) and the true peak (dBTP) it ended on. */
  matched?: { beforeLufs: number; afterLufs: number; gainDb: number; truePeakDb: number };
  /** A raw render of the whole song: where it ended, as `MixedSong` wants it. */
  ended?: Omit<MixedSong, "channels">;
}

/**
 * Stems brought to one gain (what keeps the loudest under full scale) and one length (the longest), so that
 * laid side by side from 0 they add up to the mix. Returns that gain.
 */
export function evenStems(stems: [Float32Array, Float32Array][]): { stems: [Float32Array, Float32Array][]; gain: number } {
  let peak = 0;
  let length = 0;
  for (const [l, r] of stems) {
    length = Math.max(length, l.length);
    for (let i = 0; i < l.length; i++) peak = Math.max(peak, Math.abs(l[i]), Math.abs(r[i]));
  }
  const gain = peak > 0.999 ? 0.98 / peak : 1;
  const out = stems.map(([l, r]) => {
    const a = new Float32Array(length);
    const b = new Float32Array(length);
    for (let i = 0; i < l.length; i++) {
      a[i] = l[i] * gain;
      b[i] = r[i] * gain;
    }
    return [a, b] as [Float32Array, Float32Array];
  });
  return { stems: out, gain };
}

const lastFrame = (tracks: readonly { notes: readonly { end: number }[] }[], sampleRate: number): number => {
  let last = 0;
  for (const t of tracks) for (const n of t.notes) last = Math.max(last, n.end);
  return Math.ceil(last * sampleRate);
};

/** How long the tracks' effects may ring on (seconds) — with a shared room, a track's reverb rings as long as the room does. */
const tailOf = (tracks: readonly RenderTrack[], bpm: number, room: Room | null): number =>
  Math.max(0, ...tracks.map((t) => FxChain.tailSec(t.fx && room && t.fx.reverb.on ? { ...t.fx, reverb: { ...t.fx.reverb, size: room.size, damping: room.damping, preDelayMs: room.preDelayMs } } : t.fx, bpm)));

/** Where the song of these tracks ends and how long it may ring on: for a render of some of them alone (`until`). */
export function songEnd(input: Pick<SongRenderInput, "tracks" | "bpm" | "room" | "sampleRate">): { endFrame: number; tailSec: number } {
  const soloing = input.tracks.some((t) => t.solo);
  const heard = input.tracks.filter((t) => !t.mute && (!soloing || t.solo));
  return { endFrame: lastFrame(heard, input.sampleRate), tailSec: tailOf(heard, input.bpm, input.room ?? null) };
}

const BLOCK = 128;
/** After the last note: how long the voices may ring on at most, and the effects' tails after that. */
const MAX_RING_SEC = 10;
const FX_TAIL_SEC = 1.5;
/** Blocks between progress reports (about 3 s of audio at 48 kHz). */
const REPORT_EVERY = 1024;

/** Renders the song from its start to where everything has died away. `progress` (0–1) may yield to the screen. */
export async function renderSong(input: SongRenderInput, progress?: (share: number) => Promise<void>): Promise<RenderedSong> {
  const sr = input.sampleRate;
  const mixed = input.mixed;
  const sounds: TrackSound[] = [];
  const tracks: PlayerTrack[] = [];
  for (const t of mixed ? [] : input.tracks) {
    let sound: TrackSound | null = null;
    if (t.samples) {
      const s = new SampleSound(sr);
      s.rows = t.samples;
      s.keys = t.drumKeys ?? [];
      s.chokes = true;
      sound = s;
    } else if (t.backing) {
      const s = new BackingSound(sr);
      s.setPreset(t.synth);
      sound = s;
    } else if (t.clips) {
      const clips = t.clips;
      const s = new ClipSound(sr, (material) => clips[Number(material)]?.channels ?? null);
      s.clips = clips.map(({ channels: _channels, ...c }, i) => ({ ...c, material: String(i) }));
      sound = s;
    } else if (t.chop) {
      const s = new ChopSound();
      s.set(
        t.chop.parts.map((p) => {
          const e = new EngineSound(sr);
          e.engine.setSource(p.source);
          e.engine.setInstrument(p.markers, p.params);
          e.engine.setHold(p.hold);
          return e;
        }),
        t.chop.plays,
      );
      s.setLongVibrato(t.vibrato ?? null);
      s.setNoteBends(t.bends ?? null);
      sound = s;
    } else if (t.instrument) {
      const s = new EngineSound(sr);
      s.engine.setSource(t.instrument.source);
      s.engine.setInstrument(t.instrument.markers, t.instrument.params);
      s.engine.setHold(t.instrument.hold);
      s.setGlide(t.glide ?? 0);
      s.setLongVibrato(t.vibrato ?? null);
      s.setNoteBends(t.bends ?? null);
      sound = s;
    }
    if (!sound) continue;
    sound.setFades?.(t.fades ?? null);
    sound.setStop?.(t.stop ?? null);
    sound.setAmp?.(t.amp ?? null);
    sound.setDrumize?.(t.drumize ?? null);
    sounds.push(sound);
    tracks.push({ id: t.id, sound, notes: t.notes, kicks: !!t.samples, fx: t.fx, gain: t.gain, pan: t.pan, mute: t.mute, solo: t.solo, volumeAuto: t.volumeAuto, panAuto: t.panAuto });
  }
  const player = new SongPlayer(sr);
  player.setTracks(tracks);
  player.setTempo(input.bpm);
  player.setRoom(input.room ?? null);
  player.setMasterAuto(input.masterAuto ?? []);
  player.setTempoMap(input.tempoMap ?? []);
  player.beatOffset = input.beatOffset ?? 0;
  player.play(0, 0);
  const master = new FxChain(sr);
  if (input.masterFx) master.set(input.masterFx);
  master.setTempo(input.bpm);
  // (A tempo change in the song reaches the master effects too.)
  player.onTempo = (bpm) => master.setTempo(bpm);
  const masterOn = input.masterFx !== null && master.active;
  const trackFx = mixed ? mixed.trackFx : tracks.some((t) => t.fx !== null);
  const anyFx = masterOn || trackFx;
  // How long the effects may ring on after the sounds stop (a delay's repeats, a reverb's tail).
  const tailSec = mixed ? mixed.tailSec : Math.max(input.until?.tailSec ?? 0, tailOf(input.tracks, input.bpm, input.room ?? null));
  const fxTail = Math.max(FX_TAIL_SEC, FxChain.tailSec(input.masterFx, input.bpm), tailSec);

  const win = input.window;
  const endFrame = win ? Math.round((win.fromSec + win.lengthSec) * sr) : mixed ? mixed.endFrame : Math.max(input.until?.endFrame ?? 0, lastFrame(tracks, sr));
  const hardEnd = win ? endFrame : endFrame + Math.ceil(MAX_RING_SEC * sr);
  // (A mix given is written over where it is: a second pair as long as the song would be memory for nothing.)
  let left = mixed ? mixed.channels[0] : new Float32Array(endFrame + sr * 2);
  let right = mixed ? mixed.channels[1] : new Float32Array(left.length);
  const mixedFrames = left.length;
  const l = new Float32Array(BLOCK);
  const r = new Float32Array(BLOCK);
  let at = 0;
  let quietSince = -1;
  for (let block = 0; at < hardEnd; block++) {
    const beat = player.beatAtFrame(at);
    player.render(at, l, r, BLOCK);
    if (mixed && at < mixedFrames) {
      l.set(left.subarray(at, Math.min(at + BLOCK, mixedFrames)));
      r.set(right.subarray(at, Math.min(at + BLOCK, mixedFrames)));
    }
    if (masterOn) {
      if (beat !== null) master.setBeat(beat);
      master.process(l, r, BLOCK);
    }
    player.applyMaster(l, r, BLOCK);
    if (at + BLOCK > left.length) {
      const grow = (x: Float32Array) => {
        const y = new Float32Array(Math.max(at + BLOCK, Math.ceil(x.length * 1.5)));
        y.set(x);
        return y;
      };
      left = grow(left);
      right = grow(right);
    }
    left.set(l, at);
    right.set(r, at);
    at += BLOCK;
    // Past the last note, once every sound is silent the effects get their tail, then it ends.
    if (!win && at >= endFrame) {
      if (quietSince < 0 && (mixed ? mixed.quietFrame >= 0 && at >= mixed.quietFrame : sounds.every((s) => s.idle()))) quietSince = at;
      if (quietSince >= 0 && at - quietSince >= (anyFx ? fxTail : 0.05) * sr) break;
    }
    if (progress && block % REPORT_EVERY === REPORT_EVERY - 1) await progress(Math.min(1, at / Math.max(1, endFrame)));
  }

  // A window: exactly that stretch.
  if (win) {
    const from = Math.round(win.fromSec * sr);
    const length = Math.round(win.lengthSec * sr);
    left = left.slice(from, from + length);
    right = right.slice(from, from + length);
    at = left.length;
  }
  // The trailing silence goes; a mix over full scale is brought down as a whole.
  let end = 0;
  let peak = 0;
  for (let i = 0; i < at; i++) {
    const a = Math.max(Math.abs(left[i]), Math.abs(right[i]));
    if (a > 1e-4) end = i + 1;
    if (a > peak) peak = a;
  }
  end = win || input.raw ? at : Math.min(at, end + Math.round(0.05 * sr));
  const outL = left.slice(0, end);
  const outR = right.slice(0, end);
  if (input.loudness && !input.raw) {
    // (The measuring takes a moment: the screen hears the render is done first.)
    if (progress) await progress(1);
    const matched = matchLoudness(outL, outR, sr, input.loudness.targetLufs, input.loudness.ceilingDb);
    return { channels: [outL, outR], sampleRate: sr, gain: 10 ** (matched.gainDb / 20), matched };
  }
  const gain = !input.raw && peak > 0.999 ? 0.98 / peak : 1;
  if (gain !== 1)
    for (let i = 0; i < end; i++) {
      outL[i] *= gain;
      outR[i] *= gain;
    }
  return { channels: [outL, outR], sampleRate: sr, gain, ...(input.raw && !win ? { ended: { endFrame, quietFrame: quietSince, tailSec, trackFx } } : {}) };
}
