// Playing a song inside the audio thread (or a test): the mixer of design.md
// 13.1. Each track has its own sound (an Engine playing one cut, or the plain
// backing), its own notes, effects, volume, pan, mute and solo, and lines
// (automation) that move its volume and pan through the song. Note events
// land on their exact sample: a render block is split at every event, per
// track, and at the loop's end. The page says when (an AudioContext frame) and
// from where (song seconds).

import { canonicalFx, FxChain } from "../fx/chain";
import { DEFAULT_FX, type AmpOver, type FxSettings, type NoteFades } from "../instrument/types";
import type { Drumize } from "../engine/drumize";
import type { SeqNote } from "./parts";
import type { NoteExpr } from "../engine/engine";

/** What a track plays its notes on. `render` fills (does not add to) the buffers. */
export interface TrackSound {
  /** `lengthSec`: how long the note is written (a song's note; the keyboard does not know it); `expr`: its phrase, step and own level. */
  noteOn(note: number, velocity: number, drum: boolean, lengthSec?: number, expr?: NoteExpr): void;
  /** ブレス: a breath drawn over `lengthSec`, ending as a phrase's first note comes (a sound that has one). */
  breath?(lengthSec: number): void;
  noteOff(note: number, drum: boolean): void;
  allOff(): void;
  render(left: Float32Array, right: Float32Array, frames: number): void;
  /** Nothing sounding (no voice still releasing). */
  idle(): boolean;
  /** The tempo (for tempo-synced settings), when the song's tempo changes. */
  setTempo?(bpm: number): void;
  /** The track's own fades (a sound that has fades to set). */
  setFades?(fades: NoteFades | null): void;
  /** The track's own 離したら止める (a sound of cuts): true / false, or null for each cut's own. */
  setStop?(stop: boolean | null): void;
  /** The track's own 強弱の効き方 and 音の消え方 (a sound of cuts); null for each cut's own. */
  setAmp?(over: AmpOver | null): void;
  setDrumize?(d: Drumize | null): void;
  /** A sound that can start a note part-way (an audio clip): playback starting inside a note picks it up there. */
  resume?(note: number, intoSec: number, velocity: number): void;
}

/** A point of an automation line: song seconds, and the value there (straight lines between points). */
export interface AutoPoint {
  sec: number;
  value: number;
}

/** The line's value at `sec`: before the first point the first's value, after the last the last's. */
export function autoValue(points: readonly AutoPoint[], sec: number, fallback: number): number {
  if (!points.length) return fallback;
  if (sec <= points[0].sec) return points[0].value;
  const last = points[points.length - 1];
  if (sec >= last.sec) return last.value;
  let lo = 0;
  let hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid].sec <= sec) lo = mid;
    else hi = mid;
  }
  const a = points[lo];
  const b = points[hi];
  return b.sec > a.sec ? a.value + ((b.value - a.value) * (sec - a.sec)) / (b.sec - a.sec) : b.value;
}

export interface MixSettings {
  /** Linear gain (1 = as is). */
  gain: number;
  /** −1 (left) … 1 (right). */
  pan: number;
  mute: boolean;
  solo: boolean;
  fx: FxSettings | null;
  /** The volume line: a factor on `gain` (0–2) through the song, while it plays (none = 1). */
  volumeAuto?: AutoPoint[];
  /** The pan line: −1…1 in place of `pan`, while the song plays (none = `pan`). */
  panAuto?: AutoPoint[];
}

/** The song's shared room (共通のリバーブ): one reverb the tracks send to, in place of one in each track. */
export interface Room {
  size: number;
  damping: number;
  preDelayMs: number;
}

export interface PlayerTrack extends MixSettings {
  id: string;
  sound: TrackSound;
  notes: readonly SeqNote[];
  /** A drum track: its notes on the kick keys are what a ducking to the kick (source "kick") follows. */
  kicks?: boolean;
}

/** The GM keys that are a kick. */
export const KICK_KEYS: readonly number[] = [35, 36];

