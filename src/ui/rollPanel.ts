// 打ち込み (design.md 13): the song. Tracks, each playing one cut of a material
// (design.md 13.1), with their own notes, effects, volume, pan, mute and solo;
// the piano roll edits the selected track. The project (tracks, the list of
// materials, tempo, loop) is kept in the browser and comes back on the next
// visit. A MIDI file opens here too: each of its parts becomes a track (on the
// plain backing synth until a cut is chosen), so the song is heard at once.

import type { EngineClient } from "../audio/engineClient";
import { keep, kept } from "../audio/store";
import { aimLines, aimTrack, refTrack } from "../daw/aims";
import { attackInSong, barFor, barsBetween, bpmOf, fitSong, HAND_SEC, movedClips, roundBpm, setTempoKeepingClips, SOUND_SEC } from "../daw/fitTempo";
import { addMark, asRecorded, clipEnd, clipRate, clipSec, cutAtSounds, headBeat, markPlaces, marksToGrid, moveMark, removeMark, slideMark, splitClip, stretchClips, trimClip, withHead, withRate } from "../daw/clips";
import { FINENESS, soundHeads, type Fineness, type SoundHead } from "../analysis/soundHeads";
import { sourceAt, stretches } from "../song/warp";
import { RATE_MAX, RATE_MIN } from "../song/stretch";
import { peaksOf } from "./peaks";
import { DrumizePanel } from "./drumizePanel";
import type { TrackSpec } from "../engine/messages";
import {
  autoToSec,
  BACKING,
  CHOP,
  cutsOf,
  fadesOf,
  hasFades,
  playOf,
  stopOf,
  type NoteEnd,
  playsCut,
  roomOf,
  MAX_TRACK_GAIN,
  clampPitch,
  newTrackId,
  setTimeSig,
  TIME_SIG_DENS,
  beatsToSec,
  DEFAULT_VELOCITY,
  emptyProject,
  fromSongNotes,
  newAudioTrack,
  newId,
  sortNotes,
  newDrumTrack,
  clipsToSeq,
  warpOf,
  newTrack,
  sanitizeProject,
  secToBeats,
  songEnd,
  tempoAt,
  tempoMapSec,
  trimClips,
  estimateKey,
  withHarmony,
  type Harmony,
  dbToGain,
  FADER_FLOOR_DB,
  gainToDb,
  type TempoChange,
  toSeqNotes,
  type Note,
  type Project,
  type ProjectMaterial,
  type Track,
  soloOf,
  VOLUME_AUTO_MAX,
  type BeatPoint,
  longVibratoOf,
  VIBRATO_DEPTHS,
  VIBRATO_MIN_BEATS,
  noteBendsOf,
  phraseMarks,
  phraseRestsOf,
  seqExprOf,
  stepsFrom,
  breathsBefore,
  DEFAULT_TRACK_BENDS,
  LEAP_CHOICES,
  KOBUSHI_CHOICES,
  DYNAMICS_CHOICES,
  BREATH_CHOICES,
  HUMAN_CHOICES,
  LINK_CHOICES,
  SCOOP_CHOICES,
  FALL_CHOICES,
  VIBRATO_RANGES,
  BENDS_RANGES,
} from "../daw/model";
import type { MixSettings } from "../song/player";
import { DEFAULT_FX, FADE_BEATS, TRACK_FADE_MAX_SEC, fadeBeatsText, fadeSec, type AmpOver, type FxSettings, type NoteFades, type PlayOver } from "../instrument/types";
import { MidiParseError, parseMidi } from "../song/midi";
import { songParts } from "../song/parts";
import { drumRows, kitHears, rowName, slotFor, soundKey, type Kit } from "../daw/kit";
import { arrange, type ArrangeKind } from "../daw/arrange";
import { armOnce, el } from "./dom";
import { barThickness, easeScenes, sceneLine, scenes, type Scene } from "../daw/dynamics";
import type { Rounding } from "../fx/clip";
import { EVEN_DB, HITS_DB, keptOwn, SHAPERS, type LimitResult, type Shaper, type ShapeResult } from "../fx/finish";
import { autoNames, ROLE_NAMES, spreadPans, trackRoles, type Role } from "../daw/roles";
import { AIR_FROM_DB, DYNAMICS_DB, EMPHASIS_DB, kickDuck, madeByAuto, medianLength, roomFor } from "../daw/autoMix";
import { drumGuess, drumKeysText, songScale, type DrumGuess } from "../daw/drumGuess";
import { KICK_KEYS } from "../song/player";
import { AIM_COLORS, PianoRoll } from "./pianoRoll";
import { pitchLabel } from "../analysis/pitch";
import { chopAssign, chopKey, chopPlays, chopShift, nameOf } from "../song/chop";
import type { ChopSpec } from "../engine/messages";
import { isSynthPreset, SYNTH_PRESETS } from "../song/backing";
import { BALANCE_STYLES, BAND_HZ, LOW_CUT_HZ, type BalanceChoice, type BalanceResult, type BalanceStyle } from "../fx/balance";

/** Where the song is kept until the page says which project is open (useStore). */
const DEFAULT_STORE_KEY = "project";

/** A menu's value for a number: its step when it is one, else 数値. */
const menuValue = (steps: readonly (readonly [number, string])[], v: number) => (steps.some(([k]) => Math.abs(k - v) < 1e-9) ? String(steps.find(([k]) => Math.abs(k - v) < 1e-9)![0]) : "custom");

function remembered(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function remember(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // (private mode: not kept)
  }
}
const COARSE = typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches;
/** How far past the last note playback runs before it stops on its own (beats). */
const END_PAD_BEATS = 2;
/** What マスターを仕上げる sets, as its messages call it. */
const FINISH_NAMES: Record<Shaper | "limiter", string> = { transient: "トランジェント", compressor: "コンプ", saturation: "サチュレーション", limiter: "リミッター" };

/** The ハモリ's voices offered: scale steps from the note, and what they are called. */
const HARMONY_VOICES: [number, string][] = [
  [2, "3度上"],
  [-2, "3度下"],
  [4, "5度上"],
  [-3, "4度下"],
  [7, "オクターブ上"],
  [-7, "オクターブ下"],
];

/** Where 書き出す音量 is kept (this browser). */
const LOUDNESS_KEY = "easysampler.exportLoudness";
const REFERENCE_KEY = "easysampler.balanceReference";
/** A fader's dB in words (−∞ at the bottom). */
const dbText = (db: number) => (db <= FADER_FLOOR_DB ? "−∞ dB" : `${db > 0 ? "+" : db < 0 ? "−" : ""}${Math.abs(db).toFixed(1)} dB`);

function button(text: string, className: string, onClick: () => void, title = ""): HTMLButtonElement {
  const b = el("button", { type: "button", className: `button ${className}`.trim(), textContent: text, title });
  b.addEventListener("click", onClick);
  return b;
}

const GRIDS: [number, string][] = [
  [1, "1 拍"],
  [0.5, "1/2 拍(8 分)"],
  [0.25, "1/4 拍(16 分)"],
  [1 / 3, "1/3 拍(3 連)"],
  [1 / 6, "1/6 拍(6 連)"],
  [0.125, "1/8 拍(32 分)"],
  [1 / 16, "1/16 拍(64 分)"],
  [1 / 32, "1/32 拍(128 分)"],
  [0, "吸着なし"],
];

/** Lengths offered for new notes (beats). */
const NOTE_LENGTHS: [number, string][] = [
  [0.125, "1/8 拍(32 分)"],
  [0.25, "1/4 拍(16 分)"],
  [1 / 3, "1/3 拍(3 連)"],
  [0.5, "1/2 拍(8 分)"],
  [1, "1 拍(4 分)"],
  [2, "2 拍(2 分)"],
  [4, "4 拍(全音符)"],
];
const ONION_KEY = "easysampler.roll.onion";
const AIMS_KEY = "easysampler.roll.aims";
const AIM_DRUMS_KEY = "easysampler.roll.aimDrums";
const STRETCH_KEY = "easysampler.roll.stretch";
const METRONOME_KEY = "easysampler.roll.metronome";
/** The metronome's lane id (a lane starting with "__" is not muted by a solo). */
const METRONOME = "__metronome";

/**
 * 一括変更: "240"-style input after Domino, in this app's units. A plain
 * number sets the value, "*2" multiplies, "+0.5" / "-10" adds. Empty = no change.
 */
export function applyExpression(text: string, current: number): number | null {
  const t = text.normalize("NFKC").trim().replace(/[＊×]/g, "*").replace(/[＋]/g, "+").replace(/[－−ー]/g, "-").replace(/[／÷]/g, "/");
  if (!t) return null;
  const m = /^([*/+-]?)\s*(\d+(?:\.\d+)?|\.\d+)$/.exec(t);
  if (!m) return Number.NaN;
  const v = Number(m[2]);
  switch (m[1]) {
    case "*":
      return current * v;
    case "/":
      return v === 0 ? Number.NaN : current / v;
    case "+":
      return current + v;
    case "-":
      return current - v;
    default:
      return v;
  }
}

/** フェード (design.md 75): one side's controls — how its length is set (the cut's own, seconds, a note value), the milliseconds, what beats come to. */
function fadeControl(name: string): { select: HTMLSelectElement; ms: HTMLInputElement; unit: HTMLElement; says: HTMLElement } {
  const select = el("select", { ariaLabel: `フェード: ${name}`, className: "track-fade" }, [
    el("option", { value: "cut", textContent: "音源のまま" }),
    el("option", { value: "sec", textContent: "秒で" }),
    ...FADE_BEATS.map((b) => el("option", { value: String(b), textContent: fadeBeatsText(b) })),
  ]);
  const ms = el("input", { type: "number", min: "0", max: String(TRACK_FADE_MAX_SEC * 1000), step: "1", inputMode: "decimal", ariaLabel: `フェード: ${name}(ミリ秒)`, className: "track-fade-ms" });
  return { select, ms, unit: el("span", { className: "fine", textContent: "ms" }), says: el("span", { className: "fine num" }) };
}
/** What a side starts at when it is first set in seconds. */
const TRACK_FADE_START = { in: 0.01, out: 0.05 } as const;

/** Portamento times offered (seconds; 0 = off). */
const GLIDES: [number, string][] = [
  [0, "オフ"],
  [0.03, "とても速く(0.03 秒)"],
  [0.08, "速く(0.08 秒)"],
  [0.15, "ふつう(0.15 秒)"],
  [0.3, "ゆっくり(0.3 秒)"],
  [0.6, "とてもゆっくり(0.6 秒)"],
];

/** A cut a track can play: its instrument id, how it reads in the list, and its detected pitch (the key it plays at as it is, marked on the keys). */
export interface InstrumentOption {
  id: string;
  label: string;
  note: number;
  /** The pitch it was recorded at (a MIDI note with cents), where known: what a 音階セット places it by. */
  root?: number;
  /** It holds nothing (a one-shot: 移調, 1 回鳴らす), and whether a note's end stops it (its 離したら止める). One that holds always ends with its note. */
  oneShot?: boolean;
  stops?: boolean;
}

/**
 * 高さの合う所 (design.md 72): a stretch of a material whose pitch stays on one key — a candidate for that key's
 * note name in a 音階セット.
 */
export interface ChopCandidate {
  material: string;
  materialName: string;
  /** Where the pitch is on the key, and where the sound leading into it starts (seconds in the material). */
  start: number;
  end: number;
  from: number;
  /** Its pitch (a MIDI note with cents) and how far it moves about (semitones). */
  midi: number;
  spread: number;
  /** Lower is better (near its key, steady, long). */
  score: number;
}
/** How many candidates a note name lists. */
const CHOP_SHOWN = 8;

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

/** How far a cut is moved, in words: 「37¢ 上げて」「2.4 半音 下げて」, or null when it is not. */
function shiftText(semitones: number): string | null {
  const a = Math.abs(semitones);
  if (a < 0.005) return null;
  return `${a < 0.995 ? `${Math.round(a * 100)}¢` : `${Number(a.toFixed(1))} 半音`} ${semitones > 0 ? "上げて" : "下げて"}`;
}

/** Nothing pointed at yet (原曲に BPM と小節を合わせる). */
const NO_FIT = { a: null, b: null, bar: null, bars: null, of: "", onSound: { a: false, b: false } };

/** Where a recording goes: an audio track, and the beat it starts at. */
export interface ClipPlace {
  track: string;
  beat: number;
}

export class RollPanel {
  readonly element: HTMLElement;
  /** A line about the song (tracks, notes, playing), for the 曲 tab. */
  readonly summaryInfo = el("span", { className: "fine view-tab-info" });
  /** Whether the 曲 view is on screen (step input takes keys only then). */
  private visible = true;
  /** The page shows or hides the 曲 view. */
  setVisible(on: boolean): void {
    this.visible = on;
    if (on) this.roll.draw();
    else {
      this.setStepMode(false);
      this.closeMenu();
    }
  }
  readonly roll = new PianoRoll();
  /** Playback started or stopped (the page stops its other players). */
  onPlayingChange: (playing: boolean) => void = () => {};
  /** The selected track changed, or the project was replaced: the page shows that track's effects. */
  onTrackChange: () => void = () => {};
  /** A drum row's name tapped (or a drum note placed): one hit of the kit's key. */
  onKitHit: (key: number) => void = () => {};
  /** The kit changed (a sound added, cut, removed): the page rebuilds what the engine plays. */
  onKitChange: () => void = () => {};
  /** The kit view's 音量バランスをそろえる (design.md 65): the automatic mixing's kit balance; what it did, in words. */
  onBalanceKit: () => string = () => "";
  /** The kit view's ドラムを整える (design.md 115): the automatic mixing of the drums alone; what it did, in words. */
  onMixDrums: () => Promise<string> = async () => "";
  /** The song's (first) tempo changed: a drum's own delay keeps to it (design.md 64). */
  onTempoChange: () => void = () => {};
  /** What the keyboard plays in the 曲 view changed (another track, its cut or its effects). */
  onLiveChange: () => void = () => {};
  /** A track's FX mark: the page shows (and opens) the effects. */
  onOpenFx: () => void = () => {};
  /** 「ドラムキットを開く」: the page shows the kit view. */
  onOpenKit: () => void = () => {};
  /** A track's 「音源を編集」: the page opens that cut on the 素材 side. */
  onEditCut: (instrument: string) => void = () => {};
  /** A drum track's rows as the roll shows them: the GM key of each (top to bottom). */
  private rowKeys: number[] = [];
  /** 書き出し: the whole song as a WAV, each track as its own WAV (zip), or the notes as MIDI. */
  onExport: (kind: "wav" | "stems" | "mid") => void = () => {};
  /** マスター EQ を目安に寄せる: the page renders and measures the song, then calls applyBalance. */
  onBalance: (style: BalanceChoice) => void = () => {};
  /** 参照曲を開く: the page decodes the file and measures its bands, then calls setReference. */
  onOpenReference: (file: File) => void = () => {};
  /** 音量を合わせる / トラックの EQ (自動): the page renders and measures, then calls applyGains / applyTrackFx. */
  onAutoLevels: () => void = () => {};
  onAutoEq: () => void = () => {};
  /** 広げる: the page measures each chord and backing part's width, then sets the tracks' chorus (applyTrackFx). */
  onWiden: () => void = () => {};
  /** メロディにディレイ: the page measures a fast melody with a delay, then sets the track's delay (applyTrackFx). */
  onEcho: () => void = () => {};
  /** 厚みを出す: the page measures each part's peaks, then sets the tracks' ピークを丸める (applyTrackFx). */
  onThicken: () => void = () => {};
  onTone: () => void = () => {};
  /** まとめて自動ミックス / ミックスを診断する: the page runs them (they render). */
  onAutoMixAll: () => void = () => {};
  onDiagnose: () => void = () => {};
  /** 広がりを寄せる: the page renders and measures the song, then calls applyWidth. */
  onAutoWidth: () => void = () => {};
  /** 密度を上げる: the page renders and measures the song, then calls applyDensity. */
  onDensify: () => void = () => {};
  /** 高音を足す: the page renders and measures the song, then calls applyAir. */
  onAir: () => void = () => {};
  /** マスターを仕上げる: the page renders and measures the song, then calls applyShape and applyLimiter. */
  onFinish: () => void = () => {};
  /** 場面の強弱を付ける: how loud each scene is as the song plays it without the master volume line (null: it has none; "busy": something else is rendering). */
  onMeasureScenes: (scenes: readonly Scene[]) => Promise<number[] | null | "busy"> = async () => null;
  readonly exportStatus = el("p", { className: "fine", role: "status" });

  private project: Project = emptyProject();
  private storeKey = DEFAULT_STORE_KEY;
  /** The song was written to the store (the page notes the project's time). */
  onSaved: () => void = () => {};

  /** The key the open project's song is kept under (set before restore()). */
  useStore(key: string): void {
    this.storeKey = key;
  }

  /** A save waiting for its moment goes out now. */
  async flush(): Promise<void> {
    if (!this.saveTimer) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = 0;
    if (await keep(this.storeKey, this.project)) this.onSaved();
  }
  private selected = 0;
  private options: InstrumentOption[] = [];
  /** The cut being edited on the sampling side: what a new track plays. */
  private editedInstrument: string | null = null;
  private readonly client: EngineClient;

  private startedAt: number | null = null;
  /** Where playback starts (song seconds). */
  private from = 0;
  private frame = 0;
  private saveTimer = 0;

  private readonly trackList = el("div", { className: "track-list" });
  /** A drum track: where its rows come from (the kit), and the way to it. */
  private readonly padList = el("div", { className: "pad-list" });
  private readonly playButton = button("▶ 再生", "big", () => this.toggle());
  /** Clicks on every beat while the song plays (always while recording, with a bar of count-in). */
  private metronome = remembered(METRONOME_KEY) === "on";
  private readonly metronomeToggle = button("メトロノーム", "small toggle", () => {
    this.metronome = !this.metronome;
    remember(METRONOME_KEY, this.metronome ? "on" : "off");
    this.metronomeToggle.classList.toggle("on", this.metronome);
    if (this.playing && !this.recording) this.reload();
  }, "再生中、拍ごとにクリックを鳴らします(録音中は常に鳴ります)");
  private readonly recordButton = button("● 録音", "small", () => this.toggleRecording(), "選んでいるトラックに、鍵盤(画面・PC キーボード・MIDI キーボード)で弾いた音符をそのまま入れます。1 小節のカウントのあと、再生位置から始まります");
  /** A recording under way: where it starts (beats), the keys held (their start and strength), and the notes so far. */
  private recording: { startBeat: number; held: Map<number, { start: number; velocity: number }>; notes: Note[] } | null = null;
  private readonly loopButton = button("", "small", () => this.setLoopOn(!this.project.loop.on));
  /** Whole stretches on every track (the loop range): a blank before it, deleted, or played twice. */
  private readonly arrangeLabel = el("span", { className: "fine" });
  private readonly insertButton = button("前に空白を挿入", "small", () => this.arrange("insert"), "ループ範囲と同じ長さの空白を、範囲の始まりに入れます(全トラック。後ろはずれます)");
  private readonly removeRangeButton = button("削除して詰める", "small", () => this.arrange("delete"), "ループ範囲を全トラックから消し、後ろを詰めます");
  private readonly duplicateRangeButton = button("複製(後ろに続ける)", "small", () => this.arrange("duplicate"), "ループ範囲を全トラックで、範囲のすぐ後ろにもう一度入れます。ループ範囲は複製した側へ移ります(続けて押すと、さらに後ろへ)");
  /** The song before the last stretch operation (until a note is edited again). */
  /**
   * The song's undo (design.md 13): every change — notes, lines, tracks, the mixer, effects, tempo, signature,
   * markers, bar operations — is a step; the kit, the materials and the loop range are left as they are.
   */
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  /** The song as it was after the last step (what the next step's undo goes back to). */
  private lastState = "";
  private commitTimer = 0;
  // 選んだトラック: the whole track up or down, and a copy of it.
  private readonly trackOpButtons = {
    down: button("半音下げる", "small", () => this.transposeTrack(-1), "選んだトラックの音符を全部、半音下げます"),
    up: button("半音上げる", "small", () => this.transposeTrack(1), "選んだトラックの音符を全部、半音上げます"),
    octDown: button("1 オクターブ下げる", "small", () => this.transposeTrack(-12)),
    octUp: button("1 オクターブ上げる", "small", () => this.transposeTrack(12)),
    dup: button("トラックを複製", "small", () => this.duplicateTrack(), "選んだトラックを、音符・FX・音量ごと複製します"),
  };
  private readonly markerList = el("div", { className: "row tempo-list marker-list" });
  // 原曲・伴奏: a long recording on an audio track of its own (the page decodes and keeps it).
  private readonly longInput = el("input", { type: "file", accept: "audio/*,video/*", className: "visually-hidden" });
  private readonly longList = el("div", { className: "row long-list" });
  /** The recordings an audio track can be given: dragged onto it, or tapped (at the position). */
  private readonly sourceRow = el("div", { className: "row roll-tools clip-tools clip-sources", hidden: true });
  /** Recordings chosen: the page decodes and keeps them, then calls addLongAudio for each. */
  onPickLongAudio: (files: readonly File[], to: ClipPlace | null) => void = () => {};
  /** A long recording taken out of the project (the page forgets its samples). */
  onRemoveLongAudio: (id: string) => void = () => {};
  // 拍子: one for the whole song.
  private readonly sigNum = el("select", { ariaLabel: "拍子(分子)" }, [...Array(16).keys()].map((i) => el("option", { value: String(i + 1), textContent: String(i + 1) })));
  private readonly sigDen = el("select", { ariaLabel: "拍子(分母)" }, TIME_SIG_DENS.map((d) => el("option", { value: String(d), textContent: String(d) })));
  private readonly bpmInput = el("input", { type: "number", min: "20", max: "400", step: "any", inputMode: "decimal", ariaLabel: "BPM" });
  private readonly gridSelect = el("select", { ariaLabel: "吸着" }, GRIDS.map(([v, label]) => el("option", { value: String(v), textContent: label })));
  private readonly selectToggle = button("", "small", () => {
    this.roll.selectMode = !this.roll.selectMode;
    this.refreshButtons();
  });
  // 音声トラックのクリップ (design.md 96): cut, stretched and set by number.
  private readonly cutButton = button("再生位置で切る", "small", () => this.slice(), "再生位置で、選んだクリップ(選んでいなければそこにあるクリップ)を 2 つに切ります(S)");
  private readonly stretchToggle = button("", "small toggle", () => {
    this.roll.stretchMode = !this.roll.stretchMode;
    remember(STRETCH_KEY, this.roll.stretchMode ? "on" : "off");
    this.refreshButtons();
  }, "オン: クリップの端をドラッグすると、同じ音のまま長さに合わせて速さが変わります。オフ: 端のドラッグは切り詰め(音の位置と速さはそのまま)。Alt を押しながらドラッグすると、もう一方になります");
  private readonly rateInput = el("input", { type: "number", min: String(RATE_MIN * 100), max: String(RATE_MAX * 100), step: "1", inputMode: "decimal", ariaLabel: "クリップの速さ(%)", className: "velocity-input" });
  private readonly rateReset = button("等速に戻す", "small", () => this.setRate(1), "選んだクリップを録音のままの速さに戻します(長さも戻ります)");
  private readonly keepPitchBox = el("input", { type: "checkbox", ariaLabel: "速さを変えても音程を保つ" });
  private readonly clipSays = el("span", { className: "fine num" });
  private readonly clipRow = el("div", { className: "row roll-tools clip-tools", hidden: true });
  // 音の頭とマーカー (design.md 97).
  private readonly soundRow = el("div", { className: "row roll-tools clip-tools", hidden: true });
  private readonly finenessSelect = el("select", { ariaLabel: "音の頭の見つけ方", title: "音の頭をどのくらい細かく見つけるか。抜けが多いときは「細かく」、余計な所に付くときは「少なめ」" }, [
    el("option", { value: "few", textContent: "少なめ" }),
    el("option", { value: "usual", textContent: "標準" }),
    el("option", { value: "many", textContent: "細かく" }),
  ]);
  private readonly crossfadeToggle = button("", "small toggle", () => {
    this.track.crossfade = !this.track.crossfade;
    if (this.roll.clips) this.roll.clips.crossfade = this.track.crossfade;
    this.roll.draw();
    this.refreshClips();
    if (this.playing) this.reload();
    this.scheduleSave();
    this.commit();
  }, "クリップどうしが重なった所の鳴り方。クロスフェード: 前が消えながら次が入る(セリフの継ぎ目が目立たない)/ 両方鳴らす: 重ねた音をそのまま足す");
  // 狙う線 (design.md 98). (Whether they show: how one likes to look at it. Whose notes they are: the track's.)
  private readonly aimRow = el("div", { className: "row roll-tools clip-tools", hidden: true });
  private aimsOn = remembered(AIMS_KEY) !== "off";
  private aimDrums = remembered(AIM_DRUMS_KEY) !== "off";
  private readonly aimToggle = button("", "small toggle", () => {
    this.aimsOn = !this.aimsOn;
    remember(AIMS_KEY, this.aimsOn ? "on" : "off");
    this.refreshAims();
  }, "メロディの音符の頭と、キック・スネアの位置を、波形の上に線で出します(強い音ほど濃い)。マーカーやクリップは、グリッドより先にこの線に吸い付きます(ドラッグ中に Shift か Ctrl で外れます)。下の数字は、マーカーと「拍に置く点」が、いちばん近い線からどれだけ前・後かです。良し悪しではありません");
  private readonly aimSelect = el("select", { ariaLabel: "狙う線にするトラック", title: "どのトラックの音符の頭を線にするか。「自動」は、ミックスの画面の役割が「メロディ」のトラックです" });
  private readonly aimDrumBox = el("input", { type: "checkbox", ariaLabel: "キック・スネアも線にする" });
  // 原曲の波形 (design.md 112): another audio track's, over this one's.
  private readonly refSelect = el("select", { ariaLabel: "上に出す波形", title: "この音声トラックの波形の上に、どの音声トラック(原曲など)の波形を同じ時間で並べて出すか。「自動」は、いちばん長く録音が置かれた音声トラックです。見るだけで、鳴り方は変わりません" });
  // 原曲に BPM と小節を合わせる (design.md 113): two places in it that are the heads of bars.
  private fit: { a: number | null; b: number | null; bar: number | null; bars: number | null; of: string; onSound: { a: boolean; b: boolean } } | null = null;
  private readonly fitToggle = button("", "small toggle", () => {
    this.fit = this.fit ? null : { ...NO_FIT };
    this.refreshFit();
  }, "原曲の中の「小節の頭」を 2 か所指すと、曲の BPM と、小節の位置を原曲に合わせます");
  private readonly fitRow = el("div", { className: "row roll-tools clip-tools fit-row", hidden: true });
  private readonly fitBar = el("input", { type: "number", min: "1", max: "999", step: "1", inputMode: "numeric", ariaLabel: "① は何小節目の頭か", className: "velocity-input" });
  private readonly fitBar2 = el("input", { type: "number", min: "2", max: "1999", step: "1", inputMode: "numeric", ariaLabel: "② は何小節目の頭か", className: "velocity-input" });
  private readonly fitRound = el("input", { type: "checkbox", checked: true, ariaLabel: "きりのよい BPM にする" });
  private readonly fitSays = el("strong", { className: "num", role: "status" });
  private readonly fitApply = button("合わせる", "small primary", () => this.applyFit());
  private readonly fitClear = button("点を消す", "small", () => {
    if (this.fit) this.fit = { ...NO_FIT };
    this.refreshFit();
  });
  private readonly fitPins = [
    button("① ここが小節の頭", "small", () => this.pinFit("a"), "再生位置を 1 つ目の点にします。近く(±0.03 秒)に音の立ち上がりがあれば、そこに付けます"),
    button("② ここも小節の頭", "small", () => this.pinFit("b"), "①より後ろの、もう 1 つの小節の頭へ再生位置を動かしてから押します。離れているほど BPM が正確になります"),
  ];
  private readonly aimSays = el("span", { className: "fine" });
  /** Where the recordings chosen next go (null: a track of their own from the song's start). */
  private longTo: ClipPlace | null = null;
  /** A material's recording as the page has it, for its outline. */
  recordingOf: (id: string) => { channels: Float32Array[]; sampleRate: number } | null = () => null;