/** How long each kick holds the ducking down before it lets go (seconds). */
const KICK_HOLD_SEC = 0.05;

interface SongEvent {
  /** Song seconds × sample rate. */
  frame: number;
  on: boolean;
  note: number;
  velocity: number;
  drum: boolean;
  /** A note-on: the note's length (seconds), and its expression (phrase, step, own level); a breath: its length. */
  lengthSec: number;
  expr?: NoteExpr;
  breath?: boolean;
}

/** After this long with nothing sounding, a track's effects stop being run (their tails have died away). */
const IDLE_SKIP_SEC = 3;

class Lane {
  readonly id: string;
  sound: TrackSound;
  readonly fx: FxChain;
  mix: MixSettings;
  events: SongEvent[] = [];
  /** The notes as spans (song frames), for a sound that can start one part-way. */
  spans: { start: number; end: number; note: number; velocity: number }[] = [];
  cursor = 0;
  /** Frames of the current block already rendered into the scratch buffers. */
  done = 0;
  idleFrames = 0;
  /** One of its notes began or ended in this block. */
  fired = false;
  /** The left / right gains at the end of the last block (the next block ramps from them); NaN before the first. */
  gl = NaN;
  gr = NaN;
  l = new Float32Array(128);
  r = new Float32Array(128);
  /** The loudest sample it put into the mix since the meters last read it (after its gain and pan). */
  peak = 0;
  /** The lane it ducks to (its sidechain's key), when that is another track; and whether another lane ducks to it. */
  keySource: Lane | null = null;
  isKey = false;
  /** How long its effects ring on, for the tempo it was last asked at (FxChain.tailSec, kept out of the block loop). */
  tail = { bpm: Number.NaN, sec: 0 };
  /** Its level per sample this block (after its effects, before its volume), when another track ducks to it. */
  key = new Float32Array(128);
  keyLive = false;
  /** It ducks to the kick (the drum tracks' kick notes), not to a track's sound. */
  kickKeyed = false;
  /** How much of it goes to the shared room (its reverb's amount; 0: none, or the room is not shared). */
  send = 0;
  /** The effects as its chain has them (its reverb left out when the room is shared): what its tail is worked out from. */
  chainFx: FxSettings | null = null;

  constructor(id: string, sound: TrackSound, sampleRate: number) {
    this.id = id;
    this.sound = sound;
    this.fx = new FxChain(sampleRate);
    this.mix = { gain: 1, pan: 0, mute: false, solo: false, fx: null };
  }

  /** (`shared`: the song has one room for all — this track's reverb becomes its send to it.) */
  setMix(mix: MixSettings, shared = false): void {
    this.mix = { ...mix };
    const sends = shared && mix.fx !== null && mix.fx.reverb.on && mix.fx.reverb.mix > 0;
    this.send = sends ? mix.fx!.reverb.mix : 0;
    this.chainFx = sends ? { ...mix.fx!, reverb: { ...mix.fx!.reverb, on: false } } : mix.fx;
    if (this.chainFx) this.fx.set(this.chainFx);
  }

  get fxOn(): boolean {
    return this.mix.fx !== null && this.fx.active;
  }
}

export class SongPlayer {
  private readonly sampleRate: number;
  private lanes: Lane[] = [];
  /** The context frame at which song time `fromFrame` plays; null when stopped. */
  private startFrame: number | null = null;
  private fromFrame = 0;
  private positioned = false;
  /** A loop in song frames: playing across its end jumps back to its start. */
  private loop: { start: number; end: number } | null = null;
  private bpm = 120;
  /** The master volume line (a factor, 0–2), and its gain at the start and end of the last block. */
  private masterAuto: AutoPoint[] = [];
  /** The song's tempo map (where each tempo starts, seconds); empty = the one set by setTempo. */
  private tempoMap: { sec: number; bpm: number }[] = [];
  private masterFrom = 1;
  private masterTo = 1;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.roomFx = new FxChain(sampleRate);
    this.roomFx.reverbWetOnly = true;
  }

  // The shared room: the tracks' sends added up (mono), through one reverb, into the mix.
  private room: Room | null = null;
  private readonly roomFx: FxChain;
  private roomL = new Float32Array(128);
  private roomR = new Float32Array(128);
  private roomIdle = Infinity;
  private roomTail = 0;

  /** One room for the whole song (null: each track's own reverb, as before). */
  setRoom(room: Room | null): void {
    const was = this.room !== null;
    this.room = room ? { ...room } : null;
    if (room) {
      const fx = canonicalFx(DEFAULT_FX);
      fx.reverb = { on: true, size: room.size, damping: room.damping, preDelayMs: room.preDelayMs, mix: 1 };
      this.roomFx.set(fx);
      this.roomTail = FxChain.tailSec(fx, this.bpm);
    }
    if (was !== (room !== null)) {
      for (const lane of this.lanes) {
        lane.setMix(lane.mix, room !== null);
        lane.tail.bpm = Number.NaN;
      }
      this.routing = null;
    }
  }

  get playing(): boolean {
    return this.startFrame !== null;
  }

  /** The tracks, as a whole (stops what plays). A track whose id stays keeps its effects' state. */
  setTracks(tracks: readonly PlayerTrack[]): void {
    this.allOff();
    this.routing = null;
    const old = new Map(this.lanes.map((l) => [l.id, l]));
    const sr = this.sampleRate;
    this.lanes = tracks.map((t) => {
      const lane = old.get(t.id) ?? new Lane(t.id, t.sound, sr);
      lane.sound = t.sound;
      lane.setMix(t, this.room !== null);
      lane.fx.setTempo(this.bpm);
      lane.sound.setTempo?.(this.bpm);
      const events: SongEvent[] = [];
      for (const n of t.notes) {
        const start = Math.round(n.start * sr);
        const end = Math.max(start + 1, Math.round(n.end * sr));
        const expr = n.phrase || n.fromSemis || n.gainDb ? { phrase: n.phrase ?? 0, fromSemis: n.fromSemis ?? 0, gainDb: n.gainDb ?? 0 } : undefined;
        events.push({ frame: start, on: true, note: n.note, velocity: n.velocity, drum: n.drum, lengthSec: (end - start) / sr, expr });
        events.push({ frame: end, on: false, note: n.note, velocity: 0, drum: n.drum, lengthSec: 0 });
        if (n.breathSec) events.push({ frame: Math.max(0, start - Math.round(n.breathSec * sr)), on: false, breath: true, note: n.note, velocity: 0, drum: false, lengthSec: n.breathSec });
      }
      // Note-offs before note-ons at the same frame (a repeated note re-strikes).
      events.sort((a, b) => a.frame - b.frame || Number(a.on) - Number(b.on));
      lane.events = events;
      lane.spans = t.sound.resume ? t.notes.map((n) => ({ start: Math.round(n.start * sr), end: Math.round(n.end * sr), note: n.note, velocity: n.velocity })) : [];
      return lane;
    });
    // Where the kicks fall (song frames), for the lanes that duck to them; muted or not, the kick still keys.
    this.kickFrames = tracks
      .filter((t) => t.kicks)
      .flatMap((t) => t.notes.filter((n) => KICK_KEYS.includes(n.note)).map((n) => Math.round(n.start * sr)))
      .sort((a, b) => a - b);
    this.positioned = false;
  }

  /** Volume, pan, mute, solo and effects of tracks by id (the notes stay; playback goes on). */
  setMix(id: string, mix: MixSettings): void {
    const lane = this.lanes.find((l) => l.id === id);
    if (!lane) return;
    lane.setMix(mix, this.room !== null);
    lane.tail.bpm = Number.NaN;
    this.routing = null;
  }

  /**
   * The order the lanes are worked out in, and who ducks to whom — made when the tracks or a mix change, not per
   * block (the audio thread allocates nothing then): the keys before the lanes that listen to them, a chain (A ducks
   * to B, B to C) by how deep it goes, a loop of keys cut.
   */
  private routing: Lane[] | null = null;
  private kickFrames: number[] = [];
  /** The kick as a key, for the block: 1 while a kick holds, else 0. */
  private kickKey = new Float32Array(128);

  /** The kick key over a block: from where the song is at its start (a loop's wrap inside it is not followed). */
  private fillKickKey(blockFrame: number, frames: number): void {
    if (this.kickKey.length < frames) this.kickKey = new Float32Array(frames);
    const key = this.kickKey;
    key.fill(0, 0, frames);
    if (this.startFrame === null || !this.kickFrames.length) return;
    const kicks = this.kickFrames;
    const hold = Math.round(KICK_HOLD_SEC * this.sampleRate);
    const first = this.fromFrame + (blockFrame - this.startFrame);
    // The last kick that could still hold at the block's start.
    let k = SongPlayer.seekFrame(kicks, first - hold);
    for (let i = 0; i < frames; i++) {
      const f = first + i;
      while (k < kicks.length && kicks[k] + hold <= f) k++;
      if (k < kicks.length && kicks[k] <= f) key[i] = 1;
    }
  }

  /** The first of sorted frames at or after `frame`. */
  private static seekFrame(frames: readonly number[], frame: number): number {
    let lo = 0;
    let hi = frames.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (frames[mid] < frame) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  private route(): Lane[] {
    const byId = new Map(this.lanes.map((l) => [l.id, l]));
    for (const lane of this.lanes) lane.isKey = false;
    for (const lane of this.lanes) {
      const duck = lane.mix.fx?.duck;
      const source = lane.fxOn && duck?.on && duck.source !== "beat" ? (byId.get(duck.source) ?? null) : null;
      lane.keySource = source;
      lane.kickKeyed = !!(lane.fxOn && duck?.on && duck.source === "kick");
      if (source) source.isKey = true;
    }
    const depthOf = (lane: Lane, seen: Set<Lane>): number => {
      if (!lane.keySource || seen.has(lane)) return 0;
      seen.add(lane);
      return 1 + depthOf(lane.keySource, seen);
    };
    return this.lanes.map((lane) => ({ lane, depth: depthOf(lane, new Set()) })).sort((a, b) => a.depth - b.depth).map((x) => x.lane);
  }

  /** The song's tempo map (seconds): tempo-synced effects follow it as the song plays. */
  setTempoMap(map: readonly { sec: number; bpm: number }[]): void {
    this.tempoMap = map.map((q) => ({ ...q }));
  }

  /** The master volume line (song seconds; empty = none). Applied by `applyMaster`, after the master effects. */
  setMasterAuto(points: readonly AutoPoint[]): void {
    this.masterAuto = points.map((q) => ({ ...q }));
  }

  /** The master volume over the block just rendered (a ramp from its start to its end). */
  applyMaster(left: Float32Array, right: Float32Array, frames: number): void {
    const a = this.masterFrom;
    const b = this.masterTo;
    if (a === 1 && b === 1) return;
    const step = (b - a) / frames;
    for (let i = 0; i < frames; i++) left[i] *= a + step * i;
    if (right !== left) for (let i = 0; i < frames; i++) right[i] *= a + step * i;
  }

  /** Where the song is (seconds) at context frame `contextFrame`, or null when it does not play. */
  private songSecAt(contextFrame: number): number | null {
    if (this.startFrame === null) return null;
    return Math.max(this.fromFrame, this.fromFrame + (contextFrame - this.startFrame)) / this.sampleRate;
  }

  /** Told every tempo the player moves to (the master effects, which run outside it, follow it). */
  onTempo: ((bpm: number) => void) | null = null;

  setTempo(bpm: number): void {
    this.bpm = bpm;
    for (const lane of this.lanes) {
      lane.fx.setTempo(bpm);
      lane.sound.setTempo?.(bpm);
    }
    this.onTempo?.(bpm);
  }

  /** Loops [startSec, endSec) of the song, or stops looping (null). */
  setLoop(loop: { startSec: number; endSec: number } | null): void {
    const sr = this.sampleRate;
    this.loop = loop && loop.endSec > loop.startSec ? { start: Math.round(loop.startSec * sr), end: Math.round(loop.endSec * sr) } : null;
  }

  /** Starts at context frame `atFrame`, from `fromSec` into the song. */
  play(atFrame: number, fromSec: number): void {
    this.startFrame = atFrame;
    // (It may start before the song's start: a recording's count-in.)
    this.fromFrame = Math.round(fromSec * this.sampleRate);
    this.positioned = false;
    // The LFOs start with the song.
    for (const lane of this.lanes) lane.fx.reset();
    this.roomFx.reset();
    this.roomIdle = Infinity;
  }

  stop(): void {
    if (this.startFrame === null) return;
    this.startFrame = null;
    this.allOff();
  }

  private allOff(): void {
    for (const lane of this.lanes) lane.sound.allOff();
  }

  /** Notes already under way at song frame `at` start part-way, on a sound that can (an audio clip). */
  private resumeAt(lane: Lane, at: number): void {
    if (!lane.sound.resume) return;
    for (const s of lane.spans) if (s.start < at && s.end > at) lane.sound.resume(s.note, (at - s.start) / this.sampleRate, s.velocity);
  }

  /** The first event at or after song frame `songFrame`. */
  private static seek(events: readonly SongEvent[], songFrame: number): number {
    let lo = 0;
    let hi = events.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (events[mid].frame < songFrame) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /** Renders a lane's sound into its scratch buffers up to `to` (frames into the block). */
  private static fill(lane: Lane, to: number): void {
    if (to <= lane.done) return;
    lane.sound.render(lane.l.subarray(lane.done, to), lane.r.subarray(lane.done, to), to - lane.done);
    lane.done = to;
  }

  /**
   * Renders `frames` samples starting at context frame `blockFrame`: every
   * track's sound, its effects, volume and pan, summed into the outputs
   * (which are overwritten).
   */
  /** The song's beat at a context frame (null while stopped): the effects that keep to the bars (gate, stutter) follow it. */
  /** Added to every beat beatAtFrame gives: the song's beat where this player's time 0 is (an export of the loop range starts there). */
  beatOffset = 0;

  beatAtFrame(contextFrame: number): number | null {
    const beat = this.timeBeatAt(contextFrame);
    return beat === null ? null : beat + this.beatOffset;
  }

  private timeBeatAt(contextFrame: number): number | null {
    const sec = this.songSecAt(contextFrame);
    if (sec === null) return null;
    const map = this.tempoMap;
    if (!map.length) return (sec * this.bpm) / 60;
    let beats = 0;
    let prev = map[0];
    for (let k = 1; k < map.length && map[k].sec < sec; k++) {
      beats += ((map[k].sec - prev.sec) * prev.bpm) / 60;
      prev = map[k];
    }
    return beats + ((sec - prev.sec) * prev.bpm) / 60;
  }

  render(blockFrame: number, outL: Float32Array, outR: Float32Array, frames: number): void {
    // (Where the block starts in the song, before a loop may wrap inside it.)
    const startBeat = this.beatAtFrame(blockFrame);
    outL.fill(0, 0, frames);
    if (outR !== outL) outR.fill(0, 0, frames);
    for (const lane of this.lanes) {
      lane.done = 0;
      lane.fired = false;
      if (lane.l.length < frames) {
        lane.l = new Float32Array(frames);
        lane.r = new Float32Array(frames);
      }
    }
    if (this.startFrame !== null) {
      const songAt = (contextFrame: number) => this.fromFrame + (contextFrame - this.startFrame!);
      if (!this.positioned && blockFrame + frames > this.startFrame) {
        // Late start (the worklet came up after the play message): begin where the song is by now.
        const at = songAt(Math.max(blockFrame, this.startFrame));
        for (const lane of this.lanes) {
          lane.cursor = SongPlayer.seek(lane.events, at);
          this.resumeAt(lane, at);
        }
        this.positioned = true;
      }
      if (this.positioned) {
        let from = 0;
        for (;;) {
          // This stretch ends at the block's end, or at the loop's end if that comes first.
          const now = songAt(blockFrame + from);
          const loop = this.loop;
          // (A loop's end exactly on the block's end still wraps: `reach` may equal `frames`.)
          const reach = loop && now < loop.end ? from + (loop.end - now) : Infinity;
          const limit = Math.min(frames, reach);
          const base = songAt(blockFrame);
          for (const lane of this.lanes) {
            while (lane.cursor < lane.events.length) {
              const e = lane.events[lane.cursor];
              const offset = e.frame - base;
              if (offset >= limit) break;
              SongPlayer.fill(lane, Math.max(0, offset));
              if (e.breath) lane.sound.breath?.(e.lengthSec);
              else if (e.on) lane.sound.noteOn(e.note, e.velocity, e.drum, e.lengthSec, e.expr);
              else lane.sound.noteOff(e.note, e.drum);
              lane.cursor++;
              lane.fired = true;
            }
          }
          if (!loop || reach > frames) break;
          // The loop's end: what sounds is released, and the song goes on from the loop's start.
          for (const lane of this.lanes) {
            SongPlayer.fill(lane, limit);
            lane.sound.allOff();
            lane.cursor = SongPlayer.seek(lane.events, loop.start);
            this.resumeAt(lane, loop.start);
          }
          this.fromFrame = loop.start;
          this.startFrame = blockFrame + limit;
          from = limit;
        }
      }
    }
    // The rest of the block, the effects, and the mix. The lines (automation) are read at the block's end;
    // the gains ramp to there from the last block's (so a jump never clicks).
    const endSec = this.songSecAt(blockFrame + frames);
    if (endSec !== null && this.tempoMap.length > 1) {
      let bpm = this.tempoMap[0].bpm;
      for (const q of this.tempoMap) if (q.sec <= endSec) bpm = q.bpm;
      if (bpm !== this.bpm) this.setTempo(bpm);
    }
    this.masterFrom = this.masterTo;
    this.masterTo = endSec !== null && this.masterAuto.length ? autoValue(this.masterAuto, endSec, 1) : 1;
    // (A lane whose id starts with "__", the metronome, is never muted by another's solo.)
    const anySolo = this.lanes.some((l) => l.mix.solo && !l.id.startsWith("__"));
    // Sidechains: the tracks others duck to are worked out first, so their level is there for the ones that follow.
    const room = this.room;
    if (this.roomL.length < frames) {
      this.roomL = new Float32Array(frames);
      this.roomR = new Float32Array(frames);
    }
    const roomL = this.roomL;
    if (room) roomL.fill(0, 0, frames);
    let sent = false;
    const order = this.routing ?? (this.routing = this.route());
    for (const lane of order) lane.keyLive = false;
    if (order.some((l) => l.kickKeyed)) this.fillKickKey(blockFrame, frames);
    for (const lane of order) {
      const { gain, mute, solo } = lane.mix;
      // (Muted, or another track soloed: down to 0, ramped like any change.)
      const level = mute || (anySolo && !solo && !lane.id.startsWith("__")) ? 0 : gain * (endSec !== null && lane.mix.volumeAuto?.length ? autoValue(lane.mix.volumeAuto, endSec, 1) : 1);
      const pan = endSec !== null && lane.mix.panAuto?.length ? autoValue(lane.mix.panAuto, endSec, 0) : lane.mix.pan;
      // Balance pan: the centre is unity on both sides.
      const gl1 = level * Math.min(1, 1 - pan);
      const gr1 = level * Math.min(1, 1 + pan);
      const gl0 = Number.isNaN(lane.gl) ? gl1 : lane.gl;
      const gr0 = Number.isNaN(lane.gr) ? gr1 : lane.gr;
      lane.gl = gl1;
      lane.gr = gr1;
      const quiet = lane.sound.idle();
      // (By its own notes alone: another track's kept its effects running through a rest, so a chorus swayed otherwise in
      // the song than in the track's own stem, and the stems did not add up to the mix.)
      lane.idleFrames = quiet && !lane.fired ? lane.idleFrames + frames : 0;
      // Silent, its effects died away (a delay or a reverb may ring on longer): nothing to do.
      if (lane.tail.bpm !== this.bpm) lane.tail = { bpm: this.bpm, sec: FxChain.tailSec(lane.fxOn ? lane.chainFx : null, this.bpm) };
      const idleLimit = Math.max(IDLE_SKIP_SEC, lane.tail.sec + 0.5) * this.sampleRate;
      if (lane.idleFrames > idleLimit && lane.done === 0) continue;
      SongPlayer.fill(lane, frames);
      if (lane.fxOn) {
        if (startBeat !== null) lane.fx.setBeat(startBeat);
        if (lane.keySource) lane.fx.setKey(lane.keySource.keyLive ? lane.keySource.key : null);
        else if (lane.kickKeyed) lane.fx.setKey(this.kickKey);
        lane.fx.process(lane.l, lane.r, frames);
      }
      if (lane.isKey) {
        if (lane.key.length < frames) lane.key = new Float32Array(frames);
        for (let i = 0; i < frames; i++) lane.key[i] = Math.max(Math.abs(lane.l[i]), Math.abs(lane.r[i]));
        lane.keyLive = true;
      }
      if (gl0 <= 0 && gl1 <= 0 && gr0 <= 0 && gr1 <= 0) continue;
      const l = lane.l;
      const r = lane.r;
      const sl = (gl1 - gl0) / frames;
      const sr = (gr1 - gr0) / frames;
      let peak = lane.peak;
      const send = room ? lane.send : 0;
      if (send > 0) sent = true;
      if (outR === outL)
        for (let i = 0; i < frames; i++) {
          const v = (l[i] * (gl0 + sl * i) + r[i] * (gr0 + sr * i)) * 0.5;
          if (send > 0) roomL[i] += v * send;
          outL[i] += v;
          if (v > peak) peak = v;
          else if (-v > peak) peak = -v;
        }
      else
        for (let i = 0; i < frames; i++) {
          const a = l[i] * (gl0 + sl * i);
          const b = r[i] * (gr0 + sr * i);
          if (send > 0) roomL[i] += (a + b) * 0.5 * send;
          outL[i] += a;
          outR[i] += b;
          const m = Math.max(a, -a, b, -b);
          if (m > peak) peak = m;
        }
      lane.peak = peak;
    }
    // The shared room: what was sent, through the one reverb (while it still rings), into the mix.
    if (room) {
      this.roomIdle = sent ? 0 : this.roomIdle + frames;
      if (this.roomIdle <= (this.roomTail + 0.5) * this.sampleRate) {
        const roomR = this.roomR;
        roomR.set(roomL.subarray(0, frames));
        this.roomFx.process(roomL, roomR, frames);
        if (outR === outL) for (let i = 0; i < frames; i++) outL[i] += (roomL[i] + roomR[i]) * 0.5;
        else
          for (let i = 0; i < frames; i++) {
            outL[i] += roomL[i];
            outR[i] += roomR[i];
          }
      }
    }
  }

  /** Each track's loudest sample since the last call (the meters), the metronome left out; then they start again. */
  takePeaks(): [string, number][] {
    const out: [string, number][] = [];
    for (const lane of this.lanes) {
      if (lane.id.startsWith("__")) continue;
      out.push([lane.id, lane.peak]);
      lane.peak = 0;
    }
    return out;
  }
}