  private readonly undoButton = button("元に戻す", "small", () => this.undo(), "Ctrl+Z(曲・ミックスの画面) — 音符・トラック・ミキサー・FX・テンポなど、曲の変更を 1 つ戻します");
  private readonly redoButton = button("やり直す", "small", () => this.redo(), "Ctrl+Y");
  private readonly deleteButton = button("削除", "small", () => this.roll.deleteSelected());
  private readonly duplicateButton = button("複製", "small", () => this.roll.duplicateSelected(), "選んだ音符の直後にコピーを置きます(Ctrl+D)");
  private readonly transposeButtons = [
    button("−12", "small", () => this.roll.transposeSelected(-12), "選んだ音符を 1 オクターブ下げる(Shift+↓)"),
    button("−1", "small", () => this.roll.transposeSelected(-1), "半音下げる(↓)"),
    button("+1", "small", () => this.roll.transposeSelected(1), "半音上げる(↑)"),
    button("+12", "small", () => this.roll.transposeSelected(12), "1 オクターブ上げる(Shift+↑)"),
  ];
  private readonly midiInput = el("input", { type: "file", accept: ".mid,.midi,.smf,audio/midi,audio/x-midi", className: "visually-hidden" });
  private readonly midiButton = button("MIDI を開く", "small", () => this.midiInput.click(), "MIDI ファイルのパートを、それぞれトラックとして加えます");
  private readonly clearButton = button("このトラックの音符をすべて消す", "small", () => {
    if (!this.roll.notes.length) return;
    this.roll.setNotes([]);
    this.changed(this.roll.notes);
    this.info.textContent = "すべて消しました。「元に戻す」で戻せます。";
  });
  private readonly quantizeButton = button("クオンタイズ", "small", () => this.quantize(), "選んだ音符(選んでいなければ全部)の始まりと終わりを吸着の線に合わせます");
  /** What the lane under the roll shows: nothing, the velocities, or a line (automation). */
  private readonly laneSelect = el("select", { ariaLabel: "ピアノロールの下の欄", title: "ピアノロールの下に出す欄。強弱 = 音符ごとのベロシティ。音量・パン・マスター音量 = 曲の進みに合わせて動かす線(オートメーション)" }, [
    el("option", { value: "none", textContent: "下の欄: なし" }),
    el("option", { value: "velocity", textContent: "強弱" }),
    el("option", { value: "volume", textContent: "音量の線" }),
    el("option", { value: "pan", textContent: "パンの線" }),
    el("option", { value: "master", textContent: "マスター音量の線" }),
  ]);
  private readonly glideSelect = el("select", { ariaLabel: "ポルタメント" }, GLIDES.map(([v, label]) => el("option", { value: String(v), textContent: label })));
  // ハモリ (a melodic track): on, the key, which voices, how strong.
  private readonly harmonyOn = el("input", { type: "checkbox" });
  private readonly harmonyKey = el("select", { ariaLabel: "ハモリのキー" }, ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"].map((name, i) => el("option", { value: String(i), textContent: name })));
  private readonly harmonyMode = el("select", { ariaLabel: "長調 / 短調" }, [el("option", { value: "major", textContent: "長調" }), el("option", { value: "minor", textContent: "短調" })]);
  private readonly harmonyVoiceButtons = HARMONY_VOICES.map(([steps, label]) => {
    const b = button(label, "small toggle", () => this.changeHarmony((h) => (h.voices = h.voices.includes(steps) ? h.voices.filter((v) => v !== steps) : [...h.voices, steps])));
    b.dataset.steps = String(steps);
    return b;
  });
  private readonly harmonyLevel = el("input", { type: "range", min: "0", max: "1", step: "0.05", ariaLabel: "ハモリの強さ" });
  private readonly harmonyNote = el("span", { className: "fine" });
  // 長い音にビブラート: on, from which note length, how deep.
  private readonly vibratoOn = el("input", { type: "checkbox" });
  // (Each menu: its steps, and 数値 — shown when the number set below is none of them.)
  private readonly vibratoMin = el("select", { ariaLabel: "ビブラートをかける音の長さ" }, [...VIBRATO_MIN_BEATS.map(([v, label]) => el("option", { value: String(v), textContent: `${label}以上` })), el("option", { value: "custom", textContent: "数値" })]);
  private readonly vibratoDepth = el("select", { ariaLabel: "ビブラートの深さ" }, [...VIBRATO_DEPTHS.map(([v, label]) => el("option", { value: String(v), textContent: label })), el("option", { value: "custom", textContent: "数値" })]);
  private readonly vibratoNote = el("span", { className: "fine" });
  // しゃくり・フォール: how deep each (なし = off).
  private readonly scoopSelect = el("select", { ariaLabel: "しゃくり" }, [...SCOOP_CHOICES.map(([v, label]) => el("option", { value: String(v), textContent: label })), el("option", { value: "custom", textContent: "数値" })]);
  private readonly fallSelect = el("select", { ariaLabel: "フォール" }, [...FALL_CHOICES.map(([v, label]) => el("option", { value: String(v), textContent: label })), el("option", { value: "custom", textContent: "数値" })]);
  private readonly linkSelect = el("select", { ariaLabel: "音程のつなぎ" }, [...LINK_CHOICES.map((c, k) => el("option", { value: String(k), textContent: c.label })), el("option", { value: "custom", textContent: "数値" })]);
  private readonly bendsNote = el("span", { className: "fine" });
  // 歌い方 (design.md 58): five more, each a menu of steps and 数値.
  private readonly singMenus = {
    leap: el("select", { ariaLabel: "跳躍だけポルタメント" }, [...LEAP_CHOICES.map(([v, label]) => el("option", { value: String(v), textContent: label })), el("option", { value: "custom", textContent: "数値" })]),
    kobushi: el("select", { ariaLabel: "こぶし" }, [...KOBUSHI_CHOICES.map(([v, label]) => el("option", { value: String(v), textContent: label })), el("option", { value: "custom", textContent: "数値" })]),
    dynamics: el("select", { ariaLabel: "抑揚" }, [...DYNAMICS_CHOICES.map((c, k) => el("option", { value: String(k), textContent: c.label })), el("option", { value: "custom", textContent: "数値" })]),
    breath: el("select", { ariaLabel: "ブレス" }, [...BREATH_CHOICES.map(([v, label]) => el("option", { value: String(v), textContent: label })), el("option", { value: "custom", textContent: "数値" })]),
    human: el("select", { ariaLabel: "揺らぎ" }, [...HUMAN_CHOICES.map((c, k) => el("option", { value: String(k), textContent: c.label })), el("option", { value: "custom", textContent: "数値" })]),
  };
  private readonly singNote = el("span", { className: "fine" });
  // 数値: every number of the two, in a fold (design.md 56). Each field: where it reads and writes the selected track.
  private readonly expressionFields: { input: HTMLInputElement; read: (t: Track) => number }[] = [];
  private readonly expressionFold = el("details", { className: "sub expression-numbers" }, [el("summary", { textContent: "数値で細かく(ビブラート・しゃくり・フォール)" })]);
  // A drum part on a melodic track (design.md 59): said, with the way to make it a drum track.
  private readonly drumGuessText = el("span", { className: "fine warn" });
  private readonly drumGuessRow = el("div", { className: "row" }, [this.drumGuessText, button("ドラムトラックにする", "small", () => this.convertToDrum(this.selected), "このトラックをドラムトラックに変えます。音符の高さはドラムの鍵(GM)として読み、キットに音のない鍵は簡易ドラムで鳴ります。「元に戻す」で戻せます")]);
  // フェード (design.md 75): the track's own, in place of its cuts' (an audio track: its clips').
  private readonly fadeControls = { in: fadeControl("入り"), out: fadeControl("終わり") };
  private readonly fadesNote = el("span", { className: "fine" });
  private readonly fadesWarn = el("span", { className: "fine warn" });
  // 音符の終わりで (design.md 76): the track's own 離したら止める, in place of its cuts'.
  private readonly noteEndSelect = el("select", { ariaLabel: "音符の終わりで" }, [
    el("option", { value: "cut", textContent: "音源のまま" }),
    el("option", { value: "stop", textContent: "止める" }),
    el("option", { value: "ring", textContent: "録音を鳴らし切る" }),
  ]);
  private readonly noteEndNote = el("span", { className: "fine" });
  private readonly noteEndRow = el("div", { className: "row", title: "伸ばさない音源(移調・1 回鳴らす)が、音符の終わりで止まるか、録音の終わりまで鳴るか。「音源のまま」は音源側の「鍵を離したらそこで止める」のとおり" }, [
    el("label", { className: "inline" }, ["音符の終わりで ", this.noteEndSelect]),
    this.noteEndNote,
  ]);
  // 強弱の効き方・音の消え方 (design.md 78): the track's own, in place of its cuts'.
  private readonly velSensSelect = el("select", { ariaLabel: "強弱の効き方" }, [
    el("option", { value: "cut", textContent: "音源のまま" }),
    el("option", { value: "0", textContent: "0%(どの強さでも同じ音量)" }),
    el("option", { value: "0.25", textContent: "25%" }),
    el("option", { value: "0.5", textContent: "50%" }),
    el("option", { value: "0.75", textContent: "75%" }),
    el("option", { value: "1", textContent: "100%(強弱どおり)" }),
  ]);
  private readonly decaySelect = el("select", { ariaLabel: "音の消え方" }, [
    el("option", { value: "cut", textContent: "音源のまま" }),
    el("option", { value: "none", textContent: "消えない(音符の間鳴り続ける)" }),
    el("option", { value: "short", textContent: "短く(約 0.5 秒)" }),
    el("option", { value: "piano", textContent: "ピアノ風(約 3 秒)" }),
    el("option", { value: "long", textContent: "長く(約 8 秒)" }),
  ]);
  private readonly ampRow = el("div", { className: "row" }, [
    el("label", { className: "inline", title: "音符の強弱(下の欄の「強弱」)を、どれだけ音量に効かせるか。0% はどの強さでも同じ音量、100% は強弱どおり" }, ["強弱の効き方 ", this.velSensSelect]),
    el("label", { className: "inline", title: "鳴り始めから音量がだんだん下がる形にするか(打楽器・ピアノ・ベルのような音)、音符の間鳴り続けるか。秒数は聞こえなくなるまでの目安" }, ["音の消え方 ", this.decaySelect]),
  ]);
  // ドラム化 (design.md 116): the track's cuts struck like a drum.
  private readonly drumizePanel = new DrumizePanel((d) => {
    this.track.drumize = d;
    this.showFades();
    this.showDrumGuess();
    this.reload();
    this.renderTracks();
    this.renderMix();
    this.onLiveChange();
    this.scheduleSave();
    this.commit();
    // (Heard at once, on a note the track plays — while the song is not playing it.)
    if (!this.playing) this.strike();
  });
  private readonly fadesRow = el("div", { className: "track-options track-fades" }, [
    this.ampRow,
    this.noteEndRow,
    el("div", { className: "row" }, [
      el("strong", { className: "fine", textContent: "フェード" }),
      el("span", { className: "inline" }, ["入り ", this.fadeControls.in.select, this.fadeControls.in.ms, this.fadeControls.in.unit, this.fadeControls.in.says]),
      el("span", { className: "inline" }, ["終わり ", this.fadeControls.out.select, this.fadeControls.out.ms, this.fadeControls.out.unit, this.fadeControls.out.says]),
      this.fadesNote,
      this.fadesWarn,
    ]),
  ]);
  private readonly glideRow = el("div", { className: "track-options" }, [
    this.drumGuessRow,
    el("div", { className: "row" }, [
      el("label", { className: "inline" }, ["ポルタメント ", this.glideSelect]),
      el("span", { className: "fine", textContent: "つながった(重なった)音符を、前の高さから滑らせてつなぎます。このトラックは単音になります。" }),
    ]),
    el("div", { className: "row harmony-row" }, [
      el("label", { className: "inline" }, [this.harmonyOn, " ハモリを足す"]),
      el("span", { className: "inline" }, ["キー ", this.harmonyKey, this.harmonyMode]),
      button("曲から推定", "small", () => this.estimateHarmonyKey(), "曲の全部の音符から、いちばん合いそうなキーを選びます"),
      ...this.harmonyVoiceButtons,
      el("label", { className: "inline fine" }, ["強さ ", this.harmonyLevel]),
      this.harmonyNote,
    ]),
    el("div", { className: "row", title: "長く伸ばす音符だけを、歌うように揺らします。音の頭はまっすぐで、そのあと少しずつ深くなり、最後まで揺れます(1 秒に約 5.5 回)。短い音符は揺れません" }, [
      el("label", { className: "inline" }, [this.vibratoOn, " 長い音にビブラート"]),
      this.vibratoMin,
      el("label", { className: "inline" }, ["深さ ", this.vibratoDepth]),
      this.vibratoNote,
    ]),
    el("div", { className: "row", title: "しゃくり: フレーズの最初の音符(前に休みがある音)と、1 秒以上伸ばす音符を、少し下からすくい上げて鳴らします。フォール: フレーズの最後の音符(後ろに休みがある音)の終わりで、音程を落とします" }, [
      el("label", { className: "inline" }, ["しゃくり ", this.scoopSelect]),
      el("label", { className: "inline" }, ["フォール ", this.fallSelect]),
      el("label", { className: "inline", title: "フレーズの途中で音の高さが変わるとき、前の音の側から入って、新しい音程を少し行き過ぎてから落ち着きます(階段のように切り替わるのを和らげます)" }, ["音程のつなぎ ", this.linkSelect]),
      this.bendsNote,
    ]),
    el("div", { className: "row" }, [
      el("label", { className: "inline", title: "フレーズの途中で音程が大きく跳ぶ所(5 半音以上)だけ、前の音から滑らせてつなぎます" }, ["跳躍だけポルタメント ", this.singMenus.leap]),
      el("label", { className: "inline", title: "長く伸ばす音符(0.8 秒以上)の途中で、音程を一瞬だけ上に回してから戻します" }, ["こぶし ", this.singMenus.kobushi]),
      el("label", { className: "inline", title: "フレーズの中で高い音を少し強く、フレーズの終わりの音を少し弱くし、長い音は終わりにかけて少し細らせます" }, ["抑揚 ", this.singMenus.dynamics]),
      el("label", { className: "inline", title: "前に休みがあるフレーズの始まりの直前に、短い息継ぎの音を足します" }, ["ブレス ", this.singMenus.breath]),
      el("label", { className: "inline", title: "音符の始まりと強さを、ごくわずかにばらつかせます(毎回同じばらつき方)" }, ["揺らぎ ", this.singMenus.human]),
      this.singNote,
    ]),
    this.expressionFold,
  ]);
  // Step input: notes played on the keyboard go in at the position, which then moves on by one grid step.
  private stepMode = false;
  private readonly stepHeld = new Set<number>();
  private stepChordStart = 0;
  private readonly stepHistory: { start: number; pitch: number }[] = [];
  private readonly stepToggle = button("", "small toggle", () => this.setStepMode(!this.stepMode), "鍵盤で弾いた音が、再生位置に音符として入ります");
  /** The last chord put in by step input (for タイ). */
  private stepLastChord: { start: number; pitches: number[] } | null = null;
  private readonly stepRestButton = button("休符", "small", () => this.stepRest(), "音符を入れずに 1 つ進めます");
  private readonly stepBackButton = button("1 つ戻す", "small", () => this.stepBack(), "最後に入れた音符を消して、位置を戻します");
  private readonly stepHelp = el("span", { className: "fine", textContent: "画面の鍵盤か PC キーボードで弾くと、再生位置に音符が入り、吸着の幅だけ進みます。和音は同時に押します。" });
  private readonly lengthSelect = el("select", { ariaLabel: "置く音符の長さ" });
  private readonly velocityInput = el("input", { type: "number", min: "1", max: "127", step: "1", inputMode: "numeric", ariaLabel: "置く音符の強さ", className: "velocity-input" });
  private readonly copyButton = button("コピー", "small", () => this.roll.copy(), "選んだ音符をコピー(Ctrl+C)");
  private readonly pasteButton = button("貼り付け", "small", () => this.roll.paste(), "コピーした音符を再生位置に貼り付け(Ctrl+V)");
  private readonly selectAllButton = button("すべて選択", "small", () => this.roll.selectAll(), "Ctrl+A");
  private readonly nudgeButtons = [
    button("◀", "small", () => this.roll.nudgeSelected(-(this.roll.grid || 0.25)), "選んだ音符を吸着の幅だけ前へ(←)"),
    button("▶", "small", () => this.roll.nudgeSelected(this.roll.grid || 0.25), "選んだ音符を吸着の幅だけ後ろへ(→)"),
  ];
  private readonly sliceButton = button("スライス", "small", () => this.slice(), "再生位置で、選んだ音符(選んでいなければ全部)を 2 つに分けます");
  private onion = remembered(ONION_KEY) === "on";
  private readonly onionToggle = button("他のトラックを表示", "small toggle", () => {
    this.onion = !this.onion;
    remember(ONION_KEY, this.onion ? "on" : "off");
    this.refreshGhosts();
    this.refreshButtons();
  }, "ほかのトラックの音符を薄く表示します(オニオンスキン)");
  private readonly stepTieButton = button("タイ", "small", () => this.stepTie(), "最後に入れた音符を 1 つぶん伸ばします");
  /** The menu (a right-click or a long press on the roll), while open. */
  private menu: HTMLElement | null = null;
  /** Each track's undo history while another is shown (with the drum rows it was made on). */
  /** Export only the loop range (WAV / stems), seamless. */
  private readonly loopOnlyBox = el("input", { type: "checkbox", ariaLabel: "ループ範囲だけ書き出す" });
  private readonly position = el("span", { className: "fine num" });
  // ループ範囲 in bars, and the quick ways to set it (the ruler's drag still works too).
  private readonly loopFrom = el("input", { type: "number", min: "1", step: "1", inputMode: "decimal", ariaLabel: "ループの始まり(小節)", className: "bar-input" });
  private readonly loopTo = el("input", { type: "number", min: "1", step: "1", inputMode: "decimal", ariaLabel: "ループの終わり(小節)", className: "bar-input" });
  private readonly loopBarButton = button("この小節", "small", () => this.loopAround("bar"), "再生位置のある小節をループします");
  private readonly loopSelectionButton = button("選んだ音符", "small", () => this.loopAround("selection"), "選んでいる音符を含む小節をループします");
  private readonly loopMarkerButton = button("マーカーの間", "small", () => this.loopAround("marker"), "再生位置の前のマーカーから次のマーカーまで(Aメロ、サビ…)をループします");
  /** What follows the page's scroll: play, record, the metronome, the loop switch, the position and the seek bar (placed by the page). */
  readonly transport: HTMLElement;
  /** The tempo changes after the start: each its bar and beat, its tempo, and ×. */
  private readonly tempoList = el("div", { className: "row tempo-list" });
  /** The seek bar: the song from its start to a little past its last note (or the loop's end), in beats. */
  private readonly seekBar = el("input", { type: "range", min: "0", max: "16", step: "any", value: "0", className: "song-seek", ariaLabel: "再生位置" });
  // The loop range drawn on the seek bar, its two ends grabbed to set it (bars; Alt: beats). Off, it is drawn faint.
  private readonly loopStartGrip = el("div", { className: "seek-loop-grip start", title: "ループの始まり(ドラッグで動かす。小節単位、Alt で拍単位)" });
  private readonly loopEndGrip = el("div", { className: "seek-loop-grip end", title: "ループの終わり(ドラッグで動かす。小節単位、Alt で拍単位)" });
  private readonly loopBand = el("div", { className: "seek-loop" });
  /** Where the selected track has notes, roughly, under the seek bar. */
  private readonly seekActivity = el("canvas", { className: "seek-activity", ariaHidden: "true" });
  private readonly seekWrap = el("div", { className: "seek-wrap" }, [this.loopBand, this.loopStartGrip, this.loopEndGrip, this.seekBar, this.seekActivity]);
  /** Each track row's lamp: lit while that track sounds (a note under the playhead, the track heard). */
  private trackLamps: HTMLElement[] = [];
  /** Each track's meters (its 曲 row's and its ミックス strip's), by track id, and the level they show (dB, falling back slowly). */
  private readonly trackMeters = new Map<string, { fills: HTMLElement[]; db: number }>();
  /** A track's mix controls in both places (the 曲 row, the ミックス strip), by track id: a change in one shows in the other. */
  private readonly mixLinks = new Map<string, { mutes: HTMLElement[]; solos: HTMLElement[]; volumes: HTMLInputElement[]; texts: HTMLElement[]; pans: HTMLInputElement[] }>();
  // The master meter (in the bar that follows the scroll): the output's level, its loudness, and a clip mark.
  // (Twice over: the bar that follows the scroll, and the ミックス view's master strip.)
  private readonly masterFills = [0, 1].map(() => el("span", { className: "meter-fill" }));
  private readonly masterTexts = [0, 1].map(() => el("span", { className: "fine num master-meter-text" }));
  private readonly clipMarks = [0, 1].map(() => el("button", { type: "button", className: "clip-mark", textContent: "0 dB 超え", title: "この再生のどこかでミックスが 0 dB を超えました。聞こえる音はリミッターで -1 dB に抑え、書き出す WAV も割れないよう調整しますが、そのぶん潰れたり全体が小さくなったりします。音量を下げると素直な音になります。押すと消えます(再生を始めるたびにも消えます)" }));
  /** The ミックス view: a strip per track and the master's (placed by the page), with the song's export under them. */
  readonly mixElement: HTMLElement;
  private readonly mixStrips = el("div", { className: "mix-strips" });
  /** The 曲 view's messages, shown in the ミックス view too (spreading the pans, undo, effects reset…). */
  private readonly mixInfo = el("p", { className: "fine", role: "status" });
  // 音域のバランス: the target style, the button, what it did, and a chart of the song against the target.
  private readonly balanceSelect = el(
    "select",
    { ariaLabel: "目安にする音域のバランス" },
    (Object.entries(BALANCE_STYLES) as [BalanceStyle, string][]).map(([id, label]) => el("option", { value: id, textContent: label })),
  );
  private readonly balanceStatus = el("p", { className: "fine", role: "status" });
  /** 参照曲: a finished song's bands as the master EQ's target (kept in this browser), and the file input that opens one. */
  reference: { name: string; bands: number[] } | null = null;
  private readonly referenceInput = el("input", { type: "file", accept: "audio/*,video/*", className: "visually-hidden" });
  /** Shown when the master EQ cannot make up for missing lows: a synth bass under the bass line. */
  // (Two ways out, by whether a synth bass is there yet: one is layered, or the bass is made stronger and refitted.)
  private readonly bassFillText = el("span", { className: "warn fine" });
  private readonly bassFillButton = button("シンセベースを重ねる", "small", () => this.fillLows());
  private readonly bassFillResult = el("p", { className: "fine", role: "status" });
  private readonly bassFill = el("div", { className: "row tight", hidden: true }, [this.bassFillText, this.bassFillButton]);
  /** ベースの強さ: what 音量を合わせる aims the bass at (kept with the project). */
  private readonly bassLevelSelect = el("select", { ariaLabel: "ベースの強さ", title: "「音量を合わせる」がベースをどのくらいの大きさにするか。標準はメロディと同じ聞こえの大きさ。ノート PC やスマホのスピーカーでは低音が聞こえにくいので、強めが合うこともあります" }, [
    el("option", { value: "0", textContent: "ベース: 標準" }),
    el("option", { value: "3", textContent: "ベース: 強め(+3 dB)" }),
    el("option", { value: "6", textContent: "ベース: かなり強め(+6 dB)" }),
  ]);
  /** 和音・伴奏の強さ: what 音量を合わせる aims the chords, the accompaniment and the harmonies at (kept with the project). */
  private readonly chordsLevelSelect = el("select", { ariaLabel: "和音・伴奏の強さ", title: "「音量を合わせる」が和音・伴奏・ハモリをどのくらいの大きさにするか。標準はメロディより 5〜8 dB 小さく(何本も同時に鳴るときは分け合う)。和音が聞こえにくいときは強めに" }, [
    el("option", { value: "0", textContent: "和音・伴奏: 標準" }),
    el("option", { value: "3", textContent: "和音・伴奏: 強め(+3 dB)" }),
    el("option", { value: "6", textContent: "和音・伴奏: かなり強め(+6 dB)" }),
  ]);
  /** ドラムの前後 (design.md 115), in the kit view beside ドラムを整える: what both runs aim the drums at (kept with the project). */
  readonly drumsLevelSelect = el("select", { ariaLabel: "ドラムの前後", title: "曲の中で、ドラム全体をどのくらい前に出すか。標準はメロディより 1 dB 小さく。控えめは 5 dB 小さく(歌ものに近い)、前に出すは 2 dB 大きく。「ドラムを整える」か「まとめて自動ミックス」を押すと反映されます。" }, [
    el("option", { value: "-4", textContent: "控えめ" }),
    el("option", { value: "0", textContent: "標準" }),
    el("option", { value: "3", textContent: "前に出す" }),
  ]);
  /** ドラムも整える (design.md 115): whether the song's automatic mixing touches the drums. */
  private readonly drumsAutoBox = el("input", { type: "checkbox", ariaLabel: "ドラムも整える" });
  /** 広がり: how wide 広げる makes the chord and backing parts (design.md 82). */
  private readonly wideSelect = el("select", { ariaLabel: "広がり", title: "「和音・伴奏を広げる」(「まとめて自動ミックス」の中でも行います)が、モノラルの和音・伴奏・ハモリのトラックにコーラスをどのくらい入れるか。そのトラックだけで聞いた中高域の横の成分を、控えめは −15 dB、強めは −12 dB(コーラスを初期値のまま入れたときとほぼ同じ)にします。なし: 入れません(前に自動で入れたコーラスは外します)。メロディ・ベース・ドラムは真ん中のまま" }, [
    el("option", { value: "off", textContent: "広がり: なし" }),
    el("option", { value: "light", textContent: "広がり: 控えめ" }),
    el("option", { value: "strong", textContent: "広がり: 強め" }),
  ]);
  /** ディレイ: how loud the echoes on a fast melody are (design.md 83). */
  private readonly echoSelect = el("select", { ariaLabel: "ディレイ", title: "「メロディにディレイ」(「まとめて自動ミックス」の中でも行います)が、速くて残響の付かないメロディ(16 分音符以下の短い音が中心)に入れるディレイの量。8 分音符で左右に行き来するこだまを、控えめは声の 20 dB 下、強めは 15 dB 下にします。なし: 入れません(前に自動で入れたディレイは外します)。ゆっくりのメロディには残響の段がリバーブを入れます" }, [
    el("option", { value: "off", textContent: "ディレイ: なし" }),
    el("option", { value: "light", textContent: "ディレイ: 控えめ" }),
    el("option", { value: "strong", textContent: "ディレイ: 強め" }),
  ]);
  /** 強弱: how far 場面の強弱を付ける brings the thin scenes down (design.md 86). */
  private readonly dynamicsSelect = el("select", { ariaLabel: "強弱", title: "「場面の強弱を付ける」(「まとめて自動ミックス」の中でも行います)が、薄い場面(鳴っているトラックが少ない所)をマスター音量の線でどこまで下げるか。控えめは最大 3 dB、強めは最大 5 dB。なし: 線を引きません(前に自動で引いた線は消します)。自分で引いたマスター音量の線は「まとめて自動ミックス」では変えません" }, [
    el("option", { value: "off", textContent: "強弱: なし" }),
    el("option", { value: "light", textContent: "強弱: 控えめ" }),
    el("option", { value: "strong", textContent: "強弱: 強め" }),
  ]);
  /** 厚み: how far 厚みを出す rounds the parts' peaks (design.md 81). */
  private readonly thickSelect = el("select", { ariaLabel: "厚み", title: "「厚みを出す」(「まとめて自動ミックス」の中でも行います)が、音源や簡易シンセで鳴らすパートのピークをどこまで丸めるか。控えめ: ピークと聞こえの大きさの差が 13 dB 以上のトラックを 12 dB まで(いちばん高いピークの 6 dB 下まで)。強め: 11 dB 以上のトラックを 10 dB まで(8 dB 下まで)。丸めるほど音は詰まって太くなりますが、歪みも増えます。なし: 丸めません(前に自動で入れた丸めは外します)" }, [
    el("option", { value: "off", textContent: "厚み: なし" }),
    el("option", { value: "light", textContent: "厚み: 控えめ" }),
    el("option", { value: "strong", textContent: "厚み: 強め" }),
  ]);
  /** 仕上げ: how much マスターを仕上げる puts on the master (design.md 119). */
  private readonly finishSelect = el("select", { ariaLabel: "仕上げ", title: "「マスターを仕上げる」(「まとめて自動ミックス」の中でも行います)が、マスターのトランジェント・コンプ・サチュレーション(真空管)・リミッターをどこまで効かせるか。控えめ: アタック +1.5 dB まで、コンプで平均 1 dB、歪みは 2% ほど、リミッターで 2 dB まで。強め: アタック +3 dB まで、コンプで平均 2 dB、歪みは 4% ほど、リミッターで 3.5 dB まで。なし: どれも入れません(前に自動で入れたものは外します)" }, [
    el("option", { value: "off", textContent: "仕上げ: なし" }),
    el("option", { value: "light", textContent: "仕上げ: 控えめ" }),
    el("option", { value: "strong", textContent: "仕上げ: 強め" }),
  ]);
  /** 自分で入れた FX も整える: the automatic mixing reaches the effects set by hand too (design.md 37). */
  private readonly tidyOwnBox = el("input", { type: "checkbox", ariaLabel: "自分で入れた FX も整える" });

  /** Whether the automatic mixing is to tidy the effects set by hand as well. */
  tidyOwn(): boolean {
    return this.tidyOwnBox.checked;
  }

  // 共通のリバーブ (design.md 41): one room for the song; each track's reverb is how much of it goes there.
  private readonly roomShared = el("input", { type: "checkbox", ariaLabel: "共通のリバーブを使う" });
  private readonly roomInputs = ([
    ["size", "広さ", 0, 1, 0.01, (v: number) => `${Math.round(v * 100)}%`],
    ["damping", "こもり", 0, 1, 0.01, (v: number) => `${Math.round(v * 100)}%`],
    ["preDelayMs", "プリディレイ", 0, 200, 1, (v: number) => `${Math.round(v)} ms`],
  ] as const).map(([key, label, min, max, step, format]) => {
    const input = el("input", { type: "range", min: String(min), max: String(max), step: String(step), ariaLabel: `共通のリバーブの${label}` });
    const value = el("output", { className: "num fine" });
    input.addEventListener("input", () => {
      this.project.room = { ...this.project.room, [key]: Number(input.value) };
      value.textContent = format(Number(input.value));
      this.client.setRoom(roomOf(this.project));
      this.scheduleSave();
      this.commitSoon();
    });
    return { key, input, value, format, row: el("label", { className: "inline fine" }, [`${label} `, input, value]) };
  });
  private readonly roomBox = el("div", { className: "room-box" }, [
    el("div", { className: "row tight" }, [
      el("span", { className: "control-label", textContent: "リバーブ" }),
      el("label", { className: "inline fine", title: "オンのとき、曲全体で 1 つのリバーブ(部屋)を使います。各トラックの FX の「リバーブ」は、その部屋へ送る量(混ぜる量)になり、広さ・こもり・プリディレイはここの値が全トラック共通で使われます。響きがまとまり、処理も軽くなります。オフにすると、トラックごとに別々のリバーブがかかります" }, [this.roomShared, " 共通の 1 つを使う(軽い・響きがまとまる)"]),
      ...this.roomInputs.map((r) => r.row),
    ]),
  ]);

  /** The room's controls from the project. */
  private showRoom(): void {
    const room = this.project.room;
    this.roomShared.checked = room.shared;
    for (const r of this.roomInputs) {
      r.input.value = String(room[r.key]);
      r.value.textContent = r.format(room[r.key]);
      r.row.hidden = !room.shared;
    }
  }

  /** ミックスを診断する: its table (empty until run). */
  private readonly diagnosis = el("div", { className: "diagnosis" });
  private readonly balanceCanvas = el("canvas", { className: "balance-chart", ariaLabel: "目安との差(変える前と後)" });
  private balanceShown: { result: BalanceResult; style: BalanceChoice } | null = null;
  // The spectrum of what plays (the ミックス view), drawn while that view is on screen.
  private readonly spectrumCanvas = el("canvas", { className: "spectrum", ariaLabel: "周波数の分布" });
  private spectrumFrame = 0;
  private spectrumHold: Float32Array | null = null;
  /** The master strip's FX button: the page opens the master's effects. */
  onOpenMasterFx: () => void = () => {};
  private masterDb = -Infinity;
  /** The loudest the output has been lately (dB), held a while so it can be read. */
  private masterHold = { db: -Infinity, at: 0 };
  // 書き出す音量: the song WAV brought to a platform's loudness (or left as it is), kept in this browser.
  private readonly loudnessSelect = el("select", { ariaLabel: "書き出す音量" }, [
    el("option", { value: "none", textContent: "音量: そのまま(音割れだけ防ぐ)" }),
    el("option", { value: "niconico", textContent: "音量: ニコニコ動画向け(-15 LUFS)" }),
    el("option", { value: "youtube", textContent: "音量: YouTube・配信向け(-14 LUFS)" }),
    el("option", { value: "loud", textContent: "音量: 大きめ(-11 LUFS。X・Discord など音量を揃えない場所向け)" }),
  ]);
  private seeking = false;
  private seekTimer = 0;
  readonly info = el("p", { className: "fine", role: "status" });

  constructor(client: EngineClient) {
    this.client = client;
    this.midiInput.addEventListener("change", () => {
      const file = this.midiInput.files?.[0];
      this.midiInput.value = "";
      if (file) void this.openMidi(file);
    });

    this.roll.onChange = (notes) => this.changed(notes);
    this.roll.onPasteRefused = () => {
      this.info.textContent = this.track.kind === "audio" ? "コピーしてあるのは音符です。音声トラックには貼り付けられません。" : "コピーしてあるのは音声のクリップです。音声トラックを選んでから貼り付けてください。";
    };
    this.roll.onUndoKey = (redo) => (redo ? this.redo() : this.undo());
    this.roll.onMenu = (x, y, note, beat, mark) => this.openMenu(x, y, note, beat, mark);
    this.roll.onCutKey = () => this.slice();
    this.roll.onCursor = (beat) => {
      // (While it plays, a click only selects.)
      if (this.playing) return;
      this.from = beatsToSec(beat, this.project);
      this.showPosition(this.from);
    };
    this.roll.stretchMode = remembered(STRETCH_KEY) === "on";
    this.rateInput.addEventListener("change", () => {
      const v = Number(this.rateInput.value);
      if (v > 0) this.setRate(v / 100);
      else this.refreshClips();
    });
    this.keepPitchBox.addEventListener("change", () => {
      const tape = !this.keepPitchBox.checked;
      this.roll.changeNotes((n) => {
        if (!n.clip) return;
        const { tape: _tape, ...clip } = n.clip;
        n.clip = tape ? { ...clip, tape } : clip;
      });
    });
    this.clipRow.append(
      this.cutButton,
      this.stretchToggle,
      el("label", { className: "inline" }, ["速さ ", this.rateInput, " %"]),
      this.rateReset,
      el("label", { className: "inline" }, [this.keepPitchBox, " 音程を保つ"]),
      button("ファイルを置く…", "small", () => {
        this.longTo = { track: this.track.id, beat: this.positionBeat };
        this.longInput.multiple = true;
        this.longInput.click();
      }, "音声・動画のファイル(セリフなど)を、このトラックの再生位置に置きます(複数なら順に並べます)。波形の上へ直接ドラッグしても置けます"),
      this.clipSays,
    );
    this.roll.onMarkKey = () => this.markHere(this.roll.position ?? secToBeats(this.from, this.project));
    this.finenessSelect.value = "usual";
    this.soundRow.append(
      button("マーカーを打つ", "small", () => this.markHere(this.roll.position ?? secToBeats(this.from, this.project)), "再生位置に伸縮マーカーを打ちます(W)。マーカーをドラッグすると、隣のマーカー(またはクリップの端)までが伸び縮みし、ほかは動きません。Alt + クリックで消し、Ctrl + ドラッグで音を変えずに位置だけ直します"),
      button("音の頭にマーカー", "small", () => this.markSounds(), "選んだクリップ(選んでいなければ全部)の音の頭を探して、伸縮マーカーを打ちます。子音の始まりではなく、拍に聞こえる母音の頭に打ちます。か・さ・た行などは見つけやすく、な・ま行や「ん」、母音の続きは抜けることがあります。音はまだ変わりません"),
      button("音の頭で切る", "small", () => this.cutSounds(), "選んだクリップを 1 音ずつに切ります。子音の前で切り、母音の頭を「拍に置く点」にするので、動かすと母音が拍に合います"),
      el("label", { className: "inline fine" }, ["見つけ方 ", this.finenessSelect]),
      button("グリッドへ寄せる", "small", () => this.clipsToGrid(), "選んだクリップ(選んでいなければ全部)の伸縮マーカーを、それぞれいちばん近いグリッド(「吸着」の幅)へ動かします。マーカーの無いクリップは、拍に置く点(無ければ頭)がグリッドに来るように動かします"),
      this.crossfadeToggle,
    );
    const swatch = (kind: keyof typeof AIM_COLORS) => {
      const s = el("span", { className: "aim-swatch" });
      s.style.background = `var(${AIM_COLORS[kind]})`;
      return s;
    };
    this.aimRow.append(
      el("label", { className: "inline" }, ["原曲の波形 ", this.refSelect]),
      this.fitToggle,
      this.aimToggle,
      el("label", { className: "inline" }, [swatch("melody"), "音符 ", this.aimSelect]),
      el("label", { className: "inline" }, [this.aimDrumBox, swatch("kick"), "キック", swatch("snare"), "スネア"]),
      this.aimSays,
    );
    this.fitRow.append(
      this.fitPins[0],
      el("label", { className: "inline" }, ["= ", this.fitBar, " 小節目"]),
      this.fitPins[1],
      el("label", { className: "inline" }, ["= ", this.fitBar2, " 小節目"]),
      this.fitSays,
      el("label", { className: "inline", title: "オン: 指した位置の誤差の範囲で整数(か .5)の BPM になるなら、その数にします。オフ: 測ったままの BPM" }, [this.fitRound, " きりのよい数に"]),
      this.fitApply,
      this.fitClear,
      el("p", { className: "fine", textContent: "波形で小節の頭の音を押して再生位置を置き、①。4 小節ほど先の小節の頭で ②。小節の数を確かめて「合わせる」。そのあと曲の終わり近くで ② を取り直してもう一度合わせると、細かいずれまで取れます。音声のクリップは原曲との前後を保って一緒に動き、打ち込みの音符は小節の位置のままです。" }),
    );
    this.fitBar.addEventListener("change", () => {
      if (this.fit) this.fit.bar = Math.max(1, Math.min(999, Math.round(Number(this.fitBar.value) || 1)));
      this.refreshFit();
    });
    this.fitBar2.addEventListener("change", () => {
      const bar = Number(this.fitBar.value);
      if (this.fit) this.fit.bars = Math.max(1, Math.round(Number(this.fitBar2.value) || 0) - bar);
      this.refreshFit();
    });
    this.fitRound.addEventListener("change", () => this.refreshFit());
    this.aimSelect.addEventListener("change", () => {
      if (this.aimSelect.value === "auto") delete this.track.aim;
      else this.track.aim = this.aimSelect.value;
      this.refreshAims();
      this.scheduleSave();
      this.commit();
    });
    this.refSelect.addEventListener("change", () => {
      if (this.refSelect.value === "auto") delete this.track.ref;
      else this.track.ref = this.refSelect.value;
      this.refreshRef();
      this.scheduleSave();
      this.commit();
    });
    this.aimDrumBox.addEventListener("change", () => {
      this.aimDrums = this.aimDrumBox.checked;
      remember(AIM_DRUMS_KEY, this.aimDrums ? "on" : "off");
      this.refreshAims();
    });
    this.roll.onDefaultsChange = () => {
      this.track.noteLength = this.roll.lastLength;
      this.track.noteVelocity = this.roll.defaultVelocity;
      this.showDefaults();
      this.scheduleSave();
    };
    this.roll.onTrackStep = (delta) => this.selectTrack(Math.max(0, Math.min(this.project.tracks.length - 1, this.selected + delta)));
    this.lengthSelect.addEventListener("change", () => {
      this.roll.lastLength = Number(this.lengthSelect.value);
      this.roll.onDefaultsChange();
    });
    this.velocityInput.addEventListener("change", () => {
      const v = Math.max(1, Math.min(127, Math.round(Number(this.velocityInput.value) || 100)));
      this.roll.defaultVelocity = v / 127;
      this.roll.onDefaultsChange();
    });
    this.roll.onStateChange = () => this.refreshButtons();
    this.roll.onPreview = (pitch) => this.preview(pitch);
    this.roll.onTogglePlay = () => this.toggle();
    this.roll.onSeek = (beat, play) => {
      this.from = beatsToSec(beat, this.project);
      if (this.playing || play) this.start();
      else this.showPosition(this.from);
    };
    this.roll.onLoopChange = (loop) => {
      this.project.loop = loop;
      this.sendLoop();
      this.refreshButtons();
      this.scheduleSave();
    };

    for (const s of [this.sigNum, this.sigDen]) s.addEventListener("change", () => this.setTimeSignature(Number(this.sigNum.value), Number(this.sigDen.value)));
    this.longInput.addEventListener("change", () => {
      const files = [...(this.longInput.files ?? [])];
      this.longInput.value = "";
      if (files.length) this.onPickLongAudio(files, this.longTo);
    });
    this.bpmInput.addEventListener("change", () => {
      const bpm = Math.max(20, Math.min(400, Number(this.bpmInput.value) || this.project.bpm));
      this.setTempos([{ beat: 0, bpm }, ...this.project.tempos]);
    });
    this.laneSelect.addEventListener("change", () => this.showLane());
    this.roll.onLineChange = (points) => this.lineChanged(points);
    this.gridSelect.value = String(this.roll.grid);
    this.gridSelect.addEventListener("change", () => {
      this.roll.grid = Number(this.gridSelect.value);
      this.roll.draw();
    });
    this.selectToggle.hidden = !COARSE;
    this.harmonyOn.addEventListener("change", () => this.changeHarmony((h) => (h.on = this.harmonyOn.checked)));
    this.harmonyKey.addEventListener("change", () => this.changeHarmony((h) => (h.key = Number(this.harmonyKey.value))));
    this.harmonyMode.addEventListener("change", () => this.changeHarmony((h) => (h.minor = this.harmonyMode.value === "minor")));
    this.harmonyLevel.addEventListener("input", () => {
      this.track.harmony.level = Number(this.harmonyLevel.value);
      this.reload();
      this.scheduleSave();
      this.commitSoon();
    });
    // A menu's step sets its number; 数値 opens the numbers instead.
    const expressionChanged = () => {
      this.showVibrato();
      this.showBends();
      this.reload();
      this.scheduleSave();
      this.commit();
    };
    const fromMenu = (select: HTMLSelectElement, set: (v: number) => void) =>
      select.addEventListener("change", () => {
        if (select.value === "custom") {
          this.expressionFold.open = true;
          return;
        }
        set(Number(select.value));
        expressionChanged();
      });
    this.vibratoOn.addEventListener("change", () => {
      this.track.vibrato = { ...this.track.vibrato, on: this.vibratoOn.checked };
      expressionChanged();
    });
    fromMenu(this.vibratoMin, (v) => (this.track.vibrato = { ...this.track.vibrato, minBeats: v }));
    fromMenu(this.vibratoDepth, (v) => (this.track.vibrato = { ...this.track.vibrato, depthCents: v }));
    fromMenu(this.scoopSelect, (v) => (this.track.bends = { ...this.track.bends, scoop: v }));
    fromMenu(this.fallSelect, (v) => (this.track.bends = { ...this.track.bends, fall: v }));
    fromMenu(this.linkSelect, (k) => (this.track.bends = { ...this.track.bends, link: LINK_CHOICES[k].link, linkOver: LINK_CHOICES[k].linkOver }));
    fromMenu(this.singMenus.leap, (v) => (this.track.bends = { ...this.track.bends, leapSec: v }));
    fromMenu(this.singMenus.kobushi, (v) => (this.track.bends = { ...this.track.bends, kobushi: v }));
    fromMenu(this.singMenus.dynamics, (k) => (this.track.bends = { ...this.track.bends, highDb: DYNAMICS_CHOICES[k].highDb, endDb: DYNAMICS_CHOICES[k].endDb, fadeDb: DYNAMICS_CHOICES[k].fadeDb }));
    fromMenu(this.singMenus.breath, (v) => (this.track.bends = { ...this.track.bends, breath: v }));
    fromMenu(this.singMenus.human, (k) => (this.track.bends = { ...this.track.bends, humanMs: HUMAN_CHOICES[k].humanMs, humanVel: HUMAN_CHOICES[k].humanVel }));
    // The numbers: each kept inside its range; a share shown as a percentage.
    const field = (label: string, unit: string, range: readonly [number, number, number], read: (t: Track) => number, write: (t: Track, v: number) => void, scale = 1) => {
      const input = el("input", { type: "number", min: String(range[0] * scale), max: String(range[1] * scale), step: String(range[2] * scale), ariaLabel: label });
      input.addEventListener("change", () => {
        const v = Number(input.value) / scale;
        if (!Number.isFinite(v)) return;
        write(this.track, Math.min(range[1], Math.max(range[0], v)));
        expressionChanged();
      });
      this.expressionFields.push({ input, read: (t) => Math.round(read(t) * scale * 1000) / 1000 });
      return el("label", { className: "inline fine" }, [`${label} `, input, ` ${unit}`]);
    };
    const vib = (k: keyof typeof VIBRATO_RANGES, label: string, unit: string, scale = 1) =>
      field(label, unit, VIBRATO_RANGES[k], (t) => t.vibrato[k], (t, v) => (t.vibrato = { ...t.vibrato, [k]: v }), scale);
    const bend = (k: keyof typeof BENDS_RANGES, label: string, unit: string) => field(label, unit, BENDS_RANGES[k], (t) => t.bends[k], (t, v) => (t.bends = { ...t.bends, [k]: v }));
    this.expressionFold.append(
      el("div", { className: "row" }, [el("strong", { className: "fine", textContent: "ビブラート" }), vib("depthCents", "深さ(上下それぞれ)", "¢"), vib("rateHz", "速さ", "回/秒"), vib("minBeats", "かける音符", "拍以上")]),
      el("div", { className: "row" }, [el("span", { className: "fine", textContent: "音符の頭から" }), vib("startShare", "まっすぐな部分", "%", 100), vib("growShare", "そのあと深くなる部分", "%", 100)]),
      el("div", { className: "row" }, [el("strong", { className: "fine", textContent: "しゃくり" }), bend("scoop", "深さ", "半音"), bend("scoopSec", "時間", "秒")]),
      el("div", { className: "row" }, [el("strong", { className: "fine", textContent: "フォール" }), bend("fall", "深さ", "半音"), bend("fallSec", "時間", "秒"), bend("fallMinSec", "かける最短の音符", "秒")]),
      el("div", { className: "row" }, [
        el("strong", { className: "fine", textContent: "音程のつなぎ" }),
        field("前の音の側から", "%", BENDS_RANGES.link, (t) => t.bends.link, (t, v) => (t.bends = { ...t.bends, link: v }), 100),
        field("行き過ぎ", "%", BENDS_RANGES.linkOver, (t) => t.bends.linkOver, (t, v) => (t.bends = { ...t.bends, linkOver: v }), 100),
        bend("linkSec", "行き過ぎまでの時間", "秒"),
        el("span", { className: "fine", textContent: "(% は音程の差に対して。前の側は 3 半音、行き過ぎは 1 半音まで)" }),
      ]),
      el("div", { className: "row" }, [el("strong", { className: "fine", textContent: "跳躍だけポルタメント" }), bend("leapSec", "滑らせる時間", "秒"), bend("leapMin", "かける跳躍", "半音以上")]),
      el("div", { className: "row" }, [el("strong", { className: "fine", textContent: "こぶし" }), bend("kobushi", "深さ", "半音"), bend("kobushiSec", "時間", "秒"), field("位置(音符の頭から)", "%", BENDS_RANGES.kobushiAt, (t) => t.bends.kobushiAt, (t, v) => (t.bends = { ...t.bends, kobushiAt: v }), 100), bend("kobushiMinSec", "かける音符", "秒以上")]),
      el("div", { className: "row" }, [el("strong", { className: "fine", textContent: "抑揚" }), bend("highDb", "高い音を強く", "dB/オクターブ"), bend("endDb", "フレーズの終わりを弱く", "dB"), bend("fadeDb", "長い音の抜き", "dB")]),
      el("div", { className: "row" }, [el("strong", { className: "fine", textContent: "ブレス" }), field("大きさ(声に対して)", "%", BENDS_RANGES.breath, (t) => t.bends.breath, (t, v) => (t.bends = { ...t.bends, breath: v }), 100), bend("breathSec", "長さ", "秒"), bend("breathRest", "前の休み", "拍以上で入れる")]),
      el("div", { className: "row" }, [el("strong", { className: "fine", textContent: "揺らぎ" }), bend("humanMs", "タイミング", "ミリ秒まで"), field("強さ", "%まで", BENDS_RANGES.humanVel, (t) => t.bends.humanVel, (t, v) => (t.bends = { ...t.bends, humanVel: v }), 100)]),
      el("div", { className: "row" }, [el("strong", { className: "fine", textContent: "フレーズの区切り" }), bend("restBefore", "前に休み", "拍以上で始まり"), bend("restAfter", "後ろに休み", "拍以上で終わり")]),
      el("p", { className: "fine", textContent: "深さ 0 はかけません。まっすぐな部分・深くなる部分は 1 秒前後の音符でのおよその割合です(短い音符・長い音符では、自然に聞こえるよう少し縮み・伸びます)。しゃくりは、フレーズの始まりと 1 秒以上伸ばす音符にかかります。" }),
    );
    const ampChanged = () => {
      const sens = this.velSensSelect.value;
      const decay = this.decaySelect.value;
      this.track.amp = { velocitySens: sens === "cut" ? null : Number(sens), decay: decay === "cut" ? null : (decay as AmpOver["decay"]) };
      this.showFades();
      this.reload();
      this.onLiveChange();
      this.scheduleSave();
      this.commit();
    };
    this.velSensSelect.addEventListener("change", ampChanged);
    this.decaySelect.addEventListener("change", ampChanged);
    this.noteEndSelect.addEventListener("change", () => {
      this.track.noteEnd = this.noteEndSelect.value as NoteEnd;
      this.showFades();
      this.reload();
      this.onLiveChange();
      this.scheduleSave();
      this.commit();
    });
    for (const side of ["in", "out"] as const) {
      const c = this.fadeControls[side];
      const set = (next: NoteFades["in"]) => {
        const t = this.track;
        t.fades = { ...t.fades, [side]: next };
        this.showFades();
        this.reload();
        this.onLiveChange();
        this.scheduleSave();
        this.commit();
      };
      c.select.addEventListener("change", () => {
        const was = this.track.fades[side];
        const how = c.select.value;
        if (how === "cut") set(null);
        // (To seconds from beats: what the beats came to, so the sound stays.)
        else if (how === "sec") set({ sec: was ? Math.round(fadeSec(was.sec, was.beats, this.project.bpm) * 1000) / 1000 : TRACK_FADE_START[side], beats: 0 });
        else set({ sec: was?.sec ?? TRACK_FADE_START[side], beats: Number(how) });
      });
      c.ms.addEventListener("change", () => {
        const ms = Number(c.ms.value);
        set({ sec: Number.isFinite(ms) ? Math.min(TRACK_FADE_MAX_SEC, Math.max(0, ms / 1000)) : TRACK_FADE_START[side], beats: 0 });
      });
    }
    this.glideSelect.addEventListener("change", () => {
      const t = this.track;
      t.glide = Number(this.glideSelect.value) || 0;
      this.showHarmony();
      this.reload();
      this.scheduleSave();
      this.commit();
    });

    // (In every view. Recording takes the keys, which are the song's only in the 曲 and ミックス views: its button is theirs.)
    this.recordButton.classList.add("record-button");
    this.transport = el("div", { className: "sticky-transport song-transport" }, [
      el("div", { className: "row roll-transport" }, [
        el("span", { className: "fine bar-name", textContent: "曲" }),
        this.playButton,
        this.recordButton,
        this.metronomeToggle,
        this.loopButton,
        this.position,
        el("span", { className: "master-meter", title: "マスター(曲全体)の音の大きさ。バーと「ピーク」は瞬間の最大、「LUFS」は直近 3 秒の聞こえの大きさ(配信サイトが揃える基準と同じ物差し)" }, [
          el("span", { className: "fine", textContent: "マスター" }),
          el("span", { className: "meter" }, [this.masterFills[0]]),
          this.masterTexts[0],
          this.clipMarks[0],
        ]),
      ]),
      el("div", { className: "row song-seek-row" }, [this.seekWrap]),
    ]);
    for (const input of [this.loopFrom, this.loopTo]) input.addEventListener("change", () => this.loopFromInputs());
    this.element = el("section", { className: "panel roll-panel" }, [
      el("div", { className: "row" }, [el("span", { className: "control-label", textContent: "打ち込み" })]),
      el("div", { className: "row" }, [this.midiButton, this.midiInput]),
      el("div", { className: "row roll-settings" }, [
        el("label", { className: "inline" }, ["BPM ", this.bpmInput]),
        el("span", { className: "inline time-sig" }, ["拍子 ", this.sigNum, "/", this.sigDen]),
        el("label", { className: "inline" }, ["吸着 ", this.gridSelect]),
      ]),
      el("div", { className: "row loop-range-row" }, [
        el("span", { className: "fine", textContent: "ループ範囲:" }),
        el("label", { className: "inline" }, [this.loopFrom, " 小節目から"]),
        el("label", { className: "inline" }, [this.loopTo, " 小節目まで"]),
        this.loopBarButton,
        this.loopSelectionButton,
        this.loopMarkerButton,
      ]),
      this.tempoList,
      this.markerList,
      this.trackList,
      el("div", { className: "row track-ops" }, [el("span", { className: "fine", textContent: "選んだトラックを:" }), ...Object.values(this.trackOpButtons)]),
      el("div", { className: "row" }, [button("＋ トラックを追加", "small", () => this.addTrack("melodic")), button("＋ ドラムトラックを追加", "small", () => this.addTrack("drum")), button("＋ 音声トラックを追加", "small", () => this.addTrack("audio"), "録音を波形で並べ、切ったり、端のドラッグで伸縮(速さを変える)したりするトラック(セリフ合わせ・声ネタ・効果音・ループ素材)"), button("＋ 原曲・伴奏を置く", "small", () => {
        this.longTo = null;
        this.longInput.multiple = false;
        this.longInput.click();
      }, "長い音声(原曲・オフボーカルなど)を、曲の頭から鳴る音声トラックとして置きます(音程の解析はしません)"), this.longInput]),
      this.longList,
      this.padList,
      this.drumizePanel.element,
      this.fadesRow,
      this.glideRow,
      el("div", { className: "row roll-defaults" }, [
        el("span", { className: "fine", textContent: "置く音符:" }),
        el("label", { className: "inline" }, ["長さ ", this.lengthSelect]),
        el("label", { className: "inline" }, ["強さ ", this.velocityInput]),
        el("span", { className: "fine", textContent: "(音符を右クリック / 長押しで、その音符の値を拾えます)" }),
      ]),
      el("div", { className: "row roll-tools" }, [this.undoButton, this.redoButton, this.selectAllButton, this.copyButton, this.pasteButton, this.deleteButton, this.duplicateButton, ...this.nudgeButtons, ...this.transposeButtons, this.quantizeButton, this.sliceButton]),
      this.clipRow,
      this.soundRow,
      this.aimRow,
      el("div", { className: "row roll-tools" }, [this.laneSelect, this.onionToggle, this.selectToggle, button("−", "small", () => this.roll.zoom(1 / 1.5), "縮小"), button("+", "small", () => this.roll.zoom(1.5), "拡大")]),
      el("div", { className: "row roll-tools arrange-row" }, [this.arrangeLabel, this.insertButton, this.removeRangeButton, this.duplicateRangeButton]),
      el("div", { className: "row step-input" }, [this.stepToggle, this.stepRestButton, this.stepTieButton, this.stepBackButton, this.stepHelp]),
      this.sourceRow,
      this.fitRow,
      this.roll.element,
      el("p", {
        className: "fine help",
        textContent: COARSE
          ? "空いたところをタップで音符、音符をドラッグで移動、右端をドラッグで長さ、長押しでメニュー(コピー・貼り付け・一括変更など)。上の目盛りはタップで位置、2 回タップで再生、ドラッグでループ範囲。空いたところを指でドラッグするか、右端・下端のバーでスクロール。"
          : "クリックで音符、ドラッグで範囲選択(Shift で追加)、音符のドラッグで移動(Ctrl を押してから始めると複製、ドラッグ中の Ctrl か Alt で吸着なし、ドラッグ中の右クリックでやめる)、右端で長さ、ダブルクリックで削除、右クリックでメニュー(音符の上ならその長さと強さを拾うスポイト)。上の目盛りはクリックで位置、ダブルクリックで再生、ドラッグでループ範囲。スクロールは右端・下端のバー、ホイール(Shift で左右)、ホイールを押し込んでドラッグ。Space で再生 / 停止、Ctrl+PageUp / PageDown でトラック切り替え。",
      }),
      el("div", { className: "row" }, [this.clearButton]),
      this.info,
    ]);
    this.mixElement = el("section", { className: "panel mix-panel" }, [
      el("div", { className: "row" }, [el("span", { className: "control-label", textContent: "ミックス" })]),
      el("details", { className: "fine hint" }, [
        el("summary", { textContent: "バランスの取り方(目安)" }),
        el("p", { textContent: "まずは下の「まとめて自動ミックス」で目安に整え、「ミックスを診断する」で気になる点を確かめてから、次の手順を参考に耳で直すのが早道です。" }),
        el("p", { textContent: "1. 基準を 1 本決める(原曲・伴奏か主旋律)。そのメーターが -10 dB 前後になるよう合わせ、以後は動かさない。 2. ほかのトラックを基準より小さく足していく。マスターのピークは -6〜-3 dB に収め、「0 dB 超え」を出さない。 3. 主役・ベース・キックは中央、伴奏・ハモリ・シンバル・効果音は左右へ(パン)。 4. 中域(声の帯域)が混むときはトラックの FX の EQ で少し削る。奥へ下げたい音は高域を削るかリバーブ。 5. マスターの FX は控えめに(ローカット、軽いコンプ程度)。投稿先の音量合わせは書き出しの「音量」で。" }),
      ]),
      this.mixStrips,
      // 自動ミックス (design.md 37): everything the automatic mixing does in one place — the one-shot run and the
      // diagnosis, the settings both they and the single steps use, the single steps (folded), and what came out.
      el("div", { className: "automix-box" }, [
        el("div", { className: "row tight" }, [
          el("span", { className: "control-label", textContent: "自動ミックス" }),
          button("まとめて自動ミックス", "small primary", () => this.onAutoMixAll(), "トラック名(名前のないものだけ)→ パン(真ん中のままのトラックだけ)→ トラックの EQ → キックに合わせて沈める → 残響 → 和音・伴奏を広げる → メロディにディレイ → 厚み → 音量 → 音色を整える → マスター EQ → 仕上げ(トランジェント・コンプ・真空管)→ 高音を足す → 広がり → 密度を上げる → リミッター → 場面の強弱 を、この順で続けて行い、最後に診断を出します(「自分で入れた FX も整える」がオンなら、自分で入れたマスターのコンプなども量を決め直します。自分で引いたマスター音量の線は変えません)。下の設定を使います。それぞれ「元に戻す」で 1 段ずつ戻せます"),
          button("ミックスを診断する", "small", () => this.onDiagnose(), "トラックを 1 本ずつと曲全体を書き出して、聞こえの大きさ・ピーク・気になる点を一覧にします(設定は変えません)"),
          button("密度を上げる", "small", () => this.onDensify(), "市販の曲に比べて音が薄い・ピークばかり高いときに。曲を書き出して測り、飛び出したピーク(ドラムの頭など)だけを丸める高さを決めて、マスターの「ピークを丸める」に入れます(ピークと聞こえの大きさの差を 12 dB まで、最大でもいちばん高いピークの 5 dB 下から)。再生でも書き出しでも効きます。音量や EQ を大きく変えたら押し直してください。元に戻すで戻せます。「まとめて自動ミックス」の中でも行います"),
          button("マスターを仕上げる", "small", () => this.onFinish(), "マスターのトランジェント(立ち上がり)・コンプ(音量のばらつき)・サチュレーション(真空管の倍音)・リミッター(音圧)を、曲を測って量を決めて入れます。強さは下の「仕上げ」で選びます。もう十分に効いている曲(立ち上がりが鋭い、音量がそろっている)には入れません。間で「密度を上げる」もやり直します。自分で入れたものはそのままです(「自分で入れた FX も整える」がオンなら、量を決め直します)。入れたあとは、マスターの FX でふつうに変えられます。元に戻すで戻せます"),
          button("場面の強弱を付ける", "small", () => void this.autoDynamics().catch((error: unknown) => (this.info.textContent = `途中で止まりました: ${error instanceof Error ? error.message : error}。もう一度押してみてください。`)), "曲全体の音量が一定に聞こえるときに。小節ごとに、鳴っているトラックの数・長さ・強さから厚みを測って場面に分け、薄い場面(鳴っているトラックが少ない所)を、設定の「強弱」の深さ(控えめ 最大 3 dB、強め 最大 5 dB)まで下げる「マスター音量の線」を引きます。曲を書き出して場面ごとの大きさも測り、音数が減ってもとから静かな場面は、足りないぶんだけ下げます。厚い場面の頭には 1 拍前から戻ります。パートの頭の 3 小節までで一部のトラックが遅れて入る所は、そのパートと同じ音量のままにします。今あるマスター音量の線は置き換えます(元に戻すで戻せます)。「まとめて自動ミックス」の中でも行いますが、そこでは自分で引いた線は置き換えません"),
        ]),
        el("div", { className: "row tight automix-settings" }, [
          el("label", { className: "inline fine", title: "マスター EQ で寄せる音域の形。標準 / 電子音・ボカロ系は低音と高音が多め / 生楽器系はなだらか" }, ["音域の目安 ", this.balanceSelect]),
          el("label", { className: "inline fine" }, [this.bassLevelSelect]),
          el("label", { className: "inline fine" }, [this.chordsLevelSelect]),
          el("label", { className: "inline fine" }, [this.wideSelect]),
          el("label", { className: "inline fine" }, [this.echoSelect]),
          el("label", { className: "inline fine" }, [this.thickSelect]),
          el("label", { className: "inline fine" }, [this.finishSelect]),
          el("label", { className: "inline fine" }, [this.dynamicsSelect]),
          el("label", { className: "inline fine", title: "オフにすると、「まとめて自動ミックス」と「音量を合わせる」は、ドラム(キット・音量・FX)を変えません(曲全体を下げるときだけ、一緒に下げます)。「ドラムキット」の画面の「ドラムを整える」で決めた状態を残したいときに" }, [this.drumsAutoBox, " ドラムも整える"]),
          el("label", { className: "inline fine", title: "オンにすると、自分で入れた FX も整えます: リバーブは量を役割の目安に(響きの質はそのまま。ベース・ドラム・速いパートは外す)、サイドチェーンは自動の目安に、EQ はつまみを残してローカットを足す(ベースは低い音を削らない位置に)、ベースのコーラス・ステレオ幅・オートパン・ディレイ・リバーブは外す、ディレイは 30% まで。トラックのコンプ・サチュレーションなど音色の FX は触りません(マスターのトランジェント・コンプ・サチュレーション・リミッターは、「仕上げ」の強さで量を決め直します)" }, [this.tidyOwnBox, " 自分で入れた FX も整える"]),
        ]),
        el("details", { className: "automix-steps" }, [
          el("summary", { className: "fine", textContent: "1 つずつ行う(まとめて自動ミックスの中身)" }),
          el("div", { className: "row tight mix-tools" }, [
            button("トラック名を付ける", "small", () => this.nameTracks(), "「MIDI Out #3」のような名前のトラックに、音符から「ベース」「メロディ」「和音」などの名前を付けます(名前のあるトラックはそのまま)"),
            button("パンを広げる", "small", () => this.spreadPans(), "ドラム・ベース・メロディは中央のまま、和音と伴奏を高さの順に左右へ振り分けます(元に戻すで戻せます)"),
            button("トラックの EQ", "small", () => this.onAutoEq(), "メロディ・和音・伴奏・ハモリのトラックに、低い音符の少し下からのローカットと、メロディとぶつかる帯を 2〜3 dB 削る EQ を入れます(EQ を自分で入れたトラックはそのまま)"),
            button("キックに合わせて沈める", "small", () => this.autoDuck(), "ベース(−3 dB、16 分音符で戻る)と、1 拍以上伸ばす音が中心の和音・伴奏・ハモリ(−2 dB)に、ドラムトラックのキック(35・36 番)で沈むサイドチェーンを入れます(サイドチェーンを自分で入れたトラックはそのまま)"),
            button("残響を付ける", "small", () => this.autoRooms(), "メロディは少し(6%)、和音・伴奏・ハモリはやや多め(11〜14%)に、テンポに合った長さのリバーブを入れます。ベース・ドラム・原曲と、16 分音符以下の短い音が中心の速いパートにはなし(リバーブを自分で入れたトラックはそのまま)"),
            button("和音・伴奏を広げる", "small", () => this.onWiden(), "モノラルの和音・伴奏・ハモリのトラックを 1 本ずつ書き出して左右の広がりを測り、狭いトラックにコーラスを、上の「広がり」の目安になる量で入れます。メロディ・ベース・ドラムは真ん中のまま。すでに広いトラック、自分でコーラス・オートパン・モノラルを広げるを入れたトラックはそのまま"),
            button("メロディにディレイ", "small", () => this.onEcho(), "速くて残響の付かないメロディ(16 分音符以下の短い音が中心)に、8 分音符で左右に行き来するディレイを、上の「ディレイ」の目安になる量で入れます。ゆっくりのメロディ(残響が付く)と、自分でディレイやリバーブを入れたメロディはそのまま"),
            button("厚みを出す", "small", () => this.onThicken(), "ピークばかり高くて細く聞こえるパートに。音源や簡易シンセで鳴らすトラックを 1 本ずつ書き出して測り、ピークと聞こえの大きさの差が大きいトラックに「ピークを丸める」を入れます(どこまで丸めるかは上の「厚み」: 控えめは 13 dB 以上を 12 dB まで、強めは 11 dB 以上を 10 dB まで)。音量の動きは変えず、飛び出したピークだけを丸めます。ドラムと長い録音のトラック、自分でコンプ・リミッター・ピークを丸めるを入れたトラックはそのまま"),
            button("音量を合わせる", "small", () => this.onAutoLevels(), "トラックを 1 本ずつ書き出して聞こえの大きさ(LUFS)を測り、役割ごとの目安(原曲・伴奏かメロディを基準に、ベース ±0(上の「ベースの強さ」を足す)・ドラム −1・和音 −5・伴奏 −6・ハモリ −8 dB。同じ役割が複数なら分け合う)に音量を合わせます"),
            button("音色を整える", "small", () => this.onTone(), "マスターの EQ では直しきれない所を、もとのトラックで直します。トラックを 1 本ずつ書き出して、曲のどの高さ(150 Hz〜7 kHz)がどのトラックから来ているかを測り、「音域の目安」から 2 dB より外れている高さがあれば、そこをいちばん受け持っているトラックの EQ(中域 2)で、広く −4〜+4 dB の範囲で動かします(メロディは −3〜+2 dB、和音・伴奏・ハモリは +3 dB まで。多くて 3 本)。トラックの大きさが変わらないよう、音量も合わせます。EQ を自分で入れたトラック、ドラム、長い録音はそのまま。「音量を合わせる」のあと、「マスター EQ を目安に寄せる」の前に"),
            button("高音を足す", "small", () => this.onAir(), "曲を書き出して 8 kHz より上の量を測り、「音域の目安」より 4 dB 以上足りなければ、マスターの「エア」(高い音を持ち上げ、少し倍音を足す)を、目安の 3 dB 以内に届くいちばん少ない量(20〜60%)で入れます。声のサ行の高さ(5〜8 kHz)が目安を超える量は使いません。マスター EQ を寄せたあとに使ってください。エアを自分で入れてあるときはそのままにします。元に戻すで戻せます"),
            button("広がりを寄せる", "small", () => this.onAutoWidth(), "曲を書き出して中高域(400 Hz より上)の左右の広がりを測り、狭ければマスターの「ステレオ幅」で目安(横の成分 −6.5 dB)へ寄せます(最大 180%、400 Hz から上だけ。低音は真ん中のまま。曲全体の左右の相関が 0.75 を下回るほどには広げません)。もともとある広がりを持ち上げるだけなので、ほぼモノラルの曲には効きません(パンを広げてください)。元に戻すで戻せます"),
            button("参照曲を開く", "small", () => this.referenceInput.click(), "手本にしたい仕上がった曲(WAV・MP3 など)を開くと、その曲の音域の形を「音域の目安」に選べるようになります(この端末の中で測るだけで、どこにも送りません。形だけを覚え、音は保存しません)。編成が大きく違う曲だと、こちらにない帯域を持ち上げようとするので、近い曲を選んでください"),
            this.referenceInput,
            button("マスター EQ を目安に寄せる", "small", () => this.onBalance(this.balanceSelect.value as BalanceChoice), "曲をマスターなしで書き出して周波数の分布を測り、上の「音域の目安」の形へ半分ほど近づくよう、マスターの EQ(ローカット・低音・中音・高音)を設定します。40 Hz より下が目安より多い曲は、ローカットを 30 Hz から最大 50 Hz まで上げます。元に戻すで戻せます"),
          ]),
          el("p", { className: "fine", textContent: "マスター EQ: 仕上がった曲の平均は、低音から高音へなだらかに下がる形になります。その目安との差を測って半分ほど寄せます(各 ±6 dB まで)。直せるのは全体の傾きだけで、トラック同士のぶつかりは各トラックの EQ で。最後は耳で調整してください。" }),
        ]),
        this.mixInfo,
        this.balanceStatus,
        this.bassFill,
        this.bassFillResult,
        this.balanceCanvas,
        this.diagnosis,
      ]),
      this.roomBox,
      el("div", { className: "spectrum-box" }, [
        el("div", { className: "row tight" }, [
          el("span", { className: "control-label", textContent: "周波数の分布(いま鳴っている音)" }),
          el("span", { className: "fine", textContent: "左が低い音、右が高い音。山が 250 Hz〜1 kHz に固まっていればこもり気味、4 kHz より右が極端に低ければ抜けが悪い目安です。" }),
        ]),
        this.spectrumCanvas,
      ]),
      el("div", { className: "row song-export" }, [
        el("span", { className: "control-label", textContent: "曲の書き出し" }),
        button("曲を WAV で", "small primary", () => this.onExport("wav"), "全トラックをミックスし、マスターの FX をかけた 1 本の WAV"),
        button("トラック別の WAV(zip)", "small", () => this.onExport("stems"), "トラックごとに 1 本ずつ(各トラックの FX 込み、マスターなし)"),
        button("MIDI(.mid)", "small", () => this.onExport("mid"), "音符だけを MIDI ファイルに(別の DAW へ持っていく用)"),
        el("label", { className: "inline fine", title: "ループ範囲だけを、つなぎ目なくループできる長さで書き出します(WAV・トラック別)" }, [this.loopOnlyBox, " ループ範囲だけ"]),
        el("label", { className: "inline", title: "曲の WAV を、投稿先がそろえる聞こえの大きさ(LUFS)に合わせて書き出します。上限はトゥルーピーク -1 dB(リミッター)。「大きめ」は音量を揃えない場所で市販の曲に近い大きさに聞こえるよう、リミッターで数 dB 抑えて持ち上げます(YouTube やニコニコでは下げられるだけなので、そちら向けを選んでください)。トラック別の WAV はそのままです" }, [this.loudnessSelect]),
      ]),
      this.exportStatus,
    ]);
    // The seek bar moves the position (and the roll's playhead, scrolling to it); while playing, the song jumps there.
    this.seekBar.addEventListener("input", () => {
      this.seeking = true;
      const beat = Number(this.seekBar.value);
      this.from = beatsToSec(beat, this.project);
      this.roll.setPlayhead(beat, true);
      this.showPosition(this.from);
      if (this.playing) {
        clearTimeout(this.seekTimer);
        this.seekTimer = window.setTimeout(() => this.start(), 120);
      }
    });
    this.seekBar.addEventListener("change", () => {
      this.seeking = false;
      clearTimeout(this.seekTimer);
      if (this.playing) this.start();
    });
    // (The strip is drawn in pixels: again when the bar changes width.)
    if (typeof ResizeObserver !== "undefined") new ResizeObserver(() => this.drawSeekActivity()).observe(this.seekActivity);
    this.grabLoopEnd(this.loopStartGrip, "start");
    for (const mark of this.clipMarks) {
      mark.hidden = true;
      mark.addEventListener("click", () => this.clipMarks.forEach((m) => (m.hidden = true)));
    }
    this.referenceInput.addEventListener("change", () => {
      const file = this.referenceInput.files?.[0];
      this.referenceInput.value = "";
      if (file) this.onOpenReference(file);
    });
    try {
      const ref = JSON.parse(localStorage.getItem(REFERENCE_KEY) ?? "null") as { name?: unknown; bands?: unknown } | null;
      if (ref && typeof ref.name === "string" && Array.isArray(ref.bands) && ref.bands.length === BAND_HZ.length && ref.bands.every((x) => typeof x === "number" && Number.isFinite(x))) this.setReference({ name: ref.name, bands: ref.bands as number[] }, false);
    } catch {
      // (Not kept, or not readable: no reference.)
    }
    try {
      const kept = localStorage.getItem(LOUDNESS_KEY);
      if (kept && [...this.loudnessSelect.options].some((o) => o.value === kept)) this.loudnessSelect.value = kept;
    } catch {
      // (private window: the default)
    }
    this.loudnessSelect.addEventListener("change", () => {
      try {
        localStorage.setItem(LOUDNESS_KEY, this.loudnessSelect.value);
      } catch {
        // (not kept)
      }
    });
    this.grabLoopEnd(this.loopEndGrip, "end");
    // (One message line for the song, seen in whichever of its two views is on screen.)
    new MutationObserver(() => (this.mixInfo.textContent = this.info.textContent)).observe(this.info, { childList: true, characterData: true, subtree: true });
    this.bassLevelSelect.addEventListener("change", () => {
      this.project.bassLevelDb = Number(this.bassLevelSelect.value) || 0;
      this.scheduleSave();
      this.commit();
      this.info.textContent = "ベースの強さを変えました。「音量を合わせる」(または「まとめて自動ミックス」)を押すと反映されます。";
    });
    this.drumsLevelSelect.addEventListener("change", () => {
      this.project.drumsLevelDb = Number(this.drumsLevelSelect.value) || 0;
      this.scheduleSave();
      this.commit();
    });
    this.drumsAutoBox.addEventListener("change", () => {
      this.project.drumsAuto = this.drumsAutoBox.checked;
      this.scheduleSave();
      this.commit();
      this.info.textContent = this.drumsAutoBox.checked ? "自動ミックスは、ドラムも整えます。" : "自動ミックスは、ドラム(キット・音量・FX)をそのままにします。ドラムだけは「ドラムキット」の画面の「ドラムを整える」で。";
    });
    this.roomShared.addEventListener("change", () => {
      this.project.room = { ...this.project.room, shared: this.roomShared.checked };
      this.showRoom();
      this.client.setRoom(roomOf(this.project));
      this.scheduleSave();
      this.commit();
      this.info.textContent = this.roomShared.checked
        ? "共通のリバーブにしました。各トラックのリバーブは、ここへ送る量(混ぜる量)として効きます。"
        : "トラックごとのリバーブに戻しました(各トラックの広さ・こもり・プリディレイが使われます)。";
    });
    this.wideSelect.addEventListener("change", () => {
      this.project.wide = this.wideSelect.value === "off" || this.wideSelect.value === "strong" ? this.wideSelect.value : "light";
      this.scheduleSave();
      this.commit();
      this.info.textContent = "広がりを変えました。「和音・伴奏を広げる」(または「まとめて自動ミックス」)を押すと反映されます。";
    });
    this.dynamicsSelect.addEventListener("change", () => {
      this.project.dynamics = this.dynamicsSelect.value === "off" || this.dynamicsSelect.value === "strong" ? this.dynamicsSelect.value : "light";
      this.scheduleSave();
      this.commit();
      this.info.textContent = "強弱を変えました。「場面の強弱を付ける」(または「まとめて自動ミックス」)を押すと反映されます。";
    });
    this.echoSelect.addEventListener("change", () => {
      this.project.echo = this.echoSelect.value === "off" || this.echoSelect.value === "strong" ? this.echoSelect.value : "light";
      this.scheduleSave();
      this.commit();
      this.info.textContent = "ディレイを変えました。「メロディにディレイ」(または「まとめて自動ミックス」)を押すと反映されます。";
    });
    this.thickSelect.addEventListener("change", () => {
      this.project.thick = this.thickSelect.value === "off" || this.thickSelect.value === "strong" ? this.thickSelect.value : "light";
      this.scheduleSave();
      this.commit();
      this.info.textContent = "厚みを変えました。「厚みを出す」(または「まとめて自動ミックス」)を押すと反映されます。";
    });
    this.finishSelect.addEventListener("change", () => {
      this.project.finish = this.finishSelect.value === "off" || this.finishSelect.value === "strong" ? this.finishSelect.value : "light";
      this.scheduleSave();
      this.commit();
      this.info.textContent = "仕上げを変えました。「マスターを仕上げる」(または「まとめて自動ミックス」)を押すと反映されます。";
    });
    this.chordsLevelSelect.addEventListener("change", () => {
      this.project.chordsLevelDb = Number(this.chordsLevelSelect.value) || 0;
      this.scheduleSave();
      this.commit();
      this.info.textContent = "和音・伴奏の強さを変えました。「音量を合わせる」(または「まとめて自動ミックス」)を押すと反映されます。";
    });
    this.framedTrack = null;
    this.applyProject();
  }

  /** The selected track's ハモリ changed: kept, heard, one undo step. */
  private changeHarmony(change: (h: Harmony) => void): void {
    const t = this.track;
    change(t.harmony);
    this.showHarmony();
    this.reload();
    this.scheduleSave();
    this.commit();
  }

  /** The key the whole song's melodic notes suggest, for the ハモリ. */
  private estimateHarmonyKey(): void {
    const notes = this.project.tracks.filter((t) => t.kind === "melodic").flatMap((t) => t.notes);
    if (!notes.length) return;
    const found = estimateKey(notes);
    this.changeHarmony((h) => {
      h.key = found.key;
      h.minor = found.minor;
    });
    this.info.textContent = `曲の音符から、キーを ${this.harmonyKey.selectedOptions[0]?.textContent ?? ""}${found.minor ? "短調" : "長調"}と推定しました。`;
  }

  /** The selected track's ハモリ on screen. */
  /** フェード: the selected track's own fades (shown for a track of cuts or clips). */
  private showFades(): void {
    const t = this.track;
    // (ドラム化: for a track that plays cuts.)
    const cutTrack = t.kind === "melodic" && !!t.instrument && t.instrument !== BACKING;
    this.drumizePanel.element.hidden = !cutTrack;
    this.drumizePanel.show(cutTrack ? t.drumize : null);
    this.fadesRow.hidden = !hasFades(t);
    if (!hasFades(t)) return;
    const audio = t.kind === "audio";
    for (const side of ["in", "out"] as const) {
      const c = this.fadeControls[side];
      const f = t.fades[side];
      c.select.options[0].textContent = audio ? "かけない" : "音源のまま";
      // (A length in beats the menu does not have — from a file — gets an entry of its own.)
      if (f && f.beats > 0 && ![...c.select.options].some((o) => Number(o.value) === f.beats)) c.select.append(el("option", { value: String(f.beats), textContent: fadeBeatsText(f.beats) }));
      c.select.value = !f ? "cut" : f.beats > 0 ? String(f.beats) : "sec";
      c.ms.hidden = c.unit.hidden = !f || f.beats > 0;
      if (f && document.activeElement !== c.ms) c.ms.value = String(Math.round(f.sec * 1000));
      const sec = f && f.beats > 0 ? fadeSec(f.sec, f.beats, this.project.bpm) : 0;
      c.says.textContent = f && f.beats > 0 ? `= ${sec < 1 ? `${Math.round(sec * 1000)} ms` : `${sec.toFixed(2)} 秒`}` : "";
    }
    this.fadesNote.textContent = audio
      ? "クリップの頭と、クリップが終わったあとにかかります。拍で決めた長さは曲のテンポに従います。"
      : "入り = 音符の頭、終わり = 音符が終わってから消えるまで。決めた側は、音源側の設定の代わりに使います(同じ音源をほかのトラックでは別の設定で使えます)。";
    // 強弱の効き方・音の消え方: the track's own (a value the menu does not have — from a file — gets an entry of its own).
    this.ampRow.hidden = audio;
    const sens = t.amp.velocitySens;
    if (sens !== null && ![...this.velSensSelect.options].some((o) => Number(o.value) === sens)) this.velSensSelect.append(el("option", { value: String(sens), textContent: `${Math.round(sens * 100)}%` }));
    this.velSensSelect.value = sens === null ? "cut" : String(sens);
    this.decaySelect.value = t.amp.decay ?? "cut";
    // 音符の終わりで: what the track's cuts do there — by the track's choice, or each by its own.
    this.noteEndRow.hidden = audio;
    this.noteEndSelect.value = t.noteEnd;
    const over = stopOf(t);
    const cuts = audio ? [] : cutsOf(t).map((id) => this.options.find((o) => o.id === id)).filter((o): o is InstrumentOption => !!o);
    // (A cut that holds ends with its note whatever is chosen; a one-shot by the choice, or by its own 離したら止める.)
    const ringing = cuts.filter((o) => o.oneShot && !(over ?? o.stops)).length;
    const held = cuts.filter((o) => !o.oneShot).length;
    const set = t.instrument === CHOP;
    this.noteEndNote.textContent = !cuts.length
      ? ""
      : t.drumize
        ? over === true ? "ドラム化した音も、音符の終わりで止まります。" : "ドラム化した音は、音符が終わっても自分の長さで鳴り切ります(「止める」にすると音符の終わりで止まります)。"
      : set
        ? ringing === 0
          ? `割り当てた ${cuts.length} 個とも、音符の終わりで止まります${over === false && held ? "(伸ばす音源は鳴らし切れません)" : ""}。`
          : ringing === cuts.length
            ? `割り当てた ${cuts.length} 個とも、録音の終わりまで鳴ります。`
            : `割り当てた ${cuts.length} 個のうち ${ringing} 個は録音の終わりまで鳴り、ほかは音符の終わりで止まります${over === false && held ? "(伸ばす音源は鳴らし切れません)" : ""}。`
        : ringing
          ? "音符が終わっても、録音の終わりまで鳴ります。"
          : over === false && held
            ? "伸ばす音源なので、音符の終わりで止まります(鳴らし切れるのは、移調・1 回鳴らすの音源です)。"
            : "音符の終わりで止まります。";
    // (A cut that plays on: nothing ends at the note's end, so the 終わり fade has nothing to do.)
    this.fadesWarn.textContent =
      t.fades.out && ringing && !t.drumize ? `${set ? `割り当てた音源のうち ${ringing} 個は` : "この音源は"}録音の終わりまで鳴るので、「終わり」はかかりません(「音符の終わりで」を「止める」にするとかかります)。` : "";
  }

  private showHarmony(): void {
    const h = this.track.harmony;
    this.harmonyOn.checked = h.on;
    this.harmonyKey.value = String(h.key);
    this.harmonyMode.value = h.minor ? "minor" : "major";
    for (const b of this.harmonyVoiceButtons) b.classList.toggle("on", h.voices.includes(Number(b.dataset.steps)));
    this.harmonyLevel.value = String(h.level);
    for (const x of [this.harmonyKey, this.harmonyMode, this.harmonyLevel, ...this.harmonyVoiceButtons]) x.disabled = !h.on;
    this.harmonyNote.textContent = h.on && this.track.glide > 0 ? "ポルタメント中は単音なので、ハモリは鳴りません" : h.on && !h.voices.length ? "足す声を選んでください" : "";
  }

  /** The song's tempo (the sampling side can take it for its export length). */
  /** The keyboard in the 曲 view: the selected track — its cut (or the kit, for a drum track) and its effects. */
  liveTarget(): { instrument: string | null; drum: boolean; fx: FxSettings; chop: ChopSpec | null; play: PlayOver } {
    const t = this.track;
    const own = playsCut(t) ? t.instrument : null;
    // (音階セット: each key plays its name's cut.)
    const chop = t.kind === "melodic" && t.instrument === CHOP ? { slots: [...t.chop.slots], fill: t.chop.fill } : null;
    return { instrument: own, drum: t.kind === "drum", fx: t.fx, chop, play: playOf(t) };
  }

  get bpm(): number {
    return this.project.bpm;
  }

  get playing(): boolean {
    return this.startedAt !== null;
  }

  /** The loop range to export alone (beats), when 「ループ範囲だけ」 is ticked and the loop is on. */
  get exportRange(): { start: number; end: number } | null {
    const { loop } = this.project;
    return this.loopOnlyBox.checked && loop.on && loop.end > loop.start ? { start: loop.start, end: loop.end } : null;
  }

/**
   * A long recording joins the project: one clip as long as it is, at the place asked for, or on a new audio track of
   * its own from the song's start. (The material list keeps it; the 素材 side never shows it.) Returns the place right
   * after it.
   */
  addLongAudio(material: { id: string; name: string }, seconds: number, to: ClipPlace | null): ClipPlace {
    if (!this.project.materials.some((m) => m.id === material.id)) this.project.materials.push({ ...material, long: true });
    const after = to && this.placeClip(material, seconds, to);
    if (after) return after;
    const t = newAudioTrack(material.name.replace(/\.[^.]+$/, "").slice(0, 30) || "原曲");
    t.notes = [{ id: newId(), start: 0, length: Math.max(1 / 16, secToBeats(seconds, this.project)), pitch: 0, velocity: 1, clip: { material: material.id, offset: 0 } }];
    this.project.tracks.push(t);
    this.selected = this.project.tracks.length - 1;
    this.showTrackInRoll();
    this.reload();
    this.renderTracks();
    this.showRoot();
    this.refreshButtons();
    this.onTrackChange();
    this.scheduleSave();
    this.commit();
    this.info.textContent = `「${material.name}」を音声トラック「${t.name}」に置きました(曲の頭から)。ずれていればクリップをドラッグで動かします。書き出す曲にも入ります(入れないならミュート)。`;
    return { track: t.id, beat: t.notes[0].length };
  }

  /** A recording put onto an audio track, whole, which is then the one shown. Returns the place right after it, or null (no such track). */
  private placeClip(material: { id: string; name: string }, seconds: number, to: ClipPlace): ClipPlace | null {
    const onto = this.project.tracks.findIndex((x) => x.id === to.track && x.kind === "audio");
    if (onto < 0) return null;
    const into = this.project.tracks[onto];
    const end = secToBeats(beatsToSec(to.beat, this.project) + seconds, this.project);
    const length = Math.max(1 / 16, end - to.beat);
    into.notes = sortNotes([...into.notes, { id: newId(), start: to.beat, length, pitch: 0, velocity: 1, clip: { material: material.id, offset: 0 } }]);
    this.selected = onto;
    this.showTrackInRoll();
    this.reload();
    this.renderTracks();
    this.showRoot();
    this.refreshButtons();
    this.onTrackChange();
    this.scheduleSave();
    this.commit();
    const { beatsPerBar } = this.project;
    const bar = Math.floor(to.beat / beatsPerBar + 1e-9);
    this.info.textContent = `「${material.name}」を「${into.name}」の ${bar + 1} 小節 ${+(to.beat - bar * beatsPerBar + 1).toFixed(2)} 拍目に置きました。`;
    return { track: into.id, beat: to.beat + length };
  }

  /** The position, playing or not (beats). */
  private get positionBeat(): number {
    return this.roll.position ?? secToBeats(this.from, this.project);
  }

  /**
   * Where a recording let go of at a page position goes: onto the waveforms, there; onto an audio track's row, at the
   * position. (null: neither.) `free`: off the grid.
   */
  placeAt(clientX: number, clientY: number, free: boolean): ClipPlace | null {
    const over = document.elementFromPoint(clientX, clientY);
    if (!over) return null;
    if (this.track.kind === "audio" && this.roll.element.contains(over)) return { track: this.track.id, beat: this.roll.dropBeat(clientX, free) };
    const row = [...this.trackList.children].findIndex((r) => r.contains(over));
    const t = this.project.tracks[row];
    return t?.kind === "audio" ? { track: t.id, beat: this.positionBeat } : null;
  }

  /** Shows where a recording held at a place would go (null: it is held nowhere it could). */
  showPlace(to: ClipPlace | null, seconds: number | null = null): void {
    const here = to !== null && to.track === this.track.id;
    this.roll.showDrop(here ? { beat: to.beat, length: seconds === null ? null : secToBeats(beatsToSec(to.beat, this.project) + seconds, this.project) - to.beat } : null);
    [...this.trackList.children].forEach((row, i) => row.classList.toggle("drop", to !== null && this.project.tracks[i]?.id === to.track));
  }

  /** One of the project's recordings, to drag onto an audio track (a tap or Enter: to the position). */
  private sourceChip(m: ProjectMaterial): HTMLElement {
    const chip = button(m.name, "small clip-source", () => {}, `「${m.name}」: 波形の上へドラッグすると、離した所に置きます(吸着を外すには Shift か Ctrl)。押すだけなら再生位置に置きます`);
    const put = (to: ClipPlace) => {
      const seconds = this.materialSeconds(m.id);
      if (seconds === null) this.info.textContent = `「${m.name}」はまだ読み込み中です。少し待ってから置いてください。`;
      else this.placeClip(m, seconds, to);
    };
    let from: { x: number; y: number } | null = null;
    let dragged = false;
    const end = () => {
      from = null;
      this.showPlace(null);
      document.body.classList.remove("dragging-clip");
    };
    chip.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      from = { x: e.clientX, y: e.clientY };
      dragged = false;
      chip.setPointerCapture(e.pointerId);
    });
    chip.addEventListener("pointermove", (e) => {
      if (!from) return;
      if (!dragged && Math.hypot(e.clientX - from.x, e.clientY - from.y) < 6) return;
      dragged = true;
      document.body.classList.add("dragging-clip");
      this.showPlace(this.placeAt(e.clientX, e.clientY, e.shiftKey || e.ctrlKey), this.materialSeconds(m.id));
    });
    chip.addEventListener("pointerup", (e) => {
      if (!from) return;
      // (A press is heard here, not as a click: after a quick drag a phone takes the finger for a fling, and drops the next click.)
      const to = dragged ? this.placeAt(e.clientX, e.clientY, e.shiftKey || e.ctrlKey) : { track: this.track.id, beat: this.positionBeat };
      end();
      if (to) put(to);
    });
    chip.addEventListener("pointercancel", end);
    chip.addEventListener("click", (e) => {
      // (The keyboard's only.)
      if (e.detail === 0) put({ track: this.track.id, beat: this.positionBeat });
    });
    return chip;
  }

  /** What renderLongList last listed. */
  private longListed = "";

  /** The long recordings, each with a way out; on an audio track, every recording it can be given. */
  private renderLongList(): void {
    const audio = this.track.kind === "audio";
    const all = this.project.materials;
    // (Only when it changes: the chip under the finger, or the one the keyboard is on, stays the one it was.)
    const listed = JSON.stringify([audio, all.map((m) => [m.id, m.name, m.long === true])]);
    if (listed === this.longListed) return;
    this.longListed = listed;
    const long = all.filter((m) => m.long);
    const wayOut = (m: ProjectMaterial) => armOnce(button("外す", "small", () => {}, "この長い音声をプロジェクトから外します(置いたクリップは鳴らなくなり、元に戻せません)"), "もう一度押すと外す", () => this.onRemoveLongAudio(m.id));
    this.longList.hidden = audio || long.length === 0;
    this.longList.replaceChildren(
      el("span", { className: "fine", textContent: "長い音声(原曲・セリフなど):" }),
      ...long.map((m) => el("span", { className: "tempo-item" }, [el("span", { className: "fine", textContent: m.name }), wayOut(m)])),
    );
    this.sourceRow.hidden = !audio || all.length === 0;
    this.sourceRow.replaceChildren(
      el("span", { className: "fine", textContent: "この曲の録音(ドラッグで波形の上へ、押すと再生位置に):" }),
      ...all.map((m) => (m.long ? el("span", { className: "tempo-item" }, [this.sourceChip(m), wayOut(m)]) : this.sourceChip(m))),
    );
  }

  /** The names of the tracks that play a cut (shown with it; a warning before it goes). */
  tracksUsing(instrument: string): string[] {
    return this.project.tracks.filter((t) => cutsOf(t).includes(instrument)).map((t) => t.name);
  }

  /** The song as it is now (a copy), for the export. */
  snapshot(): Project {
    return structuredClone(this.project);
  }

  private get track(): Track {
    return this.project.tracks[this.selected];
  }

  // ------------------------------------------------------------- the project

  /** Reads the kept project (call once at start); the page then opens its materials. */
  async restore(): Promise<Project> {
    const stored = await kept(this.storeKey);
    if (stored !== undefined) {
      this.project = sanitizeProject(stored);
      this.selected = 0;
      this.framedTrack = null;
      this.applyProject();
    }
    this.resetUndo();
    return this.project;
  }

  get materials(): readonly ProjectMaterial[] {
    return this.project.materials;
  }

  get editing(): string | null {
    return this.project.editing;
  }

  addMaterial(material: ProjectMaterial): void {
    if (!this.project.materials.some((m) => m.id === material.id)) this.project.materials.push(material);
    this.project.editing = material.id;
    this.scheduleSave();
  }

  /** A material leaves the project: tracks that played one of its cuts play nothing until another is chosen (an audio track's clips of it go silent). */
  removeMaterial(id: string): void {
    this.project.materials = this.project.materials.filter((m) => m.id !== id);
    for (const t of this.project.tracks) {
      if (t.instrument?.startsWith(`${id}/`) || (t.kind === "audio" && t.instrument === id)) t.instrument = null;
      t.chop.slots = t.chop.slots.map((s) => (s?.startsWith(`${id}/`) ? null : s));
    }
    if (this.project.editing === id) this.project.editing = this.project.materials.at(-1)?.id ?? null;
    this.renderTracks();
    this.reload();
    this.scheduleSave();
  }

  /** Another material in a material's place (「このプロジェクト用に分ける」): the list, the one edited, and every track and clip that played it. */
  replaceMaterial(from: string, to: ProjectMaterial): void {
    this.project.materials = this.project.materials.map((m) => (m.id === from ? { ...m, ...to } : m));
    if (this.project.editing === from) this.project.editing = to.id;
    for (const t of this.project.tracks) {
      if (t.instrument?.startsWith(`${from}/`)) t.instrument = `${to.id}/${t.instrument.slice(from.length + 1)}`;
      else if (t.kind === "audio" && t.instrument === from) t.instrument = to.id;
      t.chop.slots = t.chop.slots.map((s) => (s?.startsWith(`${from}/`) ? `${to.id}/${s.slice(from.length + 1)}` : s));
      for (const n of t.notes) if (n.clip?.material === from) n.clip = { ...n.clip, material: to.id };
    }
    this.scheduleSave();
  }

  /** 素材を切り詰める: the material's clips read `from` seconds earlier in its (shorter) recording. */
  trimMaterialClips(material: string, from: number): number {
    const moved = trimClips(this.project.tracks, material, from, this.project);
    // (The undo history too: a step back must not bring clips back to where the cut-away audio was.)
    const shift = (json: string) => {
      // (In its own tempo: the step back may be to before the BPM was changed.)
      const state = JSON.parse(json) as { tracks?: unknown; bpm: number; tempos: TempoChange[] };
      return trimClips(state.tracks, material, from, { bpm: state.bpm, tempos: state.tempos }) ? JSON.stringify(state) : json;
    };
    this.undoStack = this.undoStack.map(shift);
    this.redoStack = this.redoStack.map(shift);
    this.lastState = shift(this.lastState);
    if (moved) {
      // (The roll draws copies of its own: the next edit there would put the old places back.)
      if (this.track.kind === "audio") this.showTrackInRoll();
      this.reload();
      this.scheduleSave();
    }
    return moved;
  }

  /** A material renamed: the song's list of them (the tracks' choices and the clips' labels follow). */
  renameMaterial(id: string, name: string): void {
    const m = this.project.materials.find((x) => x.id === id);
    if (!m) return;
    m.name = name;
    this.renderTracks();
    this.roll.draw();
    this.scheduleSave();
  }

  /** Whether a track plays a cut of this material, or has a clip of it. */
  usesMaterial(id: string): boolean {
    return this.project.tracks.some((t) => t.instrument?.startsWith(`${id}/`) || t.chop.slots.some((s) => s?.startsWith(`${id}/`)) || t.notes.some((n) => n.clip?.material === id));
  }

  setEditing(id: string): void {
    this.project.editing = id;
    this.scheduleSave();
  }

  /** The cuts tracks can play (all materials' cuts), and the one being edited (what a new track plays). */
  setInstruments(options: InstrumentOption[], edited: string | null): void {
    const same = JSON.stringify(options) === JSON.stringify(this.options) && edited === this.editedInstrument;
    if (same) return; // (called on every change of the cut: the list is only rebuilt when it differs)
    this.options = options;
    this.editedInstrument = edited;
    // A project of one track that plays nothing yet: it plays the cut being edited.
    const only = this.project.tracks.length === 1 ? this.project.tracks[0] : null;
    if (only && only.kind === "melodic" && only.instrument === null && edited) {
      only.instrument = edited;
      this.scheduleSave();
    }
    this.followCuts();
    this.renderTracks();
    this.showRoot();
    this.showFades();
    if (this.track.kind === "drum") this.roll.setRows(this.rowKeys.map((k) => this.rowLabel(k)));
  }

  /** What tracks played that is gone, by track (and 音階セット name): back with it (the sampling side's 「元に戻す」). */
  private readonly lostCuts = new Map<string, string>();

  /**
   * A cut that is gone (removed on the sampling side): the track plays nothing, and a 音階セット's name has none. One that
   * is there again: they play it again, unless something else was chosen meanwhile. (An audio track names a material, not a cut.)
   */
  private followCuts(): void {
    const there = new Set(this.options.map((o) => o.id));
    let back = false;
    const follow = (key: string, id: string | null): string | null => {
      if (id !== null && !there.has(id)) {
        this.lostCuts.set(key, id);
        return null;
      }
      const lost = this.lostCuts.get(key);
      if (lost === undefined || (id === null && !there.has(lost))) return id;
      this.lostCuts.delete(key);
      if (id !== null) return id;
      back = true;
      return lost;
    };
    for (const t of this.project.tracks) {
      if (playsCut(t) || (t.kind === "melodic" && t.instrument === null)) t.instrument = follow(t.id, t.instrument);
      if (t.chop.slots.some((s, i) => s !== null || this.lostCuts.has(`${t.id}:${i}`))) t.chop.slots = t.chop.slots.map((s, i) => follow(`${t.id}:${i}`, s));
    }
    if (!back) return;
    this.reload();
    this.scheduleSave();
  }

  private applyProject(): void {
    // (The tempo the keyboard's and the master's synced effects follow while stopped.)
    this.client.setTempo(this.project.bpm);
    this.onTempoChange();
    this.selected = Math.min(this.selected, this.project.tracks.length - 1);
    this.bpmInput.value = String(this.project.bpm);
    this.showTimeSig();
    this.renderTempos();
    this.roll.setLoop(this.project.loop);
    this.showTrackInRoll();
    if (this.track.kind === "melodic") this.roll.frame(60);
    this.sendLoop();
    this.client.setMasterFx(this.project.masterFx);
    this.showRoom();
    this.client.setRoom(roomOf(this.project));
    this.renderTracks();
    this.refreshButtons();
    this.showPosition(this.from);
    this.onTrackChange();
  }

  private changed(notes: Note[]): void {
    this.track.notes = this.track.kind === "drum" ? notes.map((n) => ({ ...n, pitch: this.rowKeys[n.pitch] ?? n.pitch })) : notes;
    this.closeMenu();
    this.info.textContent = "";
    this.reload();
    this.scheduleSave();
    this.renderTracks();
    this.commit();
  }

  // ------------------------------------------------------------- undo

  /** The song as an undo step keeps it (the kit, the materials and the loop are not part of it). */
  private state(): string {
    const { kit: _kit, materials: _materials, editing: _editing, loop: _loop, ...song } = this.project;
    return JSON.stringify(song);
  }

  /** A change is done: the song before it becomes a step to undo. */
  private commit(): void {
    clearTimeout(this.commitTimer);
    this.commitTimer = 0;
    const now = this.state();
    if (now === this.lastState) return;
    if (this.fit) this.refreshFit();
    if (this.lastState) {
      this.undoStack.push(this.lastState);
      if (this.undoStack.length > 200) this.undoStack.shift();
    }
    this.redoStack = [];
    this.lastState = now;
    this.refreshUndo();
  }

  /** A slider being dragged (volume, pan, an effect): one step once it has settled. */
  private commitSoon(): void {
    clearTimeout(this.commitTimer);
    this.commitTimer = window.setTimeout(() => this.commit(), 600);
  }

  /** A fresh song (opened or switched to): nothing to undo. */
  private resetUndo(): void {
    clearTimeout(this.commitTimer);
    this.commitTimer = 0;
    this.undoStack = [];
    this.redoStack = [];
    this.lastState = this.state();
    this.refreshUndo();
  }

  undo(): void {
    if (this.commitTimer) this.commit();
    const prev = this.undoStack.pop();
    if (prev === undefined) return;
    this.redoStack.push(this.lastState);
    this.restoreState(prev);
    this.info.textContent = "元に戻しました。";
  }

  redo(): void {
    const next = this.redoStack.pop();
    if (next === undefined) return;
    this.undoStack.push(this.lastState);
    this.restoreState(next);
    this.info.textContent = "やり直しました。";
  }

  private restoreState(json: string): void {
    this.stop();
    const { kit, materials, editing, loop } = this.project;
    this.project = { ...sanitizeProject({ ...JSON.parse(json), kit, materials, editing, loop }), kit, materials, editing, loop };
    // (A material or a cut taken out of the song since: its tracks play nothing, as they did when it went.)
    this.followCuts();
    const present = new Set(materials.map((m) => m.id));
    for (const t of this.project.tracks) {
      if (t.instrument?.includes("/") && !present.has(t.instrument.split("/")[0])) t.instrument = null;
      else if (t.kind === "audio" && t.instrument && !present.has(t.instrument)) t.instrument = null;
      t.chop.slots = t.chop.slots.map((s) => (s !== null && !present.has(s.split("/")[0]) ? null : s));
    }
    this.lastState = this.state();
    this.applyProject();
    this.reload();
    for (const t of this.project.tracks) this.client.setTrackMix(t.id, this.mixOf(t));
    this.onLiveChange();
    this.scheduleSave();
    this.refreshUndo();
  }

  private refreshUndo(): void {
    this.undoButton.disabled = this.undoStack.length === 0 && !this.commitTimer;
    this.redoButton.disabled = this.redoStack.length === 0;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0 || this.commitTimer !== 0;
  }

  private scheduleSave(): void {
    clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = 0;
      void keep(this.storeKey, this.project).then((ok) => ok && this.onSaved());
    }, 400);
  }

  /**
   * A MIDI file into the song: each part becomes a track (a drum channel a
   * drum track, one row per drum sound), on the plain backing synth so the
   * whole song is heard at once; the busiest melodic part plays the cut being
   * edited. The tracks are added to the song (empty ones go), and the tempo
   * becomes the file's (its first; the notes keep their beats).
   */
  async openMidi(file: File): Promise<void> {
    let song;
    try {
      song = parseMidi(new Uint8Array(await file.arrayBuffer()));
    } catch (error) {
      this.info.textContent = `MIDI を読めませんでした: ${error instanceof MidiParseError ? error.message : String(error)}`;
      return;
    }
    const all = songParts(song).filter((p) => p.drumPitch === null);
    // A part that is another's exact copy (the same notes at the same time) is left out, and said so.
    const parts = all.filter((p) => p.duplicateOf === null || p.shiftSec !== 0);
    const copies = all.length - parts.length;
    if (!parts.length) {
      this.info.textContent = `${file.name}: 音符のある MIDI トラックがありません。`;
      return;
    }
    this.stop();
    const melodic = parts.filter((p) => !p.drum);
    const lead = melodic.length ? melodic.reduce((x, y) => (y.notes.length > x.notes.length ? y : x)) : null;
    const added: Track[] = [];
    let leadTrack: Track | null = null;
    for (const part of parts) {
      // "#3 Drums ドラム全部(8 音)" → "Drums": the file's own track name, without the list's numbering and notes.
      const name = part.label.split("(")[0].replace(/^#\d+\s*/, "").replace(/\s*ドラム全部$/, "").trim();
      if (part.drum) {
        // The notes stay on their GM keys: the kit plays them (its own sounds, or the plain drum sounds).
        const t = newDrumTrack(name || "ドラム");
        t.notes = fromSongNotes(part.notes);
        added.push(t);
        continue;
      }
      const t = newTrack(name || `パート ${added.length + 1}`, part === lead && this.editedInstrument ? this.editedInstrument : BACKING);
      t.notes = fromSongNotes(part.notes);
      if (part === lead) leadTrack = t;
      added.push(t);
    }
    // Parts the file left nameless ("MIDI Out #3"): named by what they play (their GM instrument, or their role).
    const programs = parts.map((part) => song.tracks.find((t) => part.id === `t${t.index}` || part.id.startsWith(`t${t.index}c`) || part.id === `t${t.index}d`)?.program ?? null);
    autoNames(added, programs).forEach((name, i) => {
      if (name) added[i].name = name;
    });
    this.project.tracks = [...this.project.tracks.filter((t) => t.notes.length > 0), ...added];
    // (Kept to 0.001 BPM: a rounded tempo drifts from the file over a song — a video timed to the MIDI would too.)
    const exact = (bpm: number) => Math.round(bpm * 1000) / 1000;
    setTimeSig(this.project, song.timeSig?.num ?? 4, song.timeSig?.den ?? 4);
    this.showTimeSig();
    setTempoKeepingClips(this.project, [{ beat: 0, bpm: exact(song.bpm) }, ...song.tempos.map((c) => ({ beat: c.beat, bpm: exact(c.bpm) }))]);
    this.bpmInput.value = String(this.project.bpm);
    this.renderTempos();
    this.from = 0;
    this.selected = this.project.tracks.indexOf(leadTrack ?? added[0]);
    this.framedTrack = null;
    this.showTrackInRoll();
    if (this.track.kind !== "drum") this.roll.frame(60);
    this.reload();
    this.renderTracks();
    this.showRoot();
    this.refreshButtons();
    this.onTrackChange();
    this.scheduleSave();
    this.commit();
    const tempo = this.project.tempos.length ? `、途中のテンポ変更 ${this.project.tempos.length} か所` : "";
    this.info.textContent = `「${file.name}」のパート ${added.length} 本をトラックにしました(${this.project.bpm} BPM${tempo})。${leadTrack && this.editedInstrument ? `いちばん音符の多い「${leadTrack.name}」は編集中の音源で、` : ""}ほかは簡易シンセで鳴ります。素材で鳴らすには、トラックの音源を選び直してください。${copies ? `(ほかのパートとまったく同じ中身のパート ${copies} 本は省きました。)` : ""}`;
  }

  // ------------------------------------------------------------- tracks

  /** 数値: the selected track's numbers in their fields (not the one being typed in). */
  private showExpressionNumbers(): void {
    const t = this.track;
    for (const f of this.expressionFields) if (document.activeElement !== f.input) f.input.value = String(f.read(t));
  }

  /** 長い音にビブラート: the selected track's setting, and how many of its notes it reaches. */
  private showVibrato(): void {
    const t = this.track;
    const v = t.vibrato;
    this.vibratoOn.checked = v.on;
    this.vibratoMin.value = menuValue(VIBRATO_MIN_BEATS, v.minBeats);
    this.vibratoDepth.value = menuValue(VIBRATO_DEPTHS, v.depthCents);
    this.vibratoMin.disabled = this.vibratoDepth.disabled = !v.on;
    this.showExpressionNumbers();
    const long = t.notes.filter((n) => n.length >= v.minBeats - 1e-9).length;
    this.vibratoNote.textContent = !v.on
      ? ""
      : t.instrument === BACKING
        ? "簡易シンセのトラックでは揺れません(素材の音源で鳴るトラックだけ)"
        : `${t.notes.length} 個の音符のうち ${long} 個が揺れます`;
  }

  /** しゃくり・フォール: the selected track's setting, and how many phrases it reaches. */
  private showBends(): void {
    const t = this.track;
    this.scoopSelect.value = menuValue(SCOOP_CHOICES, t.bends.scoop);
    this.fallSelect.value = menuValue(FALL_CHOICES, t.bends.fall);
    const link = LINK_CHOICES.findIndex((c) => Math.abs(c.link - t.bends.link) < 1e-9 && Math.abs(c.linkOver - t.bends.linkOver) < 1e-9);
    this.linkSelect.value = link >= 0 ? String(link) : "custom";
    this.showExpressionNumbers();
    const b = t.bends;
    this.singMenus.leap.value = menuValue(LEAP_CHOICES, b.leapSec);
    this.singMenus.kobushi.value = menuValue(KOBUSHI_CHOICES, b.kobushi);
    const dyn = DYNAMICS_CHOICES.findIndex((c) => c.highDb === b.highDb && c.endDb === b.endDb && c.fadeDb === b.fadeDb);
    this.singMenus.dynamics.value = dyn >= 0 ? String(dyn) : "custom";
    this.singMenus.breath.value = menuValue(BREATH_CHOICES, b.breath);
    const hum = HUMAN_CHOICES.findIndex((c) => c.humanMs === b.humanMs && Math.abs(c.humanVel - b.humanVel) < 1e-9);
    this.singMenus.human.value = hum >= 0 ? String(hum) : "custom";
    this.showSinging();
    const linking = t.bends.link > 0 || t.bends.linkOver > 0;
    if (!t.bends.scoop && !t.bends.fall && !linking) {
      this.bendsNote.textContent = "";
      return;
    }
    if (t.instrument === BACKING) {
      this.bendsNote.textContent = "簡易シンセのトラックでは効きません(素材の音源で鳴るトラックだけ)";
      return;
    }
    const rests = phraseRestsOf(t);
    const sorted = [...t.notes].sort((a, b) => a.start - b.start || a.pitch - b.pitch);
    const marks = phraseMarks(sorted, rests.before, rests.after);
    const starts = marks.filter((m) => m & 1).length;
    const ends = marks.filter((m) => m & 2).length;
    const steps = linking && !(t.glide > 0) ? stepsFrom(sorted, marks).filter((s) => s !== 0).length : 0;
    this.bendsNote.textContent = `フレーズの始まり ${starts} か所・終わり ${ends} か所${linking ? (t.glide > 0 ? "・ポルタメント中は音程のつなぎはかかりません" : `・音程のつなぎ ${steps} か所`) : ""}`;
  }

  /** A drum part on this melodic track (design.md 59), or null. */
  drumGuessOf(i: number): DrumGuess | null {
    const t = this.project.tracks[i];
    // (ドラム化: its cuts are the drum already.)
    if (!t || t.kind !== "melodic" || t.role || t.drumize) return null;
    return drumGuess(t.notes, songScale(this.project.tracks));
  }

  /** The selected track's drum-part notice (shown only when its notes look like one). */
  private showDrumGuess(): void {
    const g = this.drumGuessOf(this.selected);
    this.drumGuessRow.hidden = !g;
    if (g) this.drumGuessText.textContent = `⚠ このトラックは${g.sure ? "ドラムの打ち込みのようです" : "キックの 4 つ打ちかもしれません"}(${drumKeysText(g)})。素材の音源で鳴らすと、ドラムの鍵がそのまま音の高さになります。`;
  }

  /**
   * ドラムトラックにする: a melodic track made a drum track — its notes' pitches read as GM drum keys (the kit's sounds,
   * the plain drum where the kit has none); what only a melodic track has (portamento, ハモリ, 歌い方) put back to off.
   * One step to undo.
   */
  convertToDrum(i: number): void {
    const t = this.project.tracks[i];
    if (!t || t.kind !== "melodic") return;
    const g = this.drumGuessOf(i);
    t.kind = "drum";
    t.instrument = null;
    t.drumize = null;
    t.glide = 0;
    t.harmony = { ...t.harmony, on: false };
    t.vibrato = { ...t.vibrato, on: false };
    t.bends = { ...DEFAULT_TRACK_BENDS };
    t.role = null;
    t.main = false;
    this.reload();
    this.renderTracks();
    this.renderMix();
    if (i === this.selected) this.showTrackInRoll();
    this.onTrackChange();
    this.scheduleSave();
    this.commit();
    this.info.textContent = `「${t.name}」をドラムトラックにしました${g ? `(${drumKeysText(g, 6)})` : ""}。キットに音のない鍵は簡易ドラムで鳴ります。音を差し替えるなら「ドラムキット」の画面で。「元に戻す」で戻せます。`;
  }

  /** 歌い方: how many places each of the five reaches on the selected track. */
  private showSinging(): void {
    const t = this.track;
    const b = t.bends;
    if (!(b.leapSec > 0 || b.kobushi > 0 || b.highDb > 0 || b.endDb > 0 || b.fadeDb > 0 || b.breath > 0 || b.humanMs > 0 || b.humanVel > 0)) {
      this.singNote.textContent = "";
      return;
    }
    if (t.instrument === BACKING) {
      this.singNote.textContent = "簡易シンセのトラックでは効きません(素材の音源で鳴るトラックだけ)";
      return;
    }
    const sorted = [...t.notes].sort((a, c) => a.start - c.start || a.pitch - c.pitch);
    const marks = phraseMarks(sorted, b.restBefore, b.restAfter);
    const secOf = (n: Note) => beatsToSec(n.start + n.length, this.project) - beatsToSec(n.start, this.project);
    const said: string[] = [];
    if (b.leapSec > 0) said.push(t.glide > 0 ? "ポルタメント中は跳躍だけポルタメントはかかりません" : `跳躍 ${stepsFrom(sorted, marks).filter((s) => s !== 0 && Math.abs(s) >= b.leapMin).length} か所`);
    if (b.kobushi > 0) said.push(`こぶし ${sorted.filter((n) => secOf(n) >= b.kobushiMinSec).length} か所`);
    if (b.breath > 0) said.push(`ブレス ${breathsBefore(sorted, marks, b.breathRest, b.breathSec, this.project).filter((x) => x > 0).length} か所`);
    this.singNote.textContent = said.join("・");
  }

  /** The track the roll was last scrolled to the start of (null: the next one shown is). */
  private framedTrack: string | null = null;

  /** The roll shows the selected track: keys for a melodic one, its rows for a drum track. */
  private showTrackInRoll(): void {
    const t = this.track;
    this.glideRow.hidden = t.kind !== "melodic";
    const audio = t.kind === "audio";
    this.clipRow.hidden = this.soundRow.hidden = this.aimRow.hidden = !audio;
    this.renderLongList();
    // (What sets notes is not for clips.)
    for (const b of [this.sliceButton, this.quantizeButton, ...this.transposeButtons]) b.hidden = audio;
    for (const row of this.element.querySelectorAll<HTMLElement>(".roll-defaults, .step-input")) row.hidden = audio;
    this.roll.clips = audio
      ? {
          edge: (clips, held, edge, at, stretch) => {
            const to = beatsToSec(at, this.project);
            if (stretch) return stretchClips(clips, held, edge, to, this.project);
            const by = to - beatsToSec(edge === "end" ? held.start + held.length : held.start, this.project);
            return clips.map((n) => trimClip(n, edge, by, this.project, n.clip ? this.materialSeconds(n.clip.material) : null));
          },
          split: (n, at) => splitClip(n, at, this.project),
          plays: (n) => {
            const w = warpOf(n, this.project);
            const from = beatsToSec(n.start, this.project);
            return { source: (beat) => sourceAt(w, beatsToSec(beat, this.project) - from), parts: stretches(w).map((s) => ({ beat: secToBeats(from + s.sec, this.project), rate: s.rate })) };
          },
          moveMark: (n, index, at, slide) => (slide ? slideMark : moveMark)(n, index, at, this.project),
          removeMark: (n, index) => removeMark(n, index, this.project),
          addMark: (n, at) => addMark(n, at, this.project),
          head: (n) => headBeat(n, this.project),
          setHead: (n, at) => withHead(n, at, this.project),
          crossfade: t.crossfade === true,
          sec: (beat) => beatsToSec(beat, this.project),
          moved: (clips, beats, was) => movedClips(clips, beats, this.project, was),
          tempo: () => ({ bpm: this.project.bpm, tempos: this.project.tempos.map((c) => ({ ...c })) }),
          wave: (n) => {
            const r = n.clip ? this.recordingOf(n.clip.material) : null;
            return r?.channels.length ? { peaks: peaksOf(r.channels[0]), sampleRate: r.sampleRate } : null;
          },
        }
      : null;
    this.roll.noteLabel = audio ? (n) => (n.clip ? (this.project.materials.find((x) => x.id === n.clip!.material)?.name ?? "(なくなった素材)") : "") : null;
    this.glideSelect.value = String(GLIDES.some(([v]) => v === t.glide) ? t.glide : 0);
    this.showFades();
    this.showHarmony();
    this.showVibrato();
    this.showBends();
    this.showDrumGuess();
    this.stepHeld.clear();
    this.stepHistory.length = 0;
    this.stepLastChord = null;
    this.roll.lastLength = t.noteLength;
    this.roll.defaultVelocity = t.noteVelocity;
    this.showDefaults();
    this.refreshGhosts();
    this.refreshAims();
    if (t.kind === "drum") {
      // The roll works in rows; the song keeps GM keys (changed() maps them back).
      this.rowKeys = drumRows(this.project.kit, t.notes);
      this.roll.setRows(this.rowKeys.map((k) => this.rowLabel(k)));
      this.roll.pitchToKey = (row) => this.rowKeys[row] ?? row;
      this.roll.keyToPitch = (key) => {
        const row = this.rowKeys.indexOf(key);
        return row < 0 ? null : row;
      };
      this.roll.setNotes(t.notes.map((n) => ({ ...n, pitch: this.rowKeys.indexOf(n.pitch) })));
    } else if (audio) {
      // One row: the clips side by side.
      this.rowKeys = [];
      this.roll.pitchToKey = null;
      this.roll.keyToPitch = null;
      this.roll.setRows(["音声"]);
      this.roll.setNotes(t.notes.map((n) => ({ ...n, pitch: 0 })));
    } else {
      this.roll.pitchToKey = null;
      this.roll.keyToPitch = null;
      this.roll.setRows(null);
      this.roll.setNotes(t.notes);
    }
    // (The track there was, changed — a clip dropped in, a step undone: the view stays where one is working.)
    if (t.kind !== "melodic" && this.framedTrack !== t.id) this.roll.frame(0);
    this.framedTrack = t.id;
    this.showLane();
  }

  /** The lane under the roll, as chosen: the velocities, or the selected track's (or the master's) line. */
  private showLane(): void {
    const mode = this.laneSelect.value;
    const pct = (v: number) => `${Math.round(v * 100)}%`;
    const pan = (v: number) => (Math.abs(v) < 0.005 ? "中央" : `${v < 0 ? "左" : "右"} ${Math.round(Math.abs(v) * 100)}`);
    if (mode === "volume") this.roll.setLine({ label: "音量", points: this.track.volumeAuto, min: 0, max: VOLUME_AUTO_MAX, guide: 1, format: pct });
    else if (mode === "pan") this.roll.setLine({ label: "パン", points: this.track.panAuto, min: -1, max: 1, guide: 0, format: pan });
    else if (mode === "master") this.roll.setLine({ label: "マスター", points: this.project.masterAuto, min: 0, max: VOLUME_AUTO_MAX, guide: 1, format: pct });
    else {
      this.roll.setLine(null);
      this.roll.showVelocity = mode === "velocity";
    }
  }

  /** A line in the lane was edited: kept, and heard at once. */
  private lineChanged(points: BeatPoint[]): void {
    const mode = this.laneSelect.value;
    if (mode === "master") {
      this.project.masterAuto = points;
      // (Changed by hand: the user's own from here on — まとめて自動ミックス leaves it.)
      this.project.masterAutoScenes = false;
      this.sendMasterAuto();
    } else if (mode === "volume" || mode === "pan") {
      const t = this.track;
      if (mode === "volume") t.volumeAuto = points;
      else t.panAuto = points;
      this.client.setTrackMix(t.id, this.mixOf(t));
    }
    this.scheduleSave();
    this.commit();
  }

  /** What the mixer gets for a track: volume, pan, mute, solo, effects and its lines (in seconds). */
  private mixOf(t: Track, fx: FxSettings = t.fx): MixSettings {
    const tempo = this.project;
    return { gain: t.gain, pan: t.pan, mute: t.mute, solo: soloOf(this.project, t), fx, volumeAuto: autoToSec(t.volumeAuto, tempo), panAuto: autoToSec(t.panAuto, tempo) };
  }

  private sendMasterAuto(): void {
    this.client.setMasterAuto(autoToSec(this.project.masterAuto, this.project));
    this.client.setTempoMap(tempoMapSec(this.project));
  }

  /** The tempo changes: the list under the seek bar and the marks on the ruler. */
  private renderTempos(): void {
    const bpb = this.project.beatsPerBar;
    const where = (beat: number) => {
      const bar = Math.floor(beat / bpb + 1e-9);
      const inBar = +(beat - bar * bpb + 1).toFixed(2);
      return inBar === 1 ? `${bar + 1} 小節` : `${bar + 1} 小節 ${inBar} 拍`;
    };
    const items = this.project.tempos.map((c, i) => {
      const input = el("input", { type: "number", min: "20", max: "400", step: "any", inputMode: "decimal", value: String(c.bpm), ariaLabel: `${where(c.beat)}からの BPM`, className: "tempo-bpm" });
      input.addEventListener("change", () => {
        const list = this.project.tempos.map((x) => ({ ...x }));
        list[i].bpm = Number(input.value) || c.bpm;
        this.setTempos([{ beat: 0, bpm: this.project.bpm }, ...list]);
      });
      return el("span", { className: "tempo-item" }, [
        el("span", { className: "fine", textContent: `${where(c.beat)}〜 ` }),
        input,
        button("×", "small", () => this.setTempos([{ beat: 0, bpm: this.project.bpm }, ...this.project.tempos.filter((_, j) => j !== i)]), "このテンポ変更を消す"),
      ]);
    });
    this.tempoList.replaceChildren(
      el("span", { className: "fine", textContent: this.project.tempos.length ? "テンポ変更:" : "途中のテンポ変更なし" }),
      ...items,
      button("＋ 再生位置の小節からテンポを変える", "small", () => this.addTempo(), "再生位置のある小節の頭から、別のテンポにします(曲の頭のテンポは BPM 欄)"),
    );
    this.roll.setTempoMarks(this.project.tempos);
    this.renderMarkers();
  }

  /** The markers: each a jump, its name, ×; and one more at the position. */
  private renderMarkers(): void {
    const bpb = this.project.beatsPerBar;
    const where = (beat: number) => {
      const bar = Math.floor(beat / bpb + 1e-9);
      const inBar = +(beat - bar * bpb + 1).toFixed(2);
      return inBar === 1 ? `${bar + 1} 小節` : `${bar + 1} 小節 ${inBar} 拍`;
    };
    const items = this.project.markers.map((m, i) => {
      const jump = button(`▸ ${where(m.beat)}`, "small", () => this.seekTo(m.beat), "ここへ再生位置を動かします");
      const name = el("input", { type: "text", value: m.name, maxLength: 40, ariaLabel: `${where(m.beat)}のマーカーの名前`, className: "marker-name" });
      name.addEventListener("change", () => {
        m.name = name.value.trim() || "マーカー";
        this.roll.setMarkers(this.project.markers);
        this.scheduleSave();
        this.commit();
      });
      return el("span", { className: "tempo-item" }, [
        jump,
        name,
        button("×", "small", () => {
          this.project.markers.splice(i, 1);
          this.renderMarkers();
          this.scheduleSave();
          this.commit();
        }, "このマーカーを消す"),
      ]);
    });
    this.markerList.replaceChildren(
      el("span", { className: "fine", textContent: this.project.markers.length ? "マーカー:" : "マーカーなし" }),
      ...items,
      button("＋ 再生位置にマーカー", "small", () => this.addMarker(), "再生位置のある拍に、名前の付いた目印(Aメロ・サビなど)を置きます"),
    );
    this.roll.setMarkers(this.project.markers);
  }

  private addMarker(): void {
    const beat = Math.max(0, Math.round(this.currentBeat() * 4) / 4);
    if (this.project.markers.some((m) => Math.abs(m.beat - beat) < 1e-9)) return;
    const names = ["イントロ", "Aメロ", "Bメロ", "サビ", "間奏", "Cメロ", "ラスサビ", "アウトロ"];
    const name = names[this.project.markers.length] ?? `マーカー ${this.project.markers.length + 1}`;
    this.project.markers = [...this.project.markers, { beat, name }].sort((a, b) => a.beat - b.beat);
    this.renderMarkers();
    this.scheduleSave();
    this.commit();
  }

  /** The playing position moved to a beat (a marker's). */
  private seekTo(beat: number): void {
    const wasPlaying = this.playing;
    if (wasPlaying) this.pause();
    this.from = beatsToSec(beat, this.project);
    this.showPosition(this.from);
    this.roll.setPlayhead(beat);
    if (wasPlaying) this.toggle();
  }

  private showTimeSig(): void {
    this.sigNum.value = String(this.project.timeSig.num);
    this.sigDen.value = String(this.project.timeSig.den);
    this.roll.setBeatsPerBar(this.project.beatsPerBar);
  }

  /** A new time signature: the bar lines, the metronome and the bar operations follow (the notes stay where they are). */
  private setTimeSignature(num: number, den: number): void {
    setTimeSig(this.project, num, den);
    this.showTimeSig();
    this.renderTempos();
    this.refreshSeekRange(this.currentBeat());
    this.showPosition(this.from);
    if (this.playing) this.reload();
    this.scheduleSave();
    this.commit();
  }

  private addTempo(): void {
    const bpb = this.project.beatsPerBar;
    const beat = Math.floor(this.currentBeat() / bpb + 1e-9) * bpb;
    if (beat <= 0) {
      this.info.textContent = "曲の頭のテンポは BPM 欄で変えます。テンポを変えたい小節へ再生位置を動かしてから押してください(目盛りをタップ)。";
      return;
    }
    if (this.project.tempos.some((c) => Math.abs(c.beat - beat) < 1e-9)) {
      this.info.textContent = "この小節にはもうテンポ変更があります。数字を書き換えてください。";
      return;
    }
    this.setTempos([{ beat: 0, bpm: this.project.bpm }, ...this.project.tempos, { beat, bpm: tempoAt(beat, this.project) + 10 }]);
  }

  /** A new tempo list (the start's first): the playing position stays on its beat. */
  private setTempos(list: TempoChange[]): void {
    const position = this.currentBeat();
    setTempoKeepingClips(this.project, list);
    // (The clips are as long as they were: in beats, another length.)
    if (this.track.kind === "audio") this.showTrackInRoll();
    this.bpmInput.value = String(this.project.bpm);
    if (!this.playing) this.client.setTempo(this.project.bpm);
    this.onTempoChange();
    this.showFades();
    this.from = beatsToSec(position, this.project);
    this.renderTempos();
    this.reload();
    this.showPosition(this.from);
    this.scheduleSave();
    this.commit();
  }

  /** How long a material's recording is (seconds), when the page has it. */
  materialSeconds: (id: string) => number | null = () => null;

  /** The selected clips at a speed: each from its own start, its length following. */
  private setRate(rate: number): void {
    if (!this.roll.selectionSize) return;
    const to = Math.max(RATE_MIN, Math.min(RATE_MAX, rate));
    this.roll.changeNotes((n) => Object.assign(n, to === 1 ? asRecorded(n, this.project) : withRate(n, to, this.project)));
    // (Set to what it was: the field still shows what was typed.)
    this.refreshClips();
  }

  /** The clips a command is for: the selected ones, or all of them. */
  private clipsMeant(): Note[] {
    const picked = this.roll.picked.filter((n) => n.clip);
    return picked.length ? picked : this.roll.notes.filter((n) => n.clip);
  }

  private markHere(at: number): void {
    const n = this.roll.markAt(at);
    this.info.textContent = n ? "伸縮マーカーを打ちました。ドラッグすると、隣のマーカーまでが伸び縮みします。" : "そこにはマーカーを打てません(クリップの外か、すぐ近くにもうマーカーがあります)。クリップの打ちたい所を押して再生位置を置いてください。";
  }

  /** The sounds each clip plays, where its recording is there. */
  private soundsOf(clips: readonly Note[]): { clip: Note; sounds: SoundHead[] }[] {
    const fineness: Fineness = this.finenessSelect.value in FINENESS ? (this.finenessSelect.value as Fineness) : "usual";
    return clips.flatMap((clip) => {
      const r = this.recordingOf(clip.clip!.material);
      const sounds = r ? soundHeads(r.channels, r.sampleRate, clip.clip!.offset, clipEnd(clip, this.project), fineness) : [];
      return sounds.length ? [{ clip, sounds }] : [];
    });
  }

  private static readonly NO_SOUNDS = "音の頭が見つかりませんでした。「見つけ方」を「細かく」にするか、再生位置を置いて「マーカーを打つ」で打ってください。";

  /** 音の頭にマーカー. */
  private markSounds(): void {
    const found = this.soundsOf(this.clipsMeant());
    const marked = found.map(({ clip, sounds }) => markPlaces(clip, sounds.map((s) => s.at), this.project));
    const count = marked.reduce((s, n, i) => s + (n.clip!.marks?.length ?? 0) - (found[i].clip.clip!.marks?.length ?? 0), 0);
    if (count) this.roll.putClips(marked);
    this.info.textContent = count ? `${count} か所にマーカーを打ちました(音はまだ変わっていません)。ずれた所は Ctrl + ドラッグで直し、要らないものは Alt + クリック(長押し・右クリックのメニューでも)で消せます。` : found.length ? "見つけた音の頭には、もうマーカーがあります。" : RollPanel.NO_SOUNDS;
  }

  /** 音の頭で切る. */
  private cutSounds(): void {
    const found = this.soundsOf(this.clipsMeant());
    const pairs = found.map(({ clip, sounds }) => ({ was: clip, now: cutAtSounds(clip, sounds, this.project) }));
    if (pairs.length) this.roll.replaceClips(pairs);
    const count = pairs.reduce((s, p) => s + p.now.length, 0);
    this.info.textContent = pairs.length ? `${count} 個に切りました。動かすと、下の三角(拍に置く点 = 母音の頭)がグリッドに合います。` : RollPanel.NO_SOUNDS;
  }

  /** グリッドへ寄せる: markers onto their nearest lines; a clip without any by its place on the beat. */
  private clipsToGrid(): void {
    const grid = this.roll.grid;
    if (!(grid > 0)) {
      this.info.textContent = "「吸着」で、寄せる幅を選んでください。";
      return;
    }
    // (In the order they are heard; two that were apart do not fall onto one line.)
    const clips = this.clipsMeant().map((n) => ({ n, head: headBeat(n, this.project) })).sort((a, b) => a.head - b.head);
    let was = -Infinity;
    let line = -Infinity;
    const now = clips.map(({ n, head }) => {
      if (n.clip!.marks?.length) return marksToGrid(n, grid, this.project);
      const at = Math.round(head / grid) * grid;
      line = head - was < 1e-6 ? line : at <= line + 1e-6 ? line + grid : at;
      was = head;
      return movedClips([n], line - head, this.project)[0];
    });
    this.roll.putClips(now);
    this.info.textContent = now.length ? `${now.length} 個のクリップをグリッドへ寄せました。` : "クリップがありません。";
  }

  /** 母音の頭を拍に置く点に: each clip's first sound. */
  private headsToSounds(): void {
    const found = this.soundsOf(this.clipsMeant());
    this.roll.putClips(found.map(({ clip, sounds }) => ({ ...clip, clip: { ...clip.clip!, head: sounds[0].at } })));
    this.info.textContent = found.length ? "最初の音の母音の頭を、拍に置く点にしました。" : RollPanel.NO_SOUNDS;
  }

  /** The audio track's row as the selected clips are. */
  private refreshClips(): void {
    if (this.track.kind !== "audio") return;
    this.cutButton.disabled = this.roll.notes.length === 0;
    this.stretchToggle.textContent = `端のドラッグ: ${this.roll.stretchMode ? "伸縮(速さ)" : "切り詰め"}`;
    this.stretchToggle.classList.toggle("on", this.roll.stretchMode);
    this.crossfadeToggle.textContent = `重なり: ${this.track.crossfade ? "クロスフェード" : "両方鳴らす"}`;
    this.crossfadeToggle.classList.toggle("on", this.track.crossfade === true);
    const picked = this.roll.picked.filter((n) => n.clip);
    this.rateInput.disabled = this.rateReset.disabled = this.keepPitchBox.disabled = !picked.length;
    const rates = picked.map((n) => clipRate(n, this.project));
    const one = rates.length > 0 && rates.every((r) => Math.abs(r - rates[0]) < 1e-4);
    if (document.activeElement !== this.rateInput || !picked.length) this.rateInput.value = one ? String(+(rates[0] * 100).toFixed(1)) : "";
    this.keepPitchBox.checked = !picked.some((n) => n.clip!.tape);
    this.rateReset.disabled ||= picked.every((n) => !n.clip!.marks && (n.clip!.rate ?? 1) === 1);
    const sec = picked.reduce((s, n) => s + clipSec(n, this.project), 0);
    this.clipSays.textContent = picked.length ? `${picked.length === 1 ? "選んだクリップ" : `選んだ ${picked.length} 個`}: ${sec.toFixed(2)} 秒` : "クリップを押すと選べます";
  }

  /** A recording the page has just got ready: its clips' outlines can be drawn. */
  recordingReady(): void {
    if (this.track.kind === "audio") this.roll.draw();
  }

  /** Inserts, deletes or duplicates the loop range on every track (notes and lines). */
  private arrange(kind: ArrangeKind): void {
    const { start, end } = this.project.loop;
    // (No question first: it is one step to undo, and the message says so.)
    const range = this.rangeText();
    arrange(this.project, kind, start, end);
    this.afterArrange();
    this.commit();
    this.refreshButtons();
    this.info.textContent = kind === "insert" ? "空白を入れました。" : kind === "delete" ? `${range}を全トラックから削除して詰めました。「元に戻す」(Ctrl + Z)で戻せます。` : "複製しました(ループ範囲は複製した側へ移りました)。";
  }

  /** Every track changed at once: the roll shows the track afresh. */
  private afterArrange(): void {
    this.renderTempos();
    this.bpmInput.value = String(this.project.bpm);
    this.roll.setLoop(this.project.loop);
    this.showTrackInRoll();
    this.renderTracks();
    this.reload();
    this.scheduleSave();
  }

  /** The loop range in words (bars when it is on bar lines). */
  private rangeText(): string {
    const { loop } = this.project;
    const bpb = this.project.beatsPerBar;
    const onBars = loop.start % bpb === 0 && loop.end % bpb === 0;
    return onBars ? (loop.end - loop.start === bpb ? `${loop.end / bpb} 小節目` : `${loop.start / bpb + 1}〜${loop.end / bpb} 小節`) : `${+(loop.start + 1).toFixed(2)}〜${+loop.end.toFixed(2)} 拍目`;
  }

  private selectTrack(index: number): void {
    if (index === this.selected || !this.project.tracks[index]) return;
    this.selected = index;
    this.showTrackInRoll();
    [...this.trackList.children].forEach((row, i) => row.classList.toggle("selected", i === index));
    [...this.mixStrips.children].forEach((strip, i) => strip.classList.toggle("selected", i === index));
    this.renderPads();
    this.showRoot();
    this.refreshButtons();
    this.onTrackChange();
  }

  /** A new track playing a cut (the 素材 side's 「この音源でトラックを作る」), selected. */
  addTrackWith(instrument: string, name: string): void {
    this.addTrack("melodic", instrument, name);
  }

  private addTrack(kind: Track["kind"] = "melodic", instrument: string | null = this.editedInstrument, trackName?: string): void {
    const count = (k: Track["kind"]) => this.project.tracks.filter((x) => x.kind === k).length + 1;
    const name = trackName ?? (kind === "drum" ? `ドラム ${count("drum")}` : kind === "audio" ? `音声 ${count("audio")}` : `トラック ${this.project.tracks.length + 1}`);
    const t =
      kind === "drum"
        ? newDrumTrack(name)
        : kind === "audio"
          ? newAudioTrack(name)
          : newTrack(name, instrument);
    this.project.tracks.push(t);
    this.selected = this.project.tracks.length - 1;
    this.showTrackInRoll();
    this.reload();
    this.renderTracks();
    this.showRoot();
    this.refreshButtons();
    this.onTrackChange();
    this.scheduleSave();
    this.commit();
  }

  /** The selected track's notes all moved up or down (a melodic track: its key, or an octave). */
  private transposeTrack(semitones: number): void {
    const t = this.track;
    if (t.kind !== "melodic" || !t.notes.length) return;
    const out = t.notes.some((n) => n.pitch + semitones < 0 || n.pitch + semitones > 127);
    t.notes = t.notes.map((n) => ({ ...n, pitch: clampPitch(n.pitch + semitones) }));
    this.showTrackInRoll();
    this.reload();
    this.renderTracks();
    this.scheduleSave();
    this.commit();
    const what = Math.abs(semitones) === 12 ? "1 オクターブ" : `${Math.abs(semitones)} 半音`;
    this.info.textContent = `「${t.name}」を${what}${semitones > 0 ? "上げ" : "下げ"}ました。${out ? "(鍵盤の端を超える音は端で止めました)" : ""}`;
  }

  /** A copy of the selected track (notes, effects, mixer, lines), right after it. */
  private duplicateTrack(): void {
    const t = this.track;
    const copy: Track = { ...structuredClone(t), id: newTrackId(), name: `${t.name} のコピー`.slice(0, 30), notes: t.notes.map((n) => ({ ...structuredClone(n), id: newId() })), solo: false };
    this.project.tracks.splice(this.selected + 1, 0, copy);
    this.selected++;
    this.showTrackInRoll();
    this.reload();
    this.renderTracks();
    this.showRoot();
    this.refreshButtons();
    this.onTrackChange();
    this.scheduleSave();
    this.commit();
  }

  private removeTrack(index: number): void {
    if (this.project.tracks.length < 2) return;
    const t = this.project.tracks[index];
    this.project.tracks.splice(index, 1);
    this.selected = Math.min(this.selected > index ? this.selected - 1 : this.selected, this.project.tracks.length - 1);
    this.showTrackInRoll();
    this.reload();
    this.renderTracks();
    this.showRoot();
    this.onTrackChange();
    this.scheduleSave();
    this.commit();
    // (No question first: it is one step to undo, and the message says so.)
    this.info.textContent = `トラック「${t.name}」${t.notes.length ? `(音符 ${t.notes.length} 個)` : ""}を消しました。「元に戻す」(Ctrl + Z)で戻せます。`;
  }

  /** Volume, pan, mute, solo of a track: heard at once, kept. */
  private mix(t: Track, change: (t: Track) => void): void {
    change(t);
    this.syncMix(t);
    this.client.setTrackMix(t.id, this.mixOf(t));
    this.scheduleSave();
    this.commitSoon();
    this.refreshUndo();
  }

  /**
   * A track's mute, solo, volume (dB, with its meter) and pan, for one place — its 曲 row, or (vertical) its ミックス
   * strip — linked with the other place's (syncMix).
   */
  private mixControlsFor(t: Track, vertical = false) {
    const mute = button("M", `small toggle${t.mute ? " on" : ""}`, () => this.mix(t, (x) => (x.mute = !x.mute)), "ミュート");
    // (A drum track is soloed by the kit's solo too — design.md 88: its S shows it, and takes that solo off.)
    const kitSolo = () => t.kind === "drum" && !!this.project.kit.solo?.length;
    const solo = button(
      "S",
      `small toggle${soloOf(this.project, t) ? " on" : ""}`,
      () => {
        if (!kitSolo()) return this.mix(t, (x) => (x.solo = !x.solo));
        t.solo = false;
        this.updateKit((k) => delete k.solo);
      },
      kitSolo() ? "ソロ(ドラムキットで楽器をソロにしています。押すと、その楽器のソロを解除します)" : "ソロ",
    );
    // The volume in dB (0 dB = as it is, up to +6, the bottom = silent).
    const volume = el("input", { type: "range", min: String(FADER_FLOOR_DB), max: "6", step: "0.1", value: String(gainToDb(t.gain)), ariaLabel: `${t.name}の音量(dB)`, className: vertical ? "vertical-fader" : "" });
    volume.addEventListener("input", () => this.mix(t, (x) => (x.gain = dbToGain(Number(volume.value)))));
    volume.addEventListener("dblclick", () => this.mix(t, (x) => (x.gain = 1)));
    const volumeText = el("span", { className: "fine num fader-db", textContent: dbText(gainToDb(t.gain)) });
    const meterFill = el("span", { className: "meter-fill" });
    const pan = el("input", { type: "range", min: "-1", max: "1", step: "0.05", value: String(t.pan), ariaLabel: `${t.name}のパン` });
    pan.addEventListener("input", () => this.mix(t, (x) => (x.pan = Number(pan.value))));
    pan.addEventListener("dblclick", () => this.mix(t, (x) => (x.pan = 0)));
    const meter = this.trackMeters.get(t.id) ?? { fills: [], db: -Infinity };
    meter.fills.push(meterFill);
    this.trackMeters.set(t.id, meter);
    const links = this.mixLinks.get(t.id) ?? { mutes: [], solos: [], volumes: [], texts: [], pans: [] };
    links.mutes.push(mute);
    links.solos.push(solo);
    links.volumes.push(volume);
    links.texts.push(volumeText);
    links.pans.push(pan);
    this.mixLinks.set(t.id, links);
    return { mute, solo, volume, volumeText, meterFill, pan };
  }

  /** A track's mix as it now is, in every place it is shown (the one being dragged is left alone). */
  private syncMix(t: Track): void {
    const links = this.mixLinks.get(t.id);
    if (!links) return;
    for (const b of links.mutes) b.classList.toggle("on", t.mute);
    for (const b of links.solos) b.classList.toggle("on", soloOf(this.project, t));
    const db = gainToDb(t.gain);
    for (const v of links.volumes) if (document.activeElement !== v || Math.abs(Number(v.value) - db) > 0.05) v.value = String(db);
    for (const x of links.texts) x.textContent = dbText(db);
    for (const p of links.pans) if (document.activeElement !== p || Math.abs(Number(p.value) - t.pan) > 0.01) p.value = String(t.pan);
  }

  /** What a track plays, in a few words (under its name in the ミックス view). */
  private playsLabel(t: Track): string {
    if (t.kind === "drum") return "ドラムキット";
    if (t.kind === "audio") return "音声";
    if (t.instrument === BACKING) return "簡易シンセ";
    if (t.instrument === CHOP) return `音階セット(${cutsOf(t).length} 音源)`;
    return this.options.find((o) => o.id === t.instrument)?.label ?? "(音源なし)";
  }

  /** Each track's role: set by hand (the ミックス strip) or worked out from its notes. */
  roles(): Role[] {
    return trackRoles(this.project.tracks).map((r) => r.role);
  }

  /** A melodic track's role, chosen by hand: 自動 (what it would be worked out as, shown) or one of the parts. */
  private roleSelect(t: Track, now: Role): HTMLElement {
    if (t.kind !== "melodic") return el("span", { className: "fine mix-role", textContent: ROLE_NAMES[now] });
    const i = this.project.tracks.indexOf(t);
    const worked = t.role ? trackRoles(this.project.tracks.map((x) => (x === t ? { ...x, role: null } : x)))[i].role : now;
    const parts: Role[] = ["lead", "bass", "chords", "backing", "harmony"];
    const select = el("select", { className: "mix-role", ariaLabel: "トラックの役割", title: "自動の音量・EQ・サイドチェーン・残響が使う役割。「自動」は音符から判定します" }, [
      el("option", { value: "", textContent: `自動(${ROLE_NAMES[worked]})` }),
      ...parts.map((r) => el("option", { value: r, textContent: ROLE_NAMES[r] })),
      el("option", { value: "bass-main", textContent: "ベース(メイン)" }),
    ]);
    select.value = t.main && t.role === "bass" ? "bass-main" : (t.role ?? "");
    select.addEventListener("change", () => {
      // ベース(メイン): the bass, and the one that takes the largest share of the bass's level.
      t.main = select.value === "bass-main";
      t.role = (t.main ? "bass" : select.value || null) as Role | null;
      this.scheduleSave();
      this.commit();
      // (Another track's worked-out role may change with it: a lead set by hand.)
      this.refreshAims();
      this.renderMix();
    });
    return select;
  }

  /** With ドラムも整える off, a drum track is not the song's automatic mixing's to change (design.md 115). */
  private holdsDrum(t: Track, role: Role): boolean {
    return !this.project.drumsAuto && (t.kind === "drum" || role === "drum");
  }

  /** What ドラムを整える changes (design.md 115): the kit's sounds, and the drum tracks' volume and effects. */
  drumState(): { slots: Kit["slots"]; base: Kit["base"]; tracks: { id: string; gain: number; fx: FxSettings }[] } {
    const roles = this.roles();
    const { slots, base } = this.project.kit;
    return structuredClone({ slots, base, tracks: this.project.tracks.filter((t, i) => t.kind === "drum" || roles[i] === "drum").map((t) => ({ id: t.id, gain: t.gain, fx: t.fx })) });
  }

  /** The drums as they were (整える前) or came out (整えたあと). */
  setDrumState(state: ReturnType<RollPanel["drumState"]>): void {
    const { slots, base, tracks } = structuredClone(state);
    for (const was of tracks) {
      const t = this.project.tracks.find((x) => x.id === was.id);
      if (!t) continue;
      t.gain = was.gain;
      t.fx = was.fx;
      this.client.setTrackMix(t.id, this.mixOf(t));
    }
    this.updateKit((k) => {
      k.slots = slots;
      if (base) k.base = base;
      else delete k.base;
    });
    this.renderMix();
    this.onTrackChange();
    this.onLiveChange();
    this.commit();
  }

  /** New gains from 音量を合わせる (null: left), applied as one step to undo. */
  applyGains(gains: readonly (number | null)[], reference: number, loweredDb = 0, measured: readonly Track[] = this.project.tracks): void {
    let moved = 0;
    measured.forEach((was, i) => {
      const g = gains[i];
      // (The track that was measured, wherever it stands now — gone, or its fader moved meanwhile: left.)
      const t = this.project.tracks.find((x) => x.id === was.id);
      if (!t || t.gain !== was.gain) return;
      if (g === null || g === undefined || Math.abs(20 * Math.log10(Math.max(1e-6, g) / Math.max(1e-6, t.gain))) < 0.1) return;
      t.gain = g;
      this.syncMix(t);
      this.client.setTrackMix(t.id, this.mixOf(t));
      moved++;
    });
    this.scheduleSave();
    this.commit();
    const ref = measured[reference];
    this.info.textContent = moved
      ? `${moved} 本のトラックの音量を、「${ref?.name ?? "?"}」(基準)に対する役割ごとの目安に合わせました。${loweredDb > 0.05 ? `音量の上限まで上げても届かないトラックがあったので、基準も含めて全体を ${loweredDb.toFixed(1)} dB 下げてあります(足りない分はマスターや書き出しの音量で)。` : "基準は動かしていません。"}「元に戻す」で戻せます。`
      : "音量を動かすトラックはありませんでした(測れる音のあるトラックがないか、すでに目安どおりです)。";
  }

  /**
   * New effects for some tracks (null: left), applied as one step to undo, and what was done said. `measured`: the
   * tracks as they were when this was worked out — each is found by its id, and only what was worked out is changed
   * on it: a knob turned while the song was being measured stays as it was turned.
   */
  /** (`gains`: volumes that go with the effects — both go in, or, with the fader or one of those effects moved meanwhile, neither.) */
  applyTrackFx(fxs: readonly (FxSettings | null)[], message: string, measured: readonly Track[] = this.project.tracks, gains: readonly (number | null)[] = []): void {
    measured.forEach((was, i) => {
      const fx = fxs[i];
      const t = this.project.tracks.find((x) => x.id === was.id);
      if (!fx || !t) return;
      const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
      const next = { ...t.fx } as Record<keyof FxSettings, unknown>;
      const changes = (Object.keys(fx) as (keyof FxSettings)[]).filter((k) => !same(fx[k], was.fx[k]));
      const gain = gains[i] ?? null;
      if (gain !== null && (t.gain !== was.gain || changes.some((k) => !same(t.fx[k], was.fx[k])))) return;
      for (const k of changes) if (same(t.fx[k], was.fx[k])) next[k] = fx[k];
      t.fx = next as FxSettings;
      if (gain !== null && gain !== t.gain) {
        t.gain = gain;
        this.syncMix(t);
      }
      this.client.setTrackMix(t.id, this.mixOf(t));
    });
    this.renderTracks();
    this.renderMix();
    this.onTrackChange();
    this.onLiveChange();
    this.scheduleSave();
    this.commit();
    this.info.textContent = message;
  }

  /**
   * One kind of automatic effect over the tracks: where `want` gives one, it goes in (over an earlier automatic one,
   * or where there was none); where it gives none, an earlier automatic one comes out; one set by hand is kept.
   * The new effects (null: left), and the counts.
   */
  /**
   * (`own`: 自分で入れた FX も整える — a hand-set one is changed too: where none is wanted it goes, otherwise
   * `own` says what it becomes; counted in `tidied`.)
   */
  private autoEffect<K extends "duck" | "reverb">(
    kind: K,
    want: (t: Track, i: number) => FxSettings[K] | null,
    label: (t: Track, fx: FxSettings[K]) => string,
    own?: (t: Track, next: FxSettings[K]) => FxSettings[K],
  ) {
    const bpm = this.project.bpm;
    let kept = 0;
    let removed = 0;
    let tidied = 0;
    const done: string[] = [];
    const roles = this.roles();
    const fxs = this.project.tracks.map((t, i) => {
      if (this.holdsDrum(t, roles[i])) return null;
      const next = t.notes.length ? want(t, i) : null;
      const mine = madeByAuto(t.fx, kind, bpm);
      if (!mine && own) {
        const fx = structuredClone(t.fx);
        fx[kind] = next ? own(t, next) : { ...fx[kind], on: false };
        if (JSON.stringify(fx[kind]) === JSON.stringify(t.fx[kind])) return null;
        tidied++;
        return fx;
      }
      if (!mine) {
        if (next) kept++;
        return null;
      }
      const fx = structuredClone(t.fx);
      if (next) {
        fx[kind] = next;
        done.push(label(t, next));
        return fx;
      }
      if (!t.fx[kind].on) return null;
      fx[kind] = { ...fx[kind], on: false };
      delete fx[kind].auto;
      removed++;
      return fx;
    });
    return { fxs, done, kept, removed, tidied };
  }

  /** キックに合わせて沈める: the bass and the held accompaniment duck to the drum tracks' kick. */
  autoDuck(tidy = false): void {
    const hasKick = this.project.tracks.some((t) => t.kind === "drum" && t.notes.some((n) => KICK_KEYS.includes(n.pitch)));
    if (!hasKick) {
      this.info.textContent = "キック(ドラムトラックの 35・36 番の音符)がないので、沈めるきっかけがありません。";
      return;
    }
    const roles = this.roles();
    const { fxs, done, kept, removed, tidied } = this.autoEffect(
      "duck",
      (t, i) => kickDuck(roles[i], this.project.bpm, t.fx.duck, medianLength(t.notes)),
      (t, d) => `「${t.name}」${d.depthDb} dB・${d.releaseMs} ms で戻る`,
      tidy ? (_t, next) => next : undefined,
    );
    const notes = `${removed ? `前に自動で入れたサイドチェーンを ${removed} 本から外しました。` : ""}${tidied ? `自分で入れていたサイドチェーン ${tidied} 本を整えました。` : ""}${kept ? `サイドチェーンを自分で入れていた ${kept} 本はそのままです。` : ""}`;
    this.applyTrackFx(
      fxs,
      done.length
        ? `キックで沈むサイドチェーンを入れました: ${done.join("、")}。${notes}「元に戻す」で戻せます。`
        : `沈めるトラック(ベースと、音を伸ばす和音・伴奏・ハモリ)がありませんでした。${notes}`,
    );
  }

  /** 残響を付ける: a room on each track by its part and the tempo. */
  autoRooms(tidy = false): void {
    const roles = this.roles();
    const { fxs, done, kept, removed, tidied } = this.autoEffect(
      "reverb",
      (t, i) => roomFor(roles[i], this.project.bpm, t.fx.reverb, medianLength(t.notes)),
      (t, r) => `「${t.name}」${Math.round(r.mix * 100)}%`,
      // (A room set by hand keeps its size, darkness and pre-delay — its character — and takes the part's amount.)
      tidy ? (t, next) => ({ ...t.fx.reverb, mix: next.mix }) : undefined,
    );
    const notes = `${removed ? `前に自動で入れたリバーブを ${removed} 本から外しました。` : ""}${tidied ? `自分で入れていたリバーブ ${tidied} 本の量を整えました(要らないパートからは外しました)。` : ""}${kept ? `リバーブを自分で入れていた ${kept} 本はそのままです。` : ""}`;
    this.applyTrackFx(
      fxs,
      done.length
        ? `リバーブを入れました(かかる量): ${done.join("、")}。長さはテンポに合わせました。${notes}「元に戻す」で戻せます。`
        : `残響を付けるトラック(メロディ・和音・伴奏・ハモリのうち、16 分音符より長い音が中心のもの)がありませんでした。${notes}`,
    );
  }

  /**
   * 自分で入れた FX も整える, the rest: on a bass, what widens or smears it (chorus, stereo width, auto-pan, delay,
   * reverb) off — the lows in the middle, mono and dry; elsewhere a delay over 30% brought to 30%.
   */
  tidyOwnEffects(): void {
    const roles = this.roles();
    const said: string[] = [];
    const fxs = this.project.tracks.map((t, i) => {
      if (this.holdsDrum(t, roles[i])) return null;
      const fx = structuredClone(t.fx);
      const off: string[] = [];
      if (roles[i] === "bass") {
        for (const [k, name] of [["chorus", "コーラス"], ["width", "ステレオ幅"], ["pan", "オートパン"], ["delay", "ディレイ"], ["reverb", "リバーブ"]] as const) {
          if (fx[k].on) {
            // (In place: the group is a copy already, and TypeScript cannot pair a union key with its value.)
            fx[k].on = false;
            off.push(name);
          }
        }
      } else if (fx.delay.on && fx.delay.mix > 0.3) {
        fx.delay = { ...fx.delay, mix: 0.3 };
        off.push("ディレイを 30% に");
      }
      if (!off.length) return null;
      said.push(`「${t.name}」${off.join("・")}${roles[i] === "bass" ? "をオフ" : ""}`);
      return fx;
    });
    this.applyTrackFx(fxs, said.length ? `FX を整えました: ${said.join("、")}。「元に戻す」で戻せます。` : "ベースの広がり系 FX や、大きすぎるディレイはありませんでした。");
  }

  /** パンを自動で広げる: the chords and accompaniment out to the sides, the rest in the middle (tracks with a pan line left alone). */
  /** (`centredOnly`: まとめて自動ミックス — only the tracks still in the middle move, a pan set by hand stays.) */
  spreadPans(centredOnly = false): void {
    const pans = spreadPans(this.project.tracks);
    let moved = 0;
    this.project.tracks.forEach((t, i) => {
      const p = pans[i];
      if (p === null || t.panAuto.length || Math.abs(t.pan - p) < 1e-6 || (centredOnly && Math.abs(t.pan) > 1e-6)) return;
      t.pan = p;
      this.syncMix(t);
      this.client.setTrackMix(t.id, this.mixOf(t));
      moved++;
    });
    this.scheduleSave();
    this.commit();
    this.info.textContent = moved
      ? `${moved} 本のトラックのパンを動かしました(ドラム・ベース・メロディは中央、和音と伴奏を左右へ)。「元に戻す」(Ctrl + Z)で戻せます。`
      : "動かすトラックはありませんでした(左右に振る和音・伴奏のトラックがないか、すでにその位置です)。";
  }

  /**
   * 場面の強弱を付ける (design.md 43, 86): the master volume line drawn from the arrangement — the thin scenes (few
   * tracks sounding) down by up to the song's 強弱, the full ones as they are. By its own button it replaces the
   * line there is; in まとめて自動ミックス (`keepOwn`) a line the user drew, or changed, is left. "off" takes the
   * line it drew away. Nothing changes (and no step to undo is made) when the line is already what it would draw.
   */
  async autoDynamics(keepOwn = false): Promise<void> {
    let p = this.project;
    let mine = p.masterAutoScenes && p.masterAuto.length > 0;
    /** A line of the user's own that is to stay. */
    const ownStays = () => {
      if (!keepOwn || !p.masterAuto.length || mine) return false;
      this.info.textContent = "マスター音量の線は自分で引いてあるので、そのままにしました(自動の線に置き換えるには「場面の強弱を付ける」を押します)。";
      return true;
    };
    const set = (line: BeatPoint[]) => {
      p.masterAuto = line;
      p.masterAutoScenes = line.length > 0;
      this.sendMasterAuto();
      this.showLane();
      this.scheduleSave();
      this.commit();
    };
    if (ownStays()) return;
    if (p.dynamics === "off") {
      if (mine) set([]);
      this.info.textContent = `「強弱」が「なし」なので、マスター音量の線は引いていません${mine ? "(前に自動で引いた線を消しました)" : ""}。`;
      return;
    }
    const soloing = p.tracks.some((t) => soloOf(p, t));
    const heard = p.tracks.filter((t) => t.notes.length && !t.mute && (!soloing || soloOf(p, t)));
    const drawn = scenes(barThickness(heard.map((t) => t.notes), p.beatsPerBar), DYNAMICS_DB[p.dynamics]);
    // (A scene the arrangement already makes quieter is brought down only by what is missing.)
    const lufs = drawn.some((s) => s.db < 0) ? await this.onMeasureScenes(drawn) : null;
    if (lufs === "busy") {
      this.info.textContent = "ほかの書き出しや計測の途中です。終わってからもう一度押してください。";
      return;
    }
    // (The song as it is by now: a line may have been drawn, or undone, while it was measured.)
    p = this.project;
    mine = p.masterAutoScenes && p.masterAuto.length > 0;
    if (ownStays()) return;
    const list = lufs ? easeScenes(drawn, lufs) : drawn;
    const wanted = drawn.reduce((n, s) => n + (s.db < 0 ? 1 : 0), 0);
    const eased = lufs !== null && JSON.stringify(list.map((s) => [s.from, s.db])) !== JSON.stringify(drawn.map((s) => [s.from, s.db]));
    const easedSays = eased ? "音数が減ってもとから静かになっている場面は、そのぶん浅くするか、下げずに残しました。" : "";
    const line = sceneLine(list, p.beatsPerBar);
    if (!line.length) {
      if (mine && heard.length) set([]);
      if (wanted) {
        this.info.textContent = `薄い場面が ${wanted} か所ありますが、音数が減ってもとから十分に静かなので、線は引きませんでした${mine ? "(前に自動で引いた線は消しました)" : ""}。`;
        return;
      }
      this.info.textContent = heard.length
        ? `場面ごとの厚み(鳴っているトラックの数)にほとんど差がないので、線は引きませんでした${mine ? "(前に自動で引いた線は消しました)" : ""}。強弱を付けるには、静かにしたい場面でトラックを休ませるか、曲の画面の下の欄「マスター音量の線」を手で引いてください。`
        : "測れるトラック(音符があり、ミュートしていないもの)がありません。";
      return;
    }
    const down = list.filter((s) => s.db < 0);
    const said = down.slice(0, 6).map((s) => `${s.from + 1}〜${s.to} 小節 ${s.db.toFixed(1).replace("-", "−")} dB`);
    const what = `${said.join("、")}${down.length > said.length ? " ほか" : ""}`;
    if (mine && JSON.stringify(p.masterAuto) === JSON.stringify(line)) {
      this.info.textContent = `マスター音量の線は、前に自動で引いたままです(薄い場面 ${down.length} か所: ${what})。${easedSays}`;
      return;
    }
    const had = p.masterAuto.length > 0;
    set(line);
    this.info.textContent = `曲を ${list.length} つの場面に分け、薄い場面 ${down.length} か所を下げるマスター音量の線を引きました(${what})。${easedSays}${had ? "前のマスター音量の線は置き換えました。" : ""}曲の画面の下の欄を「マスター音量の線」にすると見えて、手で直せます。深さは設定の「強弱」で変えられます。「元に戻す」(Ctrl + Z)で戻せます。`;
  }

  /** トラック名を自動で付ける: the nameless tracks named by what they play. */
  nameTracks(): void {
    const names = autoNames(this.project.tracks);
    let named = 0;
    this.project.tracks.forEach((t, i) => {
      const n = names[i];
      if (!n || n === t.name) return;
      t.name = n;
      named++;
    });
    this.renderTracks();
    this.onTrackChange();
    this.scheduleSave();
    this.commit();
    this.info.textContent = named ? `${named} 本のトラックに名前を付けました。「元に戻す」で戻せます。` : "名前のないトラック(「MIDI Out #3」のような名前)はありませんでした。";
  }

  /** A line under the 音域のバランス button (progress, or why nothing was done). */
  balanceSays(text: string): void {
    this.balanceStatus.textContent = text;
  }

  /** The master's compressor switched off (one step to undo); false when it was off already. */
  masterCompressorOff(): boolean {
    if (!this.project.masterFx.compressor.on) return false;
    this.updateMasterFx((fx) => {
      fx.compressor = { ...fx.compressor, on: false };
    });
    this.onTrackChange();
    return true;
  }

  /** 広がりを寄せる: the master's ステレオ幅 set (one step to undo; null: wide enough, taken off if it was on; 0: as good as mono). */
  applyWidth(side: number | null, sideDb: number, target: number, fromHz: number): void {
    const f = (db: number) => (Number.isFinite(db) ? `${db.toFixed(1).replace("-", "−")} dB` : "なし");
    const on = this.project.masterFx.width.on;
    if (side === 0) {
      this.info.textContent = `曲がほぼモノラルです(中高域の横の成分 ${f(sideDb)})。ステレオ幅では広がらないので、「パンを広げる」で和音・伴奏を左右に振ってください。`;
      return;
    }
    if (side === null) {
      if (on)
        this.updateMasterFx((fx) => {
          fx.width = { ...fx.width, on: false };
        });
      this.info.textContent = `広がりは十分です(中高域の横の成分 ${f(sideDb)}、目安 ${f(target)})。${on ? "マスターのステレオ幅を外しました。" : "何も変えていません。"}`;
      return;
    }
    this.updateMasterFx((fx) => {
      fx.width = { on: true, side, midDb: 0, fromHz };
    });
    this.onTrackChange();
    this.info.textContent = `マスターの「ステレオ幅」を ${Math.round(side * 100)}%(${fromHz} Hz から上だけ。低音は真ん中のまま)にしました(中高域の横の成分 ${f(sideDb)} → 約 ${f(sideDb + 20 * Math.log10(side))}、目安 ${f(target)})。「元に戻す」(Ctrl + Z)で戻せます。`;
  }

  /** 高音を足す: the master's エア at this amount (one step to undo; 0: none, one it had put in taken off), and why. */
  applyAir(amount: number, from: number, to: number | null): void {
    const f = (db: number) => `${db >= 0 ? "+" : "−"}${Math.abs(db).toFixed(1)} dB`;
    const now = this.project.masterFx.air;
    if (!amount) {
      const had = now.on && !!now.auto;
      if (had) {
        this.updateMasterFx((fx) => {
          fx.air = { on: false, amount: DEFAULT_FX.air.amount };
        }, true);
        this.onTrackChange();
      }
      this.info.textContent = `${from >= -AIR_FROM_DB ? `8 kHz より上は目安の範囲です(${f(from)})。` : `8 kHz より上は目安より少なめ(${f(from)})ですが、エアでは良くならないので入れていません。`}${had ? "前に自動で入れたマスターのエアは外しました。" : ""}`;
      return;
    }
    if (!(now.on && now.auto && now.amount === amount)) {
      this.updateMasterFx((fx) => {
        fx.air = { on: true, auto: true, amount };
      }, true);
      this.onTrackChange();
    }
    this.info.textContent = `マスターの「エア」を ${Math.round(amount * 100)}% で入れました(8 kHz より上、目安との差 ${f(from)}${to === null ? "" : ` → ${f(to)}`})。声のサ行が耳に痛いときは、マスターの FX の「エア」の量を下げてください。「元に戻す」(Ctrl + Z)で戻せます。`;
  }

  /**
   * マスターを仕上げる: the transient, the compressor and the saturation worked out for the song set on the master (one
   * step to undo). `set`: the groups it decided — one it found nothing for comes off, but for the user's own
   * (keptOwn); `was`: the master as measured — a group changed by hand meanwhile stays.
   */
  applyShape(shape: ShapeResult | null, set: readonly Shaper[], was: FxSettings): void {
    if (!shape) {
      this.info.textContent = "曲に音がありませんでした(ミュートやソロも確かめてください)。";
      return;
    }
    const now = this.project.masterFx;
    const free = set.filter((g) => JSON.stringify(now[g]) === JSON.stringify(was[g]));
    const taken: string[] = [];
    this.updateMasterFx((fx) => {
      for (const g of free) {
        const found = shape[g]?.settings;
        if (found) (fx as unknown as Record<string, unknown>)[g] = { ...found };
        else if (fx[g].on && !keptOwn(was, g)) {
          (fx as unknown as Record<string, unknown>)[g] = { ...DEFAULT_FX[g] };
          taken.push(FINISH_NAMES[g]);
        }
      }
    }, true);
    this.onTrackChange();
    const f = (db: number) => `${db.toFixed(1).replace("-", "−")} dB`;
    const said: string[] = [];
    const { transient: t, compressor: c, saturation: s } = shape;
    if (free.includes("transient")) said.push(t ? `トランジェント: アタック +${t.settings.attackDb} dB(立ち上がりの鋭さ ${f(t.from)} → ${f(t.to)})` : shape.attackDb >= HITS_DB ? `トランジェント: 立ち上がりはもう十分鋭い(${f(shape.attackDb)})ので、入れていません` : "トランジェント: 伸ばす音が中心で効かないので、入れていません");
    if (free.includes("compressor")) said.push(c ? `コンプ: ${c.settings.ratio}:1 で平均 ${f(c.reductionDb)} 抑え、そのぶん持ち上げ(音量のばらつき ${f(c.from)} → ${f(c.to)})` : shape.evenDb <= EVEN_DB ? `コンプ: 音量はもうそろっている(ばらつき ${f(shape.evenDb)})ので、入れていません` : "コンプ: かけるとピークばかり目立つので、入れていません");
    if (free.includes("saturation") && s) said.push(`サチュレーション(真空管): ${Math.round(s.settings.mix * 100)}% 混ぜる(歪みはもとの音の ${f(s.distortionDb)})`);
    const kept = SHAPERS.filter((g) => !free.includes(g) || (!shape[g] && keptOwn(was, g))).map((g) => FINISH_NAMES[g]);
    this.info.textContent = `マスターを仕上げました。${said.join("。")}。${kept.length ? `自分で入れてある${kept.join("・")}はそのままです。` : ""}${taken.length ? `${taken.join("・")}は外しました。` : ""}「元に戻す」(Ctrl + Z)で戻せます。`;
  }

  /** …and its limiter ("over": the song stands too far over full scale for one). */
  applyLimiter(limit: LimitResult | "over" | null, was: FxSettings["limiter"]): void {
    const now = this.project.masterFx.limiter;
    if (JSON.stringify(now) !== JSON.stringify(was)) {
      this.info.textContent = "測っているあいだにマスターのリミッターが変わったので、そのままにしました。";
      return;
    }
    if (limit === null || limit === "over") {
      if (now.on && now.auto) {
        this.updateMasterFx((fx) => (fx.limiter = { ...DEFAULT_FX.limiter }), true);
        this.onTrackChange();
      }
      this.info.textContent = limit === null ? "曲に音がありませんでした(ミュートやソロも確かめてください)。" : "曲の音量が大きすぎて、リミッターだけでは潰れてしまうので、入れていません。「音量を合わせる」でトラックの音量を整えてから、もう一度押してください。";
      return;
    }
    this.updateMasterFx((fx) => (fx.limiter = { ...limit.settings }), true);
    this.onTrackChange();
    const f = (db: number) => db.toFixed(1);
    this.info.textContent = `リミッター: +${f(limit.settings.gainDb)} dB 持ち上げ、上限 ${limit.settings.ceilingDb.toFixed(1).replace("-", "−")} dB(抑えるのは最大 ${f(limit.reductionDb)} dB、ピークと聞こえの大きさの差 ${f(limit.beforePlr)} → ${f(limit.afterPlr)} dB)。${limit.settings.gainDb >= 1 ? "再生の音が大きくなるので、聴き比べるときは音量をそろえてください。" : ""}`;
  }

  /** 仕上げ: なし — what マスターを仕上げる had put on comes off (one step to undo). */
  takeFinishOff(): void {
    const mine = [...SHAPERS, "limiter" as const].filter((g) => this.project.masterFx[g].on && this.project.masterFx[g].auto);
    if (mine.length) {
      this.updateMasterFx((fx) => {
        for (const g of mine) (fx as unknown as Record<string, unknown>)[g] = { ...DEFAULT_FX[g] };
      }, true);
      this.onTrackChange();
    }
    this.info.textContent = `「仕上げ」が「なし」なので、マスターの仕上げは入れていません。${mine.length ? `前に自動で入れた${mine.map((g) => FINISH_NAMES[g]).join("・")}は外しました。` : ""}`;
  }

  /** 密度を上げる: the measured rounding set on the master (one step to undo), or why nothing was set. */
  applyDensity(rounding: Rounding | null, plr: number | null, target: number): void {
    if (!rounding) {
      if (plr === null) {
        this.info.textContent = "曲に音がありませんでした(ミュートやソロも確かめてください)。";
        return;
      }
      // (Measured without the rounding there is: one this step put in is not wanted any more; one of the user's own is said.)
      const { on, auto } = this.project.masterFx.clip;
      if (on && auto) {
        this.updateMasterFx((fx) => {
          fx.clip = { on: false, thresholdDb: fx.clip.thresholdDb };
        }, true);
        this.onTrackChange();
      }
      this.info.textContent = `ピークと聞こえの大きさの差は${on ? "、丸めなくても" : "すでに"} ${plr.toFixed(1)} dB で、目安(${target} dB)以内です。${!on ? "丸める必要はありませんでした。" : auto ? "前に自動で入れた「ピークを丸める」は外しました。" : "マスターの「ピークを丸める」は今も入っているので、要らなければマスターの FX で切ってください。"}`;
      return;
    }
    this.updateMasterFx((fx) => {
      fx.clip = { on: true, auto: true, thresholdDb: rounding.thresholdDb };
    }, true);
    this.onTrackChange();
    this.info.textContent = `マスターの「ピークを丸める」を ${rounding.thresholdDb.toFixed(1).replace("-", "−")} dBFS(いちばん高いピークの ${rounding.underPeakDb.toFixed(1)} dB 下)に入れました。ピークと聞こえの大きさの差: ${rounding.beforePlr.toFixed(1)} → ${rounding.afterPlr.toFixed(1)} dB${rounding.afterPlr > target + 0.3 ? `(目安の ${target} dB には届いていません。これ以上は歪みが聞こえやすいので止めています)` : ""}。${this.project.masterAuto.length ? "マスター音量の線(場面の強弱)がある曲なので、書き出した曲全体で測ると差はこれより大きく出ます(線が薄い場面を下げるぶん。この数字は線をかける前のものです)。" : ""}再生して、ドラムの頭が潰れて聞こえたらマスターの FX で高さを上げてください。「元に戻す」(Ctrl + Z)で戻せます。`;
  }

  /** The fitted master EQ applied (one step to undo), what it did said, and the chart drawn. */
  applyBalance(result: BalanceResult, style: BalanceChoice, nearest?: BalanceStyle): void {
    this.updateMasterFx((fx) => {
      fx.eq = result.eq;
    });
    this.onTrackChange();
    const e = result.eq;
    const signed = (db: number) => (db === 0 ? "±0" : `${db > 0 ? "+" : "−"}${Math.abs(db).toFixed(1)}`);
    const hz = (v: number) => (v >= 1000 ? `${+(v / 1000).toFixed(1)} kHz` : `${Math.round(v)} Hz`);
    const toward = style === "reference" ? `参照曲「${this.reference?.name ?? ""}」` : `「${BALANCE_STYLES[style]}」`;
    // (Which style the song is nearest to as it is: said when another was chosen.)
    const hint = nearest && style !== "reference" && nearest !== style ? `この曲にいま一番近い目安は「${BALANCE_STYLES[nearest]}」です。` : "";
    this.balanceStatus.textContent = `${toward}に寄せて、マスター EQ を ローカット ${hz(e.lowCutHz)}${e.lowCutHz > 30 && LOW_CUT_HZ.includes(e.lowCutHz) ? "(40 Hz より下が目安より多いので上げました)" : ""}・低音(${hz(e.lowHz)} 以下)${signed(e.lowDb)} dB・中音(${hz(e.midHz)})${signed(e.midDb)} dB${(e.mid2Db ?? 0) !== 0 ? `・中音 2(${hz(e.mid2Hz ?? 300)})${signed(e.mid2Db ?? 0)} dB` : ""}・高音(${hz(e.highHz)} 以上)${signed(e.highDb)} dB にしました。${hint}「元に戻す」で戻せます。`;
    this.balanceShown = { result, style };
    this.drawBalance();
    // The lows still well short after the EQ (50–100 Hz, 6 dB and more under the target): the EQ cannot do it.
    // (Where a bass line's fundamentals are, 50–100 Hz: the deep sub under it — 25–40 Hz — most songs barely reach, and
    // more bass would not fill it, so it is not counted.)
    const lows = BAND_HZ.map((hz, j) => (hz >= 45 && hz <= 110 ? result.after[j] : null)).filter((x): x is number => x !== null);
    const short = lows.reduce((a, b) => a + b, 0) / Math.max(1, lows.length);
    this.lowsShortDb = short;
    this.bassFill.hidden = !(short < -6);
    this.bassFillResult.textContent = "";
    this.showBassFill();
  }

  /** What stands out on a track for the diagnosis: its range, a fader at the top, a heavy room set by hand. */
  trackWarnings(i: number): string[] {
    const t = this.project.tracks[i];
    if (!t) return [];
    const out: string[] = [];
    if (this.roles()[i] === "bass" && t.notes.length) {
      // The lows are the bass's job: a low cut over its lowest notes, or a swaying pan, works against it.
      const lowest = 440 * 2 ** ((Math.min(...t.notes.map((n) => n.pitch)) - 69) / 12);
      // (Only a cut over the lowest note itself: one a little under it barely touches it.)
      if (t.fx.eq.on && t.fx.eq.lowCutHz > lowest) out.push(`ローカット(${Math.round(t.fx.eq.lowCutHz)} Hz)が低い音(${Math.round(lowest)} Hz)を削っている`);
      if (t.fx.pan.on) out.push("オートパンで低音が左右に揺れる");
      if (t.fx.filter.on && t.fx.filter.type !== "lowpass") out.push("フィルターで低音が削れている");
    }
    if (this.project.tracks.some((x, j) => j !== i && x.name === t.name)) out.push("同じ名前のトラックがある");
    if (t.gain >= MAX_TRACK_GAIN - 1e-6) out.push("音量が上限");
    if (t.fx.reverb.on && t.fx.reverb.mix >= 0.35) out.push(`残響が多め(${Math.round(t.fx.reverb.mix * 100)}%)`);
    if (t.fx.compressor.on && t.fx.compressor.makeupDb >= 6) out.push(`コンプのメイクアップが大きめ(+${t.fx.compressor.makeupDb} dB)`);
    return out;
  }

  /** A track name not taken yet ("シンセベース", else "シンセベース 2"…). */
  private freeName(base: string): string {
    const taken = new Set(this.project.tracks.map((t) => t.name));
    if (!taken.has(base)) return base;
    let k = 2;
    while (taken.has(`${base} ${k}`)) k++;
    return `${base} ${k}`;
  }

  /** How far 50–100 Hz stayed under the target after the last master EQ fit (dB, mean; null before any). */
  lowsShortDb: number | null = null;

  /** After a refit for the lows: what came of it, under the notice (which shows again if they are still short). */
  refitDone(): void {
    const short = this.lowsShortDb;
    this.bassFillResult.textContent =
      short === null ? "" : short < -6 ? `合わせ直しました。低音はまだ目安より平均 ${(-short).toFixed(1)} dB 足りません。` : `合わせ直しました。低音(50〜100 Hz)は目安の範囲に入りました(平均 ${short >= 0 ? "+" : "−"}${Math.abs(short).toFixed(1)} dB)。`;
  }

  /** The style chosen for the master EQ (まとめて自動ミックス uses it too). */
  balanceStyle(): BalanceChoice {
    return this.balanceSelect.value as BalanceChoice;
  }

  /** 参照曲 set (its name and bands; null takes it away): an entry in 音域の目安, chosen at once, kept in this browser. */
  setReference(reference: { name: string; bands: number[] } | null, choose = true): void {
    this.reference = reference;
    [...this.balanceSelect.options].find((o) => o.value === "reference")?.remove();
    if (reference) {
      this.balanceSelect.append(el("option", { value: "reference", textContent: `参照曲: ${reference.name.slice(0, 24)}` }));
      if (choose) this.balanceSelect.value = "reference";
    }
    try {
      if (reference) localStorage.setItem(REFERENCE_KEY, JSON.stringify(reference));
      else localStorage.removeItem(REFERENCE_KEY);
    } catch {
      // (No storage: it lasts until the page is closed.)
    }
  }

  /**
   * シンセベースを重ねる: the bass track (the one with the most notes among the bass parts on a material) copied onto
   * the 簡易シンセ's synth bass, right after it, with its effects and volume.
   */
  /** Whether the song has a synth bass (the 簡易シンセ's シンセベース on a bass track) for the lows already. */
  private hasSynthBass(): boolean {
    const roles = this.roles();
    return this.project.tracks.some((t, i) => roles[i] === "bass" && t.instrument === BACKING && t.synth === "bass");
  }

  /** The lows-short notice: layering a synth bass, or (one there already) making the bass stronger and fitting again. */
  private showBassFill(): void {
    if (!this.hasSynthBass()) {
      this.bassFillText.textContent = "低音(50〜100 Hz)が目安よりかなり足りません。EQ では補えないので、ベースの音符をシンセベースで重ねるのが効果的です。";
      this.bassFillButton.textContent = "シンセベースを重ねる";
      this.bassFillButton.title = "ベース(メインがあればそれ)の音符を、簡易シンセの「シンセベース」で鳴らすトラックを足します(元に戻すで戻せます)";
      return;
    }
    const next = Math.min(6, this.project.bassLevelDb + 3);
    const can = next > this.project.bassLevelDb;
    this.bassFillText.textContent = can
      ? "低音(50〜100 Hz)が目安よりかなり足りません。シンセベースはあるので、ベースを強めにして音量とマスター EQ を合わせ直すのが効果的です。"
      : "低音(50〜100 Hz)が目安よりかなり足りません。ベースの強さはもう最大です。シンセベースの音量を手で上げるか、シンセベースの音符を 1 オクターブ下げてみてください。";
    this.bassFillButton.textContent = can ? `ベースを${next === 3 ? "強め" : "かなり強め"}にして合わせ直す` : "シンセベースを重ねる";
    this.bassFillButton.title = can ? `「ベースの強さ」を +${next} dB にして、「音量を合わせる」と「マスター EQ を目安に寄せる」をもう一度行います(元に戻すで戻せます)` : "";
    this.bassFillButton.disabled = !can;
  }

  /** The notice's button: a synth bass layered, or the bass made stronger and everything fitted again. */
  private fillLows(): void {
    if (!this.hasSynthBass()) {
      this.layerSynthBass();
      return;
    }
    const next = Math.min(6, this.project.bassLevelDb + 3);
    if (next === this.project.bassLevelDb) return;
    this.project.bassLevelDb = next;
    this.bassLevelSelect.value = String(next);
    this.scheduleSave();
    this.commit();
    this.bassFillResult.textContent = `ベースの強さを +${next} dB にしました。音量とマスター EQ を合わせ直しています…`;
    this.onRefitLows();
  }

  /** The page: 音量を合わせる, then マスター EQ を目安に寄せる (they render). */
  onRefitLows: () => void = () => {};

  private layerSynthBass(): void {
    const roles = this.roles();
    if (this.hasSynthBass()) {
      this.bassFillResult.textContent = "シンセベースのトラックはもうあります。";
      return;
    }
    const candidates = this.project.tracks.map((t, i) => ({ t, i })).filter(({ t, i }) => roles[i] === "bass" && t.kind === "melodic" && t.notes.length);
    if (!candidates.length) {
      this.bassFillResult.textContent = "ベースのトラックが見つかりません(ミックスの列で役割を「ベース」にすると選べます)。";
      return;
    }
    // The bass it copies: the main one; else the lowest line (an octave double above it is not the bass line), then the busiest.
    const median = (t: Track) => [...t.notes].map((n) => n.pitch).sort((a, b) => a - b)[t.notes.length >> 1];
    const { t, i } =
      candidates.find(({ t }) => t.main) ??
      candidates.reduce((a, b) => (median(b.t) < median(a.t) || (median(b.t) === median(a.t) && b.t.notes.length > a.t.notes.length) ? b : a));
    // (Down by octaves until its middle is at A2 or under: a bass line written high would add nothing under 80 Hz.)
    const pitches = t.notes.map((n) => n.pitch).sort((x, y) => x - y);
    let down = 0;
    while (pitches[pitches.length >> 1] - 12 * down > 45 && pitches[0] - 12 * (down + 1) >= 24) down++;
    // (Its effects start clean — the bass's low cut, a swept filter or an auto-pan would take away the very lows it is
    // there for — but it ducks to the kick as the bass does. In the middle.)
    const fx = structuredClone(DEFAULT_FX);
    if (t.fx.duck.on) fx.duck = structuredClone(t.fx.duck);
    const copy: Track = { ...structuredClone(t), id: newTrackId(), name: this.freeName("シンセベース"), instrument: BACKING, synth: "bass", role: "bass", solo: false, pan: 0, panAuto: [], fx, notes: t.notes.map((n) => ({ ...structuredClone(n), id: newId(), pitch: n.pitch - 12 * down })) };
    this.project.tracks.splice(i + 1, 0, copy);
    if (this.selected > i) this.selected++;
    this.reload();
    this.renderTracks();
    this.renderMix();
    this.onTrackChange();
    this.scheduleSave();
    this.commit();
    const said = `「${t.name}」の音符をシンセベースで重ねたトラック「${copy.name}」を足しました${down ? `(低音が出るよう ${down} オクターブ下)` : ""}。音量とマスター EQ を合わせ直しています…`;
    this.info.textContent = said;
    this.bassFillResult.textContent = said;
    // (Fitted again with it at once: the new track at the fader's 0 dB is not yet where it belongs.)
    this.onRefitLows();
  }

  /** ミックスを診断する: the table of what was measured, and what stands out. */
  showDiagnosis(rows: { name: string; role: string; lufs: number | null; peakDb: number | null; heard?: string; notes: string[] }[], song: { lufs: number; peakDb: number; correlation?: number; sideDb?: number; balanceDb?: number } | null, points: string[]): void {
    const f = (x: number | null, unit: string) => (x === null || !Number.isFinite(x) ? "—" : `${x.toFixed(1)} ${unit}`);
    const table = el("table", { className: "diagnosis-table fine" }, [
      el("tr", {}, ["トラック", "役割", "大きさ", "ピーク", "聞こえ", "気になる点"].map((h) => el("th", { textContent: h }))),
      ...rows.map((r) => el("tr", {}, [r.name, r.role, f(r.lufs, "LUFS"), f(r.peakDb, "dB"), r.heard ?? "—", r.notes.join("・") || "—"].map((c) => el("td", { textContent: c })))),
    ]);
    this.diagnosis.replaceChildren(
      el("details", { open: true }, [
        el("summary", { textContent: `診断の結果${song ? `(曲全体 ${f(song.lufs, "LUFS")}・ピーク ${f(song.peakDb, "dBTP")}${song.correlation !== undefined ? `・左右の相関 ${song.correlation.toFixed(2)}・横の成分 ${f(song.sideDb ?? null, "dB")}${song.balanceDb !== undefined ? `・左右の差 ${Math.abs(song.balanceDb) < 0.05 ? "なし" : `${song.balanceDb > 0 ? "左" : "右"}に ${Math.abs(song.balanceDb).toFixed(1)} dB`}` : ""}` : ""})` : ""}` }),
        ...(points.length ? [el("ul", { className: "fine" }, points.map((p) => el("li", { textContent: p })))] : [el("p", { className: "fine", textContent: rows.some((r) => r.notes.length) ? `曲全体では目立った問題は見つかりませんでした。トラックごとの注意が ${rows.filter((r) => r.notes.length).length} 本にあります(表の右端の列)。` : "目立った問題は見つかりませんでした。" })]),
        el("div", { className: "diagnosis-scroll" }, [table]),
        el("p", { className: "fine", textContent: "聞こえ: そのトラックが鳴っている間、曲全体の聞こえの大きさのうちそのトラックが届いている分(耳のしくみをまねた推定。ほかの音に隠れた分は数えません)。かっこ内は主に隠している音と、その音域です。" }),
      ]),
    );
  }
  /** The song against the target, band by band: the band around the target (±3 dB), before (thin) and after (thick). */
  private drawBalance(): void {
    const shown = this.balanceShown;
    const canvas = this.balanceCanvas;
    canvas.classList.toggle("on", !!shown);
    if (!shown) return;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const g = canvas.getContext("2d");
    if (!g) return;
    const css = getComputedStyle(canvas);
    const { before, after } = shown.result;
    const range = 15;
    const x = (j: number) => ((j + 0.5) / BAND_HZ.length) * canvas.width;
    const y = (db: number) => canvas.height * (0.5 - Math.max(-range, Math.min(range, db)) / (2 * range));
    g.clearRect(0, 0, canvas.width, canvas.height);
    g.fillStyle = css.getPropertyValue("--line");
    g.globalAlpha = 0.35;
    g.fillRect(0, y(3), canvas.width, y(-3) - y(3));
    g.globalAlpha = 1;
    g.fillStyle = css.color;
    g.font = `${10 * dpr}px system-ui, sans-serif`;
    g.fillText("目安(±3 dB)", 4 * dpr, y(3) - 3 * dpr);
    for (const [hz, label] of [[100, "100"], [1000, "1k"], [10000, "10k"]] as const) {
      const j = BAND_HZ.findIndex((b) => b >= hz * 0.99);
      g.fillText(label, x(j) - 6 * dpr, canvas.height - 3 * dpr);
    }
    const line = (values: readonly number[], color: string, w: number) => {
      g.strokeStyle = color;
      g.lineWidth = w * dpr;
      g.beginPath();
      values.forEach((v, j) => (j ? g.lineTo(x(j), y(v)) : g.moveTo(x(j), y(v))));
      g.stroke();
    };
    // (Under 30 Hz nothing is aimed at: the low cut is there.)
    const from = BAND_HZ.findIndex((hz) => hz >= 30);
    line(before.map((v, j) => (j < from ? before[from] : v)), css.color, 1);
    line(after.map((v, j) => (j < from ? after[from] : v)), css.getPropertyValue("--accent") || "#7c5cff", 2.5);
    g.fillStyle = css.color;
    g.fillText("細線: 変える前 / 太線: 変えた後(上 = 多すぎ、下 = 足りない)", 4 * dpr, 12 * dpr);
  }

  /** The ミックス view on screen or not: the spectrum is drawn only while it is. */
  setMixVisible(on: boolean): void {
    cancelAnimationFrame(this.spectrumFrame);
    if (!on) return;
    this.drawBalance();
    const tick = () => {
      this.drawSpectrum();
      this.spectrumFrame = requestAnimationFrame(tick);
    };
    this.spectrumFrame = requestAnimationFrame(tick);
  }

  /** Third-octave bands from 25 Hz to 16 kHz, as bars, with where each band was loudest lately (a falling line). */
  private drawSpectrum(): void {
    const canvas = this.spectrumCanvas;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(width * dpr)) canvas.width = Math.round(width * dpr);
    if (canvas.height !== Math.round(height * dpr)) canvas.height = Math.round(height * dpr);
    const g = canvas.getContext("2d");
    if (!g) return;
    const css = getComputedStyle(canvas);
    g.clearRect(0, 0, canvas.width, canvas.height);
    const spectrum = this.client.spectrum();
    const centres: number[] = [];
    for (let c = 25; c <= 16000; c *= 2 ** (1 / 3)) centres.push(c);
    const levels = new Float32Array(centres.length).fill(-120);
    if (spectrum) {
      const binHz = spectrum.sampleRate / 2 / spectrum.db.length;
      centres.forEach((c, j) => {
        const lo = Math.max(1, Math.floor(c / 2 ** (1 / 6) / binHz));
        const hi = Math.max(lo + 1, Math.ceil((c * 2 ** (1 / 6)) / binHz));
        let p = 0;
        for (let b = lo; b < hi && b < spectrum.db.length; b++) p += 10 ** (spectrum.db[b] / 10);
        levels[j] = p > 0 ? 10 * Math.log10(p) : -120;
      });
    }
    if (!this.spectrumHold || this.spectrumHold.length !== levels.length) this.spectrumHold = new Float32Array(levels.length).fill(-120);
    const hold = this.spectrumHold;
    // (-90 dB at the bottom, -10 dB at the top.)
    const y = (db: number) => canvas.height * (1 - Math.max(0, Math.min(1, (db + 90) / 80)));
    const barW = canvas.width / levels.length;
    // The usual regions behind the bars: low / low-mid (where mud gathers) / mid / high.
    const region = (from: number, to: number, label: string) => {
      const a = (Math.log(from / 25) / Math.log(16000 / 25)) * canvas.width;
      const b = (Math.log(to / 25) / Math.log(16000 / 25)) * canvas.width;
      g.fillStyle = css.getPropertyValue("--line");
      g.globalAlpha = 0.25;
      g.fillRect(a, 0, 1 * dpr, canvas.height);
      g.globalAlpha = 1;
      g.fillStyle = css.color;
      g.font = `${10 * dpr}px system-ui, sans-serif`;
      g.fillText(label, a + 3 * dpr, 12 * dpr);
      return b;
    };
    region(25, 250, "低域");
    region(250, 1000, "中低域");
    region(1000, 4000, "中域");
    region(4000, 16000, "高域");
    levels.forEach((db, j) => {
      hold[j] = Math.max(db, hold[j] - 0.4);
      g.fillStyle = css.getPropertyValue("--accent") || "#7c5cff";
      g.fillRect(j * barW + 1 * dpr, y(db), barW - 2 * dpr, canvas.height - y(db));
      g.fillStyle = css.color;
      g.fillRect(j * barW + 1 * dpr, y(hold[j]), barW - 2 * dpr, 1.5 * dpr);
    });
  }

  /** The ミックス view's strips: per track its name, mute / solo, pan, fader with meter, dB and effects; then the master's. */
  private renderMix(): void {
    const roles = trackRoles(this.project.tracks);
    const strips = this.project.tracks.map((t, i) => {
      const c = this.mixControlsFor(t, true);
      const fxOn = Object.values(t.fx).some((g) => (g as { on?: boolean }).on);
      const fx = button("FX", `small toggle${fxOn ? " on" : ""}`, () => {
        this.selectTrack(i);
        this.onOpenFx();
      }, fxOn ? "このトラックに FX がかかっています(押すと FX を開きます)" : "このトラックの FX を開きます");
      const plays = this.playsLabel(t);
      const drum = this.drumGuessOf(i);
      // What the automatic mixing put in (its own, not hand-set): a mark that opens the effects.
      const autos = [
        ...(["eq", "duck", "reverb"] as const).filter((k) => t.fx[k].on && madeByAuto(t.fx, k, this.project.bpm)).map((k) => ({ eq: "EQ", duck: "沈め", reverb: "残響" })[k]),
        ...(t.fx.transient.on && t.fx.transient.auto ? ["立ち上がり"] : []),
        ...(t.fx.chorus.on && t.fx.chorus.auto ? ["広がり"] : []),
        ...(t.fx.delay.on && t.fx.delay.auto ? ["ディレイ"] : []),
        ...(t.fx.clip.on && t.fx.clip.auto ? ["厚み"] : []),
      ];
      // 強調: a little over the others of its part when the volumes are matched.
      const emphasis = el("input", { type: "checkbox", checked: t.emphasis });
      emphasis.addEventListener("change", () => {
        t.emphasis = emphasis.checked;
        this.scheduleSave();
        this.commit();
      });
      const emphasisLabel = el("label", { className: "fine mix-emphasis", title: `「音量を合わせる」「まとめて自動ミックス」で、同じ役割のほかのトラックより ${EMPHASIS_DB} dB 大きくします(主役にしたいメロディ、目立たせたい和音など)` }, [emphasis, "強調"]);
      const autoMark = autos.length
        ? button(`自動 ${autos.join("・")}`, "small mix-auto", () => {
            this.selectTrack(i);
            this.onOpenFx();
          }, `自動ミックスで入れた設定: ${autos.join("・")}。押すと FX を開きます(手で変えると自分の設定になり、自動では触らなくなります)`)
        : el("span", { className: "mix-auto" });
      const strip = el("div", { className: `mix-strip${i === this.selected ? " selected" : ""}` }, [
        el("span", { className: "mix-name", textContent: t.name, title: t.name }),
        el("span", { className: "fine mix-plays", textContent: plays, title: plays }),
        drum
          ? button("⚠ ドラム?", "small warn mix-far", () => this.convertToDrum(i), `${drum.sure ? "ドラムの打ち込みのようです" : "キックの 4 つ打ちかもしれません"}(${drumKeysText(drum)})。\n\n押すと、ドラムトラックに変えます(元に戻すで戻せます)。`)
          : el("span", { className: "mix-far" }),
        this.roleSelect(t, roles[i].role),
        emphasisLabel,
        autoMark,
        el("span", { className: "row tight mix-ms" }, [c.mute, c.solo]),
        el("label", { className: "mix-pan fine" }, ["パン", c.pan]),
        el("span", { className: "mix-fader" }, [c.volume, el("span", { className: "meter vertical" }, [c.meterFill])]),
        c.volumeText,
        fx,
      ]);
      strip.addEventListener("pointerdown", (e) => {
        if (!(e.target instanceof HTMLInputElement || e.target instanceof HTMLButtonElement)) this.selectTrack(i);
      });
      return strip;
    });
    const master = el("div", { className: "mix-strip master" }, [
      el("span", { className: "mix-name", textContent: "マスター" }),
      el("span", { className: "mix-fader" }, [el("span", { className: "meter vertical tall" }, [this.masterFills[1]])]),
      this.masterTexts[1],
      this.clipMarks[1],
      button("FX", "small", () => this.onOpenMasterFx(), "マスター(曲全体)の FX を開きます"),
    ]);
    this.mixStrips.replaceChildren(...strips, master);
  }

  /** The folded panel's line: how big the song is, and whether it plays. */
  private summarize(): void {
    const notes = this.project.tracks.reduce((n, t) => n + t.notes.length, 0);
    this.summaryInfo.textContent = `トラック ${this.project.tracks.length}・音符 ${notes}${this.playing ? "・再生中" : ""}`;
  }

  /** 選んだトラックを: moving its notes up or down needs a melodic track with notes. */
  private refreshTrackOps(): void {
    const t = this.track;
    const melodic = t.kind === "melodic" && t.notes.length > 0;
    for (const x of [this.trackOpButtons.down, this.trackOpButtons.up, this.trackOpButtons.octDown, this.trackOpButtons.octUp]) x.disabled = !melodic;
  }

  private renderTracks(): void {
    this.summarize();
    // (The lamps, meters and linked mix controls come back with the rows and strips below.)
    this.trackLamps = [];
    this.trackMeters.clear();
    this.mixLinks.clear();
    this.drawSeekActivity();
    this.refreshTrackOps();
    this.renderLongList();
    this.refreshSeekRange(secToBeats(this.from, this.project));
    const rows = this.project.tracks.map((t, i) => {
      const selected = i === this.selected;
      const name = el("input", { type: "text", value: t.name, className: "track-name", ariaLabel: "トラックの名前", maxLength: 30 });
      name.addEventListener("focus", () => this.selectTrack(i));
      name.addEventListener("change", () => {
        t.name = name.value.trim() || `トラック ${i + 1}`;
        this.scheduleSave();
        this.commit();
        // (The ミックス strips, the effects panel's label and the sidechain's choices name it too.)
        this.renderMix();
        this.onTrackChange();
      });
      const instrument: HTMLElement =
        t.kind === "drum"
          ? el("span", { className: "fine track-drum", textContent: `ドラムキット(${this.project.kit.slots.filter((x) => x.sample).length} 音)` })
          : t.kind === "audio"
            ? this.recordingsOn(t)
            : el("select", { ariaLabel: "鳴らす音源" }, [
                el("option", { value: "", textContent: "(音源を選ぶ)" }),
                ...this.options.map((o) => el("option", { value: o.id, textContent: o.label })),
                el("option", { value: BACKING, textContent: "簡易シンセ(伴奏)" }),
                el("option", { value: CHOP, textContent: "音階セット(音名ごとに音源)" }),
              ]);
      if (instrument instanceof HTMLSelectElement) {
        instrument.value = t.instrument ?? "";
        instrument.addEventListener("change", () => {
          t.instrument = instrument.value || null;
          this.lostCuts.delete(t.id);
          // (音階セット: no portamento — a slide cannot go from one recording to another.)
          if (t.kind === "melodic" && t.instrument === CHOP) t.glide = 0;
          this.reload();
          this.showRoot();
          // (The plain synth has no fades to set; a cut that rings on is said.)
          if (t === this.track) this.showFades();
          this.scheduleSave();
          this.commit();
          this.onLiveChange();
          // (Its row says whether it sounds.)
          this.renderTracks();
        });
      }
      const { mute, solo, volume, volumeText, meterFill, pan } = this.mixControlsFor(t);
      const remove = button("×", "small", () => this.removeTrack(i), "このトラックを消す");
      // A melodic track with no cut plays nothing: it says so. Effects on: an FX mark that opens them.
      const drum = this.drumGuessOf(i);
      const silent =
        t.kind === "melodic" && !t.instrument
          ? el("span", { className: "warn fine track-note", textContent: "音源を選ぶと鳴ります" })
          : t.kind === "melodic" && t.instrument === CHOP && !cutsOf(t).length
            ? el("span", { className: "warn fine track-note", textContent: "下の表で音名に音源を割り当てると鳴ります" })
          : t.kind === "audio" && !t.notes.length
            ? el("span", { className: "fine track-note", textContent: COARSE ? "「ファイルを置く」か、録音をドラッグして置きます" : "音声・動画をここか波形の上へドラッグして置きます" })
            : drum
              ? el("span", { className: "warn fine track-note", title: `${drum.sure ? "ドラムの打ち込みのようです" : "キックの 4 つ打ちかもしれません"}(${drumKeysText(drum)})` }, ["⚠ ドラムの打ち込み? ", button("ドラムトラックにする", "small", () => this.convertToDrum(i), "ドラムトラックに変えます(元に戻すで戻せます)")])
              : null;
      const fxOn = Object.values(t.fx).some((g) => (g as { on?: boolean }).on);
      const fxMark = fxOn
        ? button("FX", "small toggle on fx-mark track-fx", () => {
            this.selectTrack(i);
            this.onOpenFx();
          }, "このトラックに FX がかかっています(押すと FX を開きます)")
        : null;
      remove.hidden = this.project.tracks.length < 2;
      // A track on a cut: straight to that cut's settings on the 素材 side.
      const editCut =
        playsCut(t)
          ? button("音源を編集", "small track-edit", () => this.onEditCut(t.instrument!), "このトラックが鳴らしているサンプリング済音源を、素材の画面で開きます")
          : null;
      // A track on the 簡易シンセ: its 音色, in the same place (choosing one plays a note of it).
      const tone =
        t.kind === "melodic" && t.instrument === BACKING
          ? el(
              "select",
              { ariaLabel: "簡易シンセの音色", title: "簡易シンセの音色", className: "track-edit track-tone" },
              Object.entries(SYNTH_PRESETS).map(([id, p]) => el("option", { value: id, textContent: p.label })),
            )
          : null;
      if (tone) {
        tone.value = t.synth;
        tone.addEventListener("change", () => {
          if (!isSynthPreset(tone.value)) return;
          t.synth = tone.value;
          this.reload();
          this.scheduleSave();
          this.commit();
          if (!this.playing) this.client.previewSynth(t.synth, this.middleOf(t), 0.6);
        });
        tone.addEventListener("focus", () => this.selectTrack(i));
      }
      const lamp = el("span", { className: "track-lamp", title: "鳴っている間、点きます" });
      const row = el("div", { className: `track-row${selected ? " selected" : ""}` }, [
        el("span", { className: "track-count fine num" }, [lamp, `${t.notes.length}`]),
        name,
        instrument,
        // (A row without one keeps its place empty: the columns line up from row to row.)
        editCut ?? tone ?? el("span", { className: "track-slot track-edit" }),
        mute,
        solo,
        el("label", { className: "inline fine track-volume", title: "音量(dB)。ダブルクリックで 0 dB。下のバーはこのトラックの音の大きさ(赤 = 0 dB を超えている)" }, [
          "音量 ",
          el("span", { className: "fader" }, [volume, el("span", { className: "meter track-meter" }, [meterFill])]),
          volumeText,
        ]),
        el("label", { className: "inline fine" }, ["パン ", pan]),
        fxMark ?? el("span", { className: "track-slot track-fx" }),
        silent ?? el("span", { className: "track-slot track-note" }),
        remove,
      ]);
      row.addEventListener("pointerdown", (e) => {
        if (!(e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLButtonElement)) this.selectTrack(i);
      });
      instrument.addEventListener("focus", () => this.selectTrack(i));
      this.trackLamps.push(lamp);
      return row;
    });
    this.trackList.replaceChildren(...rows);
    this.renderMix();
    this.renderPads();
  }

  /** What an audio track has on it, in its row. */
  private recordingsOn(t: Track): HTMLElement {
    const names = [...new Set(t.notes.map((n) => n.clip?.material))].map((id) => this.project.materials.find((m) => m.id === id)?.name ?? "(なくなった素材)");
    return el("span", { className: "fine track-drum track-recordings", title: names.join("、"), textContent: names.length > 1 ? `音声(${names[0]} ほか ${names.length - 1})` : names.length ? `音声(${names[0]})` : "音声" });
  }

  /** A drum track: its rows are the kit's sounds (and the keys its notes use); they are set up in the kit view. */
  private renderPads(): void {
    const t = this.track;
    this.padList.hidden = t.kind === "melodic" && t.instrument !== CHOP;
    if (t.kind === "melodic" && t.instrument === CHOP) {
      this.padList.replaceChildren(...this.chopPanel(t));
      return;
    }
    if (t.kind === "audio") {
      this.padList.replaceChildren(
        el("p", {
          className: "fine",
          textContent:
            COARSE
              ? "録音を波形で並べるトラックです(セリフ合わせ・声ネタ・効果音)。「ファイルを置く」で再生位置に置くか、「この曲の録音」を波形の上へドラッグして置きます。波形や空いたところをタップで再生位置がそこへ移り、「再生位置で切る」で 2 つに。ドラッグで移動、両端のドラッグで切り詰め、「端のドラッグ: 伸縮」にすると同じ音のまま速さが変わります。複数選んで端を伸縮すると、並びごと伸び縮みします。上の帯は「原曲の波形」(見るだけ。タップで再生位置がそこへ)。「狙う線」(緑: メロディの音符、黄: キック、桃: スネア)には、グリッドより先に吸い付きます。下の数字は、マーカーと拍に置く点がいちばん近い線からどれだけ前・後かです(良し悪しではありません)。くっついた 2 つの境目のドラッグは両方が動きます。「音の頭にマーカー」で母音の頭に印が付き、印をドラッグすると隣の印までだけが伸び縮みします(長押しのメニューで消せます)。「音の頭で切る」は 1 音ずつに切り、動かすと母音が拍に合います。選んだクリップの上の角の丸はフェード、下の三角は拍に置く点です。"
              : "録音を波形で並べるトラックです(セリフ合わせ・声ネタ・効果音)。音声・動画のファイルや「この曲の録音」を波形の上へドラッグすると、離した所に置きます(トラックの行へなら再生位置に)。クリックで再生位置がそこへ移り、S で切る、ダブルクリックでそこから再生。ドラッグで移動、両端のドラッグで切り詰め、Alt + 端のドラッグで伸縮(同じ音のまま速さが変わる)。複数選んで端を伸縮すると、並びごと伸び縮みします。吸着(目盛り・隣のクリップ)を外すには、ドラッグ中に Shift か Ctrl。Ctrl + ホイールで拡大。上の帯は「原曲の波形」(見るだけ。クリックで再生位置がそこへ、ダブルクリックでそこから再生)。「狙う線」(緑: メロディの音符、黄: キック、桃: スネア)には、グリッドより先に吸い付く。下の数字は、マーカーと拍に置く点がいちばん近い線からどれだけ前・後か(良し悪しではない)。くっついた 2 つの境目のドラッグは両方が動く(Alt で両方を伸縮)。W で伸縮マーカー、「音の頭にマーカー」で母音の頭に自動で。マーカーのドラッグで隣のマーカーまでだけが伸び縮み、Ctrl + ドラッグで音を変えずに位置だけ直す、Alt + クリックで消す。「音の頭で切る」は 1 音ずつに切り、動かすと母音が拍に合う。選んだクリップの上の角の丸はフェード、下の三角は拍に置く点。",
        }),
      );
      return;
    }
    if (t.kind !== "drum") {
      this.padList.replaceChildren();
      return;
    }
    const sounds = this.project.kit.slots.filter((x) => x.sample).length;
    this.padList.replaceChildren(
      el("div", { className: "row" }, [
        el("span", { className: "fine", textContent: `ドラムトラックはプロジェクトのドラムキット(自分の音 ${sounds} 個、ほかは簡易ドラム)を鳴らします。行の名前を押すと音が鳴り、その行の音符を選びます。` }),
        button("ドラムキットを開く", "small", () => this.onOpenKit(), "キットの音を割り当てたり、行(鍵)を増やしたりします"),
      ]),
    );
  }

  // ------------------------------------------------------------- 音階セット (design.md 71)

  /** The cut a 音階セット track plays a pitch on (its name's, or with 近い音名 the nearest name's), or null. */
  private chopCutAt(t: Track, pitch: number): string | null {
    const plays = chopPlays(t.chop.slots.map((s) => s !== null), t.chop.fill)[nameOf(pitch)];
    return plays < 0 ? null : t.chop.slots[plays];
  }

  /** A change to the selected track's 音階セット: heard at once (the song and the keyboard), kept, one step to undo. */
  private chopChanged(): void {
    // (What its cuts do at a note's end is said beside 音符の終わりで.)
    this.showFades();
    this.reload();
    this.scheduleSave();
    this.commit();
    this.onLiveChange();
    this.renderTracks();
  }

  /** What the last 録音した高さで割り当てる did (shown until the track or the set changes by other means). */
  private chopSaid = "";
  /** The note name whose candidates are listed (高さの合う所, design.md 72), or null. */
  private chopOpen: number | null = null;
  /** Every material's stretches that stay on one key (the page finds them from the materials' analyses). */
  onChopCandidates: () => ChopCandidate[] = () => [];
  /** Plays a candidate as it would sound on a key. */
  onChopListen: (c: ChopCandidate, key: number) => void = () => {};
  /** Makes a candidate a サンプリング済音源 of its material; returns the cut's id (null: it could not be made). */
  onChopUse: (c: ChopCandidate) => string | null = () => null;

  /**
   * The 音階セット track's table: a cut for each note name, how far it is moved to get there, and how many of the
   * track's notes have that name — so what the melody needs is seen at a glance.
   */
  private chopPanel(t: Track): HTMLElement[] {
    const chop = t.chop;
    const rootOf = (id: string | null) => (id === null ? undefined : (this.options.find((o) => o.id === id)?.root ?? this.options.find((o) => o.id === id)?.note));
    const plays = chopPlays(chop.slots.map((s) => s !== null), chop.fill);
    const counts = new Array(12).fill(0) as number[];
    for (const n of t.notes) counts[nameOf(n.pitch)]++;
    // 高さの合う所 (design.md 72): the materials' stretches that stay on a key, by the name of that key, the best first.
    const found: ChopCandidate[][] = Array.from({ length: 12 }, () => []);
    for (const c of this.onChopCandidates()) found[nameOf(c.midi)].push(c);
    for (const list of found) list.sort((a, b) => a.score - b.score);
    const said = this.chopSaid;
    this.chopSaid = "";
    const fill = el("input", { type: "checkbox", checked: chop.fill });
    fill.addEventListener("change", () => {
      chop.fill = fill.checked;
      this.chopChanged();
    });
    const assign = button(
      "録音した高さで割り当てる",
      "small",
      () => {
        const cuts = this.options.filter((o) => o.root !== undefined).map((o) => ({ id: o.id, root: o.root! }));
        const next = chopAssign(chop.slots, cuts);
        chop.slots = next.slots;
        this.chopSaid = next.filled ? `${next.filled} 個の音名に、録音した高さの合う音源を入れました。` : cuts.length ? "空いている音名に合う高さの音源がありませんでした(すでに入っている音名と、ほかの音名に置いた音源はそのままです)。" : "サンプリング済音源がまだありません。素材の画面で作ると、ここに並びます。";
        if (next.filled) this.chopChanged();
        else this.renderPads();
      },
      "空いている音名に、判定した高さがその音名に当たる音源を入れます(いちばんずれの小さいもの)。すでに入っている音名は変えません",
    );
    const clear = armOnce(button("すべて外す", "small", () => {}, "12 の音名の割り当てをすべて外します(「元に戻す」で戻せます)"), "もう一度押すと外す", () => {
      chop.slots = chop.slots.map(() => null);
      this.chopChanged();
    });
    const rows = NOTE_NAMES.map((label, name) => {
      const own = chop.slots[name];
      const select = el("select", { className: "chop-cut", ariaLabel: `${label} の音源` }, [
        el("option", { value: "", textContent: "(なし)" }),
        ...this.options.map((o) => el("option", { value: o.id, textContent: `${o.label}(録音 ${pitchLabel(o.root ?? o.note)})` })),
      ]);
      select.value = own ?? "";
      select.dataset.chopName = String(name);
      select.addEventListener("change", () => {
        chop.slots[name] = select.value || null;
        this.chopChanged();
      });
      const playing = plays[name] < 0 ? null : chop.slots[plays[name]];
      const root = rootOf(playing);
      const moved = root === undefined ? null : shiftText(chopShift(name, root));
      const far = root !== undefined && Math.abs(chopShift(name, root)) >= 3;
      const how =
        playing === null
          ? "鳴りません"
          : own !== null
            ? moved
              ? `${moved}鳴らす`
              : "録音した高さのまま"
            : `→ ${NOTE_NAMES[plays[name]]} の音源を${moved ? ` ${moved}` : ""}鳴らす`;
      const listen = button("▶", "small", () => {
        if (playing !== null && root !== undefined && !this.playing) this.client.previewNote(playing, chopKey(name, root), 0.6, playOf(t));
      }, `${label} の音符で鳴る音を聞く`);
      listen.disabled = playing === null;
      const open = this.chopOpen === name;
      const candidates = button(`候補 ${found[name].length}`, `small toggle chop-find${open ? " on" : ""}`, () => {
        this.chopOpen = open ? null : name;
        this.renderPads();
      }, found[name].length ? `素材の中で、高さが ${label} に留まっている所(${found[name].length} か所)を並べます。聞いて選ぶと、その所が音源になってここに入ります` : `素材の中に、高さが ${label} に留まっている所は見つかりませんでした`);
      candidates.disabled = !found[name].length;
      const row = el("div", { className: `pad-row chop-row${own === null ? " chop-none" : ""}` }, [
        el("span", { className: "chop-name num", textContent: label }),
        select,
        listen,
        candidates,
        el("span", { className: `fine chop-how${(playing === null && counts[name] > 0) || far ? " warn" : ""}`, textContent: how }),
        el("span", { className: "fine num chop-count", textContent: counts[name] ? `音符 ${counts[name]} 個` : "" }),
      ]);
      if (!open || !found[name].length) return [row];
      const shown = found[name].slice(0, CHOP_SHOWN);
      const list = el("div", { className: "chop-found" }, [
        el("p", {
          className: "fine",
          textContent: `素材の中で、高さが ${label} に留まっている所です(${label} に近く、揺れが小さく、長いものから${found[name].length > shown.length ? `。${found[name].length} か所のうち ${shown.length} か所` : ""})。▶ は ${label} の高さへ合わせた音。「これを使う」で、その所がサンプリング済音源になって ${label} に入ります(前の子音があれば含めます。範囲は素材の画面で直せます)。`,
        }),
        ...shown.map((c) => {
          const use = button("これを使う", "small", () => {
            const id = this.onChopUse(c);
            if (!id) return;
            chop.slots[name] = id;
            this.chopOpen = null;
            this.chopSaid = `「${c.materialName}」の ${c.from.toFixed(2)}〜${c.end.toFixed(2)} 秒を音源にして、${label} に入れました。音符の長さで止まる設定(離したら止める)にしてあります。`;
            this.chopChanged();
          }, `この所を音源にして ${label} に入れます${own !== null ? "(今の音源と入れ替わります。前の音源は消えません)" : ""}`);
          return el("div", { className: "pad-row chop-candidate" }, [
            button("▶", "small", () => {
              if (!this.playing) this.onChopListen(c, chopKey(name, c.midi));
            }, `${label} の高さへ合わせて聞く`),
            el("span", { className: "chop-where", textContent: `${c.materialName} ${c.from.toFixed(2)}〜${c.end.toFixed(2)} 秒(${(c.end - c.from).toFixed(2)} 秒)` }),
            el("span", { className: "fine num", textContent: `${pitchLabel(c.midi)}・揺れ ${Math.round(c.spread * 100)}¢` }),
            use,
          ]);
        }),
      ]);
      return [row, list];
    });
    return [
      el("p", {
        className: "fine",
        textContent:
          "音階セットは、音符の音名ごとに別の音源を鳴らします。C の音符は C に割り当てた音源、D の音符は D に割り当てた音源です(オクターブが違っても同じ音源を、その高さへ移して鳴らします)。録音した高さに近い音名へ置くほど、録音に手を加えない音になります。鳴り方(伸ばす・移調・1 回鳴らす)は、それぞれの音源の設定のままです。「候補」は、素材の中で高さがその音名に留まっている所を探したものです。",
      }),
      el("div", { className: "row" }, [assign, clear, el("label", { className: "inline fine" }, [fill, " 音源のない音名は、近い音名の音源を移して鳴らす"])]),
      ...(said ? [el("p", { className: "fine chop-said", textContent: said })] : []),
      ...rows.flat(),
    ];
  }

  // ------------------------------------------------------------- the kit (design.md 13.2)

  get kit(): Kit {
    return this.project.kit;
  }

  /** Changes the kit (heard at once, kept); a drum track on screen gets its rows again. */
  updateKit(change: (kit: Kit) => void): void {
    change(this.project.kit);
    this.project.kit.slots.sort((a, b) => a.key - b.key);
    if (this.track.kind === "drum") {
      const rows = drumRows(this.project.kit, this.track.notes);
      // Same rows: only their names change (the roll keeps its history and selection); others: shown again.
      if (rows.join() === this.rowKeys.join()) this.roll.setRows(rows.map((k) => this.rowLabel(k)));
      else this.showTrackInRoll();
    }
    this.onKitChange();
    this.reload();
    this.renderTracks();
    this.scheduleSave();
  }

  /**
   * A kit slot was changed in place — a drum's own effects, as their sliders move (design.md 64): kept; the page
   * makes the hit again itself (the rows, the tracks and what the engine is told to play stay as they are).
   */
  kitEdited(): void {
    this.scheduleSave();
  }

  /** How many notes the song's drum tracks have on each GM key. */
  /** A drum row's name in the roll: the key's sound, marked when the kit has it muted (or another soloed). */
  private rowLabel(key: number): string {
    return `${kitHears(this.project.kit, key) ? "" : "(M) "}${rowName(this.project.kit, key)}`;
  }

  drumKeyCounts(): Map<number, number> {
    const counts = new Map<number, number>();
    for (const t of this.project.tracks) if (t.kind === "drum") for (const n of t.notes) counts.set(n.pitch, (counts.get(n.pitch) ?? 0) + 1);
    return counts;
  }

  /** Whether the page has a kit key's hit made (its recording's, or the plain drum's shaped by its slot: design.md 63). */
  kitSoundReady: (key: number) => boolean = () => true;
  /** Before the engine is given the song again: the page makes what its notes now need (a drum struck for the first time). */
  onBeforeLoad: () => void = () => {};

  /**
   * What the engine plays for each GM key: the kit's hit (by sample id) — a key's own, or its partner's recording —
   * and the plain drum of the key, which sounds where the engine has no hit (yet).
   */
  kitSpec(): { samples: (string | null)[]; keys: (number | null)[] } {
    const samples: (string | null)[] = [];
    const keys: (number | null)[] = [];
    for (let key = 0; key < 128; key++) {
      // (A key without its own sound plays its partner's: an electric snare the snare's.)
      // (One with sounds of its own under it has a hit of its own — design.md 93 — whatever its partner has.)
      const layered = !!slotFor(this.project.kit, key)?.layers?.length && this.kitSoundReady(key);
      const from = layered ? key : soundKey(this.project.kit, key, this.kitSoundReady);
      samples.push(from !== null ? `kit:${from}` : this.kitSoundReady(key) ? `kit:${key}` : null);
      keys.push(from !== null ? null : key);
    }
    return { samples, keys };
  }

  /** The keys mark the note the selected track's cut is made for. */
  private showRoot(): void {
    if (this.track.kind === "drum") return;
    // (音階セット: no portamento — a slide cannot go from one recording to another.)
    const set = this.track.kind === "melodic" && this.track.instrument === CHOP;
    this.glideSelect.disabled = set;
    this.glideSelect.title = set ? "音階セットのトラックでは使えません(別の録音へは滑らせられません)" : "";
    if (this.track.kind === "audio") {
      this.roll.setRoot(null);
      return;
    }
    const option = this.options.find((o) => o.id === this.track.instrument);
    this.roll.setRoot(option ? option.note : null);
  }

  // ------------------------------------------------------------- new notes' values, other tracks, the menu

  /** The length and velocity a new note gets, as the fields show them. */
  private showDefaults(): void {
    const len = this.roll.lastLength;
    const known = NOTE_LENGTHS.some(([v]) => Math.abs(v - len) < 1e-6);
    this.lengthSelect.replaceChildren(
      ...NOTE_LENGTHS.map(([v, label]) => el("option", { value: String(v), textContent: label })),
      ...(known ? [] : [el("option", { value: String(len), textContent: `${+len.toFixed(3)} 拍` })]),
    );
    this.lengthSelect.value = String(known ? NOTE_LENGTHS.find(([v]) => Math.abs(v - len) < 1e-6)![0] : len);
    this.velocityInput.value = String(Math.round(this.roll.defaultVelocity * 127));
  }

  /** オニオンスキン: the other melodic tracks' notes behind this one's. */
  private refreshGhosts(): void {
    const t = this.track;
    this.roll.setGhosts(this.onion && t.kind === "melodic" ? this.project.tracks.filter((o) => o !== t && o.kind === "melodic").flatMap((o) => o.notes) : []);
  }

  /** 原曲の波形 over the audio track shown. */
  private refreshRef(): void {
    const t = this.track;
    this.refreshFit();
    if (t.kind !== "audio") return this.roll.setRef(null);
    const { tracks } = this.project;
    const auto = refTrack(tracks, t, undefined);
    const others = tracks.filter((o) => o.kind === "audio" && o !== t);
    this.refSelect.replaceChildren(
      el("option", { value: "auto", textContent: auto ? `自動(${auto.name})` : others.length ? "自動(このトラックがいちばん長い)" : "自動(ほかに音声トラックがありません)" }),
      ...others.map((o) => el("option", { value: o.id, textContent: o.name })),
      el("option", { value: "", textContent: "なし" }),
    );
    this.refSelect.value = t.ref === "" ? "" : others.some((o) => o.id === t.ref) ? t.ref! : "auto";
    const ref = refTrack(tracks, t, t.ref);
    this.roll.setRef(ref && { name: ref.name, clips: ref.notes });
  }

  /** The recording the bars are fitted to: the one shown over this track, or this track itself (it is the 原曲). */
  private get fitTrack(): Track {
    const { tracks } = this.project;
    const auto = refTrack(tracks, this.track, undefined);
    return auto ? (refTrack(tracks, this.track, this.track.ref || undefined) ?? auto) : this.track;
  }

  /** What the places pointed at were pointed at on: gone when it or the tempo changes (they are the song's seconds). */
  private get fitOf(): string {
    const { bpm, tempos, beatsPerBar } = this.project;
    const t = this.fitTrack;
    return JSON.stringify([t.id, t.notes, bpm, tempos, beatsPerBar]);
  }

  /** ① and ②, the bars they are, and the BPM that makes. */
  private fitted(): { bar: number; bars: number; bpm: number | null; raw: number } | null {
    const f = this.fit;
    if (!f || f.a === null) return null;
    const bars = f.b === null ? 0 : (f.bars ?? barsBetween(f.a, f.b, this.project));
    const raw = f.b === null ? 0 : bpmOf(f.b - f.a, bars, this.project.beatsPerBar);
    const bpm = f.b === null ? null : this.fitRound.checked ? roundBpm(raw, f.b - f.a, f.onSound.a && f.onSound.b ? SOUND_SEC : HAND_SEC) : Math.round(raw * 1000) / 1000;
    return { bar: f.bar ?? barFor(this.project, this.fitTrack, f.a, bpm), bars, bpm, raw };
  }

  private refreshFit(): void {
    const on = this.fit !== null && this.track.kind === "audio";
    this.fitToggle.textContent = "BPM と小節を原曲に合わせる";
    this.fitToggle.classList.toggle("on", this.fit !== null);
    this.fitRow.hidden = !on;
    if (!on) return this.roll.setPins([]);
    const f = this.fit!;
    if (f.a !== null && f.of !== this.fitOf) this.fit = { ...NO_FIT };
    const { a, b } = this.fit!;
    const r = this.fitted();
    this.fitPins[1].disabled = this.fitClear.disabled = this.fitBar.disabled = r === null;
    this.fitBar2.disabled = this.fitRound.disabled = !r || r.bpm === null;
    this.fitBar.value = r ? String(r.bar) : "";
    this.fitBar2.value = r && r.bpm !== null ? String(r.bar + r.bars) : "";
    const possible = !r || r.bpm === null || (r.bpm >= 20 && r.bpm <= 400);
    this.fitApply.disabled = !r || !possible;
    this.fitApply.textContent = r && r.bpm === null ? "位置だけ合わせる" : "合わせる";
    this.fitApply.title = r && r.bpm === null ? "BPM は今のまま、① をその小節の頭に動かします" : "BPM と小節の位置を原曲に合わせます(元に戻せます)";
    const lost = r && r.bpm !== null && this.project.tempos.length ? `(途中のテンポ変更 ${this.project.tempos.length} か所は消えます)` : "";
    this.fitSays.textContent = !r || r.bpm === null ? "" : !possible ? `${r.raw.toFixed(1)} BPM は使えません(20〜400)。小節の数を確かめてください` : `${r.bpm} BPM${Math.abs(r.raw - r.bpm) >= 0.0005 ? `(測ったまま ${r.raw.toFixed(2)})` : ""}${lost}`;
    const beat = (sec: number) => secToBeats(sec, this.project);
    this.roll.setPins([...(a === null ? [] : [{ beat: beat(a), label: "1" }]), ...(b === null ? [] : [{ beat: beat(b), label: "2" }])]);
  }

  /** ① or ② put at the position (on the beginning of a sound that is right there). */
  private pinFit(which: "a" | "b"): void {
    const f = this.fit;
    if (!f) return;
    const at = beatsToSec(this.positionBeat, this.project);
    const t = this.fitTrack;
    const sound = attackInSong(t, at, this.project, (id) => this.recordingOf(id));
    const sec = sound ?? at;
    if (which === "b" && f.a !== null && sec - f.a < 0.2) {
      this.info.textContent = "② は ① より後ろに置きます。① より先の小節の頭へ再生位置を動かしてから押してください。";
      return;
    }
    // (A new ①: ② and the bars said of the old one go.)
    this.fit = which === "a" ? { ...NO_FIT, a: sec, of: this.fitOf, onSound: { a: sound !== null, b: false } } : { ...f, b: sec, bars: null, onSound: { ...f.onSound, b: sound !== null } };
    const ms = Math.round((sec - at) * 1000);
    this.info.textContent = `${which === "a" ? "①" : "②"} を置きました${sound === null ? "(近くに音の立ち上がりがないので、再生位置そのまま)" : Math.abs(ms) < 1 ? "" : `(${Math.abs(ms)} ミリ秒${ms > 0 ? "後ろ" : "前"}の音の立ち上がりに付けました)`}。`;
    this.refreshFit();
  }

  private applyFit(): void {
    const r = this.fitted();
    const f = this.fit;
    if (!r || !f || f.a === null) return;
    this.stop();
    const { bar, bpm } = r;
    const t = this.fitTrack;
    const done = fitSong(this.project, t, f.a, bar, bpm);
    if ("blocked" in done) {
      this.info.textContent = `① を ${bar} 小節目にすると、「${done.blocked.name}」のクリップが曲の頭より前に出ます。① の小節の数を大きくしてください。`;
      return;
    }
    const beat = (bar - 1) * this.project.beatsPerBar;
    this.from = beatsToSec(beat, this.project);
    // (① stays, on its bar now: a second ② far off fits the rest.)
    this.fit = { ...f, a: this.from, b: null, bar, bars: null, of: this.fitOf };
    this.applyProject();
    this.reload();
    this.roll.show(beat);
    this.scheduleSave();
    this.commit();
    this.info.textContent = `「${t.name}」に合わせました: ${bpm === null ? "" : `${bpm} BPM、`}① が ${bar} 小節目の頭。${done.cut > 0 ? `曲の頭より前になる ${done.cut.toFixed(2)} 秒は切り詰めました(クリップの左端のドラッグで戻せます)。` : ""}「元に戻す」で戻せます。`;
  }

  /** 狙う線 of the audio track shown: the other tracks' notes as they are now. */
  private refreshAims(): void {
    this.refreshRef();
    const t = this.track;
    if (t.kind !== "audio") return this.roll.setAims(null);
    const { tracks } = this.project;
    const lead = aimTrack(tracks, undefined);
    const own = tracks.filter((o) => o.kind === "melodic");
    this.aimSelect.replaceChildren(
      el("option", { value: "auto", textContent: lead ? `自動(${lead.name})` : "自動(メロディがありません)" }),
      ...own.map((o) => el("option", { value: o.id, textContent: o.name })),
      el("option", { value: "", textContent: "なし" }),
    );
    this.aimSelect.value = t.aim === "" ? "" : own.some((o) => o.id === t.aim) ? t.aim! : "auto";
    this.aimDrumBox.checked = this.aimDrums;
    this.aimSelect.disabled = this.aimDrumBox.disabled = !this.aimsOn;
    this.aimToggle.textContent = `狙う線: ${this.aimsOn ? "オン" : "オフ"}`;
    this.aimToggle.classList.toggle("on", this.aimsOn);
    const lines = aimLines(tracks, t.aim, this.aimDrums);
    this.aimSays.textContent = this.aimsOn && !lines.length ? "線にする音符がないので、数字は拍からのずれです" : "";
    this.roll.setAims(this.aimsOn ? lines : null);
  }

  private slice(): void {
    const at = this.roll.position ?? secToBeats(this.from, this.project);
    this.sliceHere(at);
  }

  private sliceHere(at: number): void {
    const n = this.roll.sliceAt(at);
    if (this.track.kind === "audio") {
      this.info.textContent = n ? `${n === 1 ? "クリップ" : `${n} 個のクリップ`}を切りました(後ろ側を選んでいます)。` : "そこにクリップがありません。クリップの切りたい所を押して再生位置を置いてから切ってください。";
      return;
    }
    this.info.textContent = n ? `${n} 個の音符を再生位置で分けました。` : "再生位置をまたぐ音符がありません。目盛りで分けたい位置を選んでから押してください。";
  }

  /** The menu at a page position (a right-click, a long press): what can be done with the selection, or here. */
  private openMenu(clientX: number, clientY: number, note: Note | null, beat = 0, mark: number | null = null): void {
    this.closeMenu();
    const sel = this.roll.selectionSize;
    const item = (label: string, run: () => void, enabled = true) => {
      const b = button(label, "menu-item", () => {
        this.closeMenu();
        run();
      });
      b.disabled = !enabled;
      return b;
    };
    const items: HTMLElement[] = [];
    if (note?.clip) {
      const { fadeIn, fadeOut, marks, head } = note.clip;
      const put = (now: Note) => this.roll.putClips([now]);
      if (mark !== null) items.push(item("このマーカーを消す", () => put(removeMark(note, mark, this.project))), el("hr"));
      items.push(
        item("ここで切る", () => this.sliceHere(beat)),
        item("ここにマーカーを打つ", () => this.markHere(beat), mark === null),
        item("ここを拍に置く点にする", () => put(withHead(note, beat, this.project))),
        item("母音の頭を拍に置く点にする", () => this.headsToSounds()),
        ...(head !== undefined ? [item("拍に置く点をクリップの頭に戻す", () => put(withHead(note, note.start, this.project)))] : []),
        item("等速に戻す(マーカーも消す)", () => this.setRate(1), this.roll.picked.some((n) => n.clip?.marks || (n.clip?.rate ?? 1) !== 1)),
        ...(marks ? [item("マーカーを全部消す", () => put(marks.reduce((n) => removeMark(n, 0, this.project), note)))] : []),
        ...(fadeIn || fadeOut ? [item("クリップのフェードを消す", () => put({ ...note, clip: { ...note.clip!, fadeIn: undefined, fadeOut: undefined } }))] : []),
        el("hr"),
      );
    }
    else if (note) items.push(el("p", { className: "menu-note fine", textContent: `スポイト: 次に置く音符を 長さ ${+note.length.toFixed(3)} 拍・強さ ${Math.round(note.velocity * 127)} にしました` }));
    items.push(
      item("コピー", () => this.roll.copy(), sel > 0),
      item("切り取り", () => this.roll.copy(true), sel > 0),
      item("貼り付け(再生位置に)", () => this.roll.paste(), this.roll.hasClipboard),
      item("複製(直後に)", () => this.roll.duplicateSelected(), sel > 0),
      item("削除", () => this.roll.deleteSelected(), sel > 0),
      el("hr"),
      item("すべて選択", () => this.roll.selectAll(), this.roll.notes.length > 0),
      item("選択を解除", () => this.roll.selectNone(), sel > 0),
      el("hr"),
      item("1 オクターブ上げる", () => this.roll.transposeSelected(12), sel > 0 && this.track.kind === "melodic"),
      item("1 オクターブ下げる", () => this.roll.transposeSelected(-12), sel > 0 && this.track.kind === "melodic"),
      this.track.kind === "audio" ? item("グリッドへ寄せる", () => this.clipsToGrid(), this.roll.notes.length > 0) : item("クオンタイズ", () => this.quantize(), this.roll.notes.length > 0),
      item("再生位置でスライス", () => this.slice(), this.roll.notes.length > 0),
      item(`一括変更…(${sel ? `選んだ ${sel} 個` : "すべて"})`, () => this.openBatch(clientX, clientY), this.roll.notes.length > 0),
    );
    this.showMenu(clientX, clientY, items);
  }

  /** 一括変更: the length (beats) and velocity (1–127) of the selection, set / ×  / ± (Domino's 一括変更). */
  private openBatch(clientX: number, clientY: number): void {
    const lengthField = el("input", { type: "text", placeholder: "例: 0.5 / *2 / +0.25", ariaLabel: "長さ(拍)", inputMode: "decimal" });
    const velocityField = el("input", { type: "text", placeholder: "例: 100 / *0.8 / -10", ariaLabel: "強さ(1〜127)", inputMode: "decimal" });
    const error = el("p", { className: "warn", hidden: true });
    const apply = () => {
      const lenText = lengthField.value;
      const velText = velocityField.value;
      const bad = (text: string) => text.trim() !== "" && Number.isNaN(applyExpression(text, 1) ?? 0);
      if (bad(lenText) || bad(velText)) {
        error.textContent = "数(0.5)、倍率(*2)、足し引き(+10 / -10)のどれかで書いてください。";
        error.hidden = false;
        return;
      }
      const n = this.roll.changeNotes((note) => {
        const len = applyExpression(lenText, note.length);
        if (len !== null) note.length = len;
        const vel = applyExpression(velText, note.velocity * 127);
        if (vel !== null) note.velocity = Math.max(1, Math.min(127, Math.round(vel))) / 127;
      });
      this.closeMenu();
      this.info.textContent = `${n} 個の音符を一括変更しました。「元に戻す」で戻せます。`;
    };
    const form = el("form", { className: "batch-form" }, [
      el("p", { className: "control-label", textContent: `一括変更(${this.roll.selectionSize ? `選んだ ${this.roll.selectionSize} 個` : "すべての音符"})` }),
      el("label", { className: "control" }, [el("span", { className: "fine", textContent: "長さ(拍)" }), lengthField]),
      el("label", { className: "control" }, [el("span", { className: "fine", textContent: "強さ(1〜127)" }), velocityField]),
      el("p", { className: "fine", textContent: "数で指定、*2 で 2 倍、+10 / -10 で足し引き。空欄は変えません。" }),
      error,
      el("div", { className: "row" }, [el("button", { type: "submit", className: "button small primary", textContent: "変更する" }), button("やめる", "small", () => this.closeMenu())]),
    ]);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      apply();
    });
    this.showMenu(clientX, clientY, [form]);
    lengthField.focus();
  }

  private showMenu(clientX: number, clientY: number, items: HTMLElement[]): void {
    this.closeMenu();
    const menu = el("div", { className: "roll-menu", role: "menu" }, items);
    document.body.append(menu);
    // Inside the window, next to the pointer.
    const w = menu.offsetWidth;
    const h = menu.offsetHeight;
    menu.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, clientX))}px`;
    menu.style.top = `${Math.max(8, Math.min(window.innerHeight - h - 8, clientY))}px`;
    this.menu = menu;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !menu.contains(e.target as Node)) this.closeMenu();
    };
    // A scroll elsewhere (the page) closes it; scrolling the menu itself does not.
    const onScroll = (e: Event) => {
      if (!(e.target instanceof Node && menu.contains(e.target))) this.closeMenu();
    };
    setTimeout(() => {
      if (this.menu !== menu) return;
      document.addEventListener("pointerdown", close, true);
      document.addEventListener("keydown", close, true);
      window.addEventListener("scroll", onScroll, true);
    });
    this.menuCleanup = () => {
      document.removeEventListener("pointerdown", close, true);
      document.removeEventListener("keydown", close, true);
      window.removeEventListener("scroll", onScroll, true);
    };
  }

  private menuCleanup: () => void = () => {};

  private closeMenu(): void {
    if (!this.menu) return;
    this.menu.remove();
    this.menu = null;
    this.menuCleanup();
  }

  // ------------------------------------------------------------- quantize, step input

  private quantize(): void {
    if (!(this.roll.grid > 0)) {
      this.info.textContent = "吸着が「吸着なし」のときはクオンタイズできません。吸着の幅を選んでください。";
      return;
    }
    const all = this.roll.selectionSize === 0;
    const changed = this.roll.quantize();
    this.info.textContent = changed ? `${all ? "すべての" : "選んだ"}音符のうち ${changed} 個を吸着の線に合わせました。「元に戻す」で戻せます。` : "どの音符もすでに吸着の線の上にあります。";
  }

  /** The step position (beats), without the rounding a trip through seconds leaves. */
  private get stepAt(): number {
    return Math.round(secToBeats(this.from, this.project) * 1e6) / 1e6;
  }

  /** One step of step input (beats): the grid, or the last note length with no grid. */
  private get stepBeats(): number {
    return this.roll.grid > 0 ? this.roll.grid : this.roll.lastLength;
  }

  private setStepMode(on: boolean): void {
    this.stepMode = on;
    this.stepHeld.clear();
    if (on && this.playing) {
      this.from = this.currentSec();
      this.stop();
    }
    this.refreshButtons();
  }

  /** Moves the step position (beats) and shows it. */
  private stepTo(beat: number): void {
    this.from = beatsToSec(Math.max(0, beat), this.project);
    this.showPosition(this.from);
    this.roll.setPlayhead(Math.max(0, beat), true);
  }

  /**
   * A key of the keyboard, while step input is on: down puts a note in at the
   * position (keys held together make a chord) and moves on one step. Returns
   * whether the key was taken (then it is not played on the keyboard's sound).
   */
  stepNote(pitch: number, down: boolean): boolean {
    if (!down) return this.stepHeld.delete(pitch);
    if (!this.stepMode || !this.visible || this.playing || this.track.kind !== "melodic") return false;
    const chord = this.stepHeld.size > 0;
    if (!chord) this.stepChordStart = this.stepAt;
    this.stepHeld.add(pitch);
    const step = this.stepBeats;
    this.roll.insertNote(this.stepChordStart, step, pitch, this.roll.defaultVelocity || DEFAULT_VELOCITY, chord);
    this.stepHistory.push({ start: this.stepChordStart, pitch });
    // (It sounds through the keyboard itself: the page plays every key, through the track's effects in this view.)
    if (!chord || !this.stepLastChord) this.stepLastChord = { start: this.stepChordStart, pitches: [] };
    this.stepLastChord.pitches.push(pitch);
    this.stepTo(this.stepChordStart + step);
    return true;
  }

  /** タイ: the last chord put in is held one step longer, and the position moves on with it. */
  private stepTie(): void {
    const chord = this.stepLastChord;
    if (!chord) {
      this.info.textContent = "タイは、ステップ入力で音符を入れた直後に使います。";
      return;
    }
    const step = this.stepBeats;
    this.roll.lengthenAt(chord.start, chord.pitches, step);
    this.stepTo(this.stepAt + step);
  }

  private stepRest(): void {
    this.stepTo(this.stepAt + this.stepBeats);
  }

  private stepBack(): void {
    const last = this.stepHistory.pop();
    if (!last) {
      this.stepTo(this.stepAt - this.stepBeats);
      return;
    }
    this.roll.removeNoteAt(last.start, last.pitch);
    this.stepTo(last.start);
  }

  // ------------------------------------------------------------- the selected track's effects

  /** The effects of the selected track. */
  trackFx(): FxSettings {
    return this.track.fx;
  }

  get trackName(): string {
    return this.track.name;
  }

  /** The selected track's id (what the effects panel edits when it shows a track). */
  get trackId(): string {
    return this.track.id;
  }

  /** Every track, by id and name (what a sidechain can listen to). */
  trackChoices(): { id: string; name: string }[] {
    return this.project.tracks.map((t) => ({ id: t.id, name: t.name }));
  }

  /** Changes the selected track's effects (heard at once, kept). */
  updateTrackFx(change: (fx: FxSettings) => void): void {
    const t = this.track;
    const fx = structuredClone(t.fx);
    change(fx);
    // (An effect the automatic mixing put in, once changed by hand, is the user's: it leaves it be from then on.)
    for (const k of ["eq", "duck", "reverb", "transient", "clip", "chorus", "delay"] as const) {
      const { auto: _was, ...before } = t.fx[k];
      const { auto: _now, ...after } = fx[k];
      if (JSON.stringify(before) === JSON.stringify(after)) continue;
      // (Said outright where an unmarked one may still be taken for an early automatic one: madeByAuto.)
      if (k === "eq" || k === "duck" || k === "reverb") fx[k].auto = false;
      else delete fx[k].auto;
    }
    if (!fx.eq.auto) delete fx.eq.toneDb;
    t.fx = fx;
    this.client.setTrackMix(t.id, this.mixOf(t, fx));
    this.scheduleSave();
    this.commitSoon();
    this.onLiveChange();
    const on = Object.values(fx).some((g) => (g as { on?: boolean }).on);
    if (on !== !!this.trackList.children[this.selected]?.querySelector(".fx-mark")) this.renderTracks();
  }

  /** The effects on the whole mix. */
  masterFx(): FxSettings {
    return this.project.masterFx;
  }

  /** Changes the master's effects (`byAuto`: the automatic mixing does; otherwise what it had put in is the user's once changed). */
  updateMasterFx(change: (fx: FxSettings) => void, byAuto = false): void {
    const fx = structuredClone(this.project.masterFx);
    change(fx);
    if (!byAuto)
      for (const k of ["air", "clip", "transient", "compressor", "saturation", "limiter"] as const) if (fx[k].auto && JSON.stringify(fx[k]) !== JSON.stringify(this.project.masterFx[k])) delete fx[k].auto;
    this.project.masterFx = fx;
    this.client.setMasterFx(fx);
    this.scheduleSave();
    this.commitSoon();
  }

  /** The tracks as played: with the metronome when it sounds. */
  private playSpecs(): TrackSpec[] {
    const click = this.metronomeSpec();
    return click ? [...this.trackSpecs(), click] : this.trackSpecs();
  }

  private trackSpecs(): TrackSpec[] {
    const kit = this.kitSpec();
    return this.project.tracks
      .filter((t) => t.kind !== "melodic" || t.instrument !== null)
      .map((t) => {
        if (t.kind === "audio") {
          const seq = clipsToSeq(t.notes, this.project, t.crossfade);
          return { id: t.id, instrument: "audio", notes: seq.notes, clips: seq.clips, fades: fadesOf(t), ...this.mixOf(t) };
        }
        // (音階セット: a cut per note name; no portamento.)
        const set = t.kind === "melodic" && t.instrument === CHOP;
        const glide = t.kind === "drum" || set ? 0 : t.glide;
        return {
        id: t.id,
        instrument: t.kind === "drum" ? "drum" : t.instrument!,
        chop: set ? { slots: [...t.chop.slots], fill: t.chop.fill } : undefined,
        samples: t.kind === "drum" ? kit.samples : undefined,
        drumKeys: t.kind === "drum" ? kit.keys : undefined,
        // (A drum track: without the notes of the kit's muted — or not soloed — instruments.)
        notes: toSeqNotes(t.kind === "melodic" ? withHarmony(t.notes, t.harmony, glide) : t.notes.filter((n) => kitHears(this.project.kit, n.pitch)), this.project, glide > 0, t.kind === "melodic" ? seqExprOf(t) : undefined),
        glide,
        ...playOf(t),
        vibrato: t.kind === "melodic" ? longVibratoOf(t, this.project.bpm) : null,
        bends: t.kind === "melodic" ? noteBendsOf(t) : null,
        synth: t.instrument === BACKING ? t.synth : undefined,
        ...this.mixOf(t),
        };
      });
  }

  // ------------------------------------------------------------- playback

  /** One hit of the selected track, on the note it plays most (its cut's own pitch while it has none). */
  private strike(): void {
    const t = this.track;
    const count = new Map<number, number>();
    for (const n of t.notes) count.set(n.pitch, (count.get(n.pitch) ?? 0) + 1);
    const most = [...count].sort((a, b) => b[1] - a[1])[0]?.[0];
    const first = t.instrument === CHOP ? t.chop.slots.findIndex((x) => x !== null) : -1;
    const root = playsCut(t) ? this.options.find((o) => o.id === t.instrument)?.root : undefined;
    this.preview(Math.round(most ?? root ?? (first >= 0 ? 60 + first : 60)));
  }

  private preview(pitch: number): void {
    if (this.playing || this.track.kind === "audio") return;
    if (this.track.kind === "drum") {
      const key = this.rowKeys[pitch];
      if (key !== undefined) this.onKitHit(key);
      return;
    }
    if (this.track.instrument === BACKING) this.client.previewSynth(this.track.synth, pitch);
    else if (this.track.instrument === CHOP) {
      const cut = this.chopCutAt(this.track, pitch);
      if (cut) this.client.previewNote(cut, pitch, undefined, playOf(this.track));
    } else if (this.track.instrument) this.client.previewNote(this.track.instrument, pitch, undefined, playOf(this.track));
  }

  /** The loop range in song seconds, null while it is off. */
  private loopSecs(): { a: number; b: number } | null {
    const { loop } = this.project;
    if (!loop.on) return null;
    const a = beatsToSec(loop.start, this.project);
    const b = beatsToSec(loop.end, this.project);
    return b > a ? { a, b } : null;
  }

  /** The loop the playhead's clock wraps at: the one the engine was last given (not the one being dragged). */
  private clockLoop: { a: number; b: number } | null = null;

  /**
   * The loop to the engine. While playing, the playhead's clock starts again from where the song is, so it follows
   * the new loop from here as the engine does; a song already past the new loop's end goes to the loop's start.
   */
  private sendLoop(): void {
    // (The master line's seconds follow the tempo too: it goes wherever the loop does.)
    this.sendMasterAuto();
    const next = this.loopSecs();
    if (this.startedAt !== null) {
      const pos = this.currentSec();
      if (next && pos >= next.b && !this.recording) {
        this.from = next.a;
        this.start();
        return;
      }
      const now = this.client.currentTime;
      this.from = pos;
      if (now !== null) this.startedAt = Math.max(now, this.startedAt);
    }
    this.postLoop(next);
  }

  private postLoop(loop: { a: number; b: number } | null): void {
    this.clockLoop = loop;
    this.client.setSongLoop(loop ? { startSec: loop.a, endSec: loop.b } : null);
  }

  /** A new loop range (beats), switched on. */
  private setLoopRange(start: number, end: number): void {
    const s = Math.max(0, start);
    this.project.loop = { start: s, end: Math.max(end, s + 1 / 16), on: true };
    this.roll.setLoop(this.project.loop);
    this.sendLoop();
    this.refreshButtons();
    this.scheduleSave();
  }

  /** The loop from the bar inputs: from the start of one bar to the end of another (the end at least one bar on). */
  private loopFromInputs(): void {
    const bpb = this.project.beatsPerBar;
    const from = Math.max(1, Number(this.loopFrom.value) || 1);
    const to = Math.max(from, Number(this.loopTo.value) || from);
    this.setLoopRange((from - 1) * bpb, to * bpb);
  }

  /** The quick loop buttons: this bar, the selected notes' bars, between markers. */
  private loopAround(kind: "bar" | "selection" | "marker"): void {
    const bpb = this.project.beatsPerBar;
    // (Playing: the bar the playhead is in now.)
    const beat = secToBeats(this.currentSec(), this.project);
    const barStart = (b: number) => Math.floor(b / bpb + 1e-9) * bpb;
    const barEnd = (b: number) => Math.max(bpb, Math.ceil(b / bpb - 1e-9) * bpb);
    if (kind === "bar") this.setLoopRange(barStart(beat), barStart(beat) + bpb);
    else if (kind === "selection") {
      const span = this.roll.selectionSpan;
      if (span) this.setLoopRange(barStart(span.start), Math.max(barEnd(span.end), barStart(span.start) + bpb));
    } else if (kind === "marker") {
      const marks = this.project.markers;
      const before = [...marks].reverse().find((m) => m.beat <= beat + 1e-9);
      const after = marks.find((m) => m.beat > beat + 1e-9);
      const start = before?.beat ?? 0;
      this.setLoopRange(start, after?.beat ?? Math.max(barEnd(this.lastBeat()), start + bpb));
    }
  }

  private setLoopOn(on: boolean): void {
    this.project.loop.on = on;
    this.roll.setLoop(this.project.loop);
    this.sendLoop();
    this.refreshButtons();
    this.scheduleSave();
  }

  /** The tracks to the engine again; a song playing goes on from where it is. */
  private reload(): void {
    this.onBeforeLoad();
    const position = this.currentSec();
    this.client.loadTracks(this.startedAt !== null ? this.playSpecs() : this.trackSpecs());
    if (this.startedAt !== null) {
      this.from = position;
      this.start();
    } else this.sendLoop();
  }

  /** The playing position (song seconds), or where playback would start. */
  currentSec(): number {
    const now = this.client.currentTime;
    if (this.startedAt === null || now === null) return this.from;
    let pos = this.from + Math.max(0, now - this.startedAt);
    const loop = this.clockLoop;
    if (loop && this.from < loop.b && pos >= loop.b) pos = loop.a + ((pos - loop.b) % (loop.b - loop.a));
    return pos;
  }

  private currentBeat(): number {
    return secToBeats(this.currentSec(), this.project);
  }

  /** A note in the middle of a track's notes (C4 without any): what a 音色 is tried on. */
  private middleOf(t: Track): number {
    if (!t.notes.length) return 60;
    const pitches = t.notes.map((n) => n.pitch).sort((a, b) => a - b);
    return pitches[pitches.length >> 1];
  }

  private lastBeat(): number {
    return Math.max(0, ...this.project.tracks.map((t) => songEnd(t.notes)));
  }

  toggle(): void {
    if (this.playing) {
      const rec = this.recording;
      if (rec) {
        // Back to where the recording started, to hear it.
        this.stop();
        this.from = beatsToSec(rec.startBeat, this.project);
        this.showPosition(this.from);
        this.roll.setPlayhead(rec.startBeat);
        return;
      }
      this.from = this.currentSec();
      this.stop();
      return;
    }
    const endSec = beatsToSec(this.lastBeat(), this.project);
    if (!this.project.loop.on && this.from >= endSec) this.from = 0;
    // (With the loop on, a start past its end begins at its start: the loop is what is to be heard.)
    const loop = this.loopSecs();
    if (loop && this.from >= loop.b) this.from = loop.a;
    this.start();
  }

  private start(): void {
    this.client.setTempo(this.project.bpm);
    this.client.loadTracks(this.playSpecs());
    this.sendMasterAuto();
    this.postLoop(this.loopSecs());
    this.startedAt = this.client.playSong(this.from);
    // (A new playback: the 0 dB 超え mark says what this one does, not a playback before.)
    for (const mark of this.clipMarks) mark.hidden = true;
    this.playButton.textContent = "■ 停止";
    this.summarize();
    this.onPlayingChange(true);
    cancelAnimationFrame(this.frame);
    const tick = () => {
      if (this.startedAt === null) return;
      const beat = this.currentBeat();
      // (A recording goes on past the last note.)
      if (!this.recording && !this.project.loop.on && beat > this.lastBeat() + END_PAD_BEATS) {
        this.from = 0;
        this.stop();
        return;
      }
      this.roll.setPlayhead(beat, true);
      this.showPosition(beatsToSec(beat, this.project));
      this.lightLamps(beat);
      this.frame = requestAnimationFrame(tick);
    };
    this.frame = requestAnimationFrame(tick);
  }

  /**
   * The lamps at a beat (null: all off): a track is lit where a note is under the playhead and the track is heard
   * (not muted; with a solo on, only the soloed ones). A short note (a drum hit) stays lit a quarter beat, so it is seen.
   */
  private lightLamps(beat: number | null): void {
    const tracks = this.project.tracks;
    const soloing = tracks.some((t) => soloOf(this.project, t));
    tracks.forEach((t, i) => {
      const lamp = this.trackLamps[i];
      if (!lamp) return;
      let on = false;
      if (beat !== null && !t.mute && (!soloing || soloOf(this.project, t)) && (t.kind === "audio" || t.instrument)) {
        for (const n of t.notes) {
          if (n.start > beat) break;
          if (beat < n.start + Math.max(n.length, 0.25)) {
            on = true;
            break;
          }
        }
      }
      lamp.classList.toggle("on", on);
    });
  }

  /** The selected track's notes along the seek bar, merged into stretches: where in the song it plays. */
  private drawSeekActivity(): void {
    const canvas = this.seekActivity;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const g = canvas.getContext("2d");
    if (!g) return;
    g.clearRect(0, 0, canvas.width, canvas.height);
    const max = Number(this.seekBar.max) || 1;
    // (Everything shorter than a pixel still shows: a drum hit is a tick.)
    const x = (beat: number) => (Math.min(max, Math.max(0, beat)) / max) * canvas.width;
    g.fillStyle = getComputedStyle(canvas).color;
    let from = -1;
    let to = -1;
    const flush = () => {
      if (from >= 0) g.fillRect(x(from), 0, Math.max(dpr, x(to) - x(from)), canvas.height);
    };
    for (const n of this.track?.notes ?? []) {
      if (n.start <= to + 1e-9) to = Math.max(to, n.start + n.length);
      else {
        flush();
        from = n.start;
        to = n.start + n.length;
      }
    }
    flush();
  }

  // ------------------------------------------------------------- recording (design.md 13)

  get isRecording(): boolean {
    return this.recording !== null;
  }

  private toggleRecording(): void {
    if (this.recording) {
      this.toggle();
      return;
    }
    if (this.track.kind === "audio") {
      this.info.textContent = "音声トラックには録音できません。音符を入れるトラック(音源のトラックかドラムトラック)を選んでください。";
      return;
    }
    if (this.playing) this.stop();
    const startBeat = Math.max(0, secToBeats(this.from, this.project));
    this.recording = { startBeat, held: new Map(), notes: [] };
    // One bar of count-in before it.
    this.from = beatsToSec(startBeat - this.project.beatsPerBar, this.project);
    this.recordButton.textContent = "■ 録音を止める";
    this.recordButton.classList.add("recording");
    this.info.textContent = `録音: 1 小節のカウントのあと、「${this.track.name}」に入ります。`;
    this.start();
  }

  /** A key pressed or let go while recording: kept as a note where the song is (as heard). Whether it was taken. */
  recordNote(pitch: number, down: boolean, velocity = DEFAULT_VELOCITY): boolean {
    const rec = this.recording;
    if (!rec || this.startedAt === null) return false;
    // Where the player was when what is heard now was made.
    const beat = secToBeats(this.currentSec() - this.client.outputLatency, this.project);
    if (down) {
      // (A little early on the first beat counts as on it; earlier is the count-in.)
      if (beat < rec.startBeat - 0.5) return true;
      rec.held.set(pitch, { start: Math.max(rec.startBeat, beat), velocity });
      return true;
    }
    const held = rec.held.get(pitch);
    if (!held) return false;
    rec.held.delete(pitch);
    this.keepRecorded(rec, pitch, held, beat);
    return true;
  }

  private keepRecorded(rec: { notes: Note[] }, pitch: number, held: { start: number; velocity: number }, end: number): void {
    const { loop } = this.project;
    // Let go after the loop wrapped: it ends at the loop's end.
    if (end <= held.start) end = loop.on && held.start < loop.end ? loop.end : held.start + 1 / 16;
    rec.notes.push({ id: newId(), start: held.start, length: Math.max(1 / 64, end - held.start), pitch, velocity: Math.max(0.05, Math.min(1, held.velocity)) });
    this.info.textContent = `録音中… ${rec.notes.length} 音`;
  }

  /** The recording has ended (playback stopped, keys still held let go at `end`): its notes join the track, as one step to undo. */
  private finishRecording(rec: NonNullable<RollPanel["recording"]>, end: number): void {
    this.recordButton.textContent = "● 録音";
    this.recordButton.classList.remove("recording");
    for (const [pitch, held] of rec.held) this.keepRecorded(rec, pitch, held, end);
    if (!rec.notes.length) {
      this.info.textContent = "録音した音符はありません。";
      return;
    }
    const t = this.track;
    if (t.kind === "drum") {
      const merged = [...t.notes, ...rec.notes];
      const rows = drumRows(this.project.kit, merged);
      if (rows.join() === this.rowKeys.join()) {
        this.roll.setNotes(merged.map((n) => ({ ...n, pitch: rows.indexOf(n.pitch) })));
        this.changed(this.roll.notes);
      } else {
        // New rows: the roll is drawn again (its undo starts afresh).
        t.notes = sortNotes(merged);
        this.showTrackInRoll();
        this.reload();
        this.renderTracks();
        this.scheduleSave();
        this.commit();
      }
    } else {
      this.roll.setNotes([...this.roll.notes, ...rec.notes]);
      this.changed(this.roll.notes);
    }
    this.refreshButtons();
    this.info.textContent = `${rec.notes.length} 音を録音しました(「元に戻す」で取り消せます。ずれはクオンタイズで整えられます)。`;
  }

  /** The metronome's clicks (beats from a bar before `fromBeat` to past the song), when it sounds. */
  private metronomeSpec(): TrackSpec | null {
    if (!(this.metronome || this.recording)) return null;
    const bpb = this.project.beatsPerBar;
    const { num, den } = this.project.timeSig;
    const unit = 4 / den;
    const fromBar = Math.floor(secToBeats(this.from, this.project) / bpb) - 1;
    const last = Math.max(this.lastBeat(), this.project.loop.on ? this.project.loop.end : 0, secToBeats(this.from, this.project)) + bpb * 64;
    const notes = [];
    for (let k = Math.max(-1, fromBar) * num; k * unit < last; k++) {
      const start = beatsToSec(k * unit, this.project);
      const down = ((k % num) + num) % num === 0;
      notes.push({ start, end: start + 0.03, note: down ? 76 : 77, velocity: down ? 1 : 0.55, drum: true });
    }
    return { id: METRONOME, instrument: "backing", notes, gain: 2, pan: 0, mute: false, solo: false, fx: null };
  }

  /** Stops playback keeping the position where it is now. */
  pause(): void {
    if (!this.playing) return;
    this.from = this.currentSec();
    this.stop();
  }

  /** Stops playback (the position stays where it was). */
  stop(): void {
    cancelAnimationFrame(this.frame);
    this.lightLamps(null);
    if (this.startedAt === null) return;
    // A recording ends here: where the keys still held are let go, before the clock stops.
    const rec = this.recording;
    const recEnd = rec ? secToBeats(this.currentSec() - this.client.outputLatency, this.project) : 0;
    this.recording = null;
    this.startedAt = null;
    this.client.stopSong();
    this.client.setTempo(this.project.bpm);
    this.playButton.textContent = "▶ 再生";
    this.summarize();
    this.roll.setPlayhead(secToBeats(this.from, this.project));
    this.showPosition(this.from);
    this.onPlayingChange(false);
    // (After playback has stopped: adding the notes reloads the tracks, which must not start it again.)
    if (rec) this.finishRecording(rec, recEnd);
  }

  // ------------------------------------------------------------- the screen

  private showPosition(sec: number): void {
    const beat = secToBeats(sec, this.project);
    if (!this.seeking) {
      this.refreshSeekRange(beat);
      this.seekBar.value = String(beat);
    }
    const bpb = this.project.beatsPerBar;
    const bar = Math.floor(beat / bpb + 1e-9);
    const unit = 4 / this.project.timeSig.den;
    this.position.textContent = this.recording && beat < this.recording.startBeat ? `カウント ${Math.ceil((this.recording.startBeat - beat) / unit)}` : `${bar + 1} 小節 ${Math.floor((beat - bar * bpb) / unit + 1e-9) + 1} 拍`;
    if (!this.playing) this.roll.setPlayhead(beat);
  }

  /** The seek bar reaches a bar past the last note (at least 4 bars, and past the loop and the position). */
  private refreshSeekRange(at = 0): void {
    const bpb = this.project.beatsPerBar;
    const end = Math.max(this.lastBeat() + bpb, this.project.loop.end, at, bpb * 4);
    const max = String(Math.ceil(end / bpb) * bpb);
    if (this.seekBar.max !== max) {
      this.seekBar.max = max;
      this.drawSeekLoop();
    }
  }

  /** The song WAV's loudness target (LUFS), or null to leave it as it is. */
  get exportLoudness(): { targetLufs: number; label: string } | null {
    const v = this.loudnessSelect.value;
    return v === "niconico" ? { targetLufs: -15, label: "ニコニコ動画向け" } : v === "youtube" ? { targetLufs: -14, label: "YouTube・配信向け" } : v === "loud" ? { targetLufs: -11, label: "大きめ" } : null;
  }

  /**
   * The engine's meter readings: each track's bar (it rises at once and falls back about 25 dB a second), the
   * master's bar, peak (held two seconds) and loudness, and the clip mark once the output passes 0 dB.
   */
  showMeters(m: { tracks: [string, number][]; peakL: number; peakR: number; shortTerm: number }): void {
    const fall = 1.3;
    const toDb = (p: number) => (p > 1e-6 ? 20 * Math.log10(p) : -Infinity);
    const bar = (fills: HTMLElement[], db: number) => {
      // (−48 dB at the bottom / left to 0 dB at the top / right; red past 0. The CSS takes the level as a width or a height.)
      for (const fill of fills) {
        fill.style.setProperty("--level", String(Math.max(0, Math.min(1, (db + 48) / 48))));
        fill.classList.toggle("over", db > 0);
      }
    };
    const seen = new Set<string>();
    for (const [id, peak] of m.tracks) {
      const meter = this.trackMeters.get(id);
      if (!meter) continue;
      seen.add(id);
      meter.db = Math.max(toDb(peak), meter.db - fall);
      bar(meter.fills, meter.db);
    }
    for (const [id, meter] of this.trackMeters) {
      if (seen.has(id)) continue;
      meter.db -= fall;
      bar(meter.fills, meter.db);
    }
    const peakDb = toDb(Math.max(m.peakL, m.peakR));
    this.masterDb = Math.max(peakDb, this.masterDb - fall);
    bar(this.masterFills, this.masterDb);
    const now = performance.now();
    if (peakDb >= this.masterHold.db || now - this.masterHold.at > 2000) this.masterHold = { db: peakDb, at: now };
    if (peakDb > 0) for (const mark of this.clipMarks) mark.hidden = false;
    const lufs = Number.isFinite(m.shortTerm) && m.shortTerm > -70 ? `${m.shortTerm.toFixed(1)} LUFS` : "— LUFS";
    for (const text of this.masterTexts) text.textContent = `ピーク ${Number.isFinite(this.masterHold.db) ? this.masterHold.db.toFixed(1) : "−∞"} dB・${lufs}`;
  }

  /** The seek bar's thumb is this wide: its track runs from half of it in to half of it short of the end. */
  private static readonly SEEK_INSET_PX = 8;

  /** The loop range over the seek bar (where the thumb's centre would stand at each end). */
  private drawSeekLoop(): void {
    const { loop } = this.project;
    const max = Number(this.seekBar.max) || 1;
    const at = (beat: number) => `calc(${RollPanel.SEEK_INSET_PX}px + (100% - ${2 * RollPanel.SEEK_INSET_PX}px) * ${Math.min(1, Math.max(0, beat / max))})`;
    this.loopBand.style.left = at(loop.start);
    this.loopBand.style.width = `calc(${at(loop.end)} - ${at(loop.start)})`;
    this.loopStartGrip.style.left = at(loop.start);
    this.loopEndGrip.style.left = at(loop.end);
    this.seekWrap.classList.toggle("loop-on", loop.on);
    this.drawSeekActivity();
  }

  /** One end of the loop dragged along the seek bar: to whole bars (beats with Alt), the loop switched on, kept at least a beat long. */
  private grabLoopEnd(grip: HTMLElement, end: "start" | "end"): void {
    let dragging = false;
    const beatAt = (event: PointerEvent) => {
      const box = this.seekBar.getBoundingClientRect();
      const inset = RollPanel.SEEK_INSET_PX;
      const share = Math.min(1, Math.max(0, (event.clientX - box.left - inset) / Math.max(1, box.width - 2 * inset)));
      const step = event.altKey ? 1 : this.project.beatsPerBar;
      return Math.round((share * Number(this.seekBar.max)) / step) * step;
    };
    grip.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      dragging = true;
      grip.setPointerCapture?.(event.pointerId);
      grip.classList.add("dragging");
    });
    grip.addEventListener("pointermove", (event) => {
      if (!dragging) return;
      const beat = beatAt(event);
      const { loop } = this.project;
      const start = end === "start" ? Math.min(beat, loop.end - 1) : loop.start;
      const stop = end === "end" ? Math.max(beat, loop.start + 1) : loop.end;
      if (start === loop.start && stop === loop.end && loop.on) return;
      this.project.loop = { start: Math.max(0, start), end: stop, on: true };
      this.roll.setLoop(this.project.loop);
      this.drawSeekLoop();
      this.refreshButtons();
    });
    const finish = () => {
      if (!dragging) return;
      dragging = false;
      grip.classList.remove("dragging");
      this.sendLoop();
      this.scheduleSave();
    };
    grip.addEventListener("pointerup", finish);
    grip.addEventListener("pointercancel", finish);
  }

  private refreshButtons(): void {
    const none = this.roll.selectionSize === 0;
    this.deleteButton.disabled = none;
    this.duplicateButton.disabled = none;
    for (const b of this.transposeButtons) b.disabled = none;
    this.refreshUndo();
    this.refreshTrackOps();
    this.refreshClips();
    const { loop } = this.project;
    const range = this.rangeText();
    this.arrangeLabel.textContent = `範囲(${range}、目盛りをドラッグで選ぶ):`;
    this.loopButton.textContent = `ループ: ${loop.on ? `オン(${range})` : "オフ"}`;
    this.loopButton.classList.toggle("on", loop.on);
    this.bassLevelSelect.value = String(this.project.bassLevelDb);
    this.chordsLevelSelect.value = String(this.project.chordsLevelDb);
    this.drumsLevelSelect.value = String(this.project.drumsLevelDb);
    this.drumsAutoBox.checked = this.project.drumsAuto;
    this.thickSelect.value = this.project.thick;
    this.finishSelect.value = this.project.finish;
    this.echoSelect.value = this.project.echo;
    this.dynamicsSelect.value = this.project.dynamics;
    this.wideSelect.value = this.project.wide;
    this.drawSeekLoop();
    // (Bars shown as numbers: a range off the bar lines shows its fraction.)
    const bars = (beats: number) => String(+(beats / this.project.beatsPerBar).toFixed(2));
    if (document.activeElement !== this.loopFrom) this.loopFrom.value = bars(loop.start + this.project.beatsPerBar);
    if (document.activeElement !== this.loopTo) this.loopTo.value = bars(loop.end);
    this.loopSelectionButton.disabled = none;
    this.loopMarkerButton.disabled = this.project.markers.length === 0;
    this.selectToggle.textContent = `範囲選択: ${this.roll.selectMode ? "オン" : "オフ"}`;
    this.clearButton.disabled = this.roll.notes.length === 0;
    this.quantizeButton.disabled = this.roll.notes.length === 0;
    this.copyButton.disabled = none;
    this.pasteButton.disabled = !this.roll.hasClipboard;
    this.selectAllButton.disabled = this.roll.notes.length === 0;
    for (const b of this.nudgeButtons) b.disabled = none;
    this.sliceButton.disabled = this.roll.notes.length === 0;
    this.onionToggle.classList.toggle("on", this.onion);
    this.metronomeToggle.classList.toggle("on", this.metronome);
    this.onionToggle.hidden = this.track.kind !== "melodic";
    const drum = this.track.kind !== "melodic";
    this.stepToggle.textContent = `ステップ入力: ${this.stepMode && !drum ? "オン" : "オフ"}`;
    this.stepToggle.classList.toggle("on", this.stepMode && !drum);
    this.stepToggle.disabled = drum;
    this.stepToggle.title = drum ? "ドラム・音声のトラックでは使えません" : "鍵盤で弾いた音が、再生位置に音符として入ります";
    this.stepRestButton.hidden = this.stepBackButton.hidden = this.stepHelp.hidden = this.stepTieButton.hidden = !this.stepMode || drum;
  }
}
