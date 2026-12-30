// EasySampler (formerly MADDAW) — Phase 2: cuts, loops, multisamples, settings (design.md 3, 5, 7).
//
// Load a material (or the demo): it is analysed (pitch curve, pitch marks,
// root pitch to the cent, suggested synthesis markers) and playable at once.
// Cut it with the range handles — several cuts (区間) of one clip if you
// like — pick the note and the length, try it on the keyboard, then share /
// save: a single WAV, a loopable WAV, or a multisample folder; every cut at
// once as a zip. The settings (never the audio) are kept per material and
// can be saved as JSON. One column, phone first.

import { bandSpectrum } from "./fx/balance";
import { applyCorrections, CORRECTION_LABELS, correctionLabel, type CorrectionKind, type PitchCorrection } from "./analysis/corrections";
import { centsOffGrid, midiToHz, onMaterialGrid, pitchLabel } from "./analysis/pitch";
import { EngineClient } from "./audio/engineClient";
import { askToPersist, forget, keep, kept, onSaveState, startAnnouncing, storageEstimate, watchOtherTabs, whenSaved, type SaveState } from "./audio/store";
import { chooseProject, createProject, currentProject, duplicateProject, newMaterialId, openProjects, projectKey, projectList, remapMaterials, removeProject, renameProject, touchProject } from "./audio/projects";
import { buildProjectFile, parseProjectFile, PROJECT_FILE_EXTENSION } from "./audio/projectFile";
import { addDrumSound, drumLibraryList, drumSoundAudio, openDrumLibrary, placed, removeDrumSound, renameDrumSound, type DrumSound } from "./audio/drumLibrary";
import { addToLibrary, builtinPiano, copyInLibrary, findSame, inLibrary, libraryList, openLibrary, removeFromLibrary, setLibraryFrames, setLibraryName, songsUsing, updateStoredSongs } from "./audio/library";
import { Engine, type PreparedSource } from "./engine/engine";
import { mixToMono, prepareSource, resample, rootForMarkers, type MaterialAnalysis } from "./engine/prepare";
import { tonalPitch, tonalStretches } from "./analysis/tonal";
import type { RootPitch } from "./analysis/rootPitch";
import type { PitchTrack } from "./analysis/pyin";
import { buildBatch, buildOne, type Built, type BuildInput } from "./export/build";
import { canShareFiles, downloadFile, shareFile } from "./export/deliver";
import { exportFileName, safeBaseName, stripExtension } from "./export/render";
import { newCutId, parseSettings, serializeSettings, trimSettings, type CutSettings, type SettingsFile } from "./export/settings";
import { hiddenPartsOf, normalizeRemoved, outputLayout, playedParts } from "./instrument/layout";
import { clampMarkers, suggestMarkersWithin } from "./instrument/markers";
import {
  DEFAULT_EXPORT,
  DEFAULT_FX,
  DEFAULT_PARAMS,
  PRESETS,
  oneShotParams,
  decayChoiceOf,
  DECAY_TO_SILENCE,
  PATTERN_STEPS,
  ampAt,
  FADE_BEATS,
  fadeBeatsText,
  fadeSec,
  nearestFadeBeats,
  isHeld,
  withDecayChoice,
  type DecayChoice,
  makeModeOf,
  withMakeMode,
  type MakeMode,
  destinationRate,
  exportLengthSec,
  type Destination,
  type ExportFormat,
  type ExportSettings,
  type FxBeats,
  type FxSettings,
  type InstrumentParams,
  type Markers,
  type PresetId,
} from "./instrument/types";
import { PIANO_NAME, synthPiano } from "./testsignals/piano";
import { armOnce, cssVar, el, isTypingTarget } from "./ui/dom";
import { OnScreenKeyboard, PcKeyboard } from "./ui/keyboard";
import { MaterialEditor, type TimeSelection } from "./ui/materialEditor";
import { clock, RangePicker } from "./ui/rangePicker";
import { isMidiFile } from "./song/midi";
import { chopPlays } from "./song/chop";
import { cutLabels, materialLabel } from "./instrument/cutName";
import { playOf, soloOf } from "./daw/model";
import { RollPanel, type ChopCandidate, type ClipPlace, type InstrumentOption } from "./ui/rollPanel";
import { steadyScore, steadyStretches, type SteadyStretch } from "./analysis/steady";
import { evenStems, songEnd, type RenderTrack } from "./daw/songRender";
import { renderOff } from "./daw/renderClient";
import { installAutoMix } from "./daw/autoMixRun";
import { writeMidi } from "./daw/midiWrite";
import { baseFor, clearOwnSound, COMMON_KEYS, detectOnset, guessKey, kitSampleIds, LAYERS_MAX, hitFx, isShaped, KEY_FAMILIES, kitHears, toggleKitKey, newSlot, packSampleIds, plainCopy, plainSlot, SHAPE_DEFAULT, SHAPE_RANGE, shapeFor, slotFor, soundKey, withoutPacks, type Kit, type KitSlot, type ShapeKnob } from "./daw/kit";
import { hitLevelDb } from "./daw/kitBalance";
import { droppedKit, ImportError, isKitFile, kitImportPanel } from "./ui/kitImportPanel";
import type { ImportedDrum } from "./import/kitImport";
import { asRecording, bakeHit, bakeHits, hitSignature, layerShape, usualHit, withLayers, type HitAudio } from "./daw/kitBake";
import type { HitSet } from "./song/sounds";
import { drumKindOf, TONE_KNOBS, TONE_RANGE, toneOf } from "./song/drumSynth";
import { applyType, chooseType, typeOf, typesFor } from "./daw/kitTypes";
import { applyKitSet, GM_KEYS, KIT_SETS, kitSetOf } from "./daw/kitSets";
import { PERCUSSION_KEYS } from "./song/drumParts";
import { drumName } from "./song/parts";
import { MidiInput } from "./audio/midiInput";
import { autoToSec, BACKING, CHOP, cutsOf, beatsToSec, clipsToSeq, longVibratoOf, noteBendsOf, roomOf, seqExprOf, tempoMapSec, toSeqNotes, trimClips, withHarmony, type Tempo } from "./daw/model";
import { autoValue, type AutoPoint } from "./song/player";
import { zipStore, type ZipEntry } from "./export/zip";
import { encodeWavBytes } from "./audio/wav";

/** The most material one analysis takes; a longer clip goes through the range picker first. */
const MAX_MATERIAL_SEC = 60;
/** Longer files are cut here when decoded (memory: 10 minutes of stereo 48 kHz is about 230 MB). */
const MAX_DECODE_SEC = 600;
const DEMO_RATE = 44100;
const GUIDE_KEY = "maddaw.guide.v3";
const SMALL_SCREEN = window.matchMedia("(max-width: 600px)").matches || (window.matchMedia("(pointer: coarse)").matches && Math.min(screen.width, screen.height) <= 600);
/** iPhone / iPad (an iPad calls itself a Mac, with touch). */
const IOS = /iP(hone|ad|od)/.test(navigator.platform) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
/** Opened from the home screen: no browser bars, and on an iPhone no download sheet either. */
const STANDALONE = window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
/** A file is decoded whole, in memory, so a very long one is refused up front (an iPhone would run out and reload the page). */
const DECODE_REFUSE_SEC = IOS ? 300 : 1800;
/** iPhone / iPad: the samples of every material are held at once, so a project keeps to this much in all (seconds). */
const PROJECT_AUDIO_LIMIT_SEC = IOS ? 240 : Infinity;
/** iPhone / iPad: voices one track may sound at once (every track has its own engine). */
const TRACK_VOICES_IOS = 8;

// ---------------------------------------------------------------- state

interface Material {
  /** Its id in the project (its samples and settings are kept under audio:id and settings:id). */
  id: string;
  name: string;
  channels: Float32Array[];
  sampleRate: number;
  mono: Float32Array;
  /** The analysis in use: the original with the hand corrections applied (and the marks found again). */
  analysis: MaterialAnalysis;
  /** The analysis as it came out of pYIN, which the corrections are re-applied to. */
  original: MaterialAnalysis;
  corrections: PitchCorrection[];
  /** The pitch search range the analysis ran with (探索範囲), when narrowed. */
  pitchRange: { low: number; high: number } | null;
  /** For the live engine (at the AudioContext's rate). */
  source: PreparedSource;
  /** For the file, by sample rate (the material's own, or the destination's). */
  exportSources: Map<number, PreparedSource>;
}

/** One cut (サンプリング済音源, 音源 for short; once 区間) of the material: its own markers, parameters and note. */
interface Cut extends CutSettings {
  /** The root as detected for the cut's markers (for "back to detected"). */
  detectedRoot: number | null;
}

let material: Material | null = null;

/** Under this the period analysis's root is not trusted (a mixed sound: music, a chord, a voice over an accompaniment). */
const UNSURE_ROOT = 0.4;
/**
 * The root for a cut's markers: the period analysis's — and where that is unsure, the note the spectrum shows over
 * the same stretch (the sustain when there is one to lean on), when one stands clear there (design.md 43).
 */
function rootFor(m: Material, markers: Markers, p?: InstrumentParams): RootPitch | null {
  const root = rootForMarkers(m.analysis.track, markers, p);
  if (root && root.confidence >= UNSURE_ROOT) return root;
  const held = markers.sustainEnd - markers.sustainStart >= 0.1 && !(p && playedParts(p).tail);
  const tonal = (held ? tonalPitch(m.mono, m.sampleRate, markers.sustainStart, markers.sustainEnd) : null) ?? tonalPitch(m.mono, m.sampleRate, markers.rangeStart, markers.rangeEnd);
  return tonal ? { midi: tonal.midi, voicedSec: root?.voicedSec ?? 0, spread: 0, confidence: tonal.clarity } : root;
}
/**
 * Every material of the project (design.md 13.1): the one in the editor is
 * `material` (its cuts live in `cuts`); the others wait here with their
 * settings as last saved, their sources already with the engine.
 */
const library = new Map<string, { material: Material; settings: SettingsFile | null }>();
/** A cut as the engine and the tracks name it. */
const instrumentId = (materialId: string, cutId: string) => `${materialId}/${cutId}`;
let cuts: Cut[] = [];
let current = 0;
// The current cut, unpacked (kept in sync by syncCut()).
let markers: Markers | null = null;
let params: InstrumentParams = structuredClone(DEFAULT_PARAMS);
let note = 60;
let noteMode: "auto" | "manual" = "auto";
let exportSettings: ExportSettings = structuredClone(DEFAULT_EXPORT);
/** The last file built, keyed by everything it depends on. */
let built: { key: string; result: Built } | null = null;
let building = false;

const client = new EngineClient();
if (IOS) client.voiceCap = TRACK_VOICES_IOS;
const editor = new MaterialEditor();
const sink = {
  noteOn: (n: number, velocity: number) => {
    client.unlock();
    // ステップ入力: the key also goes into the song as a note; it sounds as any key does (in the 曲 view: the track, with its effects).
    rollPanel.stepNote(n, true);
    rollPanel.recordNote(n, true, velocity);
    client.noteOn(n, velocity);
  },
  noteOff: (n: number) => {
    rollPanel.stepNote(n, false);
    rollPanel.recordNote(n, false);
    client.noteOff(n);
  },
};
const piano = new OnScreenKeyboard(sink, 48, SMALL_SCREEN ? 72 : 84);
const pcKeys = new PcKeyboard(sink);
// 打ち込み: the song (written on the piano roll, or opened from a MIDI file), played by the materials.
const rollPanel = new RollPanel(client);
// (Development only: a handle for checking playback where the page's animation frames do not run, and for measuring
// a project's tracks offline as the automatic mixing does.)
if (import.meta.env.DEV) Object.assign(window, { __easysampler: { client, rollPanel, editor, songTracks, renderOff, roomOf, tempoMapSec } });
rollPanel.onTrackChange = () => {
  showFxTarget();
  routeKeyboard();
};
function showFxTarget(): void {
  fxPanel.dataset.target = fxTarget;
  fxTargetRow.hidden = fxTarget === "drum";
  fxDrumRow.hidden = fxDrumNote.hidden = fxTarget !== "drum";
  fxDrumText.textContent = `ドラム「${drumName(fxDrum)}」の 1 打にかけます`;
  fxTrackLabel.textContent = fxTarget === "drum" ? `(ドラム「${drumName(fxDrum)}」)` : fxTarget === "master" ? "(マスター)" : `「${rollPanel.trackName}」`;
  fxTrackButton.textContent = `トラック「${rollPanel.trackName}」`;
  fxTrackButton.classList.toggle("on", fxTarget === "track");
  fxMasterButton.classList.toggle("on", fxTarget === "master");
  refreshControls();
}
const fxTrackButton = button("トラック", "small toggle", () => {
  fxTarget = "track";
  showFxTarget();
});
const fxMasterButton = button("マスター(曲全体)", "small toggle", () => {
  fxTarget = "master";
  showFxTarget();
});
rollPanel.onPlayingChange = (playing) => {
  if (!playing) return;
  client.stopPreview();
};

// A control that was just changed gives the focus back, so Space / Ctrl+Z keep working after a dropdown.
document.addEventListener("change", (event) => {
  const t = event.target;
  if (t instanceof HTMLSelectElement || (t instanceof HTMLInputElement && ["range", "checkbox", "radio"].includes(t.type))) t.blur();
});

// ---------------------------------------------------------------- audio start

/** Every first gesture (tap, key) may be the one allowed to start the sound. */
function onGesture(): void {
  const wasStarted = client.started;
  client.unlock();
  if (!wasStarted) void matchEngineRate();
}
// (iPhone: a touch's "down" has not always counted as the gesture that may start sound; its "up" and the click do.)
for (const type of ["pointerdown", "pointerup", "touchend", "click", "keydown"]) window.addEventListener(type, onGesture, { capture: true, passive: true });
// (iOS "interrupts" the audio when another app takes over; unlock() on the next gesture resumes it.)

/** The material was prepared before the audio started (at a guessed rate): redo it at the real one. */
/** A material just analysed: if the audio already runs at another rate than the one guessed, prepare it again. */
function checkEngineRate(id: string): void {
  if (client.started && !client.sourceMatchesRate(id)) void matchEngineRate();
}

let matchingRate: Promise<void> | null = null;
async function matchEngineRate(): Promise<void> {
  // (One pass at a time; a call during one waits for it, then checks again.)
  while (matchingRate) await matchingRate;
  matchingRate = matchEngineRateOnce();
  try {
    await matchingRate;
  } finally {
    matchingRate = null;
  }
}

async function matchEngineRateOnce(): Promise<void> {
  for (const { material: m } of library.values()) {
    if (client.sourceMatchesRate(m.id)) continue;
    const { source } = await client.analyze(m.channels, m.sampleRate, undefined, m.analysis.track);
    m.source = source;
    m.exportSources.set(source.sampleRate, source);
    client.setSource(source, m.id);
  }
  for (const [id, x] of longAudio) {
    if (x.source.sampleRate === client.sampleRate) continue;
    x.source = longSource(x.channels, x.sampleRate);
    client.setSource(x.source, id);
  }
  client.resendInstrument();
  rebuildKit(true);
}

// ---------------------------------------------------------------- building blocks

const controlsRefreshers: (() => void)[] = [];

function update(change: (p: InstrumentParams) => void): void {
  const next = structuredClone(params);
  change(next);
  // What plays changed (伸ばす / 頭部だけ / 録音の終わりまで): an automatic root is read again over it (design.md 61).
  const before = playedParts(params);
  const after = playedParts(next);
  if (material && markers && next.rootMode === "auto" && (before.sustain !== after.sustain || before.tail !== after.tail)) {
    const root = rootFor(material, markers, next);
    if (root) {
      next.root = root.midi;
      if (cuts[current]) cuts[current].detectedRoot = root.midi;
    }
  }
  params = next;
  sendInstrument();
}

function updateExport(change: (s: ExportSettings) => void): void {
  const next = structuredClone(exportSettings);
  change(next);
  exportSettings = next;
  refreshExport();
}

function range(label: string, min: number, max: number, step: number, get: () => number, set: (p: InstrumentParams, v: number) => void, format: (v: number) => string): HTMLElement {
  const input = el("input", { type: "range", min: String(min), max: String(max), step: String(step) });
  const value = el("output", { className: "num" });
  const refresh = () => {
    input.value = String(get());
    value.textContent = format(get());
  };
  input.addEventListener("input", () => {
    update((p) => set(p, Number(input.value)));
    value.textContent = format(Number(input.value));
  });
  controlsRefreshers.push(refresh);
  return el("label", { className: "control" }, [el("span", { className: "control-label", textContent: label }), input, value]);
}

/** The fades of a cut that have a length: 入り, 離したあと, 終わり — and the key each one's length in beats is under. */
type FadeKey = "attack" | "release" | "fadeOut";
const FADE_BEATS_KEY = { attack: "attackBeats", release: "releaseBeats", fadeOut: "fadeOutBeats" } as const;
/** A fade's length in words: its beats when it is set in beats, else its time. */
const fadeText = (amp: InstrumentParams["amp"], key: FadeKey) => ((amp[FADE_BEATS_KEY[key]] ?? 0) > 0 ? fadeBeatsText(amp[FADE_BEATS_KEY[key]]!) : ms(amp[key]));
/** (Shown again when the song's tempo may have changed: what a length in beats comes to.) */
const fadeRefreshers: (() => void)[] = [];

/**
 * A fade's length (design.md 73): in seconds on the slider, or in beats from the menu — then it is counted in the
 * song's tempo, and what it comes to is shown beside it.
 */
function fadeRow(label: string, min: number, max: number, step: number, key: FadeKey, floor = 0): HTMLElement {
  const beatsKey = FADE_BEATS_KEY[key];
  const unit = el("select", { ariaLabel: `${label}: 長さの決め方`, className: "fade-unit" }, [el("option", { value: "0", textContent: "秒で" }), ...FADE_BEATS.map((b) => el("option", { value: String(b), textContent: fadeBeatsText(b) }))]);
  unit.dataset.fade = key;
  const input = el("input", { type: "range", min: String(min), max: String(max), step: String(step), ariaLabel: label });
  const value = el("output", { className: "num" });
  const refresh = () => {
    const beats = params.amp[beatsKey] ?? 0;
    // (A length in beats the menu does not have — from a settings file — gets an entry of its own.)
    if (beats > 0 && ![...unit.options].some((o) => Number(o.value) === beats)) unit.append(el("option", { value: String(beats), textContent: fadeBeatsText(beats) }));
    unit.value = String(beats);
    input.hidden = beats > 0;
    input.value = String(params.amp[key]);
    value.textContent = beats > 0 ? `= ${ms(fadeSec(params.amp[key], beats, exportSettings.bpm))}` : ms(params.amp[key]);
    value.title = beats > 0 ? `曲の ${exportSettings.bpm} BPM で` : "";
  };
  input.addEventListener("input", () => {
    update((p) => (p.amp[key] = Math.max(floor, Number(input.value))));
    value.textContent = ms(Number(input.value));
  });
  unit.addEventListener("change", () => {
    const beats = Number(unit.value);
    update((p) => {
      if (beats > 0) p.amp[beatsKey] = beats;
      else {
        // Back to seconds: at what the beats came to (as near as the slider goes), so the sound stays.
        const sec = fadeSec(p.amp[key], p.amp[beatsKey], exportSettings.bpm);
        p.amp[key] = Math.min(max, Math.max(min, floor, Math.round(sec / step) * step));
        delete p.amp[beatsKey];
      }
    });
    refreshControls();
  });
  controlsRefreshers.push(refresh);
  fadeRefreshers.push(refresh);
  return el("div", { className: "control fade-length" }, [el("span", { className: "control-label", textContent: label }), el("span", { className: "fade-how" }, [unit, input]), value]);
}

function select<T extends string>(label: string, options: [T, string][], get: () => T, set: (p: InstrumentParams, v: T) => void): HTMLElement {
  const input = el("select", {}, options.map(([value, text]) => el("option", { value, textContent: text })));
  controlsRefreshers.push(() => (input.value = get()));
  input.addEventListener("change", () => update((p) => set(p, input.value as T)));
  return el("label", { className: "control" }, [el("span", { className: "control-label", textContent: label }), input]);
}

function check(label: string, get: () => boolean, set: (p: InstrumentParams, v: boolean) => void): HTMLElement {
  const input = el("input", { type: "checkbox" });
  controlsRefreshers.push(() => (input.checked = get()));
  input.addEventListener("change", () => update((p) => set(p, input.checked)));
  return el("label", { className: "control check" }, [input, el("span", { textContent: label })]);
}

function refreshControls(): void {
  for (const refresh of controlsRefreshers) refresh();
}

function button(text: string, className: string, onClick: () => void): HTMLButtonElement {
  const b = el("button", { className: `button ${className}`, textContent: text });
  b.addEventListener("click", onClick);
  return b;
}

/** A button for what cannot be undone, asked on the button itself (armOnce). `title` says what goes. */
function armedButton(text: string, armedText: string, className: string, onConfirm: () => void, title = ""): HTMLButtonElement {
  return armOnce(el("button", { className: `button ${className}`, textContent: text, title }), armedText, onConfirm);
}

const pct = (v: number) => `${Math.round(v * 100)}%`;
const ms = (v: number) => (v < 1 ? `${Math.round(v * 1000)} ms` : `${v.toFixed(2)} s`);
const semis = (v: number) => `${v > 0 ? "+" : ""}${v.toFixed(1)}`;

/** A note shown after the page reloads (sessionStorage, best effort). */
const NOTICE_KEY = "easysampler.notice";
function safeSession(key: string, value?: string | null): string | null {
  try {
    if (value === null) sessionStorage.removeItem(key);
    else if (value !== undefined) sessionStorage.setItem(key, value);
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeStorage(key: string, value?: string | null): string | null {
  try {
    if (value === null) localStorage.removeItem(key);
    else if (value !== undefined) localStorage.setItem(key, value);
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- header, empty state

const fileInput = el("input", { type: "file", accept: "audio/*,video/*,.json,application/json,.mid,.midi,.easysampler", multiple: true, className: "visually-hidden", id: "file" });
const openButton = el("label", { className: "button primary", htmlFor: "file", textContent: "素材を開く" });
const pianoButton = button("＋ 内蔵ピアノ", "", () => void addPiano());
const libraryButton = button("＋ ライブラリから", "", () => (libraryDialog.hidden ? void openLibraryPanel() : (libraryDialog.hidden = true)));
libraryButton.title = "ほかのプロジェクトで作った素材(サンプリング済音源の設定つき)をこのプロジェクトに加えます";
const status = el("p", { className: "status", role: "status" });

// The listening volume (this browser only; the files are written as they are), kept for the next visit.
const VOLUME_KEY = "easysampler.volume";
const volumeSlider = el("input", { type: "range", min: "0", max: "100", step: "1", ariaLabel: "モニター音量(聴くときだけ)", className: "volume-slider" });
const volumeValue = el("span", { className: "fine num volume-value" });
function applyVolume(percent: number, keepIt: boolean): void {
  const p = Math.max(0, Math.min(100, Math.round(percent)));
  volumeSlider.value = String(p);
  volumeValue.textContent = p === 0 ? "消音" : String(p);
  // A square law: the slider moves evenly to the ear, not to the meter.
  client.setVolume((p / 100) ** 2);
  if (keepIt) safeStorage(VOLUME_KEY, String(p));
}
volumeSlider.addEventListener("input", () => applyVolume(Number(volumeSlider.value), true));
volumeSlider.addEventListener("dblclick", () => applyVolume(100, true));
{
  const saved = Number(safeStorage(VOLUME_KEY) ?? "100");
  applyVolume(Number.isFinite(saved) ? saved : 100, false);
}
const volumeControl = el("label", { className: "inline volume", title: "モニター音量: ブラウザで聴くときだけの音量です。曲のマスター音量や書き出すファイルは変わりません(ダブルクリックで 100)" }, ["🔊 ", volumeSlider, volumeValue]);

// (Shown only once every material has been taken out: a new project starts on the built-in piano.)
const emptyState = el("section", { className: "empty", hidden: true }, [
  el("p", { className: "empty-title", textContent: "声や効果音から楽器を作り、曲まで仕上げる。" }),
  el("p", { textContent: "声や効果音のファイルを開くと、音程を判定して、伸ばす・移調する・1 回鳴らす楽器にします。曲の画面で MIDI を開くか打ち込めば、その楽器で曲になります。「ミックス」の「まとめて自動ミックス」を押すと、音量・EQ・残響・マスター EQ まで目安に整い、診断で気になる点も分かります。仕上げに耳で直して、WAV に書き出します。単音の WAV やマルチサンプル(SFZ / Decent Sampler)として、ほかの DAW に渡すこともできます。" }),
  el("div", { className: "row" }, [el("label", { className: "button primary", htmlFor: "file", textContent: "素材を開く" }), button("ピアノで始める", "", () => void loadPiano())]),
  el("p", { className: "fine", textContent: "生成AIは使っていません。素材は端末の中だけで処理され、外部には送られません。BGM の入った素材は、先に除去してから開いてください。" }),
]);

// ---------------------------------------------------------------- guide (3 steps)

/** The header's 使い方: the guide back (it can be closed for good, and then this is the way to it). */
const guideButton = button("使い方", "", () => {
  guide.hidden = !guide.hidden;
  if (!guide.hidden) guide.scrollIntoView({ block: "nearest", behavior: "smooth" });
});
guideButton.title = "4 つの手順(聴いて確かめる・作り方を選ぶ・曲にする・仕上げる)の案内を出します";
const guide = el("aside", { className: "steps", hidden: safeStorage(GUIDE_KEY) === "seen" }, [
  el("ol", {}, [
    el("li", {}, [el("strong", { textContent: "聴いて確かめる" }), " — ▶ で鳴らし、判定した高さと帯(頭部・持続区間)がずれていれば直します"]),
    el("li", {}, [el("strong", { textContent: "作り方を選ぶ" }), " — 伸ばす(シンセ化)・伸ばす(移調)・移調・1 回鳴らす。鍵盤で弾いて確かめます"]),
    el("li", {}, [el("strong", { textContent: "曲にする" }), " — 「曲(打ち込み)」のトラックでこのサンプリング済音源を選び、MIDI を開くか打ち込みます。原曲・伴奏は「＋ 原曲・伴奏を置く」で"]),
    el("li", {}, [
      el("strong", { textContent: "仕上げる" }),
      " — 「ミックス」で、メロディ・ベースの役割を確かめて(違えば列の役割で直す)「まとめて自動ミックス」。診断の気になる点を見て、最後は耳で直し、「曲を WAV で」書き出します(音量は投稿先に合わせられます)",
    ]),
  ]),
  button("閉じる", "small", () => {
    guide.hidden = true;
    safeStorage(GUIDE_KEY, "seen");
  }),
]);

// ---------------------------------------------------------------- panel 1: the material and its cuts

// The legend: the head and the sustain (伸ばす), the head only (頭部だけ), or the range alone (録音の終わりまで).
const headLegend = el("span", {}, [el("span", { className: "band-dot head" }), "頭部 = 1 回だけ鳴る出だし　"]);
const sustainLegend = el("span", {}, [el("span", { className: "band-dot sustain" }), "持続区間 = 押している間伸ばす部分"]);
const rangeLegend = el("span", {}, [el("span", { className: "band-dot head" }), "鳴らす範囲 = 録音のこの部分を、そのままの長さで 1 回鳴らす"]);
const cutSelect = el("select", { ariaLabel: "音源", className: "cut-select" });
cutSelect.addEventListener("change", () => selectCut(Number(cutSelect.value)));
const cutName = el("input", { type: "text", className: "cut-name", ariaLabel: "音源の名前", maxLength: 40 });
cutName.addEventListener("input", () => {
  cuts[current].name = cutName.value;
  rebuildCutSelect();
  refreshExport();
  refreshInstruments();
});
const addCutButton = button("＋ 音源を追加", "small", () => addCut("next"));
const dupCutButton = button("複製", "small", () => addCut("copy"));
// 音程のはっきりした所を探す (design.md 43): where in the material one note stands clear and holds — each found stretch
// can be made a cut (its range, its sustain inside it, its root, played by 波形合わせ).
const tonalList = el("div", { className: "tonal-list", hidden: true });
const tonalButton = button("音程のはっきりした所を探す", "small", () => showTonalStretches());
tonalButton.title = "曲や和音など混ざった音の素材から、1 つの音がはっきり鳴って動かない所を探します。見つかった所はそのまま音源にできます";
function showTonalStretches(): void {
  if (!material) return;
  if (!tonalList.hidden) {
    tonalList.hidden = true;
    return;
  }
  const m = material;
  const found = tonalStretches(m.mono, m.sampleRate).sort((a, b) => a.start - b.start);
  tonalList.replaceChildren(
    el("p", { className: "fine help", textContent: found.length ? "1 つの音がはっきり鳴って動かない所です(低音より上の音で判定。オクターブは違って聞こえることがあります)。「見る」で波形に範囲を出し、「音源にする」でその所を鳴らす音源を足します。" : "1 つの音がはっきり鳴っている所は見つかりませんでした。" }),
    ...found.map((r) =>
      el("div", { className: "row tight tonal-row" }, [
        el("span", { className: "tonal-where", textContent: `${r.start.toFixed(2)}〜${r.end.toFixed(2)} 秒(${(r.end - r.start).toFixed(2)} 秒)` }),
        el("span", { className: "tonal-note", textContent: pitchLabel(r.midi) }),
        el("span", { className: "fine", textContent: `はっきり度 ${Math.round(r.clarity * 100)}%` }),
        button("見る", "small", () => {
          if (material !== m) return;
          editor.setSelection({ from: r.start, to: r.end });
        }),
        button("音源にする", "small", () => {
          if (material === m) addTonalCut(r.start, r.end, r.midi);
        }),
      ]),
    ),
    button("閉じる", "small", () => (tonalList.hidden = true)),
  );
  tonalList.hidden = false;
}
/** A cut on a found stretch: the range a little around it, the sustain inside it, the root as found, moved by 波形合わせ and held by reading the sustain round. */
function addTonalCut(start: number, end: number, midi: number): void {
  if (!material || !markers) return;
  syncCut();
  const length = end - start;
  const sustainStart = start + Math.min(0.03, length * 0.2);
  const sustainEnd = end - Math.min(0.02, length * 0.15);
  const m = clampMarkers({ rangeStart: Math.max(0, start - 0.01), rangeEnd: Math.min(material.analysis.durationSec, end + 0.01), attack: sustainStart, sustainStart, sustainEnd, tailStart: sustainEnd });
  const p: InstrumentParams = { ...structuredClone(DEFAULT_PARAMS), root: midi, rootMode: "manual", pitchMode: "wsola", transposeOnly: true, sustainEnabled: true, sustainMode: "loop", heldSustainMode: "loop" };
  const cut: Cut = { id: newCutId(), name: `音源 ${cuts.length + 1}(${pitchLabel(Math.round(midi))})`, markers: m, params: p, note: Math.max(24, Math.min(96, Math.round(midi))), noteMode: "auto", detectedRoot: midi };
  cuts.splice(current + 1, 0, cut);
  current++;
  applyCurrentCut();
  defineMaterialCuts();
  status.textContent = `${start.toFixed(2)}〜${end.toFixed(2)} 秒を音源「${cut.name}」にしました(高さ ${pitchLabel(midi)}、ピッチの変え方は波形合わせ)。鍵盤で確かめて、オクターブが違って聞こえるときは「判定 …」を 12 半音動かしてください。「元に戻す」で戻せます。`;
}
// 高さの合う所 (design.md 72): each material's stretches whose pitch stays on one key — what a 音階セット's note names
// can be filled from. Found once per analysis (a corrected pitch is another analysis).
const steadyFound = new WeakMap<PitchTrack, SteadyStretch[]>();
function chopCandidates(): ChopCandidate[] {
  const out: ChopCandidate[] = [];
  for (const { material: m } of library.values()) {
    const track = m.analysis.track;
    let found = steadyFound.get(track);
    if (!found) {
      found = steadyStretches(track);
      steadyFound.set(track, found);
    }
    for (const s of found) out.push({ material: m.id, materialName: m.name, start: s.start, end: s.end, from: s.from, midi: s.midi, spread: s.spread, score: steadyScore(s) });
  }
  return out;
}
/**
 * A candidate as a cut: from the consonant before it to where the pitch leaves the key, the sustain inside the
 * steady part; played once as it is (the short-material starting point: 移調, the voiceless following), its root
 * the stretch's pitch, and stopped where the note ends (離したら止める) — a chop is as long as its note.
 */
function chopCutOf(m: Material, c: ChopCandidate, name: string): Cut {
  const length = c.end - c.start;
  const sustainStart = c.start + Math.min(0.02, length * 0.2);
  const sustainEnd = c.end - Math.min(0.02, length * 0.15);
  const marks = clampMarkers({ rangeStart: Math.max(0, c.from - 0.005), rangeEnd: Math.min(m.analysis.durationSec, c.end), attack: c.start, sustainStart, sustainEnd, tailStart: sustainEnd });
  const p = structuredClone(DEFAULT_PARAMS);
  Object.assign(p, PRESETS.find((x) => x.id === "short")!.apply(p), { root: c.midi, rootMode: "manual", stopOnRelease: true });
  return { id: newCutId(), name, markers: marks, params: p, note: Math.max(24, Math.min(96, Math.round(c.midi))), noteMode: "auto", detectedRoot: c.midi };
}
/** The instrument a candidate is heard on before it is made a cut. */
const CHOP_AUDITION = "~chop/audition";
function listenChopCandidate(c: ChopCandidate, key: number): void {
  const m = library.get(c.material)?.material;
  if (!m) return;
  const cut = chopCutOf(m, c, "");
  client.defineInstrument(CHOP_AUDITION, m.id, cut.markers, cut.params);
  client.previewNote(CHOP_AUDITION, key, c.end - c.from + 0.05);
}
/** 「これを使う」: the candidate becomes a cut of its material (shown in the editor, as any new cut is); its id for the 音階セット. */
function useChopCandidate(c: ChopCandidate): string | null {
  if (!library.has(c.material)) return null;
  if (material?.id !== c.material) switchMaterial(c.material);
  if (!material || material.id !== c.material || !markers) return null;
  syncCut();
  const cut = chopCutOf(material, c, `音源 ${cuts.length + 1}(${pitchLabel(Math.round(c.midi))})`);
  cuts.splice(current + 1, 0, cut);
  current++;
  applyCurrentCut();
  defineMaterialCuts();
  status.textContent = `${c.from.toFixed(2)}〜${c.end.toFixed(2)} 秒を音源「${cut.name}」にしました(高さ ${pitchLabel(c.midi)}、音符の長さで止まります)。範囲や鳴り方はここで直せます。「元に戻す」で戻せます。`;
  return instrumentId(material.id, cut.id);
}
const removeCutButton = button("この音源を削除", "small", () => removeCut());
// Which tracks play this cut, and a new one that does (the song side, without hunting for it there).
const cutUsage = el("span", { className: "fine" });
const newTrackButton = button("＋ この音源でトラックを作る", "small", () => {
  const cut = cuts[current];
  if (!material || !cut) return;
  syncCut();
  refreshInstruments();
  rollPanel.addTrackWith(instrumentId(material.id, cut.id), cut.name);
  setView("song");
});
newTrackButton.title = "この音源を鳴らすトラックを曲に足して、曲の画面に移ります";
function refreshCutUsage(): void {
  const cut = cuts[current];
  const names = material && cut ? rollPanel.tracksUsing(instrumentId(material.id, cut.id)) : [];
  cutUsage.textContent = names.length ? `使っているトラック: ${names.join("、")}` : "まだどのトラックも使っていません";
}
const materialSelect = el("select", { ariaLabel: "編集する素材", className: "material-select" });
materialSelect.addEventListener("change", () => switchMaterial(materialSelect.value));
// 素材の名前: changed here, it is the material's everywhere (the library, every song's list, its saved samples).
const materialName = el("input", { type: "text", className: "cut-name material-name", ariaLabel: "素材の名前", maxLength: 60, title: "素材の名前(素材ライブラリとすべてのプロジェクトで変わります)" });
materialName.addEventListener("change", () => {
  if (material) void renameMaterial(material.id, materialName.value);
});
const trimUnusedButton = armedButton(
  "使っていない部分を捨てる",
  "もう一度押すと捨てる",
  "small",
  () => void trimToCuts(),
  "素材の録音を、どの音源の範囲にも入っていない前後を捨てて短くします(元に戻せません)。音声トラックのクリップがその部分を鳴らしていれば、そこは鳴らなくなります",
);
const removeMaterialButton = armedButton("この素材をプロジェクトから外す", "もう一度押すと外す", "small", () => material && removeMaterial(material.id), "素材ライブラリには残り、「＋ ライブラリから」で戻せます。この素材を鳴らしているトラックは無音になります");
// A library material shared with other songs: which ones, and 「このプロジェクト用に分ける」 to make it this song's own.
const sharedNote = el("span", { className: "fine shared-note" });
const splitButton = button("このプロジェクト用に分ける", "small", () => void splitMaterial());
splitButton.title = "この素材をコピーして、このプロジェクトだけのものにします。ほかのプロジェクトは元の素材のまま変わらなくなります(ページを読み込み直します)";
splitButton.hidden = true;
const cutBar = el("div", { className: "cut-bar" }, [
  el("span", { className: "control-label", textContent: "サンプリング済音源" }),
  cutSelect,
  cutName,
  addCutButton,
  tonalButton,
  dupCutButton,
  removeCutButton,
  cutUsage,
  newTrackButton,
]);

const rootLabel = el("strong", { className: "root-label num", textContent: "—" });
const rootSource = el("span", { className: "fine" });
const detectedButton = button("自動判定の値に戻す", "small", () => {
  const detected = cuts[current]?.detectedRoot;
  if (detected == null) return;
  update((p) => {
    p.root = detected;
    p.rootMode = "auto";
  });
});

// 移調 plays the recording as it is, so a root off the material's own pitch puts every note that far off the scale
// (シンセ化 pulls the pitch onto the note and hides it). A root set by hand in whole semitones — the drag and the
// double-click did that before design.md 60 — is said here, with the way back onto the material's cents.
const rootOffNote = el("span", { className: "fine warn root-off" });
const rootOffButton = button("判定を素材の高さに合わせる(半音単位はそのまま)", "small", () => {
  const detected = cuts[current]?.detectedRoot;
  if (detected == null) return;
  update((p) => {
    p.root = onMaterialGrid(p.root, detected);
    if (Math.abs(p.root - detected) < 0.005) p.rootMode = "auto";
  });
});
rootOffButton.title = "判定を、自動判定した高さから半音単位で動かした値にします(今の判定にいちばん近いもの)。移調では、これで音符が音階どおりの高さで鳴ります";
const rootOffRow = el("span", { className: "row tight root-off-row" }, [rootOffNote, rootOffButton]);
rootOffRow.hidden = true;
function refreshRootOff(): void {
  const detected = cuts[current]?.detectedRoot;
  const off = params.transposeOnly && params.rootMode === "manual" && detected != null ? centsOffGrid(params.root, detected) : 0;
  rootOffRow.hidden = Math.abs(off) < 10;
  if (!rootOffRow.hidden) rootOffNote.textContent = `判定が素材の高さ(${pitchLabel(detected!)})から ${off > 0 ? "+" : "−"}${Math.abs(off)}¢ ずれています。移調では、どの音符もこのぶん音階からずれて聞こえます。`;
}

function rootButton(text: string, delta: number): HTMLButtonElement {
  return button(text, "small", () =>
    update((p) => {
      p.root = Math.round((p.root + delta) * 100) / 100;
      p.rootMode = "manual";
    }),
  );
}

// Hand corrections (design.md 3): drag across the plot to select, then say what's wrong there.
let selection: TimeSelection | null = null;
const selectionLabel = el("span", { className: "fine num" });
function fixButton(kind: CorrectionKind): HTMLButtonElement {
  return button(CORRECTION_LABELS[kind], "small", () => {
    if (!selection) return;
    void addCorrection({ start: selection.from, end: selection.to, kind });
  });
}
const fixButtons = (["octave-up", "octave-down", "unvoiced", "voiced"] as const).map(fixButton);
/** Shift the detected pitch over the selection by `cents` (a fifth or a harmonic lock, not only an octave). */
function shiftButton(text: string, cents: number): HTMLButtonElement {
  return button(text, "small", () => {
    if (!selection) return;
    void addCorrection({ start: selection.from, end: selection.to, kind: "shift", cents });
  });
}
const shiftButtons = [shiftButton("−1半音", -100), shiftButton("−10¢", -10), shiftButton("+10¢", 10), shiftButton("+1半音", 100)];
/** Set the detected pitch over the selection to the cut's note (the label follows the note). */
const setNoteButton = button("音名に", "small", () => {
  if (!selection) return;
  void addCorrection({ start: selection.from, end: selection.to, kind: "set", midi: note });
});
// A hit cut from the material (an 音MAD source) into the drum kit, on the chosen key.
const toKitKey = el("select", { ariaLabel: "送る鍵" }, COMMON_KEYS.map((k) => el("option", { value: String(k), textContent: drumName(k) })));
const toKitButton = button("ドラムキットへ", "small", () => {
  if (!selection || !material) return;
  const sr = material.sampleRate;
  const a = Math.max(0, Math.round(selection.from * sr));
  const b = Math.min(material.channels[0].length, Math.round(selection.to * sr));
  if (b - a < 16) return;
  const key = Number(toKitKey.value);
  const name = `${stripExtension(material.name)} ${selection.from.toFixed(2)}秒`;
  void addKitSound(key, name, material.channels.map((c) => c.slice(a, b)), sr).then(() => {
    fixStatus.textContent = `選んだ部分をドラムキットの「${drumName(key)}」に入れました(「ドラムキット」の画面で確かめられます)。`;
  });
});
const clearSelectionButton = button("選択解除", "small", () => {
  selection = null;
  editor.setSelection(null);
  refreshFixBar();
});
// Cutting (VocalShifter's TIME: 選択範囲の削除 / トリミング).
const removeButton = button("選択した部分を削除", "small", () => {
  if (!selection || !markers) return;
  const removed = normalizeRemoved([...(markers.removed ?? []), { start: selection.from, end: selection.to }], markers.rangeStart, markers.rangeEnd);
  markers = clampMarkers({ ...markers, removed });
  selection = null;
  editor.setSelection(null);
  afterMarkersEdited();
});
const trimButton = button("選択した部分を音源の範囲にする", "small", () => {
  if (!selection || !markers) return;
  markers = clampMarkers({ ...markers, rangeStart: selection.from, rangeEnd: selection.to });
  selection = null;
  editor.setSelection(null);
  afterMarkersEdited();
});
// 素材を切り詰める: the recording itself, to the selection (cannot be undone: asked on the button).
const trimMaterialButton = armedButton(
  "選択部分だけ残して素材を切り詰める",
  "もう一度押すと切り詰める",
  "small",
  () => selection && void trimMaterial(selection.from, selection.to),
  "素材の録音そのものを選んだ部分だけにします(元に戻せません)。すべての音源の範囲・手直し・音声トラックのクリップは位置を合わせて残ります(ほかのプロジェクトで使っていても同じです)",
);
const removedLabel = el("span", { className: "fine" });
const undoRemoveButton = button("削除を 1 つ戻す", "small", () => {
  if (!markers?.removed?.length) return;
  markers = clampMarkers({ ...markers, removed: markers.removed.slice(0, -1) });
  afterMarkersEdited();
});
const clearRemovedButton = button("削除をすべて戻す", "small", () => {
  if (!markers) return;
  markers = clampMarkers({ ...markers, removed: [] });
  afterMarkersEdited();
});

/** The markers changed by a button (not a drag): the root may follow, the engine and the screen update. */
function afterMarkersEdited(): void {
  if (!markers) return;
  if (material && params.rootMode === "auto") {
    const root = rootFor(material, markers, params);
    if (root) {
      cuts[current].detectedRoot = root.midi;
      params = { ...params, root: root.midi };
    }
  }
  sendInstrument();
  refreshFixBar();
}

const correctionsLabel = el("span", { className: "fine" });
/** What the fix bar's buttons just did (so the answer is next to the finger, not at the top of the page). */
const fixStatus = el("span", { className: "fine fix-status", role: "status" });
const undoCorrectionButton = button("手直しを 1 つ戻す", "small", () => void setCorrections(material?.corrections.slice(0, -1) ?? []));
const clearCorrectionsButton = button("手直しをすべて戻す", "small", () => void setCorrections([]));
const fixBar = el("div", { className: "fix-bar" }, [
  el("div", { className: "row tight" }, [selectionLabel, removeButton, trimButton, trimMaterialButton, toKitKey, toKitButton, clearSelectionButton, fixStatus]),
  el("div", { className: "row tight fix-pitch" }, [el("span", { className: "fine", textContent: "判定の手直し:" }), ...fixButtons, ...shiftButtons, setNoteButton]),
  el("div", { className: "row tight" }, [removedLabel, undoRemoveButton, clearRemovedButton]),
  el("div", { className: "row tight" }, [correctionsLabel, undoCorrectionButton, clearCorrectionsButton]),
]);

function refreshFixBar(): void {
  const count = material?.corrections.length ?? 0;
  const removed = markers?.removed ?? [];
  const hasSelection = selection !== null;
  selectionLabel.textContent = hasSelection
    ? `選択 ${selection!.from.toFixed(2)}–${selection!.to.toFixed(2)} 秒:`
    : "波形の上を横にドラッグして選ぶと、その部分を削除したり、判定を直したりできます。";
  for (const b of [removeButton, trimButton, trimMaterialButton, toKitKey, toKitButton, ...fixButtons, ...shiftButtons, setNoteButton, clearSelectionButton]) b.hidden = !hasSelection;
  setNoteButton.textContent = `${pitchLabel(note)} に`;
  setNoteButton.parentElement!.hidden = !hasSelection;
  removedLabel.textContent = removed.length ? `削除 ${removed.length} か所(${removed.map((r) => `${r.start.toFixed(2)}–${r.end.toFixed(2)} 秒`).join("、")})` : "";
  undoRemoveButton.hidden = removed.length === 0;
  clearRemovedButton.hidden = removed.length < 2;
  removedLabel.parentElement!.hidden = removed.length === 0;
  correctionsLabel.textContent = count ? `手直し ${count} 件(${material!.corrections.map((c) => correctionLabel(c, pitchLabel)).join("、")})` : "";
  undoCorrectionButton.hidden = count === 0;
  clearCorrectionsButton.hidden = count < 2;
  correctionsLabel.parentElement!.hidden = count === 0;
}

// One transport: what to play (元の音 / 仕上がり, a visible mode), one ▶ / ■, the position. The ruler on
// the editor is the seek bar (tap = set, double-tap = play from there, drag = scrub); Space = this ▶ / ■.
let cue = 0;
/** Where the last playback started: ■ returns there (REAPER / Audacity), so the same spot can be heard again. */
let playStartCue = 0;
let previewMode: "result" | "original" = "result";
const modeOriginal = el("button", { type: "button", className: "mode-button", textContent: "元の音" });
const modeResult = el("button", { type: "button", className: "mode-button", textContent: "仕上がり" });
const modeToggle = el("div", { className: "mode-toggle", role: "group", ariaLabel: "何を鳴らすか" }, [modeOriginal, modeResult]);
const playButton = button("▶", "small play-button", () => void togglePreview());
playButton.ariaLabel = "再生 / 停止(スペース)";
const seekClock = el("span", { className: "fine num seek-clock" });
// Undo / redo (the history itself lives further down, with the settings).
const undoButton = button("元に戻す", "small", () => undo());
undoButton.title = "Ctrl+Z — この素材の画面の変更(範囲・手直し・設定)を 1 つ戻します。曲の変更は曲・ミックスの画面の「元に戻す」で";
const redoButton = button("やり直す", "small", () => redo());
undoButton.title = "Ctrl + Z — つまみ・マーカー・削除・手直し・音源など、すべての変更を 1 つ戻します";
redoButton.title = "Ctrl + Y";
let seekLength = 0;
function showSeek(sec: number): void {
  seekClock.textContent = `${clock(Math.min(seekLength, sec))} / ${clock(seekLength)}`;
}
function setSeekLength(sec: number): void {
  seekLength = Math.max(0.01, sec);
  if (cue > seekLength) cue = 0;
  showSeek(cue);
}
function setPreviewMode(mode: "result" | "original"): void {
  previewMode = mode;
  modeOriginal.setAttribute("aria-pressed", String(mode === "original"));
  modeResult.setAttribute("aria-pressed", String(mode === "result"));
  if (!playing) {
    // The clock shows the length of what would play now.
    setSeekLength(mode === "original" ? originalPieces().reduce((n, p) => n + (p.to - p.from), 0) : markers ? outputLayout(markers, params, exportLengthSec(exportSettings)).totalSec : 0);
  }
}
modeOriginal.addEventListener("click", () => {
  if (playing) client.stopPreview();
  setPreviewMode("original");
});
modeResult.addEventListener("click", () => {
  if (playing) client.stopPreview();
  setPreviewMode("result");
});
/** ▶ plays the mode from the cue; ■ stops and returns to where it started. */
async function togglePreview(): Promise<void> {
  if (playing) {
    client.stopPreview();
    return;
  }
  if (previewMode === "original") await playOriginal();
  else await listen();
}
const zoomInButton = button("＋", "small zoom-fine", () => editor.zoom(1.6));
const zoomOutButton = button("−", "small zoom-fine", () => editor.zoom(1 / 1.6));
const zoomAllButton = button("全体", "small", () => editor.zoomAll());
const zoomRangeButton = button("選択 / 範囲を拡大", "small", () => {
  if (selection) editor.zoomToRange(selection.from, selection.to);
  else if (markers) editor.zoomToRange(markers.rangeStart, markers.rangeEnd);
});
const zoomLabel = el("span", { className: "fine num" });
zoomInButton.ariaLabel = "拡大";
zoomOutButton.ariaLabel = "縮小";
editor.onViewChange = (view) => {
  const whole = view.end - view.start >= view.total - 1e-6;
  zoomLabel.textContent = whole ? "" : `${view.start.toFixed(2)}–${view.end.toFixed(2)} 秒を表示中`;
  zoomAllButton.disabled = whole;
};

const materialPanel = el("section", { className: "panel" }, [
  el("div", { className: "cut-bar material-bar" }, [el("span", { className: "control-label", textContent: "素材" }), materialSelect, materialName, trimUnusedButton, removeMaterialButton, splitButton, sharedNote]),
  cutBar,
  tonalList,
  el("div", { className: "editor-bar" }, [
    el("div", { className: "root-box" }, [
      el("span", { className: "fine", textContent: "判定した高さ" }),
      rootLabel,
      rootSource,
      el("span", { className: "fine root-help", textContent: "素材はこの高さで鳴っているとみなし、弾いた鍵・音符の高さとの差だけ移調します(自動のときは範囲と持続区間に追従。録音の終わりまででは範囲全体を均等に見ます)。" }),
      el("span", { className: "row tight root-nudge" }, [rootButton("判定 −1半音", -1), rootButton("判定 −5¢", -0.05), rootButton("判定 +5¢", 0.05), rootButton("判定 +1半音", 1), detectedButton]),
      rootOffRow,
    ]),
    el("div", { className: "row tight transport" }, [undoButton, redoButton, zoomOutButton, zoomInButton, zoomRangeButton, zoomAllButton, zoomLabel]),
  ]),
  el("details", { className: "fine hint" }, [
    el("summary", { textContent: "使い方: 両端のハンドルで範囲、帯の端でマーカー、波形を横にドラッグで選択。波形や目盛りを押すと再生位置、2 回押すと再生。" }),
    el("p", { textContent: "波形か目盛り: 1 回押すと再生位置を置き、2 回押すとそこから元の音が鳴ります。引くと位置をなぞれます(再生中は飛びます)。下の「仕上がり」レーンも同じで、こちらは仕上がり(作った音)が鳴ります。▶ / ■(スペースキー)で再生と停止、■ は再生を始めた位置に戻ります。Shift + スペースは元の音。" }),
    el("p", { textContent: "判定の点線は「判定 …」の札をつかんで上下にドラッグ(自動判定した高さから半音ずつ。セントは素材のまま保つので、移調でも音階どおりに鳴ります。Alt でセント単位、ダブルクリックで最寄りの半音(素材のセントのまま)。動かすと手動になり、「自動判定の値に戻す」で戻ります)。削除した範囲は詰めて表示され、✂ の点線が継ぎ目です。" }),
    el("p", { textContent: "ショートカット: スペース = 再生 / 停止、Shift + スペース = 元の音、Ctrl + Z / Y = 元に戻す / やり直す、M = PC 鍵盤、Z / X = オクターブ、C / V = 強さ、Ctrl + ホイール = 拡大、Shift + ホイール = 横移動。" }),
  ]),
  editor.element,
  el("p", { className: "legend fine" }, [
    el("span", { className: "swatch original" }), "元のピッチ  ",
    el("span", { className: "swatch edited" }), "整えたあと(試聴の高さで鳴らしたとき)  ",
    el("span", { className: "swatch pitchless" }), "音程のない部分(子音・息。強制シンセ化を入れると線になります)",
  ]),
  el("p", { className: "fine band-legend" }, [headLegend, sustainLegend, rangeLegend]),
  fixBar,
]);

// ---------------------------------------------------------------- panel 2: tune (note, flatten, length)

const noteSelect = el("select", { ariaLabel: "試聴の高さ", className: "note-select" }, [...Array(96 - 24 + 1).keys()].map((i) => el("option", { value: String(24 + i), textContent: pitchLabel(24 + i) })));
noteSelect.addEventListener("change", () => setNote(Number(noteSelect.value), "manual"));
function noteStep(text: string, delta: number): HTMLButtonElement {
  const b = button(text, "small", () => setNote(Math.max(24, Math.min(96, note + delta)), "manual"));
  b.ariaLabel = delta > 0 ? "1半音上げる" : "1半音下げる";
  return b;
}
const noteAutoButton = button("判定と同じ高さに", "small", () => setNote(note, "auto"));
const noteShift = el("span", { className: "fine num" });

function setNote(n: number, mode: "auto" | "manual"): void {
  note = n;
  noteMode = mode;
  refreshExport();
}

// この作り方の初期値に戻す: the sound settings back to the 作り方's starting point (the first of its PRESETS),
// keeping what is the user's (presetBase).
const resetModeButton = button("この作り方の初期値に戻す", "small", () => {
  const start = PRESETS.find((p) => p.mode === makeModeOf(params))!;
  params = start.apply(structuredClone(params));
  refreshControls();
  sendInstrument();
});

const beatsInput = el("input", { type: "number", min: "0.25", max: "64", step: "0.25", inputMode: "decimal", ariaLabel: "拍数" });
const secondsInput = el("input", { type: "number", min: "0.1", max: "60", step: "0.1", inputMode: "decimal", ariaLabel: "秒" });
const lengthBeats = el("input", { type: "radio", name: "length", value: "beats" });
const lengthSeconds = el("input", { type: "radio", name: "length", value: "seconds" });
const lengthResult = el("span", { className: "fine num" });
for (const input of [beatsInput, secondsInput]) {
  input.addEventListener("change", () =>
    updateExport((s) => {
      s.beats = clampNumber(beatsInput.value, 0.25, 64, s.beats);
      s.seconds = clampNumber(secondsInput.value, 0.1, 60, s.seconds);
    }),
  );
}
lengthBeats.addEventListener("change", () => updateExport((s) => (s.lengthMode = "beats")));
lengthSeconds.addEventListener("change", () => updateExport((s) => (s.lengthMode = "seconds")));

function clampNumber(text: string, min: number, max: number, fallback: number): number {
  const v = Number(text);
  return Number.isFinite(v) && text.trim() !== "" ? Math.max(min, Math.min(max, v)) : fallback;
}

// (Beats are counted in the song's BPM: one sound made to fit the song it is for.)
const lengthBpm = el("span", { className: "fine num" });
const lengthBlock = el("div", { className: "length" }, [
  el("span", { className: "control-label", textContent: "長さ(単音の書き出し・仕上がりの試聴・鍵盤で鳴らす引き延ばし)" }),
  el("div", { className: "length-row" }, [el("label", { className: "inline" }, [lengthBeats, beatsInput, el("span", { textContent: "拍" }), lengthBpm])]),
  el("label", { className: "length-row" }, [lengthSeconds, secondsInput, el("span", { textContent: "秒" })]),
  lengthResult,
]);

// Speeds (VocalShifter's TIME, as one factor per part) and the vibrato (VIB), in the open where they are reached for.
const stretchFormat = (v: number) => `×${v.toFixed(2)}`;
const timePanel = el("details", { className: "sub" }, [
  el("summary", { textContent: "頭部の長さ(倍率。×2 = 2 倍ゆっくり)" }),
  el("p", { className: "fine", textContent: "1.00 が録音のまま。伸ばす作り方では、持続区間の長さは押している長さ(音符の長さ)で決まります。" }),
  range("頭部 ×", 0.25, 4, 0.05, () => params.stretch.head, (p, v) => (p.stretch.head = v), stretchFormat),
]);

const vibratoPanel = el("details", { className: "sub" }, [
  el("summary", { textContent: "ビブラート" }),
  range("深さ", 0, 100, 1, () => params.wobble.vibratoCents, (p, v) => (p.wobble.vibratoCents = v), (v) => `${v}¢`),
  range("速さ", 3, 9, 0.1, () => params.wobble.vibratoHz, (p, v) => (p.wobble.vibratoHz = v), (v) => `${v.toFixed(1)} Hz`),
  range("かかり始め(音の頭から)", 0, 1, 0.01, () => params.wobble.vibratoDelaySec, (p, v) => (p.wobble.vibratoDelaySec = v), ms),
  range("立ち上がり(深さが出切るまで)", 0, 2, 0.01, () => params.wobble.vibratoAttackSec, (p, v) => (p.wobble.vibratoAttackSec = v), ms),
  range("ビブラートの消え方(離したあと、0 で続く)", 0, 2, 0.01, () => params.wobble.vibratoReleaseSec, (p, v) => (p.wobble.vibratoReleaseSec = v), (v) => (v === 0 ? "続く" : ms(v))),
  range("位相(始まる位置)", 0, 1, 0.05, () => params.wobble.vibratoPhase, (p, v) => (p.wobble.vibratoPhase = v), (v) => `${Math.round(v * 360)}°`),
  range("音量の揺れ(トレモロ)", 0, 1, 0.01, () => params.wobble.tremoloDepth, (p, v) => (p.wobble.tremoloDepth = v), pct),
  range("素材自身の揺れをならす(平滑化)", 0, 0.3, 0.005, () => params.wobble.smoothSec, (p, v) => (p.wobble.smoothSec = v), (v) => (v === 0 ? "なし" : ms(v))),
]);

// 作り方: the first choice, deciding which settings below are shown (design.md 4.5).
const makeSelect = el("select", { ariaLabel: "作り方" }, [
  el("option", { value: "hold", textContent: "伸ばす(シンセ化。押している間伸びる)" }),
  el("option", { value: "holdTranspose", textContent: "伸ばす(移調。抑揚を残したまま伸ばす。平坦化しない)" }),
  el("option", { value: "transpose", textContent: "移調(録音を 1 回、全体の音程を上げ下げ。平坦化しない)" }),
  el("option", { value: "oneshot", textContent: "1 回鳴らす(伸ばさない。平坦化などで音程を整える)" }),
]);
makeSelect.addEventListener("change", () => {
  update((p) => Object.assign(p, withMakeMode(p, makeSelect.value as MakeMode)));
  // (録音の終わりまで weighs the range evenly: the detected root may move.)
  afterMarkersEdited();
  refreshControls();
});
controlsRefreshers.push(() => (makeSelect.value = makeModeOf(params)));
const makeHelp = el("p", { className: "fine help" });
// A one-shot: the whole recording, or the head only (the sustain switched off).
const playRangeRow = select(
  "鳴らす範囲",
  [
    ["full", "録音の終わりまで"],
    ["head", "頭部だけ(持続区間の手前で終わる)"],
  ],
  () => (params.sustainEnabled ? "full" : "head"),
  (p, v) => (p.sustainEnabled = v === "full"),
);
playRangeRow.querySelector("select")!.addEventListener("change", () => (afterMarkersEdited(), refreshControls()));

/** What the chosen 伸ばし方 does. */
const sustainHelp = el("p", { className: "fine help" });
// 離したら止める: only where letting go would otherwise do nothing (伸ばさない, or the sustain off).
const stopOnReleaseRow = el("div", {}, [
  check("鍵を離したらそこで止める(頭部や録音の途中でも)", () => params.stopOnRelease, (p, v) => (p.stopOnRelease = v)),
  el("p", { className: "fine help", textContent: "打ち込みでは音符の長さで切れます。書き出す単音の WAV は最後まで入ります。" }),
]);
// Shown for 伸ばす only / for the one-shots only (marked where they are placed).
const holdOnly: HTMLElement[] = [];
const oneShotOnly: HTMLElement[] = [];
const held = (e: HTMLElement) => (holdOnly.push(e), e);
const oneShot = (e: HTMLElement) => (oneShotOnly.push(e), e);
// The pitch shaping (平坦化 and the rest): not for 移調.
const shapingOnly: HTMLElement[] = [];
const shaping = (e: HTMLElement) => (shapingOnly.push(e), e);
let wavetableRow: HTMLElement;
let forceScopeRow: HTMLElement;
let forceAmountRow: HTMLElement;
// 持続部だけシンセ化 (伸ばす, off by default since 2026-11-03): on, the head keeps its contour, the shaping from the sustain on.
const sustainOnlyRow = el("div", {}, [
  check("持続部だけシンセ化する(頭部は録音の抑揚のまま)", () => params.keepHeadContour, (p, v) => (p.keepHeadContour = v)),
  el("p", { className: "fine help", textContent: "オンのとき、平坦化などの音程の整え方は持続区間から後ろにだけかかり、頭部(しゃくり・子音のあとの立ち上がり)は録音の抑揚のまま鍵の高さへ移します。頭部が終わると 0.15 秒かけて整えた音程に入ります。オフにすると頭部も含めて全体を整えます。" }),
]);
// 伸ばす(移調): the slow drift past the head brought onto the key (on by default).
const driftFixRow = el("div", {}, [
  check("伸ばす部分のゆっくりした音程のずれだけ直す(ビブラートや細かい抑揚は残す)", () => params.driftFix, (p, v) => (p.driftFix = v)),
  el("p", { className: "fine help", textContent: "長く伸ばしても音がずれていかないように、頭部より後ろのゆっくりした上がり下がり(0.2 秒より長い動き)だけを判定した高さにそろえます。オフにすると録音の音程のまま伸ばします(持続区間の中で音程が動く素材では、伸ばし方によってふらつきます)。" }),
]);
// 音の消え方: the sound dies away after its attack, like a struck string — chosen by how long until it is gone
// (-60 dB), not by the time constant the engine keeps. 自分で決める stays chosen (the slider out) even while the
// values still match a ready choice, until another choice or another cut.
let decayCustomOpen = false;
const decayChoiceNow = (): DecayChoice => (decayCustomOpen && params.amp.sustain < 1 ? "custom" : decayChoiceOf(params.amp));
const decaySelect = select<DecayChoice>(
  "音の消え方",
  [
    ["none", "消えない(押している間鳴り続ける)"],
    ["short", "短く(打楽器・ピチカート風。約 0.5 秒)"],
    ["piano", "ピアノ風(約 3 秒)"],
    ["long", "長く(ベル・ギター風。約 8 秒)"],
    ["custom", "自分で決める"],
  ],
  decayChoiceNow,
  (p, v) => {
    decayCustomOpen = v === "custom";
    p.amp = withDecayChoice(p.amp, v);
  },
);
// (Its own rows follow it.)
decaySelect.querySelector("select")!.addEventListener("change", () => refreshControls());
const decayRow = range("聞こえなくなるまで", 0.1, 30, 0.1, () => params.amp.decay * DECAY_TO_SILENCE, (p, v) => (p.amp.decay = v / DECAY_TO_SILENCE), (v) => `${v.toFixed(1)} 秒`);
const sustainLevelRow = range("消えたあとに残る音量", 0, 0.95, 0.01, () => params.amp.sustain, (p, v) => (p.amp.sustain = v), pct);
const decayHelp = el("p", { className: "fine help", textContent: "鳴り始めから、音量がだんだん下がっていきます。秒数は聞こえなくなる(-60 dB)までの目安です。「消えたあとに残る音量」を上げると、そこで下げ止まって鳴り続けます。" });
const releaseRow = fadeRow("離したあとの消え方(リリース)", 0.005, 2, 0.005, "release");
const volumeSummary = el("summary");
const volumeShape = el("details", { className: "sub fx" }, [
  volumeSummary,
  el("p", { className: "fine help", textContent: "入り = 音の頭(アタック)。終わり = 素材が尽きる手前。開いている間は「仕上がり」レーンの塗りの端につまみが出て、引いても変えられます。長さは「秒で」のほか、拍(1/16 音符・1 拍 など)でも決められます。拍で決めた長さは曲のテンポで数え、テンポを変えると一緒に変わります(「離したあとの消え方」も同じ)。" }),
  fadeRow("入りのフェード", 0, 2, 0.005, "attack", 0.001),
  fadeRow("終わりのフェード", 0, 3, 0.01, "fadeOut"),
  range("強弱の効き方(ベロシティ感度)", 0, 1, 0.01, () => params.amp.velocitySens, (p, v) => (p.amp.velocitySens = v), pct),
  el("p", { className: "fine help", textContent: "0% で強弱(打ち込みの「強弱」、鍵盤の強さ)に関係なく同じ音量、100% で強弱どおり。ドラムキットと音声トラックでは、強弱はそのまま音量になります。" }),
]);
function refreshVolumeSummary(): void {
  const a = params.amp;
  const parts: string[] = [];
  const at = ampAt(a, exportSettings.bpm);
  if (at.attack >= 0.02) parts.push(`入り ${fadeText(a, "attack")}`);
  if (at.fadeOut > 0) parts.push(`終わり ${fadeText(a, "fadeOut")}`);
  volumeSummary.textContent = `音量の形(${parts.length ? parts.join("・") : "入り・終わりのフェード・強弱"})`;
}
volumeShape.addEventListener("toggle", () => refreshFadeGrips());
function refreshFadeGrips(): void {
  const at = ampAt(params.amp, exportSettings.bpm);
  editor.setFadeGrips(volumeShape.open || at.attack >= 0.02 || at.fadeOut > 0);
}
// 伸ばす with little flattening: the held note wanders with the recording — said, with a way to 100%.
const flattenWarn = el("p", { className: "warn fine" }, [
  el("span"),
  button("平坦化を 100% にする", "small", () => {
    update((p) => (p.flatten = 1));
    refreshControls();
  }),
]);
/** The 作り方 → which settings are shown, and what the chosen ones do. */
function refreshMakeMode(): void {
  const mode = makeModeOf(params);
  const hold = isHeld(mode);
  flattenWarn.hidden = !(mode === "hold" && params.flatten < 0.5 && params.pitchMode === "preserve-length");
  flattenWarn.firstElementChild!.textContent = `平坦化が ${Math.round(params.flatten * 100)}% なので、伸ばした音は録音の抑揚のまま揺れます(シンセ化されません)。 `;
  driftFixRow.hidden = mode !== "holdTranspose";
  sustainOnlyRow.hidden = mode !== "hold";
  for (const e of holdOnly) e.hidden = !hold;
  for (const e of oneShotOnly) e.hidden = hold;
  wavetableRow.hidden = !hold || params.sustainMode !== "wavetable";
  forceScopeRow.hidden = forceAmountRow.hidden = params.force.mode === "off";
  const decayChoice = decayChoiceNow();
  decayRow.hidden = decayChoice !== "custom";
  sustainLevelRow.hidden = decayHelp.hidden = decayChoice === "none";
  // (A one-shot only fades where it is let go with 離したら止める.)
  releaseRow.hidden = !hold && !params.stopOnRelease;
  refreshVolumeSummary();
  // 録音の終わりまで: the range only (no head or sustain, no stretch).
  const rangeOnly = playedParts(params).tail;
  timePanel.hidden = rangeOnly;
  headLegend.hidden = rangeOnly;
  sustainLegend.hidden = !hold;
  rangeLegend.hidden = !rangeOnly;
  const texts: Record<string, string> = {
    pool: "持続区間の安定した周期をつなぎ合わせて、押している間いくらでも伸ばします(自然)。",
    stretch: "持続区間全体を「長さ」に収まるようゆっくり鳴らします(VocalShifter の TIME のように、声の変化が残る)。長さを超えて押すと持続区間の終わりから「自然」で続きます。",
    loop: "持続区間をそのまま繰り返します。",
    wavetable: "持続区間の 1〜数周期だけを繰り返します(無機質)。",
  };
  sustainHelp.textContent = texts[params.sustainMode] ?? "";
  const end = params.stopOnRelease ? "離した所から「リリース」の長さで消えます。" : "押している長さに関係なく最後まで鳴ります。";
  makeHelp.textContent = hold
    ? (mode === "holdTranspose" ? "抑揚はそのままに全体を弾いた鍵・音符の高さへ上げ下げし、" : "") + "押している間は持続区間で伸ばし、離すと「リリース」の長さで消えます。"
    : mode === "transpose"
      ? "録音を 1 回、抑揚はそのままに全体を弾いた鍵・音符の高さへ上げ下げします。" + end
      : "伸ばさずに録音を 1 回鳴らし、音程は平坦化などで整えます。" + end;
  // 移調 (either): the pitch shaping is not applied, so it is not shown.
  for (const e of shapingOnly) e.hidden = params.transposeOnly;
  // 速度連動 (細かい設定): the pitch is the speed, so the pitch shaping is dimmed, with a note.
  // (波形合わせ too: the pitch only follows the key, the material's own pitch is not looked at.)
  const resample = params.pitchMode !== "preserve-length";
  pitchModeNote.hidden = !resample;
  pitchModeNote.textContent = params.pitchMode === "wsola" ? PITCH_NOTE_WSOLA : PITCH_NOTE_RESAMPLE;
  for (const group of pitchGroups) {
    group.classList.toggle("unused", resample);
    group.inert = resample;
  }
}

// Played by resampling (無加工, ドラム・効果音…), a cut's pitch only follows the key, sped up or slowed down:
// the pitch shaping and the voiceless-sound handling are not used, and are shown so (dimmed, out of reach).
const PITCH_NOTE_RESAMPLE = "「ピッチの変え方」が速度連動(録音を早回し・遅回しして高さを変える)なので、音程の調整(平坦化・リチューン・揺れの残し方)・フォルマント・子音・息の扱いは使われません。使うときは、細かい設定の「ピッチの変え方」を「長さ保持」にしてください。";
const PITCH_NOTE_WSOLA = "「ピッチの変え方」が波形合わせ(素材の音程を調べずに、長さを保ったまま全体を上げ下げする。和音・合成音・伴奏つきの声向け)なので、音程の調整(平坦化・リチューン・揺れの残し方)・フォルマント・子音・息の扱いは使われません。抑揚は録音のまま、声色は高さと一緒に動きます。伸ばしている間は持続区間を繰り返します。";
const pitchModeNote = el("p", { className: "fine help pitch-mode-note", hidden: true, textContent: PITCH_NOTE_RESAMPLE });
const pitchGroups: HTMLElement[] = [];
function pitchGroup(children: HTMLElement[]): HTMLElement {
  const group = el("div", { className: "pitch-group" }, children);
  pitchGroups.push(group);
  return group;
}
// 試聴の高さ: the note the 仕上がり preview (and a single-note file) plays at — under the editor, by the preview.
const noteRow = el("div", { className: "note-row" }, [el("span", { className: "control-label", textContent: "試聴の高さ" }), noteStep("−", -1), noteSelect, noteStep("+", 1), noteAutoButton, noteShift]);
materialPanel.querySelector(".editor-bar")!.after(noteRow);
const tunePanel = el("section", { className: "panel tune" }, [
  el("label", { className: "control preset" }, [el("span", { className: "control-label", textContent: "作り方" }), makeSelect]),
  makeHelp,
  el("div", { className: "row tight" }, [resetModeButton]),
  el("p", { className: "fine help", textContent: "作り方を切り替えても、ほかの設定はそのまま残ります。「初期値に戻す」は音の設定をこの作り方の初期値にします(試聴の高さ・入りと終わりのフェード・強弱の効き方・フォルマント・「鍵を離したらそこで止める」はそのまま)。" }),
  held(
    select(
      "持続区間の伸ばし方",
      [
        ["pool", "自然(周期をつなぎ合わせて伸ばす)"],
        ["stretch", "引き延ばし(ゆっくり通して鳴らす)"],
        ["loop", "ループ"],
        ["wavetable", "ウェーブテーブル(1〜数周期の繰り返し、無機質)"],
      ],
      () => (params.sustainMode === "none" ? params.heldSustainMode : params.sustainMode),
      (p, v) => (p.sustainMode = v),
    ),
  ),
  held(sustainHelp),
  // The length: how far 引き延ばし stretches the sustain (heard on the keyboard and in the preview), and how long a
  // single note is written — with the sound, not in the folded export (design.md 37).
  lengthBlock,
  (wavetableRow = range("ウェーブテーブルの周期数", 1, 8, 1, () => params.wavetableCycles, (p, v) => (p.wavetableCycles = v), (v) => `${v} 周期`)),
  driftFixRow,
  sustainOnlyRow,
  oneShot(playRangeRow),
  oneShot(stopOnReleaseRow),
  decaySelect,
  decayRow,
  sustainLevelRow,
  decayHelp,
  releaseRow,
  pitchModeNote,
  shaping(pitchGroup([
    range("平坦化(100% で完全に平ら、0% で元の抑揚)", 0, 1, 0.01, () => params.flatten, (p, v) => (p.flatten = v), pct),
    flattenWarn,
    range("音程を寄せる速さ(リチューン)", 0, 0.3, 0.005, () => params.tune.retuneSec, (p, v) => (p.tune.retuneSec = v), (v) => (v === 0 ? "即座" : ms(v))),
    el("p", { className: "fine help", textContent: "音程は、判定した 1 音(を鳴らす高さへ移したもの)に寄せます。これはその寄せる速さ(Auto-Tune の Retune Speed)。即座だとぴたりと、30 ms 前後だと自然に、長いとゆっくりした狂いだけが直ります。" }),
  ])),
  held(range("持続部の音量を揃える", 0, 1, 0.05, () => params.levelEven, (p, v) => (p.levelEven = v), pct)),
  held(el("p", { className: "fine help", textContent: "素材の持続区間が減衰していても、伸ばした音の音量が一定になります。0% で録音どおりの強弱(頭部は常にそのまま)。" })),
  pitchGroup([
    range("子音・息(音程なし)の音量", -60, 12, 1, () => params.unvoicedGainDb, (p, v) => (p.unvoicedGainDb = v), (v) => (v <= -60 ? "消す" : `${v > 0 ? "+" : ""}${v} dB`)),
    check("子音や息(音程なし)も移調に合わせて変える", () => params.unvoicedFollow, (p, v) => (p.unvoicedFollow = v)),
    el("p", { className: "fine help", textContent: "子音・息・ノイズなど音程のない部分は、ふつうは移調しても元のまま鳴ります。オンにすると、その部分も鳴らす高さに応じて細く / 太くなります(長さは変わりません)。音程そのものを付けたいときは、下の「強制シンセ化」か、選択して「有声に」。" }),
  ]),
  // 強制シンセ化 (design.md 39): a pitch forced onto what has none — any 作り方.
  select(
    "強制シンセ化(子音・息にも音程を付ける)",
    [
      ["off", "なし"],
      ["comb", "共鳴(声のざらつきを残して、鳴らす高さで響かせる)"],
      ["vocoder", "ボコーダー(すべてシンセの音にする。ロボット声)"],
    ],
    () => params.force.mode,
    (p, v) => (p.force = { ...p.force, mode: v }),
  ),
  (forceScopeRow = select(
    "かける範囲",
    [
      ["unvoiced", "子音・息(音程のない部分)だけ"],
      ["all", "全体(音程のある部分も)"],
    ],
    () => params.force.scope,
    (p, v) => (p.force = { ...p.force, scope: v }),
  )),
  (forceAmountRow = range("かける量", 0, 1, 0.05, () => params.force.amount, (p, v) => (p.force = { ...p.force, amount: v }), pct)),
  el("p", { className: "fine help", textContent: "音程のない音(子音・息・ノイズ・効果音)にも、弾いた鍵・音符の高さを無理やり付けます。「共鳴」は元の音を鳴らす高さで響かせる方式で、言葉やざらつきが残ります。「ボコーダー」は音色の形だけをシンセの音に移す方式で、音程がいちばんはっきり出ます。範囲を「全体」にすると、声全体がその音になります。量を下げると元の音と混ざります。" }),
  volumeShape,
  vibratoPanel,
  timePanel,
]);

// ---------------------------------------------------------------- panel 3: keyboard

const voiceCount = el("span", { className: "num", textContent: "0" });
const pcState = el("span", { className: "fine" });
const pcToggle = button("PC キーボード演奏: オン(M)", "small", () => pcKeys.toggle());
pcToggle.hidden = SMALL_SCREEN;
const imeWarning = el("p", { className: "warn", hidden: true, textContent: "日本語入力がオンになっています。鍵盤として弾くには、半角英数に切り替えてください。" });

// On phones the keyboard shows two octaves: these move them (Z / X on a PC keyboard).
// (Phones: arrows only, so the pinned keyboard's controls fit one line.)
const octaveDown = button(SMALL_SCREEN ? "◀" : "◀ オクターブ", "small", () => shiftPiano(-12));
octaveDown.title = "1 オクターブ下へ(Z)";
const octaveUp = button(SMALL_SCREEN ? "▶" : "オクターブ ▶", "small", () => shiftPiano(12));
octaveUp.title = "1 オクターブ上へ(X)";
octaveDown.hidden = octaveUp.hidden = !SMALL_SCREEN;
function shiftPiano(delta: number): void {
  const span = piano.high - piano.low;
  const low = Math.max(24, Math.min(96 - span, piano.low + delta));
  piano.setRange(low, low + span);
}
// Pinned: the keyboard stays at the bottom of the screen while the controls below it are scrolled, so a
// tweak can be heard without scrolling back. On by default on wide screens, off on phones (room).
const PIN_KEY = "maddaw.keys.pinned";
let keysPinned = (safeStorage(PIN_KEY) ?? (SMALL_SCREEN ? "off" : "on")) === "on";
const pinToggle = button("", "small", () => {
  keysPinned = !keysPinned;
  safeStorage(PIN_KEY, keysPinned ? "on" : "off");
  showPinned();
});
/** The view on screen has no keyboard (ミックス): nothing is pinned then. Set by setView. */
let keysAway = false;
function showPinned(): void {
  pinToggle.textContent = SMALL_SCREEN ? `固定: ${keysPinned ? "オン" : "オフ"}` : `画面下に固定: ${keysPinned ? "オン" : "オフ"}`;
  pinToggle.title = "鍵盤を画面の下に固定します(下の設定をスクロールしながら弾けます)";
  keysPanel.classList.toggle("pinned", keysPinned);
  // (The ミックス view has no keyboard: nothing pinned over its strips and the export.)
  document.body.classList.toggle("keys-pinned", keysPinned && !keysAway);
}
/** The keyboard's title and note: what the keys play in the view on screen. */
const keysTitle = el("span", { className: "control-label", textContent: "試し弾き" });
const keysNote = el("p", { className: "fine", textContent: "●の付いた鍵が、判定した高さ(素材がそのままの高さで鳴る鍵)です。" });
// A MIDI keyboard: its keys go where the on-screen ones do.
const midi = new MidiInput(sink);
const midiState = el("span", { className: "fine" });
const midiButton = button("MIDI キーボード", "small", () => void connectMidi());
midiButton.title = "つないだ MIDI キーボードで弾けるようにします(録音・ステップ入力にも入ります)";
midiButton.hidden = !MidiInput.supported;
const showMidi = (names: string[]) => {
  midiState.textContent = names.length ? `MIDI: ${names.join("、")}` : "MIDI: つながっている機器がありません";
  midiButton.classList.toggle("on", names.length > 0);
};
midi.onChange = showMidi;
async function connectMidi(): Promise<void> {
  try {
    showMidi(await midi.connect());
  } catch {
    midiState.textContent = "MIDI を使えませんでした(ブラウザの許可を確かめてください)";
  }
}

const keysPanel = el("section", { className: "panel keys-panel" }, [
  el("div", { className: "row keys-controls" }, [keysTitle, octaveDown, octaveUp, pinToggle, pcToggle, pcState, midiButton, midiState, el("span", { className: "fine keys-voices" }, ["同時発音 ", voiceCount])]),
  imeWarning,
  piano.element,
  keysNote,
]);
// The room left at the end of the page follows the panel's real height (its control row wraps on a phone).
new ResizeObserver(() => document.body.style.setProperty("--keys-height", `${keysPanel.offsetHeight}px`)).observe(keysPanel);
// While something is being typed, a phone's own keyboard takes the bottom of the screen: the pinned piano steps aside.
document.addEventListener("focusin", (event) => document.body.classList.toggle("typing", isTypingTarget(event.target)));
// A drop-down list chosen from with the mouse or a finger lets go of the focus once chosen: left in focus, the next
// arrow or letter key (meant for the piano roll, the keyboard) would quietly change the material or a track's 音源.
// (Chosen with the keys, it keeps the focus: arrowing through a list goes on working.)
let selectByPointer: HTMLSelectElement | null = null;
document.addEventListener("pointerdown", (event) => (selectByPointer = event.target instanceof HTMLSelectElement ? event.target : null), true);
document.addEventListener("change", (event) => {
  if (event.target instanceof HTMLSelectElement && event.target === selectByPointer) {
    event.target.blur();
    selectByPointer = null;
  }
}, true);
document.addEventListener("focusout", () => document.body.classList.remove("typing"));
showPinned();

// ---------------------------------------------------------------- panel 3b: effects

// Each effect folds into its own group; its summary says whether it is on.
// Changing an effect keeps the preset (presets are about the voice, not the rack).
type FxKey = keyof FxSettings;
const fxSummaries: { key: FxKey; summary: HTMLElement; label: string }[] = [];
const db = (v: number) => `${v > 0 ? "+" : ""}${v.toFixed(1)} dB`;
const hz = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 0 : 1)} kHz` : `${Math.round(v)} Hz`);
const BEATS: [string, string][] = [
  ["0.25", "1/16 音符"],
  ["0.5", "1/8 音符"],
  ["1", "1 拍"],
  ["2", "2 拍"],
  ["4", "1 小節"],
  ["8", "2 小節"],
];

/** The track's effect rack (design.md 13.1: effects are the song side's). */
/**
 * Which rack the effects panel edits: the selected track's, the master's (the whole mix), or one drum's own
 * (design.md 64: the kit view's FX — run over the key's one hit and made part of it).
 */
let fxTarget: "track" | "master" | "drum" = "track";
/** The GM key whose effects the panel shows while its target is a drum. */
let fxDrum = 36;
function fxNow(): FxSettings {
  if (fxTarget === "drum") return (slotFor(rollPanel.kit, fxDrum) ?? shapeFor(rollPanel.kit, fxDrum))?.fx ?? DEFAULT_FX;
  return fxTarget === "master" ? rollPanel.masterFx() : rollPanel.trackFx();
}
function updateFx(change: (f: FxSettings) => void): void {
  if (fxTarget === "drum") {
    const slot = slotFor(rollPanel.kit, fxDrum);
    if (!slot) return;
    const fx = structuredClone(slot.fx ?? DEFAULT_FX);
    change(fx);
    // (The kick's attack the automatic mixing put in, once changed by hand, is the user's.)
    const { auto: _was, ...before } = (slot.fx ?? DEFAULT_FX).transient;
    const { auto: _now, ...after } = fx.transient;
    if (fx.transient.auto && JSON.stringify(before) !== JSON.stringify(after)) delete fx.transient.auto;
    slot.fx = fx;
    rollPanel.kitEdited();
    bakeDrumSoon();
  } else if (fxTarget === "master") rollPanel.updateMasterFx(change);
  else rollPanel.updateTrackFx(change);
}
/** A drum's effects changed: its hit is made again once the slider rests, and heard. */
let drumBakeTimer = 0;
function bakeDrumSoon(): void {
  window.clearTimeout(drumBakeTimer);
  drumBakeTimer = window.setTimeout(() => {
    rebuildKit();
    kitFxMarks.get(fxDrum)?.();
    if (fxTarget === "drum" && view === "kit") client.kitHit(fxDrum);
  }, 120);
}
/** The kit rows' FX marks (by key): shown again when the rack changes without the list being drawn again. */
const kitFxMarks = new Map<number, () => void>();

function fxRange(label: string, min: number, max: number, step: number, get: () => number, set: (f: FxSettings, v: number) => void, format: (v: number) => string): HTMLElement {
  const input = el("input", { type: "range", min: String(min), max: String(max), step: String(step) });
  const value = el("output", { className: "num" });
  const refresh = () => {
    input.value = String(get());
    value.textContent = format(get());
  };
  input.addEventListener("input", () => {
    updateFx((f) => set(f, Number(input.value)));
    value.textContent = format(Number(input.value));
  });
  controlsRefreshers.push(refresh);
  return el("label", { className: "control" }, [el("span", { className: "control-label", textContent: label }), input, value]);
}

function fxSelect<T extends string>(label: string, options: [T, string][], get: () => T, set: (f: FxSettings, v: T) => void): HTMLElement {
  const input = el("select", {}, options.map(([value, text]) => el("option", { value, textContent: text })));
  controlsRefreshers.push(() => (input.value = get()));
  input.addEventListener("change", () => updateFx((f) => set(f, input.value as T)));
  return el("label", { className: "control" }, [el("span", { className: "control-label", textContent: label }), input]);
}

function fxCheck(label: string, get: () => boolean, set: (f: FxSettings, v: boolean) => void): HTMLElement {
  const input = el("input", { type: "checkbox" });
  controlsRefreshers.push(() => (input.checked = get()));
  input.addEventListener("change", () => updateFx((f) => set(f, input.checked)));
  return el("label", { className: "control check" }, [input, el("span", { textContent: label })]);
}

/** A log-scaled frequency slider (0–1000 on the slider, `lo`–`hi` Hz); with `off`, its end reads as off. */
function fxFreq(label: string, lo: number, hi: number, get: () => number, set: (f: FxSettings, v: number) => void, off?: { at: number; text: string }): HTMLElement {
  const toPos = (f: number) => (1000 * Math.log(f / lo)) / Math.log(hi / lo);
  const toHz = (pos: number) => lo * (hi / lo) ** (pos / 1000);
  const isOff = (pos: number) => off !== undefined && Math.abs(toHz(pos) - off.at) / off.at < 0.02;
  return fxRange(
    label,
    0,
    1000,
    1,
    () => toPos(Math.max(lo, Math.min(hi, get() || lo))),
    (f, v) => set(f, isOff(v) ? off!.at : Math.round(toHz(v))),
    (v) => (isOff(v) ? off!.text : hz(toHz(v))),
  );
}

/**
 * A 16-step pattern (gate, stutter): a button per step (on = lit), a bar's beats marked by a gap, and quick fills.
 */
function fxSteps(get: () => boolean[], set: (f: FxSettings, steps: boolean[]) => void, fills: [string, (i: number) => boolean][]): HTMLElement {
  const buttons = Array.from({ length: PATTERN_STEPS }, (_, i) => {
    const b = el("button", { type: "button", className: `step-toggle${i % 4 === 0 ? " beat" : ""}`, ariaLabel: `${i + 1} 番目` });
    b.addEventListener("click", () => {
      const steps = [...get()];
      steps[i] = !steps[i];
      updateFx((x) => set(x, steps));
      refresh();
    });
    return b;
  });
  const refresh = () => get().forEach((on, i) => buttons[i].classList.toggle("on", on));
  controlsRefreshers.push(refresh);
  const fillButtons = fills.map(([label, at]) =>
    button(label, "small", () => {
      updateFx((x) => set(x, Array.from({ length: PATTERN_STEPS }, (_, i) => at(i))));
      refresh();
    }),
  );
  return el("div", { className: "control step-pattern" }, [el("span", { className: "control-label", textContent: "パターン(押して切り替え)" }), el("div", { className: "steps-row" }, buttons), el("div", { className: "row tight" }, fillButtons)]);
}

// The sidechain's own rows: how often it pumps (on the beat), and how loud the key must be (from a track).
const duckBeatsRow = fxSelect("沈める間隔", [["0.5", "1/8 音符ごと"], ["1", "1 拍ごと"], ["2", "2 拍ごと"]], () => String(fxNow().duck.beats) as "1", (f, v) => (f.duck.beats = Number(v) as FxSettings["duck"]["beats"]));
const duckThresholdRow = fxRange("反応する大きさ(これより大きいと沈む)", -60, 0, 1, () => fxNow().duck.thresholdDb, (f, v) => (f.duck.thresholdDb = v), db);

/** What the sidechain follows: the song's beat, or another track (the one being edited is not offered; the master follows the beat only). */
function fxDuckSource(): HTMLElement {
  const input = el("select", { ariaLabel: "沈めるきっかけ" });
  const refresh = () => {
    const choices = fxTarget === "master" ? [] : rollPanel.trackChoices().filter((t) => t.id !== rollPanel.trackId);
    const source = fxNow().duck.source;
    input.replaceChildren(
      el("option", { value: "beat", textContent: "曲の拍(拍ごとに一定に沈む)" }),
      ...(fxTarget === "master" ? [] : [el("option", { value: "kick", textContent: "キック(ドラムトラックの 35・36 番が鳴ったとき)" })]),
      ...choices.map((t) => el("option", { value: t.id, textContent: `トラック「${t.name}」が鳴ったとき` })),
      ...(source !== "beat" && source !== "kick" && !choices.some((t) => t.id === source) ? [el("option", { value: source, textContent: "(なくなったトラック)" })] : []),
    );
    input.value = source;
    duckBeatsRow.hidden = source !== "beat";
    duckThresholdRow.hidden = source === "beat" || source === "kick";
  };
  controlsRefreshers.push(refresh);
  input.addEventListener("change", () => {
    updateFx((f) => (f.duck.source = input.value));
    refresh();
  });
  return el("label", { className: "control" }, [el("span", { className: "control-label", textContent: "沈めるきっかけ" }), input]);
}

function fxGroup(key: FxKey, label: string, note: string, controls: HTMLElement[]): HTMLElement {
  const summary = el("summary");
  fxSummaries.push({ key, summary, label });
  const group = el("details", { className: `sub fx fx-${key}` }, [
    summary,
    fxCheck("オン", () => fxNow()[key].on, (f, v) => (f[key].on = v)),
    el("p", { className: "fine help", textContent: note }),
    ...controls,
  ]);
  // (The control's own listener has updated the params by the time this bubbles up.)
  group.addEventListener("change", refreshFxSummaries);
  return group;
}

const fxActiveLine = el("span", { className: "fine fx-active" });
/** Which track the effects panel is showing. */
const fxTrackLabel = el("span", { className: "fine" });
function refreshFxSummaries(): void {
  const on: string[] = [];
  for (const { key, summary, label } of fxSummaries) {
    const active = fxNow()[key].on;
    summary.textContent = active ? `${label}(オン)` : label;
    summary.classList.toggle("on", active);
    if (active) on.push(label.replace(/\(.*\)$/, ""));
  }
  fxActiveLine.textContent = on.length ? `オン: ${on.join("、")}` : "すべてオフ";
  if (on.length) fxPanel.open = true;
}

/** A heading between the groups: the effects come in the order they are applied, in sections. */
function fxHead(text: string): HTMLElement {
  return el("h3", { className: "fx-head", textContent: text });
}

const fxResetButton = button("FX をすべてオフに", "small", () => {
  updateFx((f) => Object.assign(f, structuredClone(DEFAULT_FX)));
  refreshControls();
  if (fxTarget === "drum") return;
  rollPanel.info.textContent = `${fxTarget === "master" ? "マスター" : `トラック「${rollPanel.trackName}」`}の FX をすべてオフにしました。「元に戻す」(Ctrl + Z)で戻せます。`;
});

const fxTargetRow = el("div", { className: "row" }, [el("span", { className: "fine", textContent: "かける先:" }), fxTrackButton, fxMasterButton]);
// One drum's own effects (the kit view): what the panel says instead of the track / master choice.
const fxDrumText = el("span", { className: "control-label" });
const fxDrumRow = el("div", { className: "row", hidden: true }, [fxDrumText, button("▶ 聴く", "small", () => client.kitHit(fxDrum)), button("閉じる", "small", () => closeDrumFx())]);
const fxDrumNote = el("p", {
  className: "fine",
  hidden: true,
  textContent: "この楽器の 1 打だけにかけて、余韻(リバーブやディレイの残り)ごと音に焼き込みます(上から順に)。つまみを止めると作り直して鳴らします。音作りの「音量」と「パン」は FX の後ろです。曲の拍に合わせるもの(スタッター・ゲート・サイドチェーン)と、連打をまとめて抑えるコンプは、ドラムトラックの FX で(ミックスの画面)。ディレイ・フィルターの揺れ・オートパンの速さは、曲の最初のテンポに合わせます。リバーブはこの楽器だけの響きです(ミックスの「共通の 1 つを使う」とは別)。",
});
const fxPanel = el("details", { className: "panel fx-panel" }, [
  el("summary", { className: "row" }, [el("span", { className: "control-label", textContent: "FX" }), fxTrackLabel, fxActiveLine]),
  fxTargetRow,
  fxDrumRow,
  fxDrumNote,
  el("div", { className: "row" }, [fxResetButton]),
  el("p", { className: "fine fx-target-note", textContent: "選んでいるトラック(ミックスの列の FX か、曲の画面で選んだトラック)、またはマスター(曲全体)にかかります(上から順に)。曲の再生・書き出しと、曲の画面の鍵盤にかかります。素材・ドラムキットの画面の鍵盤と、書き出す単音の WAV には入りません。" }),
  fxHead("刻む・連打する(曲の拍に合わせる)"),
  fxGroup("stutter", "スタッター(連打)", "パターンで光らせた所で、その頭の短い切れ端を何度も繰り返します(「ぼぼぼぼ」「ドゥルルル」)。曲の拍に合わせて刻まれます。続けて光らせた所は 1 つの連打になります。", [
    fxSteps(() => fxNow().stutter.steps, (f, v) => (f.stutter.steps = v), [
      ["小節の終わり", (i) => i >= 12],
      ["2 拍目と 4 拍目の裏", (i) => i === 6 || i === 7 || i === 14 || i === 15],
      ["全部", () => true],
      ["消す", () => false],
    ]),
    fxSelect("1 マスの長さ", [["0.25", "1/16 音符(1 小節 = 16 マス)"], ["0.5", "1/8 音符(2 小節 = 16 マス)"]], () => String(fxNow().stutter.stepBeats) as "0.25", (f, v) => (f.stutter.stepBeats = Number(v) as FxSettings["stutter"]["stepBeats"])),
    fxSelect("繰り返す切れ端", [["0.0625", "1/64 音符(ブザー風)"], ["0.125", "1/32 音符"], ["0.25", "1/16 音符"], ["0.5", "1/8 音符"]], () => String(fxNow().stutter.sliceBeats) as "0.125", (f, v) => (f.stutter.sliceBeats = Number(v) as FxSettings["stutter"]["sliceBeats"])),
    fxRange("繰り返すたびに小さく", 0, 0.9, 0.01, () => fxNow().stutter.fade, (f, v) => (f.stutter.fade = v), (v) => (v === 0 ? "なし" : pct(v))),
  ]),
  fxHead("立ち上がり"),
  fxGroup("transient", "トランジェント(立ち上がり)", "音の頭(アタック)と、そのあとの伸び(サステイン)を別々に上げ下げします。", [
    fxRange("アタック", -12, 12, 0.5, () => fxNow().transient.attackDb, (f, v) => (f.transient.attackDb = v), db),
    fxRange("サステイン", -12, 12, 0.5, () => fxNow().transient.sustainDb, (f, v) => (f.transient.sustainDb = v), db),
  ]),
  fxGroup("compressor", "コンプレッサー", "大きいところを抑えて音量をそろえ、そのぶん全体を持ち上げます。声ネタを曲になじませる基本の道具です。", [
    fxRange("スレッショルド", -60, 0, 1, () => fxNow().compressor.thresholdDb, (f, v) => (f.compressor.thresholdDb = v), db),
    fxRange("レシオ", 1, 20, 0.5, () => fxNow().compressor.ratio, (f, v) => (f.compressor.ratio = v), (v) => `${v.toFixed(1)} : 1`),
    fxRange("アタック", 0.1, 100, 0.1, () => fxNow().compressor.attackMs, (f, v) => (f.compressor.attackMs = v), (v) => `${v.toFixed(1)} ms`),
    fxRange("リリース", 10, 1000, 5, () => fxNow().compressor.releaseMs, (f, v) => (f.compressor.releaseMs = v), (v) => `${Math.round(v)} ms`),
    fxRange("メイクアップ", 0, 24, 0.5, () => fxNow().compressor.makeupDb, (f, v) => (f.compressor.makeupDb = v), db),
  ]),
  fxHead("音色"),
  fxGroup("eq", "EQ", "低域カット・低域・中域(ベル)・高域・高域カット。", [
    fxFreq("低域カット", 20, 2000, () => fxNow().eq.lowCutHz, (f, v) => (f.eq.lowCutHz = v <= 20 ? 0 : v), { at: 20, text: "オフ" }),
    fxRange("低域", -18, 18, 0.5, () => fxNow().eq.lowDb, (f, v) => (f.eq.lowDb = v), db),
    fxFreq("低域の周波数", 20, 1000, () => fxNow().eq.lowHz, (f, v) => (f.eq.lowHz = v)),
    fxRange("中域", -18, 18, 0.5, () => fxNow().eq.midDb, (f, v) => (f.eq.midDb = v), db),
    fxFreq("中域の周波数", 100, 10000, () => fxNow().eq.midHz, (f, v) => (f.eq.midHz = v)),
    fxRange("中域の幅(Q)", 0.3, 8, 0.1, () => fxNow().eq.midQ, (f, v) => (f.eq.midQ = v), (v) => v.toFixed(1)),
    fxRange("中域 2", -18, 18, 0.5, () => fxNow().eq.mid2Db ?? 0, (f, v) => (f.eq.mid2Db = v), db),
    fxFreq("中域 2 の周波数", 100, 10000, () => fxNow().eq.mid2Hz ?? 300, (f, v) => (f.eq.mid2Hz = v)),
    fxRange("中域 2 の幅(Q)", 0.3, 8, 0.1, () => fxNow().eq.mid2Q ?? 1, (f, v) => (f.eq.mid2Q = v), (v) => v.toFixed(1)),
    fxRange("高域", -18, 18, 0.5, () => fxNow().eq.highDb, (f, v) => (f.eq.highDb = v), db),
    fxFreq("高域の周波数", 1000, 18000, () => fxNow().eq.highHz, (f, v) => (f.eq.highHz = v)),
    fxFreq("高域カット", 500, 20000, () => fxNow().eq.highCutHz, (f, v) => (f.eq.highCutHz = v), { at: 20000, text: "オフ" }),
  ]),
  fxGroup("saturation", "サチュレーション(真空管風の歪み)", "音を太く前に出します。かけすぎると歪みが目立ちます。", [
    fxRange("ドライブ", 0, 1, 0.01, () => fxNow().saturation.drive, (f, v) => (f.saturation.drive = v), pct),
    fxRange("かかり具合(ミックス)", 0, 1, 0.01, () => fxNow().saturation.mix, (f, v) => (f.saturation.mix = v), pct),
  ]),
  fxGroup("air", "エア(高域の抜け)", "高い音を持ち上げ、少し倍音を足して抜けをよくします。上げすぎると耳に痛くなります。", [
    fxRange("量", 0, 1, 0.01, () => fxNow().air.amount, (f, v) => (f.air.amount = v), pct),
  ]),
  fxHead("飛び道具"),
  fxGroup("filter", "フィルター(LFO)", "カットオフを拍に合わせて揺らします。揺れの幅を 0 にすれば、ふつうのフィルターです。", [
    fxSelect("種類", [["lowpass", "ローパス"], ["highpass", "ハイパス"], ["bandpass", "バンドパス"]], () => fxNow().filter.type, (f, v) => (f.filter.type = v)),
    fxFreq("カットオフ", 40, 18000, () => fxNow().filter.cutoffHz, (f, v) => (f.filter.cutoffHz = v)),
    fxRange("レゾナンス", 0, 1, 0.01, () => fxNow().filter.resonance, (f, v) => (f.filter.resonance = v), pct),
    fxRange("揺れの幅", 0, 6, 0.1, () => fxNow().filter.lfoOctaves, (f, v) => (f.filter.lfoOctaves = v), (v) => `±${v.toFixed(1)} オクターブ`),
    fxSelect("揺れの周期", BEATS, () => String(fxNow().filter.lfoBeats), (f, v) => (f.filter.lfoBeats = Number(v) as FxBeats)),
  ]),
  fxGroup("crush", "ビットクラッシャー", "ビット数とサンプリングレートを落として、ゲーム機のようなざらついた音にします。", [
    fxRange("ビット数", 1, 16, 1, () => fxNow().crush.bits, (f, v) => (f.crush.bits = v), (v) => `${v} bit`),
    fxRange("間引き", 1, 32, 1, () => fxNow().crush.downsample, (f, v) => (f.crush.downsample = v), (v) => (v === 1 ? "なし" : `1/${v}`)),
    fxRange("かかり具合(ミックス)", 0, 1, 0.01, () => fxNow().crush.mix, (f, v) => (f.crush.mix = v), pct),
  ]),
  fxHead("広がり"),
  fxGroup("chorus", "コーラス", "少しずらした音を左右に重ねて、厚みと広がりを出します。モノラルの素材もステレオになります。", [
    fxRange("速さ", 0.1, 5, 0.05, () => fxNow().chorus.rateHz, (f, v) => (f.chorus.rateHz = v), (v) => `${v.toFixed(2)} Hz`),
    fxRange("深さ", 0, 12, 0.1, () => fxNow().chorus.depthMs, (f, v) => (f.chorus.depthMs = v), (v) => `${v.toFixed(1)} ms`),
    fxRange("かかり具合(ミックス)", 0, 1, 0.01, () => fxNow().chorus.mix, (f, v) => (f.chorus.mix = v), pct),
  ]),
  fxGroup("gate", "ゲート(トランスゲート)", "パターンで光らせた所だけ音を通し、ほかを下げて、曲の拍に合わせて刻みます(伸ばした声や伴奏をズンズン刻む)。", [
    fxSteps(() => fxNow().gate.steps, (f, v) => (f.gate.steps = v), [
      ["16 分で交互", (i) => i % 2 === 0],
      ["8 分", (i) => i % 4 < 2],
      ["裏拍だけ", (i) => i % 4 === 2],
      ["全部", () => true],
    ]),
    fxSelect("1 マスの長さ", [["0.25", "1/16 音符(1 小節 = 16 マス)"], ["0.5", "1/8 音符(2 小節 = 16 マス)"]], () => String(fxNow().gate.stepBeats) as "0.25", (f, v) => (f.gate.stepBeats = Number(v) as FxSettings["gate"]["stepBeats"])),
    fxRange("下げる量", 0, 1, 0.01, () => fxNow().gate.depth, (f, v) => (f.gate.depth = v), (v) => (v >= 1 ? "無音" : pct(v))),
    fxRange("切り替えのなめらかさ", 2, 50, 0.5, () => fxNow().gate.smoothMs, (f, v) => (f.gate.smoothMs = v), (v) => `${v.toFixed(1)} ms`),
  ]),
  fxHead("やまびこと響き"),
  fxGroup("delay", "ディレイ(やまびこ)", "拍に合わせて音を繰り返します。ピンポンにすると左右に跳ね返ります。", [
    fxSelect("間隔", [["0.25", "1/16 音符"], ["0.5", "1/8 音符"], ["0.75", "付点 1/8 音符"], ["1", "1 拍"], ["1.5", "付点 1/4 音符"], ["2", "2 拍"]], () => String(fxNow().delay.beats) as "0.5", (f, v) => (f.delay.beats = Number(v) as FxSettings["delay"]["beats"])),
    fxRange("繰り返し(フィードバック)", 0, 0.9, 0.01, () => fxNow().delay.feedback, (f, v) => (f.delay.feedback = v), pct),
    fxFreq("繰り返しの高域カット", 500, 20000, () => fxNow().delay.highCutHz, (f, v) => (f.delay.highCutHz = v)),
    fxCheck("ピンポン(左右に跳ね返る)", () => fxNow().delay.pingPong, (f, v) => (f.delay.pingPong = v)),
    fxRange("混ぜる量", 0, 1, 0.01, () => fxNow().delay.mix, (f, v) => (f.delay.mix = v), pct),
  ]),
  fxGroup("reverb", "リバーブ(響き)", "部屋やホールの響きを足して、音を奥に置いたり曲になじませたりします。モノラルの素材もステレオになります。ミックスの画面で「リバーブ: 共通の 1 つを使う」がオンのとき、トラックでは「混ぜる量」だけが効き(共通の部屋へ送る量)、広さ・こもり・プリディレイはミックスの画面の値が使われます(マスターのリバーブは別です)。", [
    fxRange("広さ", 0, 1, 0.01, () => fxNow().reverb.size, (f, v) => (f.reverb.size = v), pct),
    fxRange("こもり(高域の減衰)", 0, 1, 0.01, () => fxNow().reverb.damping, (f, v) => (f.reverb.damping = v), pct),
    fxRange("プリディレイ", 0, 200, 1, () => fxNow().reverb.preDelayMs, (f, v) => (f.reverb.preDelayMs = v), (v) => `${Math.round(v)} ms`),
    fxRange("混ぜる量", 0, 1, 0.01, () => fxNow().reverb.mix, (f, v) => (f.reverb.mix = v), pct),
  ]),
  fxGroup("spread", "モノラルを広げる(疑似ステレオ)", "真ん中の音を少し遅らせたものを、左には足し、右からは引いて、モノラルの音に左右の広がりを作ります。コーラスのような音程の揺れはなく、左右を足してモノラルにすると元の音に戻ります。和音や伴奏に。", [
    fxRange("広げる量", 0, 1, 0.01, () => fxNow().spread.amount, (f, v) => (f.spread.amount = v), pct),
    fxRange("ここから上だけ広げる", 0, 2000, 50, () => fxNow().spread.fromHz, (f, v) => (f.spread.fromHz = v), (v) => (v === 0 ? "全体" : `${Math.round(v)} Hz から上`)),
    fxRange("遅らせる時間", 3, 30, 0.5, () => fxNow().spread.ms, (f, v) => (f.spread.ms = v), (v) => `${v.toFixed(1)} ms`),
  ]),
  fxGroup("width", "ステレオ幅(ミッド/サイド)", "左右の広がり(サイド)と中央(ミッド)を別々に調整します。モノラルの素材は広がらないので、上の「モノラルを広げる」かコーラスと組み合わせます。", [
    fxRange("広がり(サイド)", 0, 3, 0.01, () => fxNow().width.side, (f, v) => (f.width.side = v), (v) => (v === 0 ? "モノラル" : pct(v))),
    fxRange("中央(ミッド)", -12, 6, 0.5, () => fxNow().width.midDb, (f, v) => (f.width.midDb = v), db),
    fxRange("ここから上だけ広げる", 0, 4000, 50, () => fxNow().width.fromHz, (f, v) => (f.width.fromHz = v), (v) => (v === 0 ? "全体" : `${Math.round(v)} Hz から上`)),
  ]),
  fxGroup("pan", "オートパン", "音を拍に合わせて左右に振ります。アルペジオなどに。", [
    fxRange("深さ", 0, 1, 0.01, () => fxNow().pan.depth, (f, v) => (f.pan.depth = v), pct),
    fxSelect("周期", BEATS, () => String(fxNow().pan.beats), (f, v) => (f.pan.beats = Number(v) as FxBeats)),
  ]),
  fxGroup("duck", "サイドチェーン(ダッキング)", "音を一瞬沈めてから戻します。「曲の拍」なら拍ごとに一定に(うねる・ポンピング)、トラックを選ぶとそのトラックが鳴ったときに(キックで伴奏を沈める。選んだトラックはミュートしていても効きます)。", [
    fxDuckSource(),
    duckBeatsRow,
    duckThresholdRow,
    fxRange("沈める深さ", -40, 0, 0.5, () => fxNow().duck.depthDb, (f, v) => (f.duck.depthDb = v), db),
    fxRange("戻るまでの時間", 20, 1000, 5, () => fxNow().duck.releaseMs, (f, v) => (f.duck.releaseMs = v), (v) => `${Math.round(v)} ms`),
  ]),
  fxHead("仕上げ"),
  fxGroup("clip", "ピークを丸める(ソフトクリップ)", "飛び出したピーク(ドラムの頭など)だけを丸めて、音の密度を上げます。ここより下の音はそのまま。マスターでは、ミックスの画面の「密度を上げる」が曲を測って高さを決めます。下げすぎると歪みが聞こえます。", [
    fxRange("丸め始める高さ", -36, 0, 0.1, () => fxNow().clip.thresholdDb, (f, v) => (f.clip.thresholdDb = v), (v) => `${v.toFixed(1)} dBFS`),
  ]),
  fxGroup("limiter", "リミッター", "最後に音量を上げつつ、天井を超えないように抑えます。", [
    fxRange("入力ゲイン", 0, 18, 0.5, () => fxNow().limiter.gainDb, (f, v) => (f.limiter.gainDb = v), db),
    fxRange("天井", -12, 0, 0.1, () => fxNow().limiter.ceilingDb, (f, v) => (f.limiter.ceilingDb = v), (v) => `${v.toFixed(1)} dBFS`),
    fxRange("リリース", 5, 500, 1, () => fxNow().limiter.releaseMs, (f, v) => (f.limiter.releaseMs = v), (v) => `${Math.round(v)} ms`),
  ]),
]);

controlsRefreshers.push(refreshFxSummaries);

// ---------------------------------------------------------------- panel 4: export

const FORMATS: { id: ExportFormat; label: string; note: string }[] = [
  { id: "single", label: "単音 WAV", note: "1本の WAV。どのサンプラーでも読み込めます。" },
  { id: "loop", label: "ループ WAV(ループ点入り)", note: "持続区間を長めに作り、ループ範囲を WAV に埋め込みます(smpl)。ループ点を読むサンプラー(Logic、Kontakt、sforzando など)では、いくらでも伸ばせます。" },
  { id: "multisample", label: "マルチサンプル(zip: SFZ + Decent Sampler)", note: "±1 オクターブを 3 半音おきに、それぞれの高さで作った WAV と、.sfz / .dspreset の定義を zip にまとめます。高音で途切れず、低音で間延びしません。" },
  { id: "wavetable", label: "Vital 用ウェーブテーブル(WAV)", note: "持続区間の 1 周期ずつを 2048 サンプルに揃えて並べた WAV(最大 256 フレーム)。Vital の OSC にドラッグ(または Import Wavetable)で読み込むと、素材の声色そのものをウェーブテーブルとして掃引できます。音名と長さは使いません。" },
];
const DESTINATIONS: { id: Destination; label: string; help: (n: string, format: ExportFormat) => string }[] = [
  {
    id: "generic",
    label: "汎用(REAPER・Koala・Logic など)",
    help: (n, format) =>
      format === "multisample"
        ? "zip を展開し、.sfz を sforzando などの SFZ 対応サンプラーに、.dspreset を Decent Sampler に読み込みます。REAPER では RS5K の代わりに sforzando(無料)を使います。"
        : `サンプラー(REAPER の RS5K、Logic など)に読み込み、基準音(ルート)を ${n} にします。ファイル名と WAV の中にも音名が入っています。Koala には基準音がないので、鳴らす高さは手で合わせます。`,
  },
  {
    id: "garageband",
    label: "GarageBand(iPhone / iPad)",
    help: (n) => `「保存」で「ファイル」アプリのダウンロードに入ります(「共有」から GarageBand へ直接渡すこともできます)。GarageBand の Sampler で「読み込む」からそのファイルを選びます。元の高さの鍵は GarageBand が決めます(Tune 画面で合わせます。選んだ音名 ${n} はファイル名に入っています)。44.1kHz / 16bit で出します。`,
  },
  {
    id: "decent",
    label: "Decent Sampler(iPhone / iPad・PC、無料)",
    help: () => "できる .dslibrary(中身は zip)を、iPhone / iPad では「ファイル」App からタップして Decent Sampler に取り込みます。PC では File → Install DecentSampler Library で選びます。",
  },
  {
    id: "vital",
    label: "Vital",
    help: (_n, format) =>
      format === "wavetable"
        ? "この WAV を Vital の OSC にドラッグするか、ウェーブテーブル編集画面(波形をクリック)の Import Wavetable で読み込みます(1 フレーム = 2048 サンプル。フレームの切れ目は WAV に書いてあります)。ウェーブテーブル位置(Frame)を LFO やエンベロープで動かすと、声色が時間方向に変わります。"
        : "WAV を OSC にドラッグし、ピッチモードを Pitch Splice にします。LFO やエンベロープで再生位置を動かすと、サンプラーのように使えます。",
  },
];
const formatSelect = el("select", { ariaLabel: "形式" }, FORMATS.map((f) => el("option", { value: f.id, textContent: f.label })));
formatSelect.addEventListener("change", () => {
  formatNotice = "";
  updateExport((s) => (s.format = formatSelect.value as ExportFormat));
});
const formatNote = el("p", { className: "fine help" });
const destinationSelect = el("select", { ariaLabel: "渡す先" }, DESTINATIONS.map((d) => el("option", { value: d.id, textContent: d.label })));
/** Set when choosing a destination switched the format, shown once in the destination's help. */
let formatNotice = "";
destinationSelect.addEventListener("change", () =>
  updateExport((s) => {
    const before = s.format;
    s.destination = destinationSelect.value as Destination;
    // The destination says what it can take.
    if (s.destination === "decent") s.format = "multisample";
    else if (s.destination === "garageband" && (s.format === "multisample" || s.format === "wavetable")) s.format = "single";
    else if (s.destination === "vital" && s.format === "multisample") s.format = "wavetable";
    formatNotice = s.format === before ? "" : `形式を「${FORMATS.find((f) => f.id === s.format)!.label}」に切り替えました。`;
  }),
);
const destinationHelp = el("p", { className: "fine help" });
const fileNameLabel = el("code", { className: "file-name" });
/**
 * Files go to the browser's downloads (the Downloads folder, unless the browser is set to ask) by default;
 * 共有 (the share sheet) is the second way where there is one. Only a home-screen app on an iPhone has no
 * downloads at all: there the share sheet is the way.
 */
const SHARE_ONLY = IOS && STANDALONE;
const exportHow = (): "share" | "download" => (SHARE_ONLY ? "share" : "download");
const saveButton = button("保存(ダウンロード)", "big primary", () => void deliver("download", false));
saveButton.hidden = SHARE_ONLY;
const shareButton = button("共有", SHARE_ONLY ? "big primary" : "big", () => void deliver("share", false));
shareButton.hidden = !canShareFiles();
const batchButton = button("すべての音源をまとめて保存(zip)", "", () => void deliver(exportHow(), true));
const exportStatus = el("p", { className: "fine", role: "status" });

// Files of the cut for another DAW or sampler (the export-era tool): folded away, the song is made in the 曲 view.
const exportPanel = el("details", { className: "panel export" }, [
  el("summary", { textContent: "単音・マルチサンプルとして書き出す(ほかの DAW やサンプラー用のファイル)" }),
  // (The length is set with the sound, under 持続区間の伸ばし方: it is how 引き延ばし plays too.)
  el("p", { className: "fine", textContent: "書き出す単音の長さは、音の設定の「長さ」(持続区間の伸ばし方の下)で決めます。" }),
  el("label", { className: "control destination" }, [el("span", { className: "control-label", textContent: "読み込む先(DAW / サンプラー)" }), destinationSelect]),
  destinationHelp,
  el("label", { className: "control destination" }, [el("span", { className: "control-label", textContent: "ファイルの形式" }), formatSelect]),
  formatNote,
  el("div", { className: "export-actions" }, [saveButton, shareButton]),
  el("p", { className: "fine" }, ["ファイル名: ", fileNameLabel]),
  el("div", { className: "row" }, [batchButton]),
  exportStatus,
]);

// ---------------------------------------------------------------- details: the fine settings


const settingsStatus = el("span", { className: "fine fix-status", role: "status" });
// The analysis's pitch search range (探索範囲): pYIN's default is about G1–B5.
const RANGE_DEFAULT = { low: 31, high: 83 };
function rangeNoteSelect(ariaLabel: string): HTMLSelectElement {
  const options: HTMLOptionElement[] = [];
  for (let midi = 24; midi <= 107; midi++) options.push(el("option", { value: String(midi), textContent: pitchLabel(midi) }));
  return el("select", { ariaLabel }, options);
}
const rangeLowSelect = rangeNoteSelect("探索範囲の下限");
const rangeHighSelect = rangeNoteSelect("探索範囲の上限");
const rangeStatus = el("span", { className: "fine fix-status", role: "status" });
function showPitchRange(): void {
  const r = material?.pitchRange ?? RANGE_DEFAULT;
  rangeLowSelect.value = String(r.low);
  rangeHighSelect.value = String(r.high);
}
for (const s of [rangeLowSelect, rangeHighSelect]) {
  s.addEventListener("change", () => {
    const low = Number(rangeLowSelect.value);
    const high = Number(rangeHighSelect.value);
    if (high <= low) {
      showPitchRange();
      return;
    }
    void setPitchRange({ low, high });
  });
}
/** Runs the analysis again within `range` (or the default when null), then re-applies the hand corrections. */
async function setPitchRange(range: { low: number; high: number } | null): Promise<void> {
  if (!material) return;
  const target = material;
  target.pitchRange = range;
  showPitchRange();
  rangeStatus.textContent = "判定し直しています…";
  try {
    const r = range ?? RANGE_DEFAULT;
    const { analysis } = await client.analyze(target.channels, target.sampleRate, undefined, undefined, { fminHz: midiToHz(r.low), fmaxHz: midiToHz(r.high) });
    if (material !== target) return;
    target.original = analysis;
    await setCorrections(target.corrections);
    rangeStatus.textContent = `${pitchLabel(r.low)}〜${pitchLabel(r.high)} で判定し直しました。`;
  } catch (error) {
    rangeStatus.textContent = `判定し直せませんでした: ${error instanceof Error ? error.message : error}`;
  }
}
const resetSettingsButton = button("設定を捨てて最初から", "small", () => {
  if (!material) return;
  const hadCorrections = material.corrections.length > 0;
  material.corrections = [];
  // (Still the cut the tracks play: its settings start over, not the song.)
  freshCuts(cuts[current]?.id);
  exportSettings = structuredClone(DEFAULT_EXPORT);
  applyCurrentCut();
  if (hadCorrections) void setCorrections([]);
  else refreshFixBar();
  settingsStatus.textContent = "解析結果から設定を作り直しました(探索範囲は残しています)。「元に戻す」で戻せます。";
});

const benchButton = button("負荷を測る", "small", () => benchmark());
const benchResult = el("span", { className: "fine" });


const detailsPanel = el("details", { className: "panel params" }, [
  el("summary", { textContent: "細かい設定(判定の探索範囲・鳴らし方・揺らぎ・最初から作り直す)" }),
  el("div", { className: "params-grid" }, [
    el("fieldset", {}, [
      el("legend", { textContent: "判定した高さ(素材そのものの高さ)" }),
      el("div", { className: "row tight" }, [el("span", { className: "control-label", textContent: "判定の探索範囲" }), rangeLowSelect, el("span", { className: "fine", textContent: "〜" }), rangeHighSelect, rangeStatus]),
      el("p", { className: "fine help", textContent: "判定がオクターブや 5 度で外れるときは、素材の実際の高さだけに絞って判定し直すと直ることがあります(初期値 G1〜B5)。" }),
      el("p", { className: "fine", textContent: "判定が外れているときは、編集画面の「判定した高さ」の横のボタンか、点線の「判定 …」の札のドラッグで直します。" }),
    ]),
    el("fieldset", {}, [
      el("legend", { textContent: "鳴らし方" }),
      select("ピッチの変え方", [["preserve-length", "長さ保持(声・単音向け。音程を調べて整える)"], ["wsola", "波形合わせ(長さ保持。和音・合成音・伴奏つき向け、音程を調べない)"], ["resample", "速度連動(昔ながら)"]], () => params.pitchMode, (p, v) => (p.pitchMode = v)),
      pitchGroup([
        range("フォルマント", -6, 6, 0.1, () => params.formantSemitones, (p, v) => (p.formantSemitones = v), semis),
        range("±7 半音を超える移調で声質を追従させる", 0, 1, 0.05, () => params.formantFollow, (p, v) => (p.formantFollow = v), pct),
        el("p", { className: "fine help", textContent: "0% で声の性格を保ち(Melodyne のフォルマント補正 100%)、100% で早回し / 遅回しのように変わります。" }),
      ]),
    ]),
    el("fieldset", {}, [
      el("legend", { textContent: "揺らぎ(ビブラートは上の「ビブラート」で)" }),
      shaping(pitchGroup([
        range("素材のゆっくりした揺れ(ドリフト)を残す", -1, 1, 0.05, () => params.wobble.keepDrift, (p, v) => (p.wobble.keepDrift = v), (v) => (v < 0 ? `反転 ${Math.round(-v * 100)}%` : pct(v))),
        range("素材の速い揺れ(ビブラート)を残す", -1, 1, 0.05, () => params.wobble.keepModulation, (p, v) => (p.wobble.keepModulation = v), (v) => (v < 0 ? `反転 ${Math.round(-v * 100)}%` : pct(v))),
        el("p", { className: "fine help", textContent: "Melodyne のピッチドリフト / ピッチモジュレーションにあたります。平坦化が 100% だとどちらも消えるので、平坦化を下げてから効かせます。マイナスで揺れが逆向きになります。" }),
      ])),
      range("足すゆっくりした揺れ", 0, 30, 1, () => params.wobble.driftCents, (p, v) => (p.wobble.driftCents = v), (v) => `${v}¢`),
      shaping(pitchGroup([check("細かい揺れ(平坦でも機械的にしない)", () => params.wobble.micro, (p, v) => (p.wobble.micro = v))])),
    ]),
    el("fieldset", {}, [
      el("legend", { textContent: "最初から作り直す" }),
      el("p", { className: "fine help", textContent: "この素材のサンプリング済音源・マーカー・手直し・書き出し設定を捨てて、解析結果から作り直します(探索範囲は残ります)。" }),
      el("div", { className: "row tight" }, [resetSettingsButton, settingsStatus]),
    ]),
    location.search.includes("bench") ? el("div", { className: "row" }, [benchButton, benchResult]) : el("span"),
  ]),
]);

// ---------------------------------------------------------------- long clips: pick a stretch first

/** The long file last opened (kept as a File, not as audio, so another stretch can be picked later). */
let longClip: { file: File; truncated: boolean } | null = null;
/** The decoded long clip while the picker is open; dropped once a stretch is taken. */
let pickerClip: { channels: Float32Array[]; sampleRate: number } | null = null;

const picker = new RangePicker();
const pickerTitle = el("p", { className: "picker-title" });
const pickerRange = el("span", { className: "num" });
// Listening to the selection: from the cue, with a seek bar and a playhead over the overview.
let pickerPlaying = false;
let pickerCue = 0;
let pickerFrame = 0;
const pickerSeek = el("input", { type: "range", min: "0", max: "1", step: "0.01", value: "0", className: "seek-bar", ariaLabel: "再生位置" });
const pickerClock = el("span", { className: "fine num seek-clock" });
function showPickerSeek(sec: number): void {
  const r = picker.value;
  const length = Math.max(0.01, r.to - r.from);
  pickerSeek.max = String(length);
  pickerSeek.value = String(Math.min(length, sec));
  pickerClock.textContent = `${clock(r.from + Math.min(length, sec))} / ${clock(r.to)}`;
}
pickerSeek.addEventListener("input", () => {
  pickerCue = Number(pickerSeek.value);
  showPickerSeek(pickerCue);
  if (pickerPlaying) client.seekPreview(pickerCue);
  else picker.setPlayhead(picker.value.from + pickerCue);
});
function stopPickerPlayback(): void {
  cancelAnimationFrame(pickerFrame);
  if (!pickerPlaying) return;
  pickerPlaying = false;
  pickerListen.textContent = "▶ 選択範囲を聴く";
  picker.setPlayhead(null);
}
const pickerListen = button("▶ 選択範囲を聴く", "", () => {
  if (!pickerClip) return;
  if (pickerPlaying) {
    client.stopPreview();
    return;
  }
  const r = picker.value;
  const rate = pickerClip.sampleRate;
  const length = r.to - r.from;
  if (pickerCue >= length - 0.02) pickerCue = 0;
  pickerPlaying = true;
  pickerListen.textContent = "■ 停止";
  client.playBuffer(pickerClip.channels.map((c) => c.slice(Math.round(r.from * rate), Math.round(r.to * rate))), rate, pickerCue);
  const step = () => {
    const pos = client.previewPosition();
    if (pos === null || !pickerPlaying) return;
    pickerCue = pos;
    showPickerSeek(pos);
    picker.setPlayhead(picker.value.from + pos);
    pickerFrame = requestAnimationFrame(step);
  };
  pickerFrame = requestAnimationFrame(step);
});
const pickerUse = button("この範囲を使う", "primary", () => void usePickedRange());
// The other use of a long file: the song it is (原曲・オフボーカル), placed whole on an audio track (design.md 37).
const pickerAsSong = button("原曲・伴奏として置く(切らずに音声トラックへ)", "", () => void placePickedAsSong());
pickerAsSong.title = "このファイルを切らずに、曲の頭から鳴る音声トラックとして置き、曲の画面に移ります(音程の解析はしません)。素材(楽器)にするときは範囲を選んで「この範囲を使う」";
const pickerPanel = el("section", { className: "panel picker-panel", hidden: true }, [
  pickerTitle,
  picker.element,
  el("div", { className: "row" }, [el("span", { className: "fine" }, ["使う範囲: ", pickerRange]), pickerListen, pickerUse]),
  el("div", { className: "row" }, [pickerAsSong]),
  el("div", { className: "row tight seek-row" }, [pickerSeek, pickerClock]),
  el("p", { className: "fine", textContent: "ハンドルをドラッグして範囲を決めます。帯の中をドラッグすると範囲ごと動き、外を押すとそこへ移ります。波形を 1 回押すと再生位置、2 回押すとそこから再生。一度に使えるのは 60 秒までですが、あとから「別の範囲を選ぶ」で何度でも選び直せます。" }),
]);
// A tap on the picker's waveform: the play position (within the selection); a second tap plays from there.
picker.onSeek = (sec, how) => {
  const r = picker.value;
  pickerCue = Math.max(0, Math.min(r.to - r.from, sec - r.from));
  showPickerSeek(pickerCue);
  if (pickerPlaying) client.seekPreview(pickerCue);
  else picker.setPlayhead(r.from + pickerCue);
  if (how === "play" && !pickerPlaying) pickerListen.click();
};
picker.onChange = (r) => {
  pickerRange.textContent = `${clock(r.from)} – ${clock(r.to)}(${(r.to - r.from).toFixed(1)} 秒)`;
  // A new selection: playback (of the old one) stops, and the cue goes back to its start.
  if (pickerPlaying) client.stopPreview();
  pickerCue = 0;
  showPickerSeek(0);
};
const rePickButton = button("別の範囲を選ぶ", "", () => void rePick());
rePickButton.hidden = true;

function showPicker(name: string, channels: Float32Array[], sampleRate: number): void {
  pickerClip = { channels, sampleRate };
  const total = channels[0].length / sampleRate;
  pickerTitle.replaceChildren(el("strong", { textContent: `「${name}」は ${clock(total)} あります。` }), ` 使う範囲(最大 ${MAX_MATERIAL_SEC} 秒)を選んでください。`);
  picker.setClip(mixToMono(channels), sampleRate, MAX_MATERIAL_SEC);
  picker.onChange(picker.value, true);
  emptyState.hidden = true;
  workspace.hidden = true;
  pickerPanel.hidden = false;
  status.textContent = longClip?.truncated ? `長いので最初の ${MAX_DECODE_SEC / 60} 分だけを読み込みました。` : "";
}

async function usePickedRange(): Promise<void> {
  if (!pickerClip || !longClip) return;
  const r = picker.value;
  const rate = pickerClip.sampleRate;
  const channels = pickerClip.channels.map((c) => c.slice(Math.round(r.from * rate), Math.round(r.to * rate)));
  pickerClip = null; // the whole clip is not needed any more
  pickerPanel.hidden = true;
  const base = longClip.file.name.replace(/\.[^.]+$/, "");
  await load(`${base} (${clock(r.from)}-${clock(r.to)})`, channels, rate);
  rePickButton.hidden = false;
}

/** 原曲・伴奏として置く: the long file, whole, onto an audio track of the song (as ＋ 原曲・伴奏を置く does), then the 曲 view. */
async function placePickedAsSong(): Promise<void> {
  if (!longClip) return;
  const file = longClip.file;
  if (pickerPlaying) client.stopPreview();
  pickerClip = null;
  longClip = null;
  pickerPanel.hidden = true;
  status.textContent = "";
  workspace.hidden = false;
  setView("song");
  await addLongAudio(file);
}

/** Decodes the long file again and shows the picker, with the stretch in use selected. */
async function rePick(): Promise<void> {
  if (!longClip) return;
  status.textContent = `「${longClip.file.name}」を読み込んでいます…`;
  try {
    const { channels, sampleRate } = await decode(longClip.file);
    const current = material?.name.match(/\((\d+):(\d+(?:\.\d)?)-(\d+):(\d+(?:\.\d)?)\)$/);
    showPicker(longClip.file.name, channels, sampleRate);
    if (current) picker.setRange({ from: Number(current[1]) * 60 + Number(current[2]), to: Number(current[3]) * 60 + Number(current[4]) });
    picker.onChange(picker.value, true);
  } catch (error) {
    status.textContent = `読み込めませんでした: ${error instanceof Error ? error.message : error}`;
  }
}

/** Files dropped or chosen: each goes into the project (the last one stays open); a MIDI file goes to the song, a project file opens as one. */
function openFiles(files: readonly File[], to: ClipPlace | null = null): void {
  const project = files.find((f) => f.name.toLowerCase().endsWith(PROJECT_FILE_EXTENSION));
  if (project) {
    void openProjectFile(project);
    return;
  }
  const isSettings = (f: File) => f.name.toLowerCase().endsWith(".json") || f.type === "application/json";
  const settings = files.filter(isSettings);
  if (files.some((f) => isKitFile(f.name))) {
    openKitImport(files.map((file) => ({ file })));
    return;
  }
  const midi = files.filter((f) => !isSettings(f) && isMidiFile(f));
  const audio = files.filter((f) => !isSettings(f) && !isMidiFile(f));
  const lastMidi = midi.at(-1);
  if (lastMidi) {
    setView("song");
    void rollPanel.openMidi(lastMidi);
  }
  for (const f of settings) void openFile(f);
  if (audio.length === 0) return;
  // (Let go of over an audio track: clips on it, not materials.)
  if (to) {
    void addLongAudios(audio, to);
    return;
  }
  if (view === "kit") {
    void addKitFiles(audio);
    return;
  }
  // One after another, each a material of the project.
  void (async () => {
    for (const f of audio) await openFile(f);
  })();
}

// ---------------------------------------------------------------- page

// ---------------------------------------------------------------- projects (several in the browser; one as a file)

const projectButton = button("プロジェクト", "", () => (projectDialog.hidden ? void openProjectPanel() : (projectDialog.hidden = true)));
projectButton.classList.add("project-button");
const saveState = el("span", { className: "fine save-state", role: "status" });
let lastSaveState: SaveState = "saved";
onSaveState((state) => {
  lastSaveState = state;
  saveState.textContent = state === "saving" ? "保存中…" : state === "failed" ? "⚠ 保存できませんでした" : "保存済み";
  saveState.classList.toggle("warn", state === "failed");
  saveState.title = state === "failed" ? "ブラウザに保存できませんでした。空き容量が足りないか、プライベートウィンドウかもしれません。「プロジェクト」からファイルに保存しておくと安心です。" : "編集はこのブラウザに自動で保存されます";
});
function refreshProjectButton(): void {
  projectButton.textContent = `📁 ${currentProject()?.name ?? "プロジェクト"}`;
}

/** Everything waiting to be saved goes out, and is done. */
async function flushAll(): Promise<void> {
  flushSave();
  await rollPanel.flush();
  await whenSaved();
}

/** Opens another project: the open one is saved first, then the page starts again on the chosen one. */
async function switchProject(id: string): Promise<void> {
  await flushAll();
  await chooseProject(id);
  location.reload();
}

/** The open project as one file (.easysampler): every material's samples and settings, and the song. */
/** A project file made but not yet shared (iPhone home-screen app: the share sheet needs a fresh tap). */
let projectFileReady: { blob: Blob; fileName: string; at: number } | null = null;

/**
 * `packs`: whether the sounds of imported kits go into the file (design.md 101) — asked when there are any, for a
 * file handed on hands their recordings on too.
 */
async function saveProjectFile(packs?: boolean): Promise<void> {
  if (SHARE_ONLY && projectFileReady && Date.now() - projectFileReady.at < 60_000) {
    const ready = projectFileReady;
    projectFileReady = null;
    try {
      await shareFile(ready.blob, ready.fileName, ready.fileName);
      status.textContent = `「${ready.fileName}」を共有しました。`;
    } catch (error) {
      status.textContent = `共有できませんでした: ${error instanceof Error ? error.message : error}`;
    }
    return;
  }
  if (!allLoaded) {
    status.textContent = "プロジェクトの音をまだ読み込んでいます。読み込みが終わってから、もう一度「ファイルに保存」を押してください。";
    return;
  }
  if (packs === undefined && packSampleIds(rollPanel.kit).length) {
    packChoice.hidden = false;
    packChoice.scrollIntoView({ block: "nearest", behavior: "smooth" });
    return;
  }
  packChoice.hidden = true;
  await flushAll();
  const name = currentProject()?.name ?? "プロジェクト";
  const project = rollPanel.snapshot();
  if (packs === false) project.kit = withoutPacks(project.kit);
  const materials = [...library.values()].map(({ material: m, settings }) => ({
    id: m.id,
    name: m.name,
    sampleRate: m.sampleRate,
    channels: m.channels,
    settings: material && m.id === material.id ? serializeSettings(settingsBody()) : settings ? serializeSettings(settings) : null,
  }));
  for (const [id, x] of longAudio) materials.push({ id, name: x.name, sampleRate: x.sampleRate, channels: x.channels, settings: null });
  // The kit's recordings travel as materials without settings (the song's kit lists them; they never join the material list).
  for (const id of kitSampleIds(project.kit)) {
    const audio = kitAudio.get(id);
    if (audio && !materials.some((m) => m.id === id)) materials.push({ id, name: audio.name, sampleRate: audio.sampleRate, channels: audio.channels, settings: null });
  }
  const bytes = buildProjectFile({ name, project, materials });
  const fileName = `${safeBaseName(name)}${PROJECT_FILE_EXTENSION}`;
  const blob = new Blob([bytes], { type: "application/octet-stream" });
  const size = `素材 ${materials.length} 個、${(bytes.byteLength / 1048576).toFixed(1)} MB${packs === false ? "、取り込んだ音源の音は入っていません" : ""}`;
  if (SHARE_ONLY && canShareFiles()) {
    try {
      await shareFile(blob, fileName, fileName);
      status.textContent = `「${fileName}」を共有しました(${size})。`;
    } catch (error) {
      if (error instanceof DOMException && error.name === "NotAllowedError") {
        projectFileReady = { blob, fileName, at: Date.now() };
        status.textContent = `できました(${size})。もう一度「ファイルに保存」を押すと共有シートが開きます。`;
      } else status.textContent = `共有できませんでした: ${error instanceof Error ? error.message : error}`;
    }
    return;
  }
  downloadFile(blob, fileName);
  status.textContent = `「${fileName}」に保存しました(${size})。`;
}

/** Every recording of the project is back from the store (a file saved before then would lack some). */
let allLoaded = false;

/** Asked before a project with imported sounds is saved to a file. */
const packChoice = el("div", { className: "pack-choice", hidden: true }, [
  el("p", { className: "fine", textContent: "このプロジェクトには、取り込んだ音源の音が入っています。音源の音をほかの人に渡すことは、多くの利用規約で禁じられています。人に渡すファイルには、音を入れないでください(受け取った人が同じ音源を持っていれば、取り込み直すと同じ音で鳴ります)。" }),
  el("div", { className: "row" }, [button("音を入れずに保存(人に渡す用)", "small primary", () => void saveProjectFile(false)), button("音も入れて保存(自分の控え用)", "small", () => void saveProjectFile(true))]),
]);

/** Whether two settings files (as kept) say the same, whenever they were saved. */
function sameSettings(a: unknown, b: unknown): boolean {
  if (typeof a !== "string" || typeof b !== "string") return a === b;
  try {
    const x = JSON.parse(a) as Record<string, unknown>;
    const y = JSON.parse(b) as Record<string, unknown>;
    delete x.savedAt;
    delete y.savedAt;
    return JSON.stringify(x) === JSON.stringify(y);
  } catch {
    return a === b;
  }
}

/** Whether a library material's samples are exactly these. */
async function sameAudio(id: string, channels: readonly Float32Array[]): Promise<boolean> {
  const audio = (await kept(`audio:${id}`)) as StoredAudio | undefined;
  if (!audio || audio.channels.length !== channels.length) return false;
  return audio.channels.every((c, i) => c.length === channels[i].length && c.every((v, k) => v === channels[i][k]));
}

/** A project file becomes a new project in the browser (its materials joining the library), and opens. */
async function openProjectFile(file: File): Promise<void> {
  let data;
  try {
    data = parseProjectFile(new Uint8Array(await file.arrayBuffer()));
  } catch (error) {
    status.textContent = `開けませんでした: ${error instanceof Error ? error.message : error}`;
    return;
  }
  status.textContent = `「${data.name}」を読み込んでいます…`;
  // The song's materials go to the library (the same recording already there is used, asked first if its settings differ);
  // its long recordings and the kit's sounds are the new song's own.
  const listed = ((data.project as { materials?: { id?: unknown; long?: unknown }[] } | null)?.materials ?? []).filter((m) => typeof m?.id === "string");
  const shared = new Set(listed.filter((m) => m.long !== true).map((m) => m.id as string));
  const map = new Map<string, string>();
  const made: string[] = [];
  for (const m of data.materials) {
    const frames = m.channels[0]?.length ?? 0;
    if (shared.has(m.id)) {
      const same = findSame(m.name, frames, m.sampleRate);
      if (same && (await sameAudio(same.id, m.channels))) {
        const theirs = await kept(`settings:${same.id}`);
        // (Settings that differ: the file's come in as another material, so the song sounds as it was saved.)
        // (Compared without the time they were saved at: every save writes a new one.)
        if (sameSettings(theirs, m.settings)) {
          map.set(m.id, same.id);
          continue;
        }
      }
    }
    const id = newMaterialId();
    map.set(m.id, id);
    if (!(await keep(`audio:${id}`, { name: m.name, sampleRate: m.sampleRate, channels: m.channels }))) {
      // (No room: no project at all rather than one with sounds missing.)
      for (const x of made) {
        if (inLibrary(x)) await removeFromLibrary(x);
        else for (const key of [`audio:${x}`, `settings:${x}`]) await forget(key);
      }
      status.textContent = `「${data.name}」を開けませんでした: ブラウザに保存できません。空き容量が足りないかもしれません。使っていないプロジェクトを削除してから、もう一度開いてください。今のプロジェクトは変わっていません。`;
      return;
    }
    made.push(id);
    if (m.settings) await keep(`settings:${id}`, m.settings);
    if (shared.has(m.id)) await addToLibrary({ id, name: m.name, sampleRate: m.sampleRate, frames });
  }
  const names = new Set(projectList().map((p) => p.name));
  let name = data.name;
  for (let k = 2; names.has(name); k++) name = `${data.name} (${k})`;
  const entry = await createProject(name, remapMaterials(data.project, map));
  await switchProject(entry.id);
}

const projectFileInput = el("input", { type: "file", accept: `${PROJECT_FILE_EXTENSION},application/octet-stream,application/zip`, className: "visually-hidden" });
projectFileInput.addEventListener("change", () => {
  const file = projectFileInput.files?.[0];
  projectFileInput.value = "";
  if (file) void openProjectFile(file);
});

// (Panels in the page, not windows over it: no pop-ups. Under the header; one at a time.)
const projectDialog = el("section", { className: "panel project-panel", hidden: true, ariaLabel: "プロジェクト" });
const libraryDialog = el("section", { className: "panel project-panel", hidden: true, ariaLabel: "素材ライブラリ" });

/** One of the header's panels (プロジェクト, 素材ライブラリ) shown in the page, the other put away. */
function showPanel(panel: HTMLElement): void {
  for (const p of [projectDialog, libraryDialog]) if (p !== panel) p.hidden = true;
  const was = panel.hidden;
  panel.hidden = false;
  if (was) panel.scrollIntoView({ block: "nearest", behavior: "smooth" });
}
const megabytes = (n: number) => (n >= 1073741824 ? `${(n / 1073741824).toFixed(1)} GB` : `${Math.max(0.1, n / 1048576).toFixed(1)} MB`);

/** The projects: the open one (name, file), the others (open, copy, remove), and how much room the browser gives. */
async function openProjectPanel(): Promise<void> {
  const current = currentProject();
  const nameInput = el("input", { type: "text", value: current.name, maxLength: 60, ariaLabel: "プロジェクトの名前" });
  nameInput.addEventListener("change", () => {
    void renameProject(current.id, nameInput.value).then(refreshProjectButton);
  });
  const when = (t: number) => new Date(t).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const rows = projectList().map((p) => {
    const isOpen = p.id === current.id;
    const open = button(isOpen ? "開いています" : "開く", `small${isOpen ? "" : " primary"}`, () => void switchProject(p.id));
    open.disabled = isOpen;
    const copy = button("複製", "small", async () => {
      await flushAll();
      const made = await duplicateProject(p.id, `${p.name} のコピー`);
      if (made) void openProjectPanel();
      else status.textContent = `「${p.name}」を複製できませんでした。空き容量が足りないかもしれません。使っていないプロジェクトを削除してから、もう一度押してください。`;
    });
    const remove = armedButton("削除", "もう一度押すと削除", "small", async () => {
      if (isOpen) {
        await flushAll();
        await removeProject(p.id);
        location.reload();
        return;
      }
      await removeProject(p.id);
      void openProjectPanel();
    }, `「${p.name}」の打ち込み・ドラムキットの音・原曲や伴奏の録音が消え、元に戻せません(素材は素材ライブラリに残ります)${isOpen ? "。開いているプロジェクトなので、削除後はほかのプロジェクトを開きます" : ""}`);
    return el("div", { className: `project-row${isOpen ? " open" : ""}` }, [
      el("span", { className: "project-name", textContent: p.name }),
      el("span", { className: "fine num", textContent: when(p.updatedAt) }),
      el("span", { className: "row tight" }, [open, copy, remove]),
    ]);
  });
  const room = el("p", { className: "fine" });
  void storageEstimate().then((e) => {
    if (!e) return;
    const share = e.quota > 0 ? e.usage / e.quota : 0;
    room.textContent = `このブラウザの保存領域: ${megabytes(e.usage)} 使用 / 上限 約 ${megabytes(e.quota)}${share > 0.8 ? "。残りが少なくなっています。使っていないプロジェクトを削除するか、ファイルに保存してから削除してください。" : ""}`;
    room.classList.toggle("warn", share > 0.8);
  });
  packChoice.hidden = true;
  projectDialog.replaceChildren(
    el("div", { className: "row" }, [el("span", { className: "control-label", textContent: "プロジェクト" }), el("span", { className: "spacer" }), button("閉じる", "small", () => (projectDialog.hidden = true))]),
    el("label", { className: "control" }, [el("span", { className: "control-label", textContent: "開いているプロジェクトの名前" }), nameInput]),
    el("div", { className: "row" }, [
      button("ファイルに保存(.easysampler)", "small primary", () => void saveProjectFile()),
      button("ファイルから開く", "small", () => projectFileInput.click()),
      button("新しいプロジェクト", "small", async () => {
        await flushAll();
        // (It starts with this song's materials — shared in the library — and the one being edited: the sounds come along, the song is new.)
        const materials = rollPanel.materials.filter((m) => !m.long).map(({ id, name }) => ({ id, name }));
        const entry = await createProject(`プロジェクト ${projectList().length + 1}`, materials.length ? { materials, editing: material?.id ?? null } : undefined);
        await switchProject(entry.id);
      }),
    ]),
    packChoice,
    el("p", { className: "fine", textContent: "編集はこのブラウザに自動で保存されます。ファイルに保存すると、素材の音声・サンプリング済音源の設定・打ち込みが 1 つにまとまり、別の端末やブラウザで「ファイルから開く」で続きができます(ファイルはページにドロップしても開けます)。「新しいプロジェクト」は、今のプロジェクトの素材(サンプリング済音源つき)をそのまま使える状態で始まります。" }),
    el("div", { className: "project-list" }, rows),
    room,
    projectFileInput,
  );
  showPanel(projectDialog);
}
window.addEventListener("beforeunload", (e) => {
  if (lastSaveState === "saving") e.preventDefault();
});

// ---------------------------------------------------------------- the drum kit (design.md 13.2)

/** The kit's recordings by sample id (kept as audio:<id>), and what the engine plays per key (cut, faded, at its rate). */
const kitAudio = new Map<string, { name: string; sampleRate: number; channels: Float32Array[] }>();
const kitBuilt = new Map<number, string>();
const kitBuffers = new Map<number, HitSet>();

/** A sound laid under a key, as its hit is made: the drum its synthesis is (a plain one), its slot with the key's 音量 and パン on it, its recording. */
type UnderPlan = { key: number; shape: KitSlot; audio: HitAudio };
/**
 * What a kit plays on a key: whose hit (`from`: the key itself, or the partner whose recording it plays), made as
 * which drum (`as`) from what, with what laid under it (design.md 93), and its signature.
 */
type HitPlan = { from: number; as: number; shape: KitSlot | undefined; audio: { channels: Float32Array[]; sampleRate: number } | null; under: UnderPlan[]; sig: string };
function hitPlan(kit: Kit, key: number, bpm: number): HitPlan {
  const loaded = (k: number) => {
    const sample = slotFor(kit, k)?.sample;
    return !!sample && kitAudio.has(sample);
  };
  const own = slotFor(kit, key);
  // (A layer whose recording is not here — not loaded yet, or lost — is left out: the rest of the key still sounds.)
  const underOf = (host: KitSlot | undefined): UnderPlan[] =>
    (host?.layers ?? [])
      .map((layer) => ({ key: layer.key, shape: layerShape(layer, host), audio: (layer.sample ? kitAudio.get(layer.sample) : undefined) ?? null }))
      .filter((u) => !u.shape.sample || u.audio);
  const signed = (plan: Omit<HitPlan, "sig">, base: string): HitPlan => ({
    ...plan,
    sig: plan.under.length ? JSON.stringify([base, plan.under.map((u) => hitSignature(u.key, u.shape, u.audio, client.sampleRate, bpm))]) : base,
  });
  const audio = (own?.sample ? kitAudio.get(own.sample) : undefined) ?? null;
  const partner = audio ? null : soundKey(kit, key, loaded);
  if (partner !== null) {
    const theirs = hitPlan(kit, partner, bpm);
    // (With sounds of its own under it, the key has a hit of its own: its partner's, and these.)
    const under = underOf(own);
    return under.length ? signed({ ...theirs, from: key, under: [...theirs.under, ...under] }, hitSignature(theirs.as, theirs.shape, theirs.audio, client.sampleRate, bpm)) : theirs;
  }
  // (A key shaped by its partner's slot — the electric snare by the snare's — has what lies under that one too.)
  const shape = audio ? own : shapeFor(kit, key);
  return signed({ from: key, as: key, shape, audio, under: underOf(shape) }, hitSignature(key, shape, audio, client.sampleRate, bpm));
}
/** The hits of a plan: the key's own, and each sound under it added to them. */
function bakePlan(plan: HitPlan, bpm: number): HitSet {
  const rate = client.sampleRate;
  return withLayers(
    bakeHits(plan.as, plan.shape, plan.audio, rate, resample, bpm),
    plan.under.map((u) => bakeHit(u.key, u.shape, u.audio, rate, resample, bpm)),
  );
}

const hitBytes = (set: HitSet) => set.hits.flat(2).reduce((n, c) => n + 4 * c.length, 0);

/** Hits of a kit that is not the one the engine plays (a snapshot the automatic mixing tries a setting on), by signature. */
const triedHits = new Map<string, HitSet>();

/**
 * The hits a project's kit plays on a key (design.md 65): the engine's own when the kit is as the page has it, else
 * made for the asking — the automatic mixing measures a kick with more attack, a kit without what it put in.
 */
function drumHits(project: { kit: Kit; bpm: number }, key: number): HitSet | null {
  if (!GM_RANGE.includes(key)) return null;
  const plan = hitPlan(project.kit, key, project.bpm);
  const { from, sig } = plan;
  if (kitBuilt.get(from) === sig) return kitBuffers.get(from) ?? null;
  let made = triedHits.get(sig);
  if (!made) {
    made = bakePlan(plan, project.bpm);
    triedHits.set(sig, made);
    // (An imported drum's hits are tens of MB: they are held to a size too.)
    for (let bytes = [...triedHits.values()].reduce((n, h) => n + hitBytes(h), 0); triedHits.size > 1 && (triedHits.size > 32 || bytes > 96e6); ) {
      const [oldest, hits] = triedHits.entries().next().value!;
      triedHits.delete(oldest);
      bytes -= hitBytes(hits);
    }
  }
  return made;
}
/** The one hit a key's level is read from: the hit as shaped (the usual strength, the first take). */
function drumHit(project: { kit: Kit; bpm: number }, key: number): Float32Array[] | null {
  const hits = drumHits(project, key);
  return hits && usualHit(hits);
}

/** The keys whose hits are the one only (rebuildKit), until the song strikes them. */
const kitLite = new Set<number>();
/** Keys whose hits are all kept though the song does not strike them: what the kit view's 試し打ち and 弱・中・強 sound. */
const kitTried = new Set<number>([36, 38, 42, 46, 49]);
/** The song's notes may have changed: a drum it now strikes gets all its hits. */
function fillKit(): void {
  if (!kitLite.size) return;
  for (const key of keysHeard()) if (kitLite.has(key)) return rebuildKit();
}
/** The keys whose hits the song's notes and the kit view sound: a key that plays its partner's recording is the partner. */
function keysHeard(): Set<number> {
  return new Set([...rollPanel.drumKeyCounts().keys(), ...kitTried].map((key) => hitPlan(rollPanel.kit, key, rollPanel.bpm).from));
}

/**
 * The kit's hits to the engine (design.md 63): every GM drum key gets one made ahead — its recording's stretch or
 * the plain drum, shaped by its slot — and a key whose settings changed is made again. A key that plays its
 * partner's recording has none of its own.
 */
function rebuildKit(force = false): void {
  if (force) kitBuilt.clear();
  const kit = rollPanel.kit;
  const heard = keysHeard();
  const live = new Set<number>();
  kitLite.clear();
  for (const key of GM_RANGE) {
    let plan = hitPlan(kit, key, rollPanel.bpm);
    if (plan.from !== key) continue;
    // (A drum that is only the chosen set's, and that the song does not strike, is kept as its one hit — the keyboard
    // sounds it. All its strengths and takes, for 47 drums, would be 50 MB: fillKit makes them when it is struck.)
    if (plan.shape && plan.shape === baseFor(kit, key) && !heard.has(key) && (plan.shape.velTone || plan.shape.vary)) {
      plan = { ...plan, shape: { ...plan.shape, velTone: 0, vary: 0 }, sig: `lite:${plan.sig}` };
      kitLite.add(key);
    }
    // (So is an imported drum's: its usual strike.)
    if (plan.audio && plan.shape?.strikes && !heard.has(key)) {
      const { strikes: _, ...one } = plan.shape;
      plan = { ...plan, shape: { ...one, velTone: 0, vary: 0 }, sig: `lite:${plan.sig}` };
      kitLite.add(key);
    }
    const { sig } = plan;
    live.add(key);
    if (kitBuilt.get(key) === sig) continue;
    const buffers = bakePlan(plan, rollPanel.bpm);
    kitBuffers.set(key, buffers);
    kitBuilt.set(key, sig);
    client.setSample(`kit:${key}`, buffers);
  }
  for (const key of [...kitBuffers.keys()]) {
    if (live.has(key)) continue;
    kitBuffers.delete(key);
    kitBuilt.delete(key);
    client.setSample(`kit:${key}`, null);
  }
}

/**
 * Where the keyboard goes: in the 素材 view the cut being edited, dry; in the
 * kit view the kit, dry; in the 曲 view the selected track — its cut (the
 * cut being edited when it has none of its own) or the kit for a drum track —
 * through the track's effects and the master, as it sounds in the song.
 */
function routeKeyboard(): void {
  keysTitle.textContent = songSide() ? `鍵盤(「${rollPanel.trackName}」を FX 込みで)` : view === "kit" ? "鍵盤(ドラムキット)" : "試し弾き";
  keysNote.hidden = view !== "material";
  const editing = material && cuts[current] ? instrumentId(material.id, cuts[current].id) : null;
  const spec = rollPanel.kitSpec();
  if (songSide()) {
    const target = rollPanel.liveTarget();
    client.setLive(target.instrument ?? editing, target.fx, true, target.chop, target.play);
    client.setLiveKit(target.drum, spec.samples, spec.keys);
    return;
  }
  client.setLive(editing, null, false);
  client.setLiveKit(view === "kit", spec.samples, spec.keys);
}
/** (The kit's sounds changed: the keyboard's kit too.) */
function sendLiveKit(): void {
  routeKeyboard();
}
rollPanel.onLiveChange = routeKeyboard;
rollPanel.onChopCandidates = chopCandidates;
rollPanel.onChopListen = listenChopCandidate;
rollPanel.onChopUse = useChopCandidate;

/** The kit's recordings back from the store (at start). */
async function loadKitAudio(): Promise<void> {
  for (const id of kitSampleIds(rollPanel.kit)) {
    if (kitAudio.has(id)) continue;
    const audio = (await kept(`audio:${id}`)) as { name: string; sampleRate: number; channels: Float32Array[] } | undefined;
    if (audio?.channels?.length) kitAudio.set(id, audio);
  }
}

/** A sound onto a key (replacing what it had): kept with the project, heard at once. */
async function addKitSound(key: number, name: string, channels: Float32Array[], sampleRate: number): Promise<void> {
  const id = newMaterialId();
  kitAudio.set(id, { name, sampleRate, channels });
  await keep(`audio:${id}`, { name, sampleRate, channels });
  const old = slotFor(rollPanel.kit, key)?.sample ?? null;
  // It starts where the hit does (leading silence skipped; the waveform's handle moves it).
  const fresh = { ...newSlot(key, id, name), start: detectOnset(channels, sampleRate) };
  rollPanel.updateKit((kit) => {
    const slot = slotFor(kit, key);
    if (slot) {
      // (It is no longer the imported kit's sound: design.md 101.)
      delete slot.strikes;
      delete slot.pack;
      Object.assign(slot, fresh);
    } else kit.slots.push(fresh);
  });
  forgetKitAudioIfUnused(old);
}

function forgetKitAudioIfUnused(id: string | null): void {
  if (!id || kitSampleIds(rollPanel.kit).includes(id)) return;
  if (kitImportUndo?.ids.includes(id)) {
    // (Taking the import back may still want it: let go at the next start.)
    void kept(KIT_REPLACED).then((ids) => keep(KIT_REPLACED, [...new Set([...(Array.isArray(ids) ? ids : []), id])]));
    return;
  }
  kitAudio.delete(id);
  // The song that no longer lists it is saved first, so a page ended in between never points at missing audio.
  void rollPanel.flush().then(() => whenSaved()).then(() => forget(`audio:${id}`));
}
// ---- 音源を取り込む (design.md 101)

/** The kit before the last import, and its recordings: held until the next import, or the page's end. */
let kitImportUndo: { before: Kit; ids: string[] } | null = null;
/** Recordings an import replaced, by id: they are let go at the next start (until then the import can be taken back). */
const KIT_REPLACED = "kitReplaced";

/** Imported drums onto their keys, all at once. A key that had this kit's sound before keeps its 音作り. */
async function applyKitImport(drums: readonly ImportedDrum[], pack: { name: string; licence: string }): Promise<void> {
  const made = drums.map((d) => ({ ...d, id: newMaterialId(), audio: { name: d.label, sampleRate: client.sampleRate, channels: d.made.channels } }));
  // (Written first: a full disk is found before anything has changed.)
  for (const [i, d] of made.entries()) {
    if (await keep(`audio:${d.id}`, d.audio)) continue;
    for (const x of made.slice(0, i)) await forget(`audio:${x.id}`);
    throw new ImportError("ブラウザに保存できませんでした。空き容量が足りないかもしれません。「大きさ」を小さくするか、使っていないプロジェクトを削除してください。キットは変わっていません。");
  }
  await letReplacedGo();
  const before = structuredClone(rollPanel.kit);
  kitImportUndo = { before, ids: kitSampleIds(before) };
  for (const d of made) kitAudio.set(d.id, d.audio);
  rollPanel.updateKit((kit) => {
    for (const { key, label, id, made: m } of made) {
      const old = slotFor(kit, key);
      const { strikes: _, ...own } = old?.pack === pack.name ? old : { ...newSlot(key, id, label), ...(old?.layers ? { layers: old.layers } : {}) };
      const slot: KitSlot = { ...own, sample: id, name: label, start: m.start, end: m.end, pack: pack.name, ...(m.strikes ? { strikes: m.strikes } : {}) };
      kit.slots = [...kit.slots.filter((s) => s.key !== key), slot];
    }
    const used = new Set(kit.slots.flatMap((s) => [s, ...(s.layers ?? [])]).map((s) => s.pack));
    kit.packs = [...(kit.packs ?? []).filter((p) => p.name !== pack.name && used.has(p.name)), pack];
  });
  askToPersist();
  await flushAll();
  await keep(KIT_REPLACED, kitImportUndo.ids.filter((id) => !kitSampleIds(rollPanel.kit).includes(id)));
}
/** The recordings the import before replaced are let go. */
async function letReplacedGo(): Promise<void> {
  kitImportUndo = null;
  const ids = (await kept(KIT_REPLACED)) as string[] | undefined;
  if (!Array.isArray(ids) || !ids.length) return;
  const inKit = kitSampleIds(rollPanel.kit);
  for (const id of ids) {
    if (inKit.includes(id)) continue;
    kitAudio.delete(id);
    await forget(`audio:${id}`);
  }
  await forget(KIT_REPLACED);
}
const kitImportBack = armedButton(
  "取り込みを元に戻す",
  "もう一度押すと戻す",
  "small",
  () => {
    const undo = kitImportUndo;
    if (!undo) return;
    void (async () => {
      await forget(KIT_REPLACED);
      const now = kitSampleIds(rollPanel.kit);
      // (Another tab opened since may have let the replaced ones go: kept again from here.)
      for (const id of undo.ids) {
        const audio = kitAudio.get(id);
        if (audio && (await kept(`audio:${id}`)) === undefined) await keep(`audio:${id}`, audio);
      }
      kitImportUndo = null;
      rollPanel.updateKit((k) => {
        for (const field of Object.keys(k)) delete (k as unknown as Record<string, unknown>)[field];
        Object.assign(k, undo.before);
      });
      for (const id of now) forgetKitAudioIfUnused(id);
      kitStatus.textContent = "取り込む前のキットに戻しました。";
    })();
  },
  "取り込む前のドラムキットに戻します(取り込んだあとにキットで変えたことも戻ります)。ページを閉じるまで戻せます",
);
const plainLevels = new Map<number, number>();
const packDecoders = new Map<number, OfflineAudioContext>();
const kitImport = kitImportPanel({
  ios: IOS,
  keys: () => GM_RANGE,
  sampleRate: () => client.sampleRate,
  resample,
  decode: async (bytes, sampleRate) => {
    // (At the file's own rate where that is known: a kit counts in the file's samples.)
    let context = packDecoders.get(sampleRate);
    if (!context) packDecoders.set(sampleRate, (context = new OfflineAudioContext(1, 1, sampleRate)));
    const buffer = await context.decodeAudioData(bytes.buffer);
    return { sampleRate: buffer.sampleRate, channels: [...Array(Math.min(2, buffer.numberOfChannels)).keys()].map((c) => buffer.getChannelData(c)) };
  },
  plainDb: (key) => {
    let db = plainLevels.get(key);
    if (db === undefined) plainLevels.set(key, (db = hitLevelDb(bakeHit(key, undefined, null, client.sampleRate, resample, rollPanel.bpm), client.sampleRate)));
    return db;
  },
  hear: (channels, sampleRate) => client.playBuffer(channels, sampleRate),
  apply: applyKitImport,
});
/** A kit's files, chosen or dropped anywhere on the page. */
function openKitImport(files: { file: File; path?: string }[]): void {
  if (view !== "kit") setView("kit");
  void kitImport.open(files);
}
/** The imported kits in this one, each with what came with it about its use. */
const kitPacks = el("div", { className: "kit-packs" });
function showKitPacks(): void {
  kitImportBack.hidden = !kitImportUndo;
  const kit = rollPanel.kit;
  const slots = kit.slots.flatMap((s) => [s, ...(s.layers ?? [])]);
  kitPacks.replaceChildren(
    ...[...new Set(slots.flatMap((s) => (s.pack ? [s.pack] : [])))].map((name) => {
      const own = slots.filter((s) => s.pack === name);
      const lost = own.filter((s) => !s.sample).length;
      const licence = kit.packs?.find((p) => p.name === name)?.licence;
      return el("details", { className: "fine kit-import-papers" }, [
        el("summary", { textContent: `取り込んだ音源「${name}」(${own.length} 個)${lost ? `: ${lost} 個は音が入っていません。同じ音源を取り込むと鳴ります` : ""}` }),
        el("pre", { textContent: licence || "利用規約のファイルは付いていませんでした。配布元で確かめてください。", tabIndex: 0 }),
      ]);
    }),
  );
}
rollPanel.kitSoundReady = (key) => kitBuffers.has(key);
rollPanel.recordingOf = (id) => library.get(id)?.material ?? longAudio.get(id) ?? null;
rollPanel.materialSeconds = (id) => {
  const m = library.get(id)?.material ?? longAudio.get(id);
  return m ? m.channels[0].length / m.sampleRate : null;
};

// ---------------------------------------------------------------- 原曲・伴奏: long recordings for audio tracks

/**
 * A long recording (an original song, an off-vocal) placed on an audio track: decoded and kept like a material,
 * but never analysed for pitch, never cut, never on the 素材 side. Played at the engine's rate as it is.
 */
const longAudio = new Map<string, { name: string; channels: Float32Array[]; sampleRate: number; source: PreparedSource }>();
const LONG_AUDIO_MAX_SEC = IOS ? 300 : 1800;

/** The recording at the engine's rate, as a source the audio thread's clip player reads (no pitch marks). */
function longSource(channels: Float32Array[], sampleRate: number): PreparedSource {
  const rate = client.sampleRate;
  const resampled = rate === sampleRate ? channels : channels.map((c) => resample(c, rate / sampleRate));
  return { sampleRate: rate, channels: resampled, marks: new Float64Array(0), voiced: new Uint8Array(0), f0: new Float32Array(0) };
}

function registerLongAudio(id: string, name: string, channels: Float32Array[], sampleRate: number): void {
  const source = longSource(channels, sampleRate);
  longAudio.set(id, { name, channels, sampleRate, source });
  client.setSource(source, id);
  rollPanel.recordingReady();
}

/** Seconds of recordings the project holds (materials and long ones): an iPhone keeps to a limit. */
function projectAudioSec(): number {
  let total = 0;
  for (const { material: x } of library.values()) total += x.channels[0].length / x.sampleRate;
  for (const x of longAudio.values()) total += x.channels[0].length / x.sampleRate;
  return total;
}

rollPanel.onPickLongAudio = (files, to) => void addLongAudios(files, to);

/** Recordings put one after another from a place (null: each on a track of its own, from the song's start). */
async function addLongAudios(files: readonly File[], to: ClipPlace | null): Promise<void> {
  const failed: string[] = [];
  let next = to;
  for (const file of files) {
    const after = await addLongAudio(file, next);
    if (!after) failed.push(rollPanel.info.textContent ?? "");
    else if (to) next = after;
  }
  // (Said over the ones that went well, which can be seen.)
  if (failed.length) rollPanel.info.textContent = failed.join(" / ");
}

/** Returns the place right after it, or null when it was not placed (why is said). */
async function addLongAudio(file: File, to: ClipPlace | null = null): Promise<ClipPlace | null> {
  const say = (text: string) => {
    rollPanel.info.textContent = text;
    return null;
  };
  try {
    say(`「${file.name}」を読み込んでいます…`);
    const { channels, sampleRate } = await decode(file);
    const seconds = channels[0].length / sampleRate;
    if (seconds > LONG_AUDIO_MAX_SEC) {
      return say(`「${file.name}」は長すぎます(${clock(seconds)})。${clock(LONG_AUDIO_MAX_SEC)}までにしてください。`);
    }
    if (projectAudioSec() + seconds > (IOS ? PROJECT_AUDIO_LIMIT_SEC + 300 : Infinity)) {
      return say(`素材と長い音声の合計が iPhone / iPad で扱える長さを超えます。使っていない素材を外してから置いてください。`);
    }
    const id = newCutId();
    // (Kept as it was decoded: the engine's copy is made again whenever its rate changes.)
    const kept = channels.map((c) => c.slice());
    void keep(`audio:${id}`, { name: file.name, sampleRate, channels: kept });
    askToPersist();
    registerLongAudio(id, file.name, kept, sampleRate);
    return rollPanel.addLongAudio({ id, name: file.name }, seconds, to);
  } catch (error) {
    return say(error instanceof TooLongError ? `読み込めませんでした: ${error.message}` : `読み込めませんでした(${formatHint(file)}): ${error instanceof Error ? error.message : error}`);
  }
}

rollPanel.onRemoveLongAudio = (id) => {
  const entry = longAudio.get(id);
  if (!entry) return;
  rollPanel.info.textContent = `「${entry.name}」をプロジェクトから外しました。置いてあったクリップは鳴りません。`;
  longAudio.delete(id);
  client.setSource(null, id);
  rollPanel.removeMaterial(id);
  void rollPanel.flush().then(() => whenSaved()).then(() => forget(`audio:${id}`));
};

/** The longest a drum sound is kept (seconds): a hit, not a song. */
const KIT_MAX_SEC = 20;

/** Sound files into the kit: each to the key its name suggests (kick, snare, hihat…), or to the given key. */
async function addKitFiles(files: readonly File[], forcedKey: number | null = null): Promise<void> {
  const taken = new Set(rollPanel.kit.slots.filter((s) => s.sample).map((s) => s.key));
  const done: string[] = [];
  const failed: string[] = [];
  for (const file of files) {
    try {
      const { channels, sampleRate } = await decode(file);
      const name = stripExtension(file.name);
      const key = forcedKey ?? guessKey(name, taken);
      taken.add(key);
      await addKitSound(key, name, channels.map((c) => c.slice(0, Math.min(c.length, Math.round(KIT_MAX_SEC * sampleRate)))), sampleRate);
      done.push(`${drumName(key)} ← ${file.name}`);
    } catch (error) {
      failed.push(`${file.name}(${error instanceof Error ? error.message : error})`);
    }
  }
  kitStatus.textContent = (done.length ? `割り当てました: ${done.join("、")}。` : "") + (failed.length ? ` 読み込めなかったもの: ${failed.join("、")}` : "");
}

const kitFileInput = el("input", { type: "file", accept: "audio/*,video/*", multiple: true, className: "visually-hidden" });
kitFileInput.addEventListener("change", () => {
  const files = [...(kitFileInput.files ?? [])];
  kitFileInput.value = "";
  if (files.length) void addKitFiles(files);
});
/** One file for one key (the row's 「ファイル」). */
let kitFileKey: number | null = null;
const kitOneInput = el("input", { type: "file", accept: "audio/*,video/*", className: "visually-hidden" });
kitOneInput.addEventListener("change", () => {
  const file = kitOneInput.files?.[0];
  kitOneInput.value = "";
  if (file && kitFileKey !== null) void addKitFiles([file], kitFileKey);
});
const kitStatus = el("p", { className: "fine", role: "status" });
const kitList = el("div", { className: "kit-list" });
const kitAddKey = el("select", { ariaLabel: "鍵を追加" });
/** 使っていない楽器を隠す (design.md 87): kept in the browser, for every project. */
const KIT_HIDE_KEY = "easysampler.kitHideUnused";
const kitHideUnused = el("input", { type: "checkbox", ariaLabel: "使っていない楽器を隠す" });
kitHideUnused.checked = safeStorage(KIT_HIDE_KEY) === "1";
kitHideUnused.addEventListener("change", () => {
  safeStorage(KIT_HIDE_KEY, kitHideUnused.checked ? "1" : null);
  renderKitPanel();
});
const kitHiddenNote = el("span", { className: "fine" });
/** ミュート・ソロを解除: every instrument sounds again. */
const kitSilence = button("ミュート・ソロを解除", "small", () =>
  rollPanel.updateKit((k) => {
    delete k.mute;
    delete k.solo;
  }),
);
kitSilence.hidden = true;
const GM_RANGE = GM_KEYS;

/**
 * A kit sound's waveform with where it starts and ends: drag to move the start
 * (or the end, when grabbed near it); let go and the hit sounds as it now is.
 */
function kitWave(key: number, slot: KitSlot, audio: { sampleRate: number; channels: Float32Array[] }): HTMLElement {
  const canvas = el("canvas", { className: "kit-wave", ariaLabel: "波形(ドラッグで始まりと終わり)" });
  const total = audio.channels[0].length / audio.sampleRate;
  let start = slot.start;
  let end = slot.end > slot.start ? slot.end : total;
  const draw = () => {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth || 240;
    const h = canvas.clientHeight || 40;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const g = canvas.getContext("2d");
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = cssVar("--outside");
    g.fillRect(0, 0, w, h);
    const x = audio.channels[0];
    const per = x.length / w;
    g.fillStyle = cssVar("--accent");
    for (let px = 0; px < w; px++) {
      let peak = 0;
      const a = Math.floor(px * per);
      const b = Math.min(x.length, Math.floor((px + 1) * per) + 1);
      for (let i = a; i < b; i++) peak = Math.max(peak, Math.abs(x[i]));
      const bar = Math.max(1, peak * h);
      g.fillRect(px, (h - bar) / 2, 1, bar);
    }
    // What is not played, dimmed; the start and the end as lines.
    const xs = (start / total) * w;
    const xe = (end / total) * w;
    g.fillStyle = cssVar("--bg");
    g.globalAlpha = 0.65;
    g.fillRect(0, 0, xs, h);
    g.fillRect(xe, 0, w - xe, h);
    g.globalAlpha = 1;
    g.fillStyle = cssVar("--warn");
    g.fillRect(Math.round(xs) - 1, 0, 2, h);
    g.fillStyle = cssVar("--muted");
    g.fillRect(Math.round(xe) - 1, 0, 2, h);
  };
  let grab: "start" | "end" | null = null;
  const secAt = (e: PointerEvent) => {
    const box = canvas.getBoundingClientRect();
    return Math.max(0, Math.min(total, ((e.clientX - box.left) / Math.max(1, box.width)) * total));
  };
  canvas.addEventListener("pointerdown", (e) => {
    const sec = secAt(e);
    const box = canvas.getBoundingClientRect();
    const px = (sec / total) * box.width;
    const ePx = (end / total) * box.width;
    grab = Math.abs(px - ePx) < 10 && Math.abs(px - ePx) < Math.abs(px - (start / total) * box.width) ? "end" : "start";
    canvas.setPointerCapture(e.pointerId);
    if (grab === "start") start = Math.min(sec, end - 0.005);
    else end = Math.max(sec, start + 0.005);
    draw();
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!grab) return;
    const sec = secAt(e);
    if (grab === "start") start = Math.min(sec, end - 0.005);
    else end = Math.max(sec, start + 0.005);
    draw();
  });
  const done = () => {
    if (!grab) return;
    grab = null;
    rollPanel.updateKit((k) => {
      const target = slotFor(k, key);
      if (!target) return;
      target.start = start;
      target.end = end >= total - 1e-6 ? 0 : end;
    });
    client.kitHit(key);
  };
  canvas.addEventListener("pointerup", done);
  canvas.addEventListener("pointercancel", done);
  requestAnimationFrame(draw);
  new ResizeObserver(draw).observe(canvas);
  return canvas;
}

/**
 * What a kit row says it plays: its sound, or its partner's (an electric snare playing the snare's), or the plain
 * drum; with how often the song strikes it, and which partners play this sound too.
 */
/** A recording of many strikes, in words; null for one of one. */
function strikesText(slot: KitSlot): string | null {
  if (!slot.strikes) return null;
  const takes = Math.max(...slot.strikes.map((s) => s.takes.length));
  return [slot.strikes.length > 1 ? `強さ ${slot.strikes.length} 段` : "", takes > 1 ? `${takes} 回ぶん` : ""].filter(Boolean).join("・");
}

function kitSoundText(key: number, own: string | null, used: Map<number, number>): string {
  const kit = rollPanel.kit;
  const count = used.get(key);
  const inSong = count ? `・曲で ${count} 回` : "";
  if (own) {
    const partners = (KEY_FAMILIES.find((f) => f.includes(key)) ?? []).filter((k) => k !== key && soundKey(kit, k) === key && used.has(k));
    return `${own}${inSong}${partners.length ? `(${partners.map((k) => `${drumName(k)}の ${used.get(k)} 回`).join("・")}もこの音で鳴ります)` : ""}`;
  }
  const from = soundKey(kit, key);
  return from !== null ? `${drumName(from)}の音で鳴ります${inSong}` : `簡易ドラム${inSong}`;
}

/** The keys whose 音作り is open in the kit view (the list is drawn again after each change). */
const kitShapeOpen = new Set<number>();
const SHAPE_KNOBS: { knob: ShapeKnob; label: string; step: number; text: (v: number) => string; title: string; recorded?: true }[] = [
  { knob: "tune", label: "高さ", step: 0.5, text: (v) => `${v > 0 ? "+" : ""}${v} 半音`, title: "音の高さ(半音)。入れた音は速く / 遅く読むので長さも変わります。簡易ドラムは長さはそのままです" },
  { knob: "decay", label: "長さ", step: 0.05, text: (v) => `${Math.round(v * 100)}%`, title: "余韻の長さ。100% が元のまま。入れた音は短くだけできます" },
  { knob: "attackDb", label: "アタック", step: 1, text: (v) => `${v > 0 ? "+" : ""}${v} dB`, title: "叩いた瞬間の立ち上がりを強く / 弱く" },
  { knob: "bright", label: "明るさ", step: 1, text: (v) => `${v > 0 ? "+" : ""}${v} dB`, title: "4 kHz から上の高音を上げ下げ" },
  { knob: "low", label: "太さ", step: 1, text: (v) => `${v > 0 ? "+" : ""}${v} dB`, title: "200 Hz から下の低音を上げ下げ(上げると太く、下げると細く)" },
  { knob: "drive", label: "歪み", step: 0.05, text: (v) => `${Math.round(v * 100)}%`, title: "歪ませて太く、荒くする(いちばん大きい所の大きさは変えません)" },
  { knob: "drop", label: "音程の落ち方", step: 0.05, text: (v) => `${Math.round(v * 100)}%`, title: "頭だけ高い音程から始めて、すぐ元の高さに落とします(100% で 1 オクターブ上から。「ドゥン」「ピュン」という当たり)", recorded: true },
  { knob: "res", label: "共鳴", step: 0.05, text: (v) => `${Math.round(v * 100)}%`, title: "叩かれた太鼓の胴のように、決めた高さで鳴り続ける音を足します(録音の中のその高さの成分が鳴るので、録音の強弱に付いてきます)。100% で録音と同じ大きさ", recorded: true },
  { knob: "resNote", label: "共鳴の高さ", step: 1, text: (v) => `${pitchLabel(v)}(${Math.round(midiToHz(v))} Hz)`, title: "共鳴の鳴る高さ。50 Hz 前後はキックの胴、100〜200 Hz はタムやスネアの胴、300 Hz から上は「カーン」、2 kHz から上は金属的", recorded: true },
  { knob: "resSec", label: "共鳴の長さ", step: 0.05, text: (v) => `${v.toFixed(2)} 秒`, title: "共鳴が消えるまでの長さ", recorded: true },
  { knob: "pan", label: "パン", step: 0.05, text: (v) => (v === 0 ? "中央" : `${v < 0 ? "左" : "右"} ${Math.round(Math.abs(v) * 100)}`), title: "左右の位置(ドラムトラックのパンの中で)" },
  { knob: "velTone", label: "強さで音色", step: 0.05, text: (v) => `${Math.round(v * 100)}%`, title: "音符の強さで、音量だけでなく音色も変えます: 弱い音は丸く、強い音は鋭く。ふつうの強さ(80%)の音はそのまま。0% は音量だけ" },
  { knob: "vary", label: "揺らぎ", step: 0.05, text: (v) => `${Math.round(v * 100)}%`, title: "続けて叩いても毎回わずかに違う音にします(高さ・明るさ・大きさ。簡易ドラムはノイズも)。0% は毎回同じ 1 打" },
];

/**
 * A key's 音作り (design.md 63): the shape of its hit — pitch, length, attack, highs, drive, pan, backwards, and for a
 * plain drum its kind's knobs and its volume. A key without a slot gets one on its first change (from its partner's
 * settings, which it played with until then).
 */
function kitShapeFold(key: number, own: KitSlot | undefined, plain: boolean): HTMLElement {
  const kit = rollPanel.kit;
  const shown = own ?? shapeFor(kit, key) ?? newSlot(key, null, drumName(key));
  const change = (apply: (s: KitSlot) => void) => {
    rollPanel.updateKit((k) => {
      let target = slotFor(k, key);
      if (!target) {
        target = plainCopy(shown, key);
        k.slots.push(target);
      }
      apply(target);
    });
    client.kitHit(key);
  };
  const slider = (id: string, label: string, min: number, max: number, step: number, value: number, text: (v: number) => string, title: string, reset: number, set: (s: KitSlot, v: number) => void) => {
    const input = el("input", { type: "range", min: String(min), max: String(max), step: String(step), value: String(value), ariaLabel: `${drumName(key)}の${label}`, title: `${title}(ダブルクリックで元の値)` });
    input.dataset.kitField = `${key}:shape:${id}`;
    const out = el("output", { className: "num fine", textContent: text(value) });
    input.addEventListener("input", () => (out.textContent = text(Number(input.value))));
    input.addEventListener("change", () => change((s) => set(s, Number(input.value))));
    input.addEventListener("dblclick", () => change((s) => set(s, reset)));
    return el("label", { className: "inline fine kit-knob" }, [`${label} `, input, out]);
  };
  // (音程の落ち方 and 共鳴 are a recording's: a plain drum has its own knobs for them.)
  const shape: HTMLElement[] = SHAPE_KNOBS.filter(({ recorded }) => !recorded || !plain).map(({ knob, label, step, text, title }) => {
    const r = SHAPE_RANGE[knob];
    // (A recording cannot ring longer than it is; a plain drum's slider goes to 3×.)
    const max = knob === "decay" ? (plain ? 3 : 1) : r.max;
    return slider(knob, label, r.min, max, step, Math.min(max, shown[knob]), text, title, SHAPE_DEFAULT[knob], (s, v) => (s[knob] = v));
  });
  const head = (text: string) => el("span", { className: "fine kit-knob-head", textContent: text });
  const parts: HTMLElement[] = [];
  if (plain) {
    parts.push(head("合成(この楽器の音そのもの)"));
    for (const knob of TONE_KNOBS[drumKindOf(key)]) {
      const r = TONE_RANGE[knob];
      const base = toneOf(undefined, knob);
      parts.push(
        slider(`tone:${knob}`, r.label, r.min, r.max, 0.05, toneOf(shown.tone, knob), (v) => `${Math.round(v * 100)}%`, r.title, base, (s, v) => {
          const tone = { ...s.tone };
          if (v === base) delete tone[knob];
          else tone[knob] = v;
          s.tone = tone;
        }),
      );
    }
    shape.push(slider("gain", "音量", 0, 2, 0.05, shown.gain, (v) => `${Math.round(v * 100)}%`, "この楽器だけの音量", 1, (s, v) => (s.gain = v)));
  }
  if (plain) parts.push(head("形(高さ・長さ・明るさなど)"));
  parts.push(...shape);
  // 強さで音色 and 揺らぎ are heard only over more than one strike: three, soft to hard.
  const strikes = button("▶ 弱・中・強", "small", () => {
    kitTried.add(key);
    fillKit();
    [0.3, 0.8, 1].forEach((velocity, i) => setTimeout(() => client.kitHit(key, velocity), i * 380));
  });
  strikes.title = "弱い・ふつう・強いの 3 打を続けて鳴らします(「強さで音色」と「揺らぎ」の確かめに)";
  strikes.dataset.kitField = `${key}:strikes`;
  parts.push(strikes);
  const reverse = el("input", { type: "checkbox", checked: shown.reverse, ariaLabel: `${drumName(key)}を逆再生` });
  reverse.dataset.kitField = `${key}:shape:reverse`;
  reverse.addEventListener("change", () => change((s) => (s.reverse = reverse.checked)));
  parts.push(el("label", { className: "inline fine" }, [reverse, " 逆再生"]));
  // The key's own effects (design.md 64): the panel opens under the row.
  const fxOpen = fxTarget === "drum" && fxDrum === key;
  const fxButton = button("FX", `small toggle${fxOpen ? " on" : ""}`, () => (fxOpen ? closeDrumFx() : openDrumFx(key)));
  fxButton.title = "この楽器だけに FX をかけます(EQ・コンプ・歪み・ディレイ・リバーブなど)。1 打に焼き込むので、再生は重くなりません";
  fxButton.dataset.kitField = `${key}:fx`;
  parts.push(fxButton);
  const summary = el("summary", { className: "fine" });
  const restore = button("音作りを戻す", "small", () => {
    rollPanel.updateKit((k) => {
      const target = slotFor(k, key);
      if (!target) return;
      // (A plain drum's slot is only its 音作り: it goes. A recording's keeps its sound and its cut.)
      if (!target.sample) clearOwnSound(k, key);
      else {
        delete target.fx;
        Object.assign(target, { ...newSlot(key, target.sample, target.name), start: target.start, end: target.end, fade: target.fade, gain: target.gain });
      }
    });
    refreshControls();
    client.kitHit(key);
  });
  restore.title = "この楽器の音作りと FX を、すべて元に戻します";
  const mark = () => {
    const now = slotFor(rollPanel.kit, key) ?? shown;
    const rack = hitFx(now);
    const names = rack ? fxSummaries.filter(({ key: k }) => rack[k].on).map(({ label }) => label.replace(/\(.*\)$/, "")) : [];
    fxButton.textContent = names.length ? `FX(${names.join("、")})` : "FX";
    summary.textContent = isShaped(now) ? "音作り ●" : "音作り";
    restore.hidden = !own || !isShaped(now);
  };
  kitFxMarks.set(key, mark);
  mark();
  parts.push(restore);
  const fold = el("details", { className: "kit-shape" }, [summary, el("div", { className: "kit-knobs" }, parts)]);
  fold.open = kitShapeOpen.has(key) || fxOpen;
  fold.addEventListener("toggle", () => {
    if (fold.open) kitShapeOpen.add(key);
    else kitShapeOpen.delete(key);
  });
  return fold;
}

/**
 * A plain drum's 種類 (design.md 69): the ready sounds of its kind. Choosing one sets the knobs of its 音作り that make
 * its character; the list shows the type those knobs hold, or 「(手で調整)」 when they were moved to no type's values.
 * With `audio` — the key's recording — the list is its 響き (design.md 70): the same over a recording's knobs.
 */
function kitTypeSelect(key: number, own: KitSlot | undefined, audio: HitAudio = null): HTMLElement {
  const recorded = !!audio;
  const shown = own ?? shapeFor(rollPanel.kit, key);
  const types = typesFor(key, recorded);
  const now = typeOf(key, shown, recorded);
  const title = recorded
    ? "録音の鳴り方を選びます。選ぶと「音作り」のつまみ(長さ・アタック・明るさ・太さ・歪み・音程の落ち方・共鳴)がまとめて変わり、そこから手で直せます。音量は、聞こえる大きさが変わらないように合わせます。高さ・切り出し・パン・FX は変わりません"
    : "音の系統を選びます。選ぶと「音作り」のつまみ(高さ・長さ・アタック・明るさ・太さ・歪みと、この楽器の音色)がまとめて変わり、そこから手で直せます。音量は、聞こえる大きさが変わらないように合わせます。パン・FX は変わりません";
  const select = el("select", { className: "kit-type", ariaLabel: `${drumName(key)}の${recorded ? "響き" : "種類"}`, title }, [
    ...(now ? [] : [el("option", { value: "", textContent: "(手で調整)" })]),
    ...types.map((t) => el("option", { value: t.id, textContent: t.label })),
  ]);
  select.value = now?.id ?? "";
  select.dataset.kitField = `${key}:type`;
  select.addEventListener("change", () => {
    const type = types.find((t) => t.id === select.value);
    // (The plain drum chosen for a key that is the plain drum: nothing to set.)
    if (!type || (!shown && type === types[0])) return;
    rollPanel.updateKit((k) => {
      let target = slotFor(k, key);
      if (!target) {
        target = shown ? plainCopy(shown, key) : newSlot(key, null, drumName(key));
        k.slots.push(target);
      }
      // (As loud as it was: the hit before and after, measured as the kit balance measures one.)
      chooseType(target, type, (s) => hitLevelDb(bakeHit(key, s, audio, client.sampleRate, resample, rollPanel.bpm), client.sampleRate), recorded);
    });
    client.kitHit(key);
  });
  return el("label", { className: "inline fine" }, [recorded ? "響き " : "種類 ", select]);
}

/** The effects panel's place in the page when it is not under a drum's row. */
const fxHome = document.createComment("effects");

/** A drum's own effects (design.md 64): the panel moves under its row in the kit view and edits that key's rack. */
function openDrumFx(key: number): void {
  // (A key that played with its partner's settings gets its own slot, from them.)
  if (!slotFor(rollPanel.kit, key)) {
    const from = shapeFor(rollPanel.kit, key);
    rollPanel.kit.slots.push(from ? plainCopy(from, key) : newSlot(key, null, drumName(key)));
  }
  fxTarget = "drum";
  fxDrum = key;
  kitShapeOpen.add(key);
  fxPanel.open = true;
  rollPanel.updateKit(() => {});
  showFxTarget();
}

/** The panel back to the mix view's place, on the selected track. */
function closeDrumFx(redraw = true): void {
  if (fxTarget !== "drum") return;
  window.clearTimeout(drumBakeTimer);
  rebuildKit();
  fxTarget = "track";
  fxHome.after(fxPanel);
  showFxTarget();
  if (redraw && view === "kit") renderKitPanel();
}

// ---- 重ねる音 (design.md 93): sounds laid under a key, struck with it every time.

/** The folds left open (the list is drawn again after each change). */
const kitLayersOpen = new Set<number>();

/** A key's own slot to lay sounds under, made when it has none: the plain drum as the key sounds now (its partner's settings, when it takes those). */
function slotToLayer(kit: Kit, key: number): KitSlot {
  let slot = slotFor(kit, key);
  if (!slot) {
    const like = soundKey(kit, key) === null ? shapeFor(kit, key) : undefined;
    slot = like ? plainCopy(like, key) : newSlot(key, null, drumName(key));
    kit.slots.push(slot);
  }
  return slot;
}

/** A sound laid under a key (the last of them; the key's own slot made if need be). */
function addKitLayer(key: number, layer: KitSlot): boolean {
  if ((slotFor(rollPanel.kit, key)?.layers?.length ?? 0) >= LAYERS_MAX) {
    kitStatus.textContent = `重ねられるのは ${LAYERS_MAX} 個までです。`;
    return false;
  }
  kitLayersOpen.add(key);
  rollPanel.updateKit((kit) => {
    const slot = slotToLayer(kit, key);
    slot.layers = [...(slot.layers ?? []), layer];
  });
  client.kitHit(key);
  return true;
}

/** A file under a key: its recording kept with the project, from where its hit begins. */
async function layerKitFile(file: File, key: number): Promise<void> {
  try {
    const { channels: whole, sampleRate } = await decode(file);
    const name = stripExtension(file.name);
    const channels = whole.map((c) => c.slice(0, Math.min(c.length, Math.round(KIT_MAX_SEC * sampleRate))));
    const id = newMaterialId();
    kitAudio.set(id, { name, sampleRate, channels });
    await keep(`audio:${id}`, { name, sampleRate, channels });
    if (addKitLayer(key, { ...newSlot(key, id, name), start: detectOnset(channels, sampleRate) })) kitStatus.textContent = `「${name}」を${drumName(key)}に重ねました。鍵を叩くたびに一緒に鳴ります。`;
    else forgetKitAudioIfUnused(id);
  } catch (error) {
    kitStatus.textContent = `読み込めませんでした: ${file.name}(${error instanceof Error ? error.message : error})`;
  }
}
let kitLayerKey: number | null = null;
const kitLayerInput = el("input", { type: "file", accept: "audio/*,video/*", className: "visually-hidden" });
kitLayerInput.addEventListener("change", () => {
  const file = kitLayerInput.files?.[0];
  kitLayerInput.value = "";
  if (file && kitLayerKey !== null) void layerKitFile(file, kitLayerKey);
});

/** A library sound under a key: the kit's own copy of its recording, its 音作り and FX as saved (a plain drum stays the drum it is). */
async function layerDrumSound(sound: DrumSound, key: number): Promise<void> {
  const audio = await drumSoundAudio(sound);
  if (sound.slot.sample && !audio) {
    kitStatus.textContent = `「${sound.name}」の録音が見つかりません(ライブラリから削除して、入れ直してください)。`;
    return;
  }
  const id = audio ? newMaterialId() : null;
  if (audio && id) {
    const copy = { name: sound.name, sampleRate: audio.sampleRate, channels: audio.channels.map((c) => c.slice()) };
    kitAudio.set(id, copy);
    await keep(`audio:${id}`, copy);
  }
  if (addKitLayer(key, placed(sound, sound.slot.key, id))) kitStatus.textContent = `「${sound.name}」を${drumName(key)}に重ねました。鍵を叩くたびに一緒に鳴ります。`;
  else forgetKitAudioIfUnused(id);
}

/** One sound under a key heard alone, as it sounds there (the key's 音量 and パン on it). */
function hearKitLayer(key: number, index: number): void {
  const host = slotFor(rollPanel.kit, key);
  const layer = host?.layers?.[index];
  if (!layer) return;
  const audio = (layer.sample ? kitAudio.get(layer.sample) : undefined) ?? null;
  if (layer.sample && !audio) return;
  client.playBuffer(bakeHit(layer.key, layerShape(layer, host), audio, client.sampleRate, resample, rollPanel.bpm), client.sampleRate);
}

/**
 * 重ねる音, folded under a key's row: each sound laid under it — heard alone, its 音量, taken off — and the ways to
 * lay another: a file, or one of the library's sounds.
 */
function kitLayersFold(key: number): HTMLElement {
  const host = slotFor(rollPanel.kit, key);
  const layers = host?.layers ?? [];
  const rows = layers.map((layer, i) => {
    const hear = button("▶", "small", () => hearKitLayer(key, i));
    hear.title = "重ねた音だけを聴く";
    const gain = el("input", { type: "range", min: "0", max: "2", step: "0.05", value: String(layer.gain), ariaLabel: `${pitchLabel(key)} ${drumName(key)}に重ねた「${layer.name}」の音量`, title: "重ねた音の音量(ダブルクリックで 100%)" });
    gain.dataset.kitField = `${key}:重ね${i}`;
    const set = (v: number) => {
      rollPanel.updateKit((kit) => {
        const target = slotFor(kit, key)?.layers?.[i];
        if (target) target.gain = v;
      });
      client.kitHit(key);
    };
    gain.addEventListener("change", () => set(Number(gain.value)));
    gain.addEventListener("dblclick", () => set(1));
    const remove = armedButton(
      "×",
      "もう一度押すと外す",
      "small",
      () => {
        rollPanel.updateKit((kit) => {
          const slot = slotFor(kit, key);
          if (!slot?.layers) return;
          slot.layers = slot.layers.filter((_, at) => at !== i);
          if (slot.layers.length) return;
          delete slot.layers;
          // (A slot that was only there to hold them goes with the last.)
          if (!slot.sample && !isShaped(slot) && !kit.base) kit.slots = kit.slots.filter((s) => s.key !== key);
        });
        forgetKitAudioIfUnused(layer.sample);
      },
      `重ねた音「${layer.name}」を外します(元に戻せません)`,
    );
    remove.ariaLabel = `${pitchLabel(key)} ${drumName(key)}に重ねた「${layer.name}」を外す`;
    return el("div", { className: "row tight kit-layer" }, [hear, el("span", { className: "fine kit-layer-name", textContent: `${layer.sample ? "" : "簡易ドラム: "}${layer.name}` }), el("label", { className: "inline fine" }, [`音量 ${Math.round(layer.gain * 100)}% `, gain]), remove]);
  });
  const add: HTMLElement[] = [];
  if (layers.length < LAYERS_MAX) {
    const file = button("ファイルを重ねる", "small", () => {
      kitLayerKey = key;
      kitLayerInput.click();
    });
    file.title = "音のファイルを、この鍵の音の下に重ねます";
    file.ariaLabel = `${pitchLabel(key)} ${drumName(key)}にファイルを重ねる`;
    add.push(file);
    const sounds = drumLibraryList();
    if (sounds.length) {
      const select = el("select", { className: "kit-from-library", ariaLabel: `${pitchLabel(key)} ${drumName(key)}にライブラリの音を重ねる`, title: "ドラムの音ライブラリの音を、この鍵の音の下に重ねます" }, [
        el("option", { value: "", textContent: "ライブラリから重ねる…" }),
        ...sounds.map((s) => el("option", { value: s.id, textContent: s.name })),
      ]);
      select.addEventListener("change", () => {
        const sound = sounds.find((s) => s.id === select.value);
        if (sound) void layerDrumSound(sound, key);
      });
      add.push(select);
    }
    // 簡易ドラムを重ねる (design.md 94): any plain drum, in any of its kinds — this key's own drum first.
    // (GM has two of some drums under one name — two crashes, two rides: each name once.)
    const drums = [key, ...COMMON_KEYS, ...PERCUSSION_KEYS].filter((k, i, all) => all.findIndex((other) => drumName(other) === drumName(k)) === i);
    const plain = el("select", { className: "kit-from-library", ariaLabel: `${pitchLabel(key)} ${drumName(key)}に簡易ドラムを重ねる`, title: "簡易ドラム(合成のドラム)を、この鍵の音の下に重ねます。楽器と種類を選びます" }, [
      el("option", { value: "", textContent: "簡易ドラムを重ねる…" }),
      ...drums.map((k) => el("optgroup", { label: drumName(k) }, typesFor(k).map((t) => el("option", { value: `${k}:${t.id}`, textContent: `${drumName(k)}・${typeName(t)}` })))),
    ]);
    plain.addEventListener("change", () => {
      const [k, id] = plain.value.split(":");
      const type = typesFor(Number(k)).find((t) => t.id === id);
      if (!type) return;
      const name = `${drumName(Number(k))}(${typeName(type)})`;
      const layer = newSlot(Number(k), null, name);
      applyType(layer, type);
      if (addKitLayer(key, layer)) kitStatus.textContent = `簡易ドラムの「${name}」を${drumName(key)}に重ねました。鍵を叩くたびに一緒に鳴ります。`;
    });
    add.push(plain);
  }
  const fold = el("details", { className: "kit-layers" }, [
    el("summary", { className: "fine", textContent: layers.length ? `重ねる音 ●(${layers.length} 個)` : "重ねる音" }),
    ...rows,
    el("div", { className: "row tight" }, add),
    el("p", { className: "fine", textContent: `この鍵を叩くたびに、鍵の音と一緒に鳴る音です(${LAYERS_MAX} 個まで)。鍵の音量とパンは重ねた音にも掛かり、音作りと FX は鍵の音だけに掛かります。` }),
  ]);
  fold.open = kitLayersOpen.has(key);
  fold.addEventListener("toggle", () => {
    if (fold.open) kitLayersOpen.add(key);
    else kitLayersOpen.delete(key);
  });
  return fold;
}

// ---- 簡易ドラムのセット (design.md 99): every plain drum chosen at once.

const kitSetSelect = el("select", { className: "kit-set", ariaLabel: "簡易ドラムのセット", title: "録音を入れていない楽器(簡易ドラム)の「種類」を、まとめて選びます。「強さで音色」と「揺らぎ」もセットに合わせて変わります。聞こえる大きさは楽器ごとに変わらないように合わせます。録音を入れた鍵、パン、FX、重ねた音は変わりません。選んだあと、楽器ごとに変えられます" });
/** The kit before the last set was chosen, and as that left it: what 「元に戻す」 goes back to, while nothing else has changed. */
let kitSetUndo: { before: Pick<Kit, "slots" | "base">; after: string } | null = null;
const kitSounds = () => ({ slots: rollPanel.kit.slots, base: rollPanel.kit.base });
const kitSetBack = button("セットを元に戻す", "small", () => {
  const undo = kitSetUndo;
  if (!undo) return;
  kitSetUndo = null;
  rollPanel.updateKit((k) => {
    k.slots = undo.before.slots;
    if (undo.before.base) k.base = undo.before.base;
    else delete k.base;
  });
  kitStatus.textContent = "セットを選ぶ前の音に戻しました。";
});
kitSetBack.hidden = true;
/** A bar of the kit's main drums, to hear how they go together (the keys' own ▶ sound one at a time). */
const KIT_BAR: readonly (readonly [number, number, number])[] = [
  [0, 36, 0.9], [0, 49, 0.7], [0.5, 42, 0.6], [1, 38, 0.9], [1, 42, 0.8], [1.5, 42, 0.6], [1.75, 36, 0.7], [2, 42, 0.8], [2.5, 36, 0.9], [2.5, 42, 0.6], [3, 38, 1], [3, 42, 0.8], [3.5, 46, 0.8], [4, 36, 0.9], [4, 42, 0.8],
];
let kitBarTimers: number[] = [];
function hearKitBar(): void {
  for (const t of kitBarTimers) window.clearTimeout(t);
  const beat = 60000 / Math.max(80, Math.min(180, rollPanel.bpm));
  kitBarTimers = KIT_BAR.map(([at, key, velocity]) => window.setTimeout(() => client.kitHit(key, velocity), at * beat));
}
const kitSetHear = button("▶ 試し打ち", "small", hearKitBar);
kitSetHear.title = "キック・スネア・ハイハット・クラッシュを 1 小節鳴らします(曲のテンポで)";
kitSetSelect.addEventListener("change", () => {
  const set = KIT_SETS.find((s) => s.id === kitSetSelect.value);
  if (!set) return;
  const before = structuredClone(kitSounds());
  kitSetUndo = null;
  rollPanel.updateKit((kit) => applyKitSet(kit, set, (key, s) => hitLevelDb(bakeHit(key, s, null, client.sampleRate, resample, rollPanel.bpm), client.sampleRate)));
  kitSetUndo = { before, after: JSON.stringify(kitSounds()) };
  kitSetBack.hidden = false;
  const own = rollPanel.kit.slots.filter((s) => s.sample).length;
  kitStatus.textContent = `簡易ドラムを「${typeName(set)}」のセットにしました。${own ? `録音を入れた ${own} 個の鍵はそのままです。` : ""}あとから足す楽器もこのセットで鳴ります。楽器ごとの「種類」と「音作り」で変えられます。`;
  hearKitBar();
});
// ---- ドラムを整える (design.md 115): the automatic mixing of the drums alone, and the way back to compare.

/** The drums before the last ドラムを整える and as it left them: the button goes between the two while nothing else has changed them. */
let drumMixed: { before: string; after: string } | null = null;
/** What it did, right under its button (the kit's own line is under the whole list). */
const drumMixSaid = el("p", { className: "fine drum-mix-said", role: "status" });
const drumState = () => JSON.stringify(rollPanel.drumState());
const drumMixButton = button("ドラムを整える", "small primary", async () => {
  const before = drumState();
  drumMixed = null;
  drumMixButton.disabled = true;
  // (How far it has come is said in the song's own line, which is not on this side.)
  const follow = new MutationObserver(() => (drumMixSaid.textContent = rollPanel.info.textContent));
  follow.observe(rollPanel.info, { childList: true, characterData: true, subtree: true });
  try {
    const said = await rollPanel.onMixDrums();
    const after = drumState();
    if (after !== before) drumMixed = { before, after };
    drumMixSaid.textContent = said;
  } catch (error) {
    drumMixSaid.textContent = `ドラムを整えられませんでした: ${error instanceof Error ? error.message : error}`;
  } finally {
    follow.disconnect();
    drumMixButton.disabled = false;
    showDrumMixed();
  }
});
drumMixButton.title = "ドラムだけの自動ミックスです。楽器どうしの音量をそろえ、曲があれば、ドラム全体の大きさとキックの立ち上がりを曲に合わせます。ほかのトラックと、自分で決めた楽器の音量は変えません";
const drumMixBack = button("整える前に戻す", "small", () => {
  showDrumMixed();
  if (!drumMixed) return;
  const back = drumState() === drumMixed.after;
  rollPanel.setDrumState(JSON.parse(back ? drumMixed.before : drumMixed.after));
  drumMixSaid.textContent = back ? "整える前の音にしました。もう一度押すと、整えたあとの音になります。" : "整えたあとの音にしました。もう一度押すと、整える前の音に戻ります。";
  showDrumMixed();
});
function showDrumMixed(): void {
  const now = drumMixed && drumState();
  if (now !== drumMixed?.before && now !== drumMixed?.after) drumMixed = null;
  drumMixBack.hidden = !drumMixed || drumMixButton.disabled;
  drumMixBack.textContent = now === drumMixed?.before ? "整えたあとの音にする" : "整える前に戻す";
}
showDrumMixed();

/** The list as the kit now is: the set its plain drums hold, or that they are of none. */
function showKitSet(): void {
  const now = kitSetOf(rollPanel.kit, rollPanel.drumKeyCounts().keys());
  kitSetSelect.replaceChildren(
    ...(now ? [] : [el("option", { value: "", textContent: "(楽器ごとに選択)" })]),
    ...KIT_SETS.map((s) => el("option", { value: s.id, textContent: s.label })),
  );
  kitSetSelect.value = now?.id ?? "";
  if (kitSetUndo && JSON.stringify(kitSounds()) !== kitSetUndo.after) kitSetUndo = null;
  kitSetBack.hidden = !kitSetUndo;
  if (!drumMixButton.disabled) showDrumMixed();
}

/** (The library is read once, when the kit is first shown: its sounds are offered on every row.) */
let drumLibraryAsked = false;

function renderKitPanel(): void {
  if (!drumLibraryAsked) {
    drumLibraryAsked = true;
    void openDrumLibrary().then(() => {
      if (drumLibraryList().length) renderKitPanel();
    });
  }
  kitFxMarks.clear();
  // (The drum whose effects were open lost its slot — its 音作り taken back: the panel goes back to the mix.)
  if (fxTarget === "drum" && !slotFor(rollPanel.kit, fxDrum)) closeDrumFx(false);
  // (The list is drawn again after each change: the field being typed in gets the focus back.)
  const focused = document.activeElement instanceof HTMLElement && kitList.contains(document.activeElement) ? document.activeElement.dataset.kitField ?? null : null;
  queueMicrotask(() => {
    if (!focused) return;
    kitList.querySelector<HTMLElement>(`[data-kit-field="${focused}"]`)?.focus();
  });
  const kit = rollPanel.kit;
  // (The keys the song's drums use are listed too: a MIDI file's snare may be on 40, not 38.)
  const used = rollPanel.drumKeyCounts();
  const every = [...new Set([...COMMON_KEYS, ...kit.slots.map((s) => s.key), ...used.keys()])].sort((a, b) => a - b);
  // 使っていない楽器を隠す (design.md 87): a key the song does not strike, with no sound or 音作り of its own and no
  // mute or solo on it, is left out of the list (「鍵を追加」 still offers it).
  const inUse = (key: number) => used.has(key) || !!slotFor(kit, key) || !!kit.mute?.includes(key) || !!kit.solo?.includes(key);
  const keys = kitHideUnused.checked ? every.filter(inUse) : every;
  const hidden = every.length - keys.length;
  kitHiddenNote.textContent = hidden ? `(${hidden} 個を隠しています)` : "";
  const soloing = !!kit.solo?.length;
  kitSilence.hidden = !soloing && !kit.mute?.length;
  const ms = (v: number) => String(Math.round(v * 1000));
  const rows = keys.map((key) => {
    const slot = slotFor(kit, key);
    const audio = slot?.sample ? kitAudio.get(slot.sample) : undefined;
    const lengthSec = audio ? audio.channels[0].length / audio.sampleRate : 0;
    const edit = (change: (s: NonNullable<typeof slot>) => void) => rollPanel.updateKit((k) => {
      const target = slotFor(k, key);
      if (target) change(target);
    });
    const number = (label: string, value: number, set: (s: NonNullable<typeof slot>, sec: number) => void, title: string) => {
      const input = el("input", { type: "number", min: "0", step: "1", inputMode: "numeric", value: ms(value), ariaLabel: label, title, className: "kit-ms" });
      input.dataset.kitField = `${key}:${label}`;
      input.addEventListener("change", () => edit((s) => set(s, Math.max(0, Number(input.value) || 0) / 1000)));
      return el("label", { className: "inline fine" }, [`${label} `, input]);
    };
    const play = button("▶", "small", () => client.kitHit(key));
    play.title = "この鍵の音を聴く(鍵盤でも鳴らせます)";
    const choose = button(slot?.sample ? "差し替え" : "ファイル", "small", () => {
      kitFileKey = key;
      kitOneInput.click();
    });
    // ミュート・ソロ (design.md 87): this instrument's notes in the song (▶ and the keyboard still sound it).
    const muted = !!kit.mute?.includes(key);
    const soloed = !!kit.solo?.includes(key);
    const mute = button("M", `small toggle${muted ? " on" : ""}`, () => rollPanel.updateKit((k) => toggleKitKey(k, "mute", key)));
    mute.title = "ミュート: 曲の中でこの楽器だけ鳴らしません(▶ と鍵盤では鳴ります)";
    mute.ariaLabel = `${pitchLabel(key)} ${drumName(key)}をミュート`;
    mute.ariaPressed = String(muted);
    const solo = button("S", `small toggle${soloed ? " on" : ""}`, () => rollPanel.updateKit((k) => toggleKitKey(k, "solo", key)));
    solo.title = "ソロ: ソロにした楽器だけ鳴らします。ほかのドラムも、メロディなどほかのトラックも消えます(一緒に聞きたいトラックは、そのトラックの S も押します)";
    solo.ariaLabel = `${pitchLabel(key)} ${drumName(key)}をソロ`;
    solo.ariaPressed = String(soloed);
    const parts: HTMLElement[] = [
      el("span", { className: "kit-key num", textContent: `${pitchLabel(key)}` }),
      el("strong", { className: "kit-drum", textContent: drumName(key) }),
      el("span", { className: "fine kit-name", textContent: kitSoundText(key, slot?.sample ? `${slot.name}(${strikesText(slot) ?? `${lengthSec.toFixed(2)} 秒`})` : null, used) + (slot?.pack && !slot.sample ? `(「${slot.pack}」の音は、このプロジェクトに入っていません)` : "") }),
      play,
      mute,
      solo,
      choose,
    ];
    if (drumLibraryList().length) parts.push(kitLibrarySelect(key));
    if (slot?.sample && audio) {
      const gain = el("input", { type: "range", min: "0", max: "2", step: "0.05", value: String(slot.gain), ariaLabel: "音量" });
      gain.dataset.kitField = `${key}:音量`;
      gain.addEventListener("change", () => edit((s) => (s.gain = Number(gain.value))));
      gain.addEventListener("dblclick", () => edit((s) => (s.gain = 1)));
      // (A recording of many strikes has a cut for each: they are not moved by hand.)
      const cut = slot.strikes ? [] : [
        kitWave(key, slot, audio!),
        button("頭を合わせる", "small", () => {
          edit((s) => (s.start = detectOnset(audio!.channels, audio!.sampleRate)));
          client.kitHit(key);
        }),
        number("始まり ms", slot.start, (s, v) => (s.start = Math.min(v, lengthSec)), "録音のどこから鳴らすか"),
        number("終わり ms", slot.end, (s, v) => (s.end = v), "どこまで鳴らすか(0 = 最後まで)"),
      ];
      parts.push(
        ...cut,
        number("フェード ms", slot.fade, (s, v) => (s.fade = v), "終わりを何ミリ秒かけて消すか"),
        el("label", { className: "inline fine" }, ["音量 ", gain]),
        armedButton(
          "×",
          "もう一度押すと外す",
          "small",
          () => {
            const old = slot.sample;
            rollPanel.updateKit((k) => clearOwnSound(k, key));
            forgetKitAudioIfUnused(old);
          },
          `${drumName(key)}の音「${slot.name}」を外します(簡易ドラムに戻ります。元に戻せません)`,
        ),
      );
    } else if (slot && (isShaped(slot) || !slot.layers?.length)) {
      const remove = button("×", "small", () => rollPanel.updateKit((k) => clearOwnSound(k, key)));
      remove.title = kit.base ? "この鍵で変えた音を消して、選んだセットの音に戻します" : isShaped(slot) ? "この鍵の音作りを消して、元の簡易ドラムに戻します" : "この行を外します";
      parts.push(remove);
    }
    // 種類: a plain drum's ready sounds.
    if (soundKey(kit, key) === null) parts.push(kitTypeSelect(key, slot));
    // 響き: a recording's.
    else if (slot && audio) parts.push(kitTypeSelect(key, slot, audio));
    // 音作り: for a key that plays its own recording or the plain drum (one on its partner's recording follows that).
    if (audio || soundKey(kit, key) === null) parts.push(kitShapeFold(key, slot, !audio));
    // 重ねる音 (design.md 93): sounds struck with the key's own.
    parts.push(kitLayersFold(key));
    // ライブラリへ: the key's own sound — a recording, or a plain drum made into something — kept for every project.
    // (One that is the chosen set's, with no slot of its own, too: design.md 100.)
    const kept = slot ?? baseFor(kit, key);
    if (kept && (audio || (soundKey(kit, key) === null && isShaped(kept)))) {
      const save = button("ライブラリへ", "small", () => void saveDrumSound(key));
      save.title = "この鍵の音(録音・音作り・FX)をドラムの音ライブラリに入れます。ほかのプロジェクトや、ほかの鍵で使えます(重ねた音は入りません。1 つずつが別の音です)";
      parts.push(save);
    }
    // (The effects panel, while it shows this drum's own, sits under its row.)
    if (fxTarget === "drum" && fxDrum === key && view === "kit") parts.push(fxPanel);
    const row = el("div", { className: `kit-row${slot?.sample ? " own" : ""}${kitHears(kit, key) ? "" : " unheard"}` }, parts);
    // A file dropped on a row goes to that key.
    row.addEventListener("dragover", (e) => {
      e.preventDefault();
      row.classList.add("drop");
    });
    row.addEventListener("dragleave", () => row.classList.remove("drop"));
    row.addEventListener("drop", (e) => {
      e.preventDefault();
      e.stopPropagation();
      row.classList.remove("drop");
      const pack = droppedKit(e.dataTransfer, true);
      if (pack) return void pack.then(openKitImport);
      const files = [...(e.dataTransfer?.files ?? [])];
      if (files[0]) void addKitFiles([files[0]], key);
    });
    return row;
  });
  kitList.replaceChildren(...rows);
  // (The drum whose effects were open is gone from the list: the panel goes back to the mix.)
  if (fxTarget === "drum" && !kitList.contains(fxPanel)) closeDrumFx(false);
  kitAddKey.replaceChildren(el("option", { value: "", textContent: "(鍵を選ぶ)" }), ...GM_RANGE.filter((k) => !keys.includes(k)).map((k) => el("option", { value: String(k), textContent: `${pitchLabel(k)} ${drumName(k)}` })));
  kitTabInfo.textContent = `自分の音 ${kit.slots.filter((x) => x.sample).length}`;
  showKitSet();
  showKitPacks();
}
kitAddKey.addEventListener("change", () => {
  const key = Number(kitAddKey.value);
  if (!kitAddKey.value || slotFor(rollPanel.kit, key)) return;
  rollPanel.updateKit((k) => k.slots.push(plainSlot(k, key)));
});

// ---------------------------------------------------------------- the drum sound library (design.md 79)

const drumLibraryBox = el("section", { className: "panel project-panel drum-library", hidden: true, ariaLabel: "ドラムの音ライブラリ" });

/** What a key's sound is called when it goes into the library: a recording by its own name, a plain drum by its drum and kind. */
function drumSoundName(key: number, slot: KitSlot, recorded: boolean): string {
  if (recorded) return slot.name || drumName(key);
  const type = typeOf(key, slot);
  return `${drumName(key)}(${type ? typeName(type) : "音作り"})`;
}
/** A kind's name without its few words of description: 「808 風(低く長い)」 → 「808 風」. */
const typeName = (type: { label: string }) => type.label.replace(/\s*[((].*$/, "");

/** A key's sound into the library (its recording copied: the kit's own stays the kit's). */
async function saveDrumSound(key: number): Promise<void> {
  const slot = slotFor(rollPanel.kit, key) ?? baseFor(rollPanel.kit, key);
  if (!slot) return;
  const audio = slot.sample ? kitAudio.get(slot.sample) : undefined;
  if (slot.sample && !audio) return;
  const sound = await addDrumSound(newMaterialId(), slot, drumSoundName(key, slot, !!audio), audio ? { name: audio.name, sampleRate: audio.sampleRate, channels: audio.channels } : null);
  askToPersist();
  kitStatus.textContent = `${drumName(key)}の音を「${sound.name}」としてドラムの音ライブラリに入れました。ほかのプロジェクトやほかの鍵には、その鍵の行の「ライブラリから…」で置けます。`;
  drumLibraryChanged();
}

/** The library's sounds changed: its own list, and the rows' 「ライブラリから」. */
function drumLibraryChanged(): void {
  if (!drumLibraryBox.hidden) renderDrumLibrary();
  if (view === "kit") renderKitPanel();
}

/**
 * Whether a plain drum sounds on `key` as on the key it was saved from: the two hits made and compared (a plain
 * drum's sound is the key's own — a kick's knobs on a hi-hat's key make another sound: design.md 89).
 */
function samePlainDrum(slot: KitSlot, key: number): boolean {
  if (key === slot.key) return true;
  const a = bakeHit(slot.key, slot, null, client.sampleRate, resample, rollPanel.bpm);
  const b = bakeHit(key, { ...slot, key }, null, client.sampleRate, resample, rollPanel.bpm);
  if (a.length !== b.length || a[0].length !== b[0].length) return false;
  for (let c = 0; c < a.length; c++) for (let i = 0; i < a[c].length; i++) if (Math.abs(a[c][i] - b[c][i]) > 1e-6) return false;
  return true;
}

/**
 * A library sound onto a key (replacing what the key had): the kit gets its own copy of the recording and the
 * settings. A plain drum going to a key whose plain drum is another sound is put there as a recording of its hit —
 * the sound it was saved as, on any key.
 */
async function placeDrumSound(sound: DrumSound, key: number): Promise<void> {
  const audio = await drumSoundAudio(sound);
  if (sound.slot.sample && !audio) {
    kitStatus.textContent = `「${sound.name}」の録音が見つかりません(ライブラリから削除して、入れ直してください)。`;
    return;
  }
  const baked = !sound.slot.sample && !samePlainDrum(sound.slot, key);
  const id = audio || baked ? newMaterialId() : null;
  if (id) {
    const copy = audio
      ? { name: sound.name, sampleRate: audio.sampleRate, channels: audio.channels.map((c) => c.slice()) }
      : { name: sound.name, sampleRate: client.sampleRate, channels: asRecording(usualHit(bakeHits(sound.slot.key, sound.slot, null, client.sampleRate, resample, rollPanel.bpm)), client.sampleRate) };
    kitAudio.set(id, copy);
    await keep(`audio:${id}`, copy);
  }
  const old = slotFor(rollPanel.kit, key)?.sample ?? null;
  // (The hit recorded has the saved 音作り and FX in it already: the key gets it as it is.)
  const fresh = baked ? { ...newSlot(key, id, sound.name), fade: 0 } : placed(sound, key, id);
  rollPanel.updateKit((kit) => {
    // (What lies under the key stays under the sound put on it: design.md 93.)
    const layers = slotFor(kit, key)?.layers;
    kit.slots = kit.slots.filter((s) => s.key !== key);
    kit.slots.push(layers?.length ? { ...fresh, layers } : fresh);
    kit.slots.sort((a, b) => a.key - b.key);
  });
  forgetKitAudioIfUnused(old);
  kitStatus.textContent = `「${sound.name}」を${drumName(key)}(${pitchLabel(key)})に置きました。${baked ? "簡易ドラムの音は鍵ごとに違うので、同じ音になるよう 1 打の録音として置いています(「種類」と音色のつまみは使えません)。" : ""}ここで変えても、ライブラリの音は入れたときのままです。`;
  client.kitHit(key);
  renderDrumLibrary();
}

/**
 * Files straight into the library (design.md 89): each a recording with nothing set but where its hit begins,
 * without going through a key of this project's kit, and with no key of its own (the slot's `key` is not read for a
 * recording: design.md 90).
 */
async function registerDrumFiles(files: readonly File[]): Promise<void> {
  const done: string[] = [];
  const failed: string[] = [];
  for (const file of files) {
    try {
      const { channels: whole, sampleRate } = await decode(file);
      const name = stripExtension(file.name);
      const channels = whole.map((c) => c.slice(0, Math.min(c.length, Math.round(KIT_MAX_SEC * sampleRate))));
      const slot = { ...newSlot(GM_RANGE[0], null, name), start: detectOnset(channels, sampleRate) };
      const sound = await addDrumSound(newMaterialId(), slot, name, { name, sampleRate, channels });
      done.push(sound.name);
    } catch (error) {
      failed.push(`${file.name}(${error instanceof Error ? error.message : error})`);
    }
  }
  if (done.length) askToPersist();
  kitStatus.textContent = (done.length ? `ライブラリに登録しました: ${done.join("、")}。置きたい鍵の行の「ライブラリから…」で、どの鍵にも置けます。` : "") + (failed.length ? ` 読み込めなかったもの: ${failed.join("、")}` : "");
  drumLibraryChanged();
}
const drumLibraryFileInput = el("input", { type: "file", accept: "audio/*,video/*", multiple: true, className: "visually-hidden" });
drumLibraryFileInput.addEventListener("change", () => {
  const files = [...(drumLibraryFileInput.files ?? [])];
  drumLibraryFileInput.value = "";
  if (files.length) void registerDrumFiles(files);
});

/**
 * ライブラリから (design.md 89): on a key's row, the library's sounds — choosing one puts it on this key, whatever
 * key it was saved from. Over a sound or a 音作り of the key's own it asks first (the choice arms a button).
 */
function kitLibrarySelect(key: number): HTMLElement {
  const sounds = drumLibraryList();
  const select = el("select", { className: "kit-from-library", ariaLabel: `${pitchLabel(key)} ${drumName(key)}にライブラリの音を置く`, title: "ドラムの音ライブラリの音を、この鍵に置きます(どの鍵から入れた音でも置けます)" }, [
    el("option", { value: "", textContent: "ライブラリから…" }),
    ...sounds.map((s) => el("option", { value: s.id, textContent: s.name })),
  ]);
  const act = el("span", {});
  select.addEventListener("change", () => {
    const sound = sounds.find((s) => s.id === select.value);
    act.replaceChildren();
    if (!sound) return;
    const there = slotFor(rollPanel.kit, key);
    if (!there || (!there.sample && !isShaped(there))) return void placeDrumSound(sound, key);
    act.replaceChildren(armedButton("置き換える", "もう一度押すと置き換える", "small", () => void placeDrumSound(sound, key), `${drumName(key)}には今「${there.sample ? there.name : "音作りした簡易ドラム"}」があります。置くと、その音と音作りは「${sound.name}」に置き換わります(元に戻せません)`));
  });
  return el("span", { className: "row tight" }, [select, act]);
}

/** A library sound heard as it is (its hit made as the kit would make it), without putting it on a key. */
async function hearDrumSound(sound: DrumSound): Promise<void> {
  const audio = await drumSoundAudio(sound);
  if (sound.slot.sample && !audio) return;
  const hits = bakeHits(sound.slot.key, sound.slot, audio, client.sampleRate, resample, rollPanel.bpm);
  client.playBuffer(usualHit(hits), client.sampleRate);
}

/**
 * The library's list: each sound with what it is, and its removal. A sound here has no key (design.md 90): it is
 * put on one from that key's own row (ライブラリから…). (A plain drum is still some drum's synthesis — it says which.)
 */
function renderDrumLibrary(): void {
  const rows = drumLibraryList().map((sound) => {
    const recorded = sound.slot.sample !== null;
    const type = typeOf(sound.slot.key, sound.slot, recorded);
    const what = recorded ? `録音 ${sound.seconds.toFixed(2)} 秒${type ? `・響き: ${typeName(type)}` : isShaped({ ...sound.slot, gain: 1 }) ? "・音作りあり" : ""}` : `簡易ドラム(${drumName(sound.slot.key)})${type ? `・種類: ${typeName(type)}` : "・手で調整"}`;
    const name = el("input", { type: "text", value: sound.name, ariaLabel: "ライブラリの音の名前", className: "project-name drum-library-name" });
    name.addEventListener("change", () => void renameDrumSound(sound.id, name.value).then(drumLibraryChanged));
    const hear = button("▶", "small", () => void hearDrumSound(sound));
    hear.title = "この音を聴く(鍵には置きません)";
    const remove = armedButton("削除", "もう一度押すと削除", "small", () => void removeDrumSound(sound.id).then(drumLibraryChanged), `「${sound.name}」をライブラリから消します(元に戻せません)。すでに鍵に置いたものは、そのプロジェクトに残ります`);
    return el("div", { className: "project-row" }, [
      name,
      el("span", { className: "fine", textContent: what }),
      el("span", { className: "row tight" }, [hear, remove]),
    ]);
  });
  drumLibraryBox.replaceChildren(
    el("div", { className: "row" }, [el("span", { className: "control-label", textContent: "ドラムの音ライブラリ" }), button("ファイルから登録(複数可)", "small primary", () => drumLibraryFileInput.click()), drumLibraryFileInput, el("span", { className: "spacer" }), button("閉じる", "small", () => (drumLibraryBox.hidden = true))]),
    el("p", { className: "fine", textContent: "鍵の音(録音・音作り・FX)を、すべてのプロジェクトで使えるように取っておく場所です。「ファイルから登録」で音のファイルを直接入れるか、各行の「ライブラリへ」で入れます。ライブラリの音は鍵を持ちません。置くときは、ドラムキットの置きたい鍵の行で「ライブラリから…」を選びます(行が隠れているときは「使っていない楽器を隠す」を外します)。置いた音はそのプロジェクトのコピーなので、置いた先で変えてもライブラリの音やほかのプロジェクトは変わりません。" }),
    el("div", { className: "project-list" }, rows.length ? rows : [el("p", { className: "fine", textContent: "まだ音がありません。上の「ファイルから登録」で音のファイルを入れるか、ドラムキットの行の「ライブラリへ」で入れます(録音を入れた鍵か、音作りをした簡易ドラム)。" })]),
  );
}

async function toggleDrumLibrary(): Promise<void> {
  if (!drumLibraryBox.hidden) {
    drumLibraryBox.hidden = true;
    return;
  }
  await openDrumLibrary();
  renderDrumLibrary();
  drumLibraryBox.hidden = false;
}

const kitPanel = el("section", { className: "panel kit-panel" }, [
  el("div", { className: "row" }, [
    el("span", { className: "control-label", textContent: "ドラムキット" }),
    button("ドラムの音を追加(複数可)", "small primary", () => kitFileInput.click()),
    button("＋ ドラムの音ライブラリ", "small", () => void toggleDrumLibrary()),
    button("音源を取り込む(SFZ・SF2・WAV)", "small", () => kitImport.toggle()),
    kitImportBack,
    kitFileInput,
    kitOneInput,
    kitLayerInput,
  ]),
  drumLibraryBox,
  kitImport.element,
  kitPacks,
  el("p", {
    className: "fine help",
    textContent: "鍵(GM ドラムの配置)ごとに 1 つの音を、録音どおりに 1 回鳴らします。ファイル名(kick・snare・hihat・clap・crash など)から鍵を自動で決めます。行にファイルをドロップするとその鍵に入ります。素材の画面で波形を選んで「ドラムキットへ」でも送れます。音のない鍵は簡易ドラム(合成)で鳴ります。「簡易ドラムのセット」で生ドラム・EDM・808 風などをまとめて選べ、行の「種類」で楽器ごとに選べます。選ぶと「音作り」のつまみがまとめて変わり、そこから手で直せます。入れた音は「響き」で鳴り方(太く、胴鳴りを足す、タイトなど)を選べます。どの鍵も「音作り」で、高さ・長さ・アタック・明るさ・太さ・歪み・パン・逆再生を楽器ごとに変えられます(簡易ドラムは音色のつまみと音量も。入れた音は、頭の音程の落ち方と、決めた高さで鳴り続ける「共鳴」も)。「強さで音色」は音符の強さで音色も変え、「揺らぎ」は連打を毎回少し違う音にします。「音作り」の中の「FX」で、EQ・コンプ・ディレイ・リバーブなどもその楽器だけにかけられます。ドラムトラックの FX は、その後ろに全体へかかります。この画面では鍵盤がキットを鳴らします。",
  }),
  el("div", { className: "row" }, [el("label", { className: "inline" }, ["簡易ドラムのセット ", kitSetSelect]), kitSetHear, kitSetBack]),
  el("div", { className: "row" }, [
    drumMixButton,
    el("label", { className: "inline" }, ["前後 ", rollPanel.drumsLevelSelect]),
    drumMixBack,
    el("span", { className: "fine", textContent: "ドラムだけの自動ミックス。ほかのトラックは変えません。" }),
  ]),
  drumMixSaid,
  el("div", { className: "row" }, [
    el("label", { className: "inline fine", title: "曲で鳴らしておらず、自分の音も音作りも入れていない楽器を一覧から外します(下の「鍵を追加」でいつでも出せます)。この設定はブラウザに残り、どのプロジェクトにも効きます" }, [kitHideUnused, " 使っていない楽器を隠す"]),
    kitHiddenNote,
    kitSilence,
  ]),
  kitList,
  el("div", { className: "row" }, [
    el("label", { className: "inline fine" }, ["鍵を追加 ", kitAddKey]),
    button("音量バランスだけそろえる", "small", () => (kitStatus.textContent = rollPanel.onBalanceKit())),
    el("span", { className: "fine", textContent: "曲で使っている楽器の 1 打の大きさを測り、キックを基準に、大きく外れた楽器だけ「音量」を直します(「ドラムを整える」にも入っています)。" }),
  ]),
  kitStatus,
]);
const kitTabInfo = el("span", { className: "fine view-tab-info" });
// (A drum's own delay, filter sweep or auto-pan keeps to the song's first tempo: those hits are made again.)
rollPanel.onTempoChange = () => rebuildKit();
rollPanel.onKitChange = () => {
  rebuildKit();
  sendLiveKit();
  renderKitPanel();
};
rollPanel.onBeforeLoad = fillKit;
rollPanel.onKitHit = (key) => client.kitHit(key);
rollPanel.onOpenKit = () => setView("kit");
// A track's 「区間を編集」: its material and cut, on the 素材 side.
rollPanel.onEditCut = (instrument) => {
  const [materialId, cutId] = instrument.split("/");
  if (!library.has(materialId)) return;
  switchMaterial(materialId);
  const index = cuts.findIndex((c) => c.id === cutId);
  if (index >= 0 && index !== current) selectCut(index);
  setView("material");
};
// The effects are in the ミックス view: a track's (or the master's) FX button opens them there.
function openFx(target: "track" | "master"): void {
  if (view !== "mix") setView("mix");
  fxTarget = target;
  showFxTarget();
  fxPanel.open = true;
  fxPanel.scrollIntoView({ behavior: "smooth", block: "start" });
}
rollPanel.onOpenFx = () => openFx("track");
rollPanel.onOpenMasterFx = () => openFx("master");

// ---------------------------------------------------------------- the two views: 素材 (the sound) and 曲 (the song)

/**
 * The page has two sides (design.md 13.1): the material and its cuts — the
 * sound — and the song — tracks, notes, effects. Each is a view of its own;
 * the keyboard is in both (trying a sound, step input). Space and Ctrl+Z
 * belong to the view on screen.
 */
type View = "material" | "kit" | "song" | "mix";
/** The song's views (打ち込み, ミックス): Space, Ctrl+Z and the keyboard work on the song there. */
const songSide = () => view === "song" || view === "mix";
const VIEW_KEY = "easysampler.view";
const storedView = safeStorage(VIEW_KEY);
let view: View = storedView === "song" || storedView === "kit" || storedView === "mix" ? storedView : "material";
for (const panel of [guide, materialPanel, tunePanel, exportPanel, detailsPanel]) panel.classList.add("axis-material");
rollPanel.element.classList.add("axis-song");
for (const panel of [rollPanel.mixElement, fxPanel]) panel.classList.add("axis-mix");
kitPanel.classList.add("axis-kit");
const materialTab = el("button", { type: "button", className: "view-tab", role: "tab" }, [el("span", { className: "view-tab-title", textContent: "素材(音を作る)" }), materialTabInfo()]);
const kitTab = el("button", { type: "button", className: "view-tab", role: "tab" }, [el("span", { className: "view-tab-title", textContent: "ドラムキット" }), kitTabInfo]);
const songTab = el("button", { type: "button", className: "view-tab", role: "tab" }, [el("span", { className: "view-tab-title", textContent: "曲(打ち込み)" }), rollPanel.summaryInfo]);
kitTab.addEventListener("click", () => setView("kit"));
materialTab.addEventListener("click", () => setView("material"));
songTab.addEventListener("click", () => setView("song"));
const mixTab = el("button", { type: "button", className: "view-tab", role: "tab" }, [el("span", { className: "view-tab-title", textContent: "ミックス" }), el("span", { className: "fine view-tab-info", textContent: "音量・パン・FX・書き出し" })]);
mixTab.addEventListener("click", () => setView("mix"));
const viewTabs = el("nav", { className: "view-tabs", role: "tablist", ariaLabel: "表示" }, [materialTab, kitTab, songTab, mixTab]);

/** The 素材 tab's line: the material being edited and how many there are. */
function materialTabInfo(): HTMLElement {
  return el("span", { className: "fine view-tab-info", id: "material-tab-info" });
}
function refreshMaterialTab(): void {
  const info = materialTab.querySelector(".view-tab-info");
  if (info) info.textContent = material ? `${material.name}${library.size > 1 ? `(ほか ${library.size - 1})` : ""}` : "";
}

let pianoBeforeKit: { low: number; high: number; pc: number } | null = null;

function setView(next: View): void {
  if (next !== "kit") closeDrumFx(false);
  view = next;
  safeStorage(VIEW_KEY, next);
  workspace.dataset.view = next;
  for (const [tab, name] of [[materialTab, "material"], [kitTab, "kit"], [songTab, "song"], [mixTab, "mix"]] as const) {
    tab.classList.toggle("on", next === name);
    tab.setAttribute("aria-selected", String(next === name));
  }
  // In the kit view the keyboard plays the kit, its keys on the GM drums (and back where they were after).
  sendLiveKit();
  if (next === "kit") {
    if (!pianoBeforeKit) pianoBeforeKit = { low: piano.low, high: piano.high, pc: pcKeys.state.baseNote };
    piano.setRange(36, 36 + (piano.high - piano.low));
    pcKeys.state.baseNote = 36;
    renderKitPanel();
  } else if (pianoBeforeKit) {
    piano.setRange(pianoBeforeKit.low, pianoBeforeKit.high);
    pcKeys.state.baseNote = pianoBeforeKit.pc;
    pianoBeforeKit = null;
  }
  rollPanel.setVisible(next === "song");
  // (The song plays on in the other views — a material can be shaped against it; a recording stops: the keys belong to the view.)
  if (next !== "song" && rollPanel.isRecording) rollPanel.pause();
  keysAway = next === "mix";
  rollPanel.setMixVisible(next === "mix");
  showPinned();
  // (A material preview does not follow into the other views.)
  if (next !== "material") client.stopPreview();
  else {
    client.stopPreview();
    editor.draw();
  }
  if (next === "material") {
    // (The song's tempo may have changed: the length in beats follows it.)
    if (material) refreshExport();
    editor.draw();
  }
  window.scrollTo({ top: 0 });
}

// The play controls follow the page's scroll. The song's bar is in every view (design.md 67); the 素材 view has
// the material's own under it (▶, 元の音 | 仕上がり, the time), each named there so the two ▶ are told apart.
const materialTransport = el("div", { className: "sticky-transport material-transport axis-material" }, [
  el("div", { className: "row tight transport" }, [el("span", { className: "fine bar-name", textContent: "素材" }), playButton, modeToggle, seekClock]),
]);
const workspace = el("main", { className: "workspace", hidden: true }, [viewTabs, rollPanel.transport, guide, materialTransport, materialPanel, tunePanel, kitPanel, keysPanel, rollPanel.element, rollPanel.mixElement, fxPanel, exportPanel, detailsPanel]);
// (The material's bar stays under the song's while the page scrolls: it is told how tall that one is.)
new ResizeObserver(() => workspace.style.setProperty("--song-bar", `${Math.round(rollPanel.transport.getBoundingClientRect().height)}px`)).observe(rollPanel.transport);
fxPanel.before(fxHome);
setView(view);

document.getElementById("app")!.append(
  el("header", { className: "top" }, [el("h1", { textContent: "EasySampler" }), el("div", { className: "row" }, [volumeControl, projectButton, saveState, rePickButton, openButton, pianoButton, libraryButton, guideButton])]),
  fileInput,
  projectDialog,
  libraryDialog,
  status,
  emptyState,
  pickerPanel,
  workspace,
);

// ---------------------------------------------------------------- cuts

/** Another cut of the material: its settings from `base` (the cut it was made from). */
function cutFromAnalysis(m: Markers, name: string, base: InstrumentParams): Cut {
  return cutFor(material?.analysis.track ?? null, m, name, base, "", false);
}

/**
 * A cut set up from an analysis. Pitched: from `hint`'s starting point when given (the built-in piano: 減衰), a short
 * material (hardly anything steady to hold) as 移調 with the voiceless following, otherwise `base` as it is.
 * Unpitched or forced: 移調 at the speed of the key (速度連動), from its own pitch (C4 when there is none).
 */
function cutFor(track: PitchTrack | null, m: Markers, name: string, base: InstrumentParams, hint: PresetId | "", forceOneShot: boolean): Cut {
  const root = track ? (material && material.analysis.track === track ? rootFor(material, m) : rootForMarkers(track, m)) : null;
  const p = structuredClone(base);
  if (root && !forceOneShot) {
    p.root = root.midi;
    p.rootMode = "auto";
    const start = hint ? hint : isShortMaterial(m) ? "short" : "";
    if (start) Object.assign(p, PRESETS.find((x) => x.id === start)!.apply(p));
  } else {
    p.root = root?.midi ?? 60;
    p.rootMode = root ? "auto" : "manual";
    Object.assign(p, oneShotParams(p), { transposeOnly: true });
  }
  // The starting point may play another part of the material (移調 plays it to the end): the root is read over that.
  const played = track && p.rootMode === "auto" ? (material && material.analysis.track === track ? rootFor(material, m, p) : rootForMarkers(track, m, p)) : null;
  if (played) p.root = played.midi;
  return { id: newCutId(), name, markers: m, params: p, note: Math.max(24, Math.min(96, Math.round(p.root))), noteMode: "auto", detectedRoot: (played ?? root)?.midi ?? null };
}

/** A clip with less than this much steady sustain is "short": a shout or a word, not a note to stretch. */
const SHORT_SUSTAIN_SEC = 0.2;
function isShortMaterial(m: Markers): boolean {
  return m.sustainEnd - m.sustainStart < SHORT_SUSTAIN_SEC || m.rangeEnd - m.rangeStart < 0.5;
}

/** The starting point the next new material's first cut takes (the built-in piano asks for "decay"). */
let nextPresetHint: PresetId | "" = "";

/** One cut from the analysis, as on a fresh load. */
function freshCuts(id?: string): void {
  if (!material) return;
  const hint = nextPresetHint;
  nextPresetHint = "";
  cuts = [cutFor(material.analysis.track, material.analysis.markers, "音源 1", DEFAULT_PARAMS, hint, false)];
  if (id) cuts[0].id = id;
  current = 0;
}

/** Copies the current cut's unpacked state back into cuts[current]. */
function syncCut(): void {
  const cut = cuts[current];
  if (!cut || !markers) return;
  cut.markers = markers;
  cut.params = params;
  cut.note = note;
  cut.noteMode = noteMode;
}

/** Unpacks cuts[current] into the working state and the screen. */
function applyCurrentCut(): void {
  const cut = cuts[current];
  if (!cut) return;
  decayCustomOpen = false;
  markers = cut.markers;
  params = cut.params;
  note = cut.note;
  noteMode = cut.noteMode;
  rebuildCutSelect();
  cutName.value = cut.name;
  removeCutButton.disabled = cuts.length < 2;
  refreshControls();
  sendInstrument();
}

function rebuildCutSelect(): void {
  cutSelect.replaceChildren(...cuts.map((c, i) => el("option", { value: String(i), textContent: `${i + 1}. ${c.name}` })));
  cutSelect.value = String(current);
  // (The list of materials names this one by its cuts' names — design.md 77.)
  const option = material ? [...materialSelect.options].find((o) => o.value === material!.id) : undefined;
  if (option && material) option.textContent = materialLabel(material.name, cuts);
  // One cut: nothing to choose yet (its name can still be changed).
  const single = cuts.length < 2;
  for (const node of [cutSelect, dupCutButton, removeCutButton]) node.hidden = single;
  batchButton.hidden = single;
}

function selectCut(index: number): void {
  if (index === current || !cuts[index]) return;
  syncCut();
  current = index;
  applyCurrentCut();
}

/** A new cut: a copy of this one, or the next stretch of the material (same length, markers suggested afresh). */
function addCut(how: "copy" | "next"): void {
  if (!material || !markers) return;
  syncCut();
  const duration = material.analysis.durationSec;
  let cut: Cut;
  if (how === "copy") {
    cut = { ...structuredClone(cuts[current]), id: newCutId(), name: `${cuts[current].name} のコピー` };
  } else {
    const length = Math.max(0.05, markers.rangeEnd - markers.rangeStart);
    let from = markers.rangeEnd;
    if (duration - from < 0.05) from = Math.max(0, duration - length); // at the end already: overlap instead
    const to = Math.min(duration, from + length);
    cut = cutFromAnalysis(suggestMarkersWithin(material.analysis.track, from, to), `音源 ${cuts.length + 1}`, params);
  }
  cuts.splice(current + 1, 0, cut);
  current++;
  applyCurrentCut();
  defineMaterialCuts();
}

function removeCut(): void {
  if (cuts.length < 2) return;
  const gone = cuts[current];
  const users = material && gone ? rollPanel.tracksUsing(instrumentId(material.id, gone.id)) : [];
  cuts.splice(current, 1);
  current = Math.min(current, cuts.length - 1);
  applyCurrentCut();
  if (material && gone) client.dropInstrument(instrumentId(material.id, gone.id));
  defineMaterialCuts();
  status.textContent = `音源「${gone.name}」を削除しました。${users.length ? `鳴らしていたトラック(${users.join("、")})は鳴りません。` : ""}「元に戻す」で戻せます。`;
}

// ---------------------------------------------------------------- state → screen

function sendInstrument(): void {
  if (!markers) return;
  built = null;
  if (material && cuts[current]) {
    const id = instrumentId(material.id, cuts[current].id);
    client.defineInstrument(id, material.id, markers, params, exportLengthSec(exportSettings));
    client.setHold(exportLengthSec(exportSettings));
    routeKeyboard();
    refreshInstruments();
  }
  rootLabel.textContent = pitchLabel(params.root);
  rootSource.textContent = params.rootMode === "auto" ? "(自動判定)" : "(手動)";
  refreshRootOff();
  refreshExport();
  if (!playing) setPreviewMode(previewMode);
}

/** The note and export settings → the note row, the length row, the file name, the help, the editor's target line. */
function refreshExport(): void {
  // The length's beats are the song's (its starting BPM); the keyboard's "stretch" sustain fills that length.
  exportSettings.bpm = Math.max(20, Math.min(400, rollPanel.bpm));
  client.setHold(exportLengthSec(exportSettings));
  refreshInstruments();
  refreshCutUsage();
  refreshMakeMode();
  if (noteMode === "auto") note = Math.max(24, Math.min(96, Math.round(params.root)));
  noteSelect.value = String(note);
  noteAutoButton.hidden = noteMode === "auto";
  // On a phone the two octaves shown follow the note, so its ● is never off the edge.
  if (SMALL_SCREEN && (note < piano.low || note > piano.high)) {
    const span = piano.high - piano.low;
    const low = Math.max(24, Math.min(96 - span, Math.floor(note / 12) * 12 - 12));
    piano.setRange(low, low + span);
  }
  const shift = note - params.root;
  noteShift.textContent = `判定から ${shift >= 0 ? "+" : "−"}${Math.abs(shift).toFixed(2)} 半音`;
  noteShift.classList.toggle("warn", Math.abs(shift) > 7);

  beatsInput.value = String(exportSettings.beats);
  lengthBpm.textContent = `(曲の ${exportSettings.bpm} BPM で)`;
  secondsInput.value = String(exportSettings.seconds);
  lengthBeats.checked = exportSettings.lengthMode === "beats";
  lengthSeconds.checked = exportSettings.lengthMode === "seconds";
  const oneShot = params.sustainMode === "none";
  const held = exportLengthSec(exportSettings);
  const wavetable = exportSettings.format === "wavetable" && !oneShot;
  // (A one-shot plays its own length: the held length is not there.)
  lengthBlock.hidden = oneShot;
  lengthBlock.classList.toggle("disabled", wavetable);
  lengthResult.textContent = oneShot
    ? "伸ばさない作り方: 素材の長さのまま"
    : wavetable
      ? "ウェーブテーブル: 長さは使いません(鍵盤では使われます)"
      : exportSettings.format === "single"
        ? `= ${held.toFixed(2)} 秒`
        : `= ${held.toFixed(2)} 秒(ループ用に最低 2 秒は作ります)`;

  formatSelect.value = exportSettings.format;
  formatNote.textContent = FORMATS.find((f) => f.id === exportSettings.format)!.note;
  destinationSelect.value = exportSettings.destination;
  destinationHelp.textContent = (formatNotice ? `${formatNotice} ` : "") + DESTINATIONS.find((d) => d.id === exportSettings.destination)!.help(pitchLabel(note), exportSettings.format);
  fileNameLabel.textContent = material ? currentFileName() : "";
  exportStatus.textContent = "";
  built = null;

  // (A fade set in beats: as long as the song's tempo makes it.)
  const ampNow = ampAt(params.amp, exportSettings.bpm);
  for (const refresh of fadeRefreshers) refresh();
  refreshVolumeSummary();
  if (markers) {
    const flatten = params.transposeOnly ? 0 : params.flatten;
    editor.setParts(playedParts(params));
    editor.setPitchless(!!params.force && params.force.mode !== "off" && params.force.amount > 0);
    editor.setDetectedRoot(cuts[current]?.detectedRoot ?? null);
    editor.setState(markers, params.root, flatten, note, !params.transposeOnly && params.keepHeadContour && makeModeOf(params) === "hold");
    refreshFadeGrips();
    editor.setLayout(
      outputLayout(markers, params, held),
      params.wobble.vibratoCents > 0 ? { depthCents: params.wobble.vibratoCents, rateHz: params.wobble.vibratoHz, delaySec: params.wobble.vibratoDelaySec } : null,
      {
        attackSec: ampNow.attack,
        decaySec: ampNow.decay,
        sustain: ampNow.sustain,
        // A held note's file ends on the release (never shorter than the fade); a one-shot's fade runs out with the material.
        fadeOutSec: isHeld(makeModeOf(params)) ? Math.max(ampNow.release, ampNow.fadeOut) : ampNow.fadeOut,
      },
    );
  }
  refreshFixBar();
  // The ● is the detected pitch: the key the material plays at as it is (the 試聴の高さ is the preview's own).
  piano.setRoot(params.root);
  syncCut();
  scheduleSave();
}

function baseNameFor(cut: Cut): string {
  if (!material) return "material";
  const base = safeBaseName(stripExtension(material.name));
  return cuts.length > 1 ? `${base}_${cut.name}` : base;
}

function currentFileName(): string {
  const cut = cuts[current];
  if (!material || !cut) return "";
  const base = safeBaseName(baseNameFor(cut));
  // (The working state, not the cut's copy, which is only synced on save.)
  if (params.sustainMode === "none" || exportSettings.format === "single") return exportFileName(base, note, exportSettings, params.sustainMode === "none");
  if (exportSettings.format === "loop") return `${base}_${pitchLabel(note).replace("#", "s")}_loop.wav`;
  if (exportSettings.format === "wavetable") return `${base}_wavetable.wav`;
  return `${base}${exportSettings.destination === "decent" ? ".dslibrary" : ".zip"}`;
}

// ---------------------------------------------------------------- building & delivering

function exportSource(): PreparedSource {
  const rate = destinationRate(exportSettings.destination) ?? material!.sampleRate;
  let source = material!.exportSources.get(rate);
  if (!source) {
    source = prepareSource(material!.channels, material!.analysis, rate);
    material!.exportSources.set(rate, source);
  }
  return source;
}

function inputFor(cut: Cut, source: PreparedSource): BuildInput {
  return { baseName: baseNameFor(cut), source, cut, settings: exportSettings };
}

const yieldToScreen = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** What the current cut's file depends on; null without a material. */
function currentKey(): string | null {
  if (!material || !cuts[current]) return null;
  syncCut();
  return JSON.stringify([cuts[current], exportSettings, exportSource().sampleRate]);
}

/** Builds the current cut's file (cached until something changes). */
async function buildCurrent(quiet = false): Promise<Built | null> {
  if (!material || !cuts[current] || building) return built?.result ?? null;
  const key = currentKey()!;
  if (built?.key === key) return built.result;
  const source = exportSource();
  building = true;
  try {
    const result = await buildOne(inputFor(cuts[current], source), async (done, total) => {
      if (total > 1 && !quiet) {
        exportStatus.textContent = `作成中… ${done} / ${total}`;
        await yieldToScreen();
      }
    });
    built = { key, result: forDestination(result) };
    return built.result;
  } finally {
    building = false;
  }
}

/** Decent Sampler takes the instrument folder as a zip called .dslibrary (on an iPhone that is the only way in). */
function forDestination(result: Built): Built {
  if (exportSettings.destination === "decent" && result.fileName.endsWith(".zip")) return { ...result, fileName: result.fileName.replace(/\.zip$/, ".dslibrary") };
  return result;
}

let prebuildTimer = 0;
/** Where the share sheet is the way out, the current file is made ahead, in a quiet moment: then a tap on 共有 opens the sheet at once. */
function schedulePrebuild(): void {
  if (!SHARE_ONLY || !canShareFiles()) return;
  clearTimeout(prebuildTimer);
  prebuildTimer = window.setTimeout(() => {
    if (material && !building && !playing && !rollPanel.playing) void buildCurrent(true).catch(() => {});
  }, 1500);
}

let builtAll: { key: string; result: Built } | null = null;
function allKey(): string {
  syncCut();
  return JSON.stringify(["all", material!.name, cuts, exportSettings, exportSource().sampleRate]);
}

async function buildAll(): Promise<Built | null> {
  if (!material || building) return null;
  const key = allKey();
  if (builtAll?.key === key) return builtAll.result;
  const source = exportSource();
  building = true;
  try {
    const result = await buildBatch(
      cuts.map((cut) => inputFor(cut, source)),
      serializeSettings(settingsBody()),
      material.name,
      async (done, total) => {
        exportStatus.textContent = `作成中… ${done} / ${total}`;
        await yieldToScreen();
      },
    );
    builtAll = { key, result };
    return result;
  } finally {
    building = false;
  }
}

/** What is playing right now, for the playhead: the result (output time) or the original (display time, offset by where the range starts). */
let playing: { kind: "result" } | { kind: "original" } | null = null;
let playheadFrame = 0;

function trackPlayhead(): void {
  cancelAnimationFrame(playheadFrame);
  const step = () => {
    const pos = client.previewPosition();
    if (pos === null || !playing) {
      editor.setPlayhead(null);
      return;
    }
    editor.setPlayhead(playing.kind === "result" ? { kind: "output", sec: pos } : { kind: "display", sec: bufferToDisplay(pos) });
    cue = pos;
    showSeek(pos);
    playheadFrame = requestAnimationFrame(step);
  };
  playheadFrame = requestAnimationFrame(step);
}

function showPlaying(): void {
  playButton.textContent = playing ? "■" : "▶";
  playButton.classList.toggle("playing", playing !== null);
}

/** The result from the head: the file as it will be written (a multisample's centre zone, a wavetable's sweep). */
async function listen(): Promise<void> {
  if (playing?.kind === "result") {
    client.stopPreview();
    return;
  }
  rollPanel.stop();
  const result = await buildCurrent();
  if (!result) return;
  exportStatus.textContent = exportSettings.format === "multisample" ? `試聴: 中央の音(${pitchLabel(note)})` : "";
  setPreviewMode("result");
  setSeekLength(result.preview.channels[0].length / result.preview.sampleRate);
  playStartCue = cue;
  playing = { kind: "result" };
  showPlaying();
  client.playBuffer(result.preview.channels, result.preview.sampleRate, cue);
  trackPlayhead();
}

/** The stretches of the material the original preview plays, in order: the range minus the removed stretches and the parts switched off. */
function originalPieces(): { from: number; to: number }[] {
  if (!markers) return [];
  const removed = normalizeRemoved([...(markers.removed ?? []), ...hiddenPartsOf(markers, params)], markers.rangeStart, markers.rangeEnd);
  const pieces: { from: number; to: number }[] = [];
  let at = markers.rangeStart;
  for (const r of removed) {
    if (r.start > at) pieces.push({ from: at, to: r.start });
    at = Math.max(at, r.end);
  }
  if (markers.rangeEnd > at) pieces.push({ from: at, to: markers.rangeEnd });
  return pieces;
}

/** Seconds into the original preview's buffer → display time on the editor. */
function bufferToDisplay(sec: number): number {
  let buf = 0;
  const pieces = originalPieces();
  for (const p of pieces) {
    const len = p.to - p.from;
    if (sec < buf + len) return editor.disp(p.from + (sec - buf));
    buf += len;
  }
  const last = pieces.at(-1);
  return last ? editor.disp(last.to) : 0;
}

/** Display time on the editor → seconds into the original preview's buffer (a gap lands on what follows it). */
function displayToBuffer(displaySec: number): number {
  const t = editor.src(displaySec);
  let buf = 0;
  for (const p of originalPieces()) {
    if (t < p.from) return buf;
    if (t < p.to) return buf + (t - p.from);
    buf += p.to - p.from;
  }
  return buf;
}

/** The material from the head, as recorded, within the range and minus the removed stretches and the parts switched off (a short crossfade at each seam). */
async function playOriginal(): Promise<void> {
  if (playing?.kind === "original") {
    client.stopPreview();
    return;
  }
  if (!material || !markers) return;
  rollPanel.stop();
  const rate = material.sampleRate;
  const pieces = originalPieces();
  const fade = Math.round(0.005 * rate);
  const total = pieces.reduce((n, p) => n + Math.round((p.to - p.from) * rate), 0);
  const out = material.channels.map(() => new Float32Array(total));
  let cursor = 0;
  for (const p of pieces) {
    const from = Math.round(p.from * rate);
    const length = Math.round((p.to - p.from) * rate);
    for (let c = 0; c < out.length; c++) {
      const src = material.channels[c];
      for (let i = 0; i < length; i++) {
        let v = src[from + i] ?? 0;
        if (i < fade) v *= i / fade;
        if (length - 1 - i < fade) v *= (length - 1 - i) / fade;
        out[c][cursor + i] += v;
      }
    }
    cursor += length;
  }
  setPreviewMode("original");
  setSeekLength(total / rate);
  playStartCue = cue;
  playing = { kind: "original" };
  showPlaying();
  client.playBuffer(out, rate, cue);
  trackPlayhead();
}

client.onPreviewEnd = () => {
  if (pickerPlaying) {
    stopPickerPlayback();
    if (pickerCue >= Number(pickerSeek.max) - 0.02) pickerCue = 0;
    showPickerSeek(pickerCue);
    return;
  }
  const was = playing;
  playing = null;
  showPlaying();
  cancelAnimationFrame(playheadFrame);
  cue = playStartCue;
  showSeek(cue);
  // Where the next ▶ starts, as a still playhead.
  if (was && cue > 0) editor.setPlayhead(was.kind === "result" ? { kind: "output", sec: cue } : { kind: "display", sec: bufferToDisplay(cue) });
  else editor.setPlayhead(null);
};

// Space plays / stops the last preview (仕上がり to begin with); Shift + Space the original. A song playing stops.
window.addEventListener("keydown", (event) => {
  if (event.code !== "Space" || isTypingTarget(event.target) || event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
  // Picking a stretch of a long clip (whatever else is loaded): Space plays / stops the selection.
  if (!pickerPanel.hidden && pickerClip) {
    event.preventDefault();
    pickerListen.click();
    return;
  }
  // (The song plays with no material open too. In the 素材 view Space is the material's ▶, and stops a song playing.)
  if (songSide() || view === "kit" || rollPanel.playing) {
    event.preventDefault();
    rollPanel.toggle();
    return;
  }
  if (!material) return;
  event.preventDefault();
  if (playing) {
    client.stopPreview();
    return;
  }
  if (event.shiftKey) setPreviewMode("original");
  void togglePreview();
});

async function deliver(how: "share" | "download", all: boolean): Promise<void> {
  try {
    // The share sheet opens only on the tap itself: a file already made goes to it without any wait in between.
    const ready = all ? (material && builtAll?.key === allKey() ? builtAll.result : null) : built && built.key === currentKey() ? built.result : null;
    const result = ready ?? (all ? await buildAll() : await buildCurrent());
    if (!result) return;
    if (how === "share") {
      try {
        const outcome = await shareFile(result.blob, result.fileName, result.fileName);
        exportStatus.textContent = outcome === "shared" ? `共有しました: ${result.summary}` : "";
        return;
      } catch (error) {
        // A long build used the tap up (iPhone); the file is kept, so the next tap shares it at once.
        if (error instanceof DOMException && error.name === "NotAllowedError") {
          exportStatus.textContent = "できました。もう一度「共有」を押すと共有シートが開きます。";
          return;
        }
        if (IOS && STANDALONE) {
          exportStatus.textContent = `共有できませんでした(${error instanceof Error ? error.message : error})`;
          return;
        }
        exportStatus.textContent = `共有できなかったので保存します(${error instanceof Error ? error.message : error})`;
      }
    }
    downloadFile(result.blob, result.fileName);
    exportStatus.textContent = `保存しました: ${result.summary}`;
  } catch (error) {
    exportStatus.textContent = `書き出せませんでした: ${error instanceof Error ? error.message : error}`;
  }
}

// ---------------------------------------------------------------- settings (per material, and as JSON)

function settingsBody(): Omit<SettingsFile, "app" | "version" | "savedAt"> {
  syncCut();
  return {
    material: { name: material!.name, durationSec: material!.analysis.durationSec, sampleRate: material!.sampleRate, channels: material!.channels.length },
    export: exportSettings,
    cuts: cuts.map(({ id, name, markers: m, params: p, note: n, noteMode: mode }) => ({ id, name, markers: m, params: p, note: n, noteMode: mode })),
    currentCut: current,
    corrections: material!.corrections,
    pitchRange: material!.pitchRange ?? undefined,
  };
}

// ---------------------------------------------------------------- hand corrections → a new analysis

/** Adds a correction over the selection; the selection stays, so another button can follow on the same stretch. */
async function addCorrection(c: PitchCorrection): Promise<void> {
  if (!material) return;
  await setCorrections([...material.corrections, c]);
}

/**
 * Re-applies the corrections to the original analysis, finds the pitch marks
 * again from the corrected track (in the Worker), and swaps the sources the
 * engine and the export use. Cuts whose root is automatic follow.
 */
async function setCorrections(corrections: PitchCorrection[]): Promise<void> {
  if (!material) return;
  const target = material;
  target.corrections = corrections;
  fixStatus.textContent = corrections.length ? "手直しを反映しています…" : "判定を元に戻しています…";
  try {
    const track = applyCorrections(target.original.track, corrections);
    const { analysis, source } = await client.analyze(target.channels, target.sampleRate, undefined, track);
    if (material !== target) return; // another material was opened meanwhile
    // Keep the original's root/markers fields where they mean "fresh suggestion"; the track and marks are the corrected ones.
    target.analysis = analysis;
    target.source = source;
    target.exportSources = new Map([[source.sampleRate, source]]);
    client.setSource(source, target.id);
    checkEngineRate(target.id);
    editor.setMaterial({ mono: target.mono, sampleRate: target.sampleRate, track: analysis.track });
    editor.setSelection(selection);
    for (const cut of cuts) {
      const root = rootFor(target, cut.markers, cut.params);
      cut.detectedRoot = root?.midi ?? null;
      if (cut.params.rootMode === "auto" && root) cut.params = { ...cut.params, root: root.midi };
    }
    applyCurrentCut();
    refreshFixBar();
    fixStatus.textContent = corrections.length ? `手直し ${corrections.length} 件を反映しました。判定 ${pitchLabel(params.root)}。` : "判定を元に戻しました。";
  } catch (error) {
    fixStatus.textContent = `手直しを反映できませんでした: ${error instanceof Error ? error.message : error}`;
  }
}

// ---------------------------------------------------------------- undo / redo
//
// The settings (cuts, markers, params, export settings, corrections) are a
// small JSON snapshot already; every settled change — a drag let go, a
// slider at rest, a button — is one step. Restoring goes through
// applySettings, the same path a loaded file takes.

const HISTORY_MAX = 100;
let history: string[] = [];
let historyIndex = -1;
let restoring = false;
function refreshHistoryButtons(): void {
  undoButton.disabled = historyIndex <= 0;
  redoButton.disabled = historyIndex >= history.length - 1;
}
function recordHistory(json: string): void {
  if (restoring) return;
  if (history[historyIndex] === json) return;
  history = history.slice(0, historyIndex + 1);
  history.push(json);
  if (history.length > HISTORY_MAX) history.shift();
  historyIndex = history.length - 1;
  refreshHistoryButtons();
}
function resetHistory(): void {
  history = [];
  historyIndex = -1;
  refreshHistoryButtons();
}
function restoreHistory(index: number): void {
  const json = history[index];
  if (!material || json === undefined) return;
  const file = parseSettings(json);
  if (!file) return;
  historyIndex = index;
  restoring = true;
  try {
    applySettings(file);
    // (All of them: one that had been removed is back.)
    defineMaterialCuts();
  } finally {
    restoring = false;
  }
  refreshHistoryButtons();
}
function undo(): void {
  if (historyIndex > 0) restoreHistory(historyIndex - 1);
}
function redo(): void {
  if (historyIndex < history.length - 1) restoreHistory(historyIndex + 1);
}
window.addEventListener("keydown", (event) => {
  if (isTypingTarget(event.target) || !(event.ctrlKey || event.metaKey) || event.altKey) return;
  if (view === "kit") return;
  const key = event.key.toLowerCase();
  if (key === "z" && !event.shiftKey) {
    event.preventDefault();
    if (songSide()) rollPanel.undo();
    else undo();
  } else if (key === "y" || (key === "z" && event.shiftKey)) {
    event.preventDefault();
    if (songSide()) rollPanel.redo();
    else redo();
  }
});

let saveTimer = 0;
function saveNow(): void {
  if (!material) return;
  const json = serializeSettings(settingsBody());
  void keep(`settings:${material.id}`, json);
  recordHistory(json);
}
function scheduleSave(): void {
  if (!material) return;
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    saveTimer = 0;
    saveNow();
  }, 400);
  schedulePrebuild();
}
/** Leaving, or going to the background (which on a phone may be the end of the page): a pending save goes out now. */
function flushSave(): void {
  if (!saveTimer) return;
  clearTimeout(saveTimer);
  saveTimer = 0;
  saveNow();
}
window.addEventListener("pagehide", () => {
  flushSave();
  void rollPanel.flush();
});
document.addEventListener("visibilitychange", () => {
  // (A phone may end a page in the background without pagehide: what waits to be saved goes now.)
  if (document.visibilityState === "hidden") {
    flushSave();
    void rollPanel.flush();
  }
});

/** Puts a settings file into effect for the loaded material. */
function applySettings(file: SettingsFile, analysed = false): void {
  if (!material) return;
  const duration = material.analysis.durationSec;
  cuts = file.cuts.map((c) => {
    const m = clampMarkers({ ...c.markers, rangeEnd: Math.min(c.markers.rangeEnd, duration) });
    // A saved root is kept as saved, automatic or not: the detection may read it differently now (design.md 62), and
    // a song must not change by being opened. 「自動判定の値に戻す」 takes the detection's.
    const detected = rootFor(material!, m, c.params);
    return { ...c, markers: m, params: { ...c.params, maxVoices: DEFAULT_PARAMS.maxVoices }, detectedRoot: detected?.midi ?? null };
  });
  current = file.currentCut;
  exportSettings = file.export;
  applyCurrentCut();
  if (analysed) {
    refreshFixBar();
    return;
  }
  const range = file.pitchRange ?? null;
  const currentRange = material.pitchRange;
  if ((range?.low ?? 0) !== (currentRange?.low ?? 0) || (range?.high ?? 0) !== (currentRange?.high ?? 0)) {
    material.corrections = file.corrections;
    void setPitchRange(range);
  } else if (file.corrections.length || material.corrections.length) void setCorrections(file.corrections);
  else refreshFixBar();
}

// ---------------------------------------------------------------- loading

/** The media's length from its header alone (nothing decoded); null where the browser cannot tell. */
async function mediaDuration(file: File): Promise<number | null> {
  const url = URL.createObjectURL(file);
  const media = document.createElement(file.type.startsWith("video/") ? "video" : "audio");
  media.preload = "metadata";
  try {
    return await new Promise<number | null>((resolve) => {
      media.addEventListener("loadedmetadata", () => resolve(Number.isFinite(media.duration) ? media.duration : null), { once: true });
      media.addEventListener("error", () => resolve(null), { once: true });
      setTimeout(() => resolve(null), 3000);
      media.src = url;
    });
  } finally {
    media.removeAttribute("src");
    media.load();
    URL.revokeObjectURL(url);
  }
}

class TooLongError extends Error {}

let decodeContext: OfflineAudioContext | null = null;

async function decode(file: File): Promise<{ channels: Float32Array[]; sampleRate: number; truncated: boolean }> {
  const duration = await mediaDuration(file);
  if (duration !== null && duration > DECODE_REFUSE_SEC) {
    throw new TooLongError(`「${file.name}」は ${clock(duration)} あります。${IOS ? "iPhone / iPad では 5 分" : "30 分"}までのファイルを読み込めます。使う部分を先に切り出してください。`);
  }
  const bytes = await file.arrayBuffer();
  // An offline context decodes without needing a user gesture (one is enough for all the files).
  decodeContext ??= new OfflineAudioContext(1, 1, 44100);
  const buffer = await decodeContext.decodeAudioData(bytes);
  const frames = Math.min(buffer.length, Math.round(MAX_DECODE_SEC * buffer.sampleRate));
  const truncated = frames < buffer.length;
  // (No copy unless it is cut: a long file's samples are large.)
  const channels = [...Array(Math.min(2, buffer.numberOfChannels)).keys()].map((c) => (truncated ? buffer.getChannelData(c).slice(0, frames) : buffer.getChannelData(c)));
  return { channels, sampleRate: buffer.sampleRate, truncated };
}

/** What to say when a file would not decode: the formats this device can read. */
function formatHint(file: File): string {
  const ext = file.name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "";
  if (IOS && ["ogg", "oga", "opus", "webm", "mkv", "wma"].includes(ext)) return `iPhone / iPad は ${ext} を読み込めません。mp3 / m4a / wav / mp4 / mov に変換してください`;
  return "対応していない形式かもしれません。mp3 / wav / m4a / mp4 などで試してください";
}

/** The editor's material goes back to the library, its settings as they are now. */
function stashMaterial(): void {
  if (!material) return;
  flushSave();
  const entry = library.get(material.id);
  if (entry) entry.settings = parseSettings(serializeSettings(settingsBody()));
}

/** Every cut of the editor's material, as instruments the tracks can play. */
function defineMaterialCuts(): void {
  if (!material) return;
  syncCut();
  for (const cut of cuts) client.defineInstrument(instrumentId(material.id, cut.id), material.id, cut.markers, cut.params, exportLengthSec(exportSettings));
  refreshInstruments();
}

/** A cut by its instrument id: its material, its settings as they are now, and its material's export settings. */
function findCut(id: string): { material: Material; cut: CutSettings; exportOf: ExportSettings } | null {
  const [materialId, cutId] = id.split("/");
  const entry = library.get(materialId);
  if (!entry) return null;
  const editing = material?.id === materialId;
  if (editing) syncCut();
  const cut = (editing ? cuts : (entry.settings?.cuts ?? [])).find((c) => c.id === cutId);
  if (!cut) return null;
  return { material: entry.material, cut, exportOf: editing ? exportSettings : (entry.settings?.export ?? DEFAULT_EXPORT) };
}

// ---------------------------------------------------------------- the song as a file (design.md 13, phase 3)

/** The song's tracks as the offline render takes them (only one track, for a stem). */
/**
 * The loop range's notes (seconds from its start), given twice in a row: the second pass is the seamless loop.
 * A note already sounding at the range's start (begun before it) starts there, for what is left of it.
 */
function loopNotes(notes: ReturnType<typeof toSeqNotes>, startSec: number, lengthSec: number): ReturnType<typeof toSeqNotes> {
  const inside = notes
    .map((n) => (n.start < startSec - 1e-9 && n.end > startSec + 0.01 ? { ...n, start: startSec } : n))
    .filter((n) => n.start >= startSec - 1e-9 && n.start < startSec + lengthSec - 1e-9)
    .map((n) => ({ ...n, start: n.start - startSec, end: Math.min(n.end, startSec + lengthSec) - startSec }));
  return [...inside, ...inside.map((n) => ({ ...n, start: n.start + lengthSec, end: n.end + lengthSec }))];
}

/** A line over the loop range, as `loopNotes` gives the notes: from the range's start, twice in a row. */
function loopLine(points: AutoPoint[], startSec: number, lengthSec: number): AutoPoint[] {
  if (!points.length) return points;
  const inside = points.filter((q) => q.sec > startSec && q.sec < startSec + lengthSec).map((q) => ({ sec: q.sec - startSec, value: q.value }));
  const once = [{ sec: 0, value: autoValue(points, startSec, 1) }, ...inside, { sec: lengthSec - 1e-6, value: autoValue(points, startSec + lengthSec, 1) }];
  return [...once, ...once.map((q) => ({ sec: q.sec + lengthSec, value: q.value }))];
}

/** A line as the render takes it (seconds; over the loop range, if one is given). */
function renderLine(points: ReturnType<typeof rollPanel.snapshot>["masterAuto"], tempo: Tempo, range: { startSec: number; lengthSec: number } | null): AutoPoint[] {
  const sec = autoToSec(points, tempo);
  return range ? loopLine(sec, range.startSec, range.lengthSec) : sec;
}

function songTracks(project: ReturnType<typeof rollPanel.snapshot>, only: string | null, range: { startSec: number; lengthSec: number } | null = null): RenderTrack[] {
  rebuildKit();
  const kit = rollPanel.kitSpec();
  const out: RenderTrack[] = [];
  // A stem: its track, and (unheard) the tracks its sidechain listens to, and theirs in turn — so it ducks as in the mix.
  const keys = new Set<string>();
  if (only !== null) {
    const follow = (id: string) => {
      const src = project.tracks.find((x) => x.id === id)?.fx.duck;
      if (src?.on && src.source === "kick") {
        // (Ducking to the kick: the drum tracks come along, unheard, for their kick notes.)
        for (const d of project.tracks) if (d.kind === "drum") keys.add(d.id);
      } else if (src?.on && src.source !== "beat" && !keys.has(src.source)) {
        keys.add(src.source);
        follow(src.source);
      }
    };
    follow(only);
  }
  for (const t of project.tracks) {
    if (only !== null && t.id !== only && !keys.has(t.id)) continue;
    const mix = {
      // (How the track plays its cuts — or its clips — in place of their own settings.)
      ...playOf(t),
      fx: t.fx,
      gain: t.gain,
      pan: t.pan,
      mute: only === null ? t.mute : t.id !== only,
      solo: only === null ? soloOf(project, t) : false,
      volumeAuto: renderLine(t.volumeAuto, project, range),
      panAuto: renderLine(t.panAuto, project, range),
    };
    if (t.kind === "audio") {
      // Clips: their recordings (as the page has them). A loop range starting inside a clip starts it part-way.
      const seq = clipsToSeq(t.notes, project, t.crossfade);
      const clips = seq.clips.map(({ material, ...c }) => ({ ...c, channels: library.get(material)?.material.source.channels ?? longAudio.get(material)?.source.channels ?? null }));
      let notes = seq.notes;
      if (range) {
        notes = notes.map((n) => {
          if (!(n.start < range.startSec && n.end > range.startSec)) return n;
          clips[n.note] = { ...clips[n.note], fromSec: range.startSec - n.start };
          return { ...n, start: range.startSec };
        });
        notes = loopNotes(notes, range.startSec, range.lengthSec);
      }
      out.push({ id: t.id, instrument: null, clips, notes, ...mix });
      continue;
    }
    // (音階セット: no portamento — a slide cannot go from one recording to another.)
    const glide = t.instrument === CHOP ? 0 : t.glide;
    // (A drum track: without the notes of the kit's muted — or not soloed — instruments, as it plays on the page.)
    const all = toSeqNotes(t.kind === "melodic" ? withHarmony(t.notes, t.harmony, glide) : t.notes.filter((n) => kitHears(project.kit, n.pitch)), project, t.kind !== "drum" && glide > 0, t.kind === "melodic" ? seqExprOf(t) : undefined);
    const notes = range ? loopNotes(all, range.startSec, range.lengthSec) : all;
    if (t.kind === "drum") {
      // The kit: each key its sound (as the engine has it), or the plain drum sound.
      // (Only the keys its notes strike: a render carries its own copy of every hit it is given.)
      const struck = new Set(notes.map((n) => n.note));
      // (From the project's own kit: the automatic mixing renders snapshots whose kit differs from the page's.)
      out.push({ id: t.id, instrument: null, samples: kit.keys.map((_, key) => (struck.has(key) ? drumHits(project, key) : null)), drumKeys: kit.keys, notes, ...mix });
      continue;
    }
    // A part on the plain backing synth (簡易シンセ), as it plays on the page.
    if (t.instrument === BACKING) {
      out.push({ id: t.id, instrument: null, backing: true, synth: t.synth, notes, ...mix });
      continue;
    }
    const asRender = (found: NonNullable<ReturnType<typeof findCut>>) => ({ source: found.material.source, markers: found.cut.markers, params: { ...found.cut.params, maxVoices: Math.min(DEFAULT_PARAMS.maxVoices, client.voiceCap) }, hold: exportLengthSec(found.exportOf) });
    // 音階セット (design.md 71): its cuts (those still there), and what each note name plays.
    if (t.instrument === CHOP) {
      const ids = cutsOf(t).filter((id) => findCut(id));
      if (!ids.length) continue;
      const plays = chopPlays(t.chop.slots.map((id) => id !== null && ids.includes(id)), t.chop.fill).map((name) => (name < 0 ? -1 : ids.indexOf(t.chop.slots[name]!)));
      out.push({ id: t.id, instrument: null, chop: { parts: ids.map((id) => asRender(findCut(id)!)), plays }, notes, vibrato: longVibratoOf(t, project.bpm), bends: noteBendsOf(t), ...mix });
      continue;
    }
    const found = t.instrument ? findCut(t.instrument) : null;
    if (!found) continue;
    out.push({
      id: t.id,
      instrument: { source: found.material.source, markers: found.cut.markers, params: { ...found.cut.params, maxVoices: Math.min(DEFAULT_PARAMS.maxVoices, client.voiceCap) }, hold: exportLengthSec(found.exportOf) },
      notes,
      glide: t.glide,
      vibrato: longVibratoOf(t, project.bpm),
      bends: noteBendsOf(t),
      ...mix,
    });
  }
  return out;
}

/** A song file's name: the project's name and the time (e.g. 「新曲_20261028-1530」). */
function songFileStamp(): string {
  const d = new Date();
  const p = (x: number) => String(x).padStart(2, "0");
  return `${safeBaseName(currentProject()?.name ?? "プロジェクト")}_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

/** The last file made, kept so a second tap can share it at once (iPhone: the share sheet needs a fresh tap). */
let songBuilt: { key: string; blob: Blob; fileName: string; summary: string } | null = null;
/** One render-heavy job at a time: the export, and the automatic mixing's measurements. */
const renderLock = { busy: false };

async function exportSong(kind: "wav" | "stems" | "mid"): Promise<void> {
  const say = (text: string) => (rollPanel.exportStatus.textContent = text);
  if (renderLock.busy) {
    // (An export under way says how far it is in the same place, over this.)
    say("ほかの書き出しや計測の途中です。終わってからもう一度押してください。");
    return;
  }
  const project = rollPanel.snapshot();
  if (!project.tracks.some((t) => t.notes.length)) {
    say("書き出す音符がありません。");
    return;
  }
  const loopRange = kind === "mid" ? null : rollPanel.exportRange;
  const range = loopRange ? { startSec: beatsToSec(loopRange.start, project), lengthSec: beatsToSec(loopRange.end, project) - beatsToSec(loopRange.start, project) } : null;
  // The tempo map the synced effects follow (a loop range: from its start, twice over).
  const tempoMap = range
    ? (() => {
        const map = tempoMapSec(project);
        const at = (sec: number) => map.filter((q) => q.sec <= sec + 1e-9).pop()!.bpm;
        const inside = map.filter((q) => q.sec > range.startSec && q.sec < range.startSec + range.lengthSec).map((q) => ({ sec: q.sec - range.startSec, bpm: q.bpm }));
        const once = [{ sec: 0, bpm: at(range.startSec) }, ...inside];
        return [...once, ...once.map((q) => ({ sec: q.sec + range.lengthSec, bpm: q.bpm }))];
      })()
    : tempoMapSec(project);
  const stamp = songFileStamp() + (range ? "_loop" : "");
  const songInfo = { ISFT: "EasySampler" };
  const window = range ? { fromSec: range.lengthSec, lengthSec: range.lengthSec } : undefined;
  // (The kept second pass starts on the loop's start in the song's beats: the patterns line up as they play.)
  const beatOffset = loopRange ? loopRange.start - (loopRange.end - loopRange.start) : 0;
  const loudness = kind === "wav" ? rollPanel.exportLoudness : null;
  const key = JSON.stringify([kind, range, loudness, project, [...library.values()].map((e) => (e.material === material ? settingsBody() : e.settings))]);
  let built = songBuilt?.key === key ? songBuilt : null;
  if (!built) {
    renderLock.busy = true;
    rollPanel.stop();
    try {
      const rate = client.sampleRate;
      const progress = async (share: number) => {
        say(`作成中… ${Math.round(share * 100)}%`);
        await yieldToScreen();
      };
      if (kind === "mid") {
        const bytes = writeMidi(project);
        built = { key, blob: new Blob([bytes], { type: "audio/midi" }), fileName: `${stamp}.mid`, summary: `トラック ${project.tracks.length} 本、${project.bpm} BPM${project.tempos.length ? `(テンポ変更 ${project.tempos.length} か所)` : ""}` };
      } else if (kind === "wav") {
        say("作成中…");
        await yieldToScreen();
        // (Rendered off the page: it keeps answering while the WAV is made.)
        const song = await renderOff(
          { sampleRate: rate, bpm: project.bpm, tracks: songTracks(project, null, range), masterFx: project.masterFx, masterAuto: renderLine(project.masterAuto, project, range), room: roomOf(project), tempoMap, window, beatOffset, loudness: loudness ? { targetLufs: loudness.targetLufs, ceilingDb: -1 } : undefined },
          "song",
          (share) => {
            void progress(share);
            if (share >= 1 && loudness) say("音量を合わせています…");
          },
        );
        const fileName = `${stamp}.wav`;
        const m = song.matched;
        const signed = (db: number) => `${db >= 0 ? "+" : "−"}${Math.abs(db).toFixed(1)}`;
        const lowered = m
          ? `。${loudness!.label}: ${m.beforeLufs.toFixed(1)} → ${m.afterLufs.toFixed(1)} LUFS(${signed(m.gainDb)} dB、トゥルーピーク ${m.truePeakDb.toFixed(1)} dBTP)`
          : song.gain < 1
            ? `。音割れしないよう全体を ${(20 * Math.log10(song.gain)).toFixed(1)} dB 下げました`
            : "";
        built = { key, blob: new Blob([encodeWavBytes(song.channels, song.sampleRate, songInfo, undefined, { bits: 24 })], { type: "audio/wav" }), fileName, summary: `${(song.channels[0].length / song.sampleRate).toFixed(1)} 秒、${song.sampleRate / 1000} kHz / 24bit${lowered}` };
      } else {
        // Every stem from 0, at one gain and one length: laid side by side they add up to the mix (without the master).
        const rendered: { name: string; channels: [Float32Array, Float32Array] }[] = [];
        const used = new Set<string>();
        // (A track the mix silences — muted, or another soloed — is left out, as it is left out of the song.)
        const soloing = project.tracks.some((t) => soloOf(project, t));
        const withNotes = project.tracks.filter((t) => t.notes.length && !t.mute && (!soloing || soloOf(project, t)));
        const silenced = project.tracks.filter((t) => t.notes.length).length - withNotes.length;
        for (let i = 0; i < withNotes.length; i++) {
          const t = withNotes[i];
          const tracks = songTracks(project, t.id, range);
          if (!tracks.length) continue;
          const until = window ? undefined : songEnd({ sampleRate: rate, bpm: project.bpm, tracks: songTracks(project, null, range), room: roomOf(project) });
          say(`作成中… ${i + 1} / ${withNotes.length}(${t.name})`);
          const song = await renderOff({ sampleRate: rate, bpm: project.bpm, tracks, masterFx: null, room: roomOf(project), tempoMap, window, beatOffset, until, raw: true }, "song", (share) =>
            say(`作成中… ${i + 1} / ${withNotes.length}(${t.name})${Math.round(share * 100)}%`),
          );
          let name = `${String(i + 1).padStart(2, "0")}_${safeBaseName(t.name)}.wav`;
          for (let k = 2; used.has(name); k++) name = `${String(i + 1).padStart(2, "0")}_${safeBaseName(t.name)}_${k}.wav`;
          used.add(name);
          rendered.push({ name, channels: song.channels });
        }
        const even = evenStems(rendered.map((r) => r.channels));
        const entries: ZipEntry[] = rendered.map((r, i) => ({ name: `${stamp}/${r.name}`, data: new Uint8Array(encodeWavBytes(even.stems[i], rate, songInfo, undefined, { bits: 24 })) }));
        const lowered = even.gain < 1 ? `。音割れしないよう全部を同じだけ ${(20 * Math.log10(even.gain)).toFixed(1)} dB 下げました` : "";
        built = { key, blob: new Blob([zipStore(entries)], { type: "application/zip" }), fileName: `${stamp}_トラック別.zip`, summary: `WAV ${rendered.length} 本(24bit、同じ長さ、各トラックの FX 込み・マスターなし)${lowered}${silenced ? `。ミュート(またはソロの外)のトラック ${silenced} 本は入れていません` : ""}` };
      }
      songBuilt = built;
    } catch (error) {
      say(`書き出せませんでした: ${error instanceof Error ? error.message : error}`);
      return;
    } finally {
      renderLock.busy = false;
    }
  }
  if (SHARE_ONLY && canShareFiles()) {
    try {
      const outcome = await shareFile(built.blob, built.fileName, built.fileName);
      say(outcome === "shared" ? `共有しました: ${built.fileName}(${built.summary})` : "");
      return;
    } catch (error) {
      if (error instanceof DOMException && error.name === "NotAllowedError") {
        say(`できました(${built.summary})。もう一度押すと共有シートが開きます。`);
        return;
      }
    }
  }
  downloadFile(built.blob, built.fileName);
  say(`保存しました: ${built.fileName}(${built.summary})`);
}
rollPanel.onExport = (kind) => void exportSong(kind);

installAutoMix({ rollPanel, sampleRate: () => client.sampleRate, songTracks, drumHit, renderLine, lock: renderLock });

// 参照曲を開く (research3.md 3): a finished song decoded here, its third-octave bands measured, and those kept as a
// target for the master EQ (the audio itself is not kept).
rollPanel.onOpenReference = (file) =>
  void (async () => {
    rollPanel.balanceSays(`「${file.name}」を測っています…`);
    try {
      const audio = await decode(file);
      const bands = bandSpectrum(audio.channels, audio.sampleRate);
      if (!bands) {
        rollPanel.balanceSays(`「${file.name}」には音がありませんでした。`);
        return;
      }
      rollPanel.setReference({ name: file.name.replace(/\.[^.]+$/, ""), bands });
      rollPanel.balanceSays(`参照曲「${file.name}」の音域の形を「音域の目安」に入れました。「マスター EQ を目安に寄せる」(または「まとめて自動ミックス」)で使います。`);
    } catch (error) {
      rollPanel.balanceSays(`読み込めませんでした: ${error instanceof Error ? error.message : error}`);
    }
  })();
client.onMeters = (meters) => rollPanel.showMeters(meters);

/** The cuts of every material, for the tracks' lists. */
function refreshInstruments(): void {
  const options: InstrumentOption[] = [];
  const all = [...library.values()].map(({ material: m, settings }) => ({ id: m.id, name: m.name, cuts: material && m.id === material.id ? cuts : (settings?.cuts ?? []) }));
  // (A cut the user named goes by that name; the others by their material's — design.md 74.)
  const labels = cutLabels(all);
  all.forEach((m, k) =>
    m.cuts.forEach((cut, i) => {
      // (The cut being edited: its settings as they are now, not as they were last put away.)
      const p = material && m.id === material.id && i === current ? params : cut.params;
      options.push({ id: instrumentId(m.id, cut.id), label: labels[k][i], note: Math.round(p.root), root: p.root, oneShot: !p.sustainEnabled || p.sustainMode === "none", stops: p.stopOnRelease });
    }),
  );
  rollPanel.setInstruments(options, material && cuts[current] ? instrumentId(material.id, cuts[current].id) : null);
}

/** A material of the project comes back without being shown: its source and cuts go to the engine. */
async function loadInBackground(id: string, name: string, channels: Float32Array[], sampleRate: number, settings: SettingsFile | null): Promise<void> {
  const { analysis: plain, source: plainSource } = await client.analyze(channels, sampleRate);
  let analysis = plain;
  let source = plainSource;
  // Its hand corrections and search range, as the editor would apply them.
  if (settings && (settings.corrections.length || settings.pitchRange)) {
    const pyin = settings.pitchRange ? { fminHz: midiToHz(settings.pitchRange.low), fmaxHz: midiToHz(settings.pitchRange.high) } : undefined;
    const base = settings.pitchRange ? (await client.analyze(channels, sampleRate, undefined, undefined, pyin)).analysis : plain;
    const corrected = applyCorrections(base.track, settings.corrections);
    const again = await client.analyze(channels, sampleRate, undefined, corrected);
    analysis = again.analysis;
    source = again.source;
  }
  const m: Material = { id, name, channels, sampleRate, mono: mixToMono(channels), analysis, original: plain, corrections: settings?.corrections ?? [], pitchRange: settings?.pitchRange ?? null, source, exportSources: new Map([[source.sampleRate, source]]) };
  library.set(id, { material: m, settings });
  rollPanel.recordingReady();
  client.setSource(source, id);
  checkEngineRate(id);
  for (const cut of settings?.cuts ?? []) {
    client.defineInstrument(instrumentId(id, cut.id), id, cut.markers, { ...cut.params, maxVoices: DEFAULT_PARAMS.maxVoices }, exportLengthSec(settings?.export ?? DEFAULT_EXPORT));
  }
}

/** Shows another material of the project in the editor. */
function switchMaterial(id: string): void {
  const entry = library.get(id);
  if (!entry || entry.material === material) return;
  stashMaterial();
  resetHistory();
  material = entry.material;
  showPitchRange();
  selection = null;
  editor.setMaterial({ mono: material.mono, sampleRate: material.sampleRate, track: material.analysis.track });
  rollPanel.setEditing(id);
  if (entry.settings) applySettings(entry.settings, true);
  else {
    freshCuts();
    applyCurrentCut();
  }
  defineMaterialCuts();
  refreshMaterialSelect();
  status.textContent = `「${material.name}」を編集しています。`;
  saveNow();
}

/** Takes a material out of the song (it stays in the library, its samples and settings with it). */
function removeMaterial(id: string): void {
  const entry = library.get(id);
  if (!entry) return;
  const used = rollPanel.usesMaterial(id);
  const name = entry.material.name;
  dropMaterial(id);
  status.textContent = `「${name}」をこのプロジェクトから外しました(素材ライブラリには残り、「＋ ライブラリから」で戻せます)。${used ? "この素材を鳴らしていたトラックは無音です。" : ""}`;
}

/** removeMaterial without asking. */
function dropMaterial(id: string): void {
  const entry = library.get(id);
  if (!entry) return;
  const settings = material?.id === id ? settingsBody() : entry.settings;
  for (const cut of settings?.cuts ?? []) client.dropInstrument(instrumentId(id, cut.id));
  client.setSource(null, id);
  library.delete(id);
  rollPanel.removeMaterial(id);
  if (material?.id === id) {
    material = null;
    const next = [...library.keys()].at(-1);
    if (next) switchMaterialFrom(next);
    else {
      // (Not reached from the button, which needs another material to remain: a project always has one.)
      void loadPiano();
    }
  }
  refreshInstruments();
  refreshMaterialSelect();
}

/** switchMaterial without stashing (the editor's material is already gone). */
function switchMaterialFrom(id: string): void {
  const entry = library.get(id)!;
  resetHistory();
  material = entry.material;
  showPitchRange();
  selection = null;
  editor.setMaterial({ mono: material.mono, sampleRate: material.sampleRate, track: material.analysis.track });
  rollPanel.setEditing(id);
  if (entry.settings) applySettings(entry.settings, true);
  else {
    freshCuts();
    applyCurrentCut();
  }
  defineMaterialCuts();
  status.textContent = `「${material.name}」を編集しています。`;
}

function refreshMaterialSelect(): void {
  refreshMaterialTab();
  // (Each with the names given to its cuts in front — design.md 77.)
  materialSelect.replaceChildren(...[...library.values()].map(({ material: m, settings }) => el("option", { value: m.id, textContent: materialLabel(m.name, material && m.id === material.id ? cuts : (settings?.cuts ?? [])) })));
  if (material) materialSelect.value = material.id;
  // (One material: the list says nothing the name field does not.)
  materialSelect.hidden = library.size < 2;
  if (document.activeElement !== materialName) materialName.value = material?.name ?? "";
  // The last material stays: the page always has something to play (add another first, then take this one out).
  removeMaterialButton.disabled = library.size < 2;
  refreshSharing();
  removeMaterialButton.title = library.size < 2 ? "素材が 1 つだけのときは外せません。別の素材(素材を開く・＋ 内蔵ピアノ・＋ ライブラリから)を加えてから外してください" : "";
}

/**
 * Opens a material in the editor: a new one (it joins the project, its samples
 * are kept) or, with `kept`, one coming back from the store with its settings.
 */
async function load(name: string, channels: Float32Array[], sampleRate: number, kept?: { id: string; settings: SettingsFile | null }, asNew = false): Promise<void> {
  if (!kept) {
    // The same recording already in the library: it can come in as it is (its サンプリング済音源 with it).
    const same = asNew ? undefined : findSame(name, channels[0].length, sampleRate);
    if (same) {
      await addFromLibrary(same.id);
      status.replaceChildren(
        `素材ライブラリにある「${name}」(サンプリング済音源の設定つき)を使っています。`,
        button("別の素材として新しく加える", "small", () => void load(name, channels, sampleRate, undefined, true)),
      );
      return;
    }
    if (overLimit(name, channels[0].length / sampleRate)) return;
  }
  status.textContent = `「${name}」を解析しています…`;
  stashMaterial();
  resetHistory();
  rangeStatus.textContent = "";
  try {
    const { analysis, source, elapsedMs } = await client.analyze(channels, sampleRate);
    const id = kept?.id ?? newCutId();
    material = { id, name, channels, sampleRate, mono: mixToMono(channels), analysis, original: analysis, corrections: [], pitchRange: null, source, exportSources: new Map([[source.sampleRate, source]]) };
    library.set(id, { material, settings: null });
    rollPanel.recordingReady();
    if (!kept) {
      void keep(`audio:${id}`, { name, sampleRate, channels });
      // (The first built-in piano is the one every song shares.)
      void addToLibrary({ id, name, sampleRate, frames: channels[0].length, ...(name === PIANO_NAME && !builtinPiano() ? { builtin: "piano" as const } : {}) });
      askToPersist();
    } else if (!inLibrary(id)) void addToLibrary({ id, name, sampleRate, frames: channels[0].length });
    rollPanel.addMaterial({ id, name });
    showPitchRange();
    selection = null;
    editor.setMaterial({ mono: material.mono, sampleRate, track: analysis.track });
    refreshFixBar();
    client.setSource(source, id);
    checkEngineRate(id);
    emptyState.hidden = true;
    workspace.hidden = false;
    // A material opened or added by hand: its view comes up.
    if (!kept) setView("material");

    const seconds = analysis.durationSec.toFixed(2);
    const root = analysis.root;
    let text =
      `「${name}」 ${seconds} 秒 — 解析 ${Math.round(elapsedMs)} ms。` +
      (root ? ` 音程 ${pitchLabel(root.midi)}(信頼度 ${Math.round(root.confidence * 100)}%)。${root.confidence < 0.4 ? "音程をはっきり調べられない素材です(和音・合成音・伴奏つきの声など)。「音程のはっきりした所を探す」で音源にできる所を探せます。高さを変えて雑音が出るときは、細かい設定の「ピッチの変え方」を「波形合わせ」にしてください。" : ""}` : " 音程が見つからなかったので、1 回鳴らしきる音として扱います。ドラムに使うなら、波形で範囲を選んで「ドラムキットへ」送ってください。");
    // Its settings, as kept in the library.
    const stored = kept?.settings ? serializeSettings(kept.settings) : null;
    let restored = false;
    if (stored) {
      try {
        applySettings(parseSettings(stored));
        restored = true;
      } catch {
        // a stale or broken entry: start fresh
      }
    }
    if (!restored) {
      freshCuts();
      applyCurrentCut();
    }
    const shortNote = !restored && makeModeOf(params) === "transpose" && params.pitchMode !== "resample" ? " 伸ばせる部分が短いので、作り方を「移調」(子音・息も音程に合わせる)にしました。伸ばして使うなら作り方を「伸ばす」に。" : "";
    status.replaceChildren(text + shortNote);
    defineMaterialCuts();
    refreshMaterialSelect();
    saveNow();
  } catch (error) {
    status.textContent = `読み込めませんでした: ${error instanceof Error ? error.message : error}`;
  }
}

/** The sound a new project starts with: a synthesized piano note (C4), played as a decaying instrument. */
async function loadPiano(): Promise<void> {
  longClip = null;
  pickerClip = null;
  rePickButton.hidden = true;
  pickerPanel.hidden = true;
  // The library's built-in piano, as it was last set up (shared by every song); a new one only the first time.
  const shared = builtinPiano();
  if (shared && (await addFromLibrary(shared.id))) return;
  nextPresetHint = "decay";
  await load(PIANO_NAME, [synthPiano({ sampleRate: DEMO_RATE })], DEMO_RATE);
  nextPresetHint = "";
}

/** The built-in piano into the project: shown if it is already there, added (next to the other materials) if not. */
async function addPiano(): Promise<void> {
  const shared = builtinPiano();
  const there = [...library.values()].find((e) => e.material.id === shared?.id || e.material.name === PIANO_NAME);
  if (there) {
    if (there.material !== material) switchMaterial(there.material.id);
    refreshMaterialSelect();
    status.textContent = `「${PIANO_NAME}」に切り替えました。トラックで鳴らすには、トラック一覧の音源の欄で選んでください。`;
    return;
  }
  await loadPiano();
  refreshInstruments();
  if (material?.name === PIANO_NAME) status.textContent = `「${PIANO_NAME}」を素材に加えました。トラックで鳴らすには、トラック一覧の音源の欄で選ぶか、「＋ トラックを追加」で新しいトラックを作ってください。`;
}

/**
 * 素材を切り詰める: the recording itself cut down to [from, to) and kept so in the library; every cut's markers,
 * the hand corrections and the material's clips (in every song) move to match; then it is analysed again. It cannot
 * be undone (the button asks twice).
 */
async function trimMaterial(from: number, to: number): Promise<void> {
  if (!material) return;
  const m = material;
  const sr = m.sampleRate;
  const total = m.channels[0].length;
  const a = Math.max(0, Math.round(from * sr));
  const b = Math.min(total, Math.round(to * sr));
  if (b - a < 0.05 * sr || (a === 0 && b === total)) {
    status.textContent = "切り詰める部分がありません(素材の全体か、短すぎる範囲です)。";
    return;
  }
  const fromSec = a / sr;
  const lengthSec = (b - a) / sr;
  const channels = m.channels.map((c) => c.slice(a, b));
  const settings = parseSettings(serializeSettings(trimSettings(settingsBody(), fromSec, lengthSec)));
  await keep(`audio:${m.id}`, { name: m.name, sampleRate: sr, channels });
  await keep(`settings:${m.id}`, serializeSettings(settings));
  await setLibraryFrames(m.id, b - a);
  rollPanel.trimMaterialClips(m.id, fromSec);
  await updateStoredSongs(currentProject().id, (song) => trimClips(song.tracks, m.id, fromSec, { bpm: typeof song.bpm === "number" ? song.bpm : 120, tempos: Array.isArray(song.tempos) ? song.tempos : [] } as Tempo) > 0);
  await load(m.name, channels, sr, { id: m.id, settings });
  refreshInstruments();
  selection = null;
  editor.setSelection(null);
  refreshFixBar();
  status.textContent = `「${m.name}」を ${fromSec.toFixed(2)}〜${(fromSec + lengthSec).toFixed(2)} 秒の部分だけに切り詰めました(${(total / sr).toFixed(1)} 秒 → ${lengthSec.toFixed(1)} 秒)。音源の範囲・手直し・クリップは位置を合わせてあります。`;
}

/** 使っていない部分を捨てる: the recording cut down to what the cuts' ranges cover (a hair of margin kept). */
async function trimToCuts(): Promise<void> {
  if (!material) return;
  const body = settingsBody();
  const margin = 0.02;
  const from = Math.max(0, Math.min(...body.cuts.map((c) => c.markers.rangeStart)) - margin);
  const to = Math.min(material.channels[0].length / material.sampleRate, Math.max(...body.cuts.map((c) => c.markers.rangeEnd)) + margin);
  await trimMaterial(from, to);
}

/** A material renamed: on the page, in the library, in this song's list and every other song's, and in its saved samples. */
async function renameMaterial(id: string, raw: string): Promise<void> {
  const entry = library.get(id);
  const name = raw.trim();
  if (!entry || !name || name === entry.material.name) {
    if (entry) materialName.value = entry.material.name;
    return;
  }
  const m = entry.material;
  m.name = name;
  if (entry.settings) entry.settings = { ...entry.settings, material: { ...entry.settings.material, name } };
  await keep(`audio:${id}`, { name, sampleRate: m.sampleRate, channels: m.channels });
  await setLibraryName(id, name);
  rollPanel.renameMaterial(id, name);
  await updateStoredSongs(currentProject().id, (song) => {
    const listed = (Array.isArray(song.materials) ? song.materials : []) as { id?: unknown; name?: unknown }[];
    const hit = listed.find((x) => x?.id === id);
    if (hit) hit.name = name;
    return !!hit;
  });
  if (material?.id === id) saveNow();
  refreshMaterialSelect();
  refreshInstruments();
  status.textContent = `素材の名前を「${name}」にしました(素材ライブラリとほかのプロジェクトでも同じ名前になります)。`;
}

/** Whether adding `seconds` of material would go past what an iPhone / iPad can hold (and says so). */
function overLimit(name: string, seconds: number): boolean {
  let total = seconds;
  for (const { material: m } of library.values()) total += m.channels[0].length / m.sampleRate;
  if (total <= PROJECT_AUDIO_LIMIT_SEC) return false;
  status.textContent = `「${name}」を追加すると素材の合計が ${Math.round(total)} 秒になり、iPhone / iPad で扱える ${PROJECT_AUDIO_LIMIT_SEC} 秒を超えます。使っていない素材を「この素材をプロジェクトから外す」で外してください。`;
  return true;
}

type StoredAudio = { name: string; sampleRate: number; channels: Float32Array[] };

/** A library material into the song, with its settings (shown; if the song has it already, it is just shown). */
async function addFromLibrary(id: string): Promise<boolean> {
  if (library.has(id)) {
    if (material?.id !== id) switchMaterial(id);
    refreshMaterialSelect();
    setView("material");
    return true;
  }
  const audio = (await kept(`audio:${id}`)) as StoredAudio | undefined;
  if (!audio?.channels?.length) {
    status.textContent = "この素材の音声が見つかりませんでした。";
    return false;
  }
  if (overLimit(audio.name, audio.channels[0].length / audio.sampleRate)) return false;
  const stored = await kept(`settings:${id}`);
  let settings: SettingsFile | null = null;
  try {
    settings = typeof stored === "string" ? parseSettings(stored) : null;
  } catch {
    settings = null;
  }
  await load(audio.name, audio.channels, audio.sampleRate, { id, settings });
  refreshInstruments();
  setView("material");
  return true;
}

/** 「このプロジェクト用に分ける」: the material copied in the library under a new name, this song switched over to the copy. */
async function splitMaterial(): Promise<void> {
  if (!material) return;
  const from = material;
  const song = currentProject().name;
  await flushAll();
  const id = newMaterialId();
  const name = `${from.name}(${song})`;
  if (!(await copyInLibrary(from.id, id, name))) {
    status.textContent = "分けられませんでした(素材の保存が見つかりません)。";
    return;
  }
  rollPanel.replaceMaterial(from.id, { id, name });
  await flushAll();
  safeSession(NOTICE_KEY, `「${from.name}」をコピーして、このプロジェクトだけの「${name}」にしました。ほかのプロジェクトは元の素材のままです。`);
  location.reload();
}

/** Which other songs share the material being edited (asked of the store; the newest answer wins). */
let sharingAsk = 0;
function refreshSharing(): void {
  const id = material?.id;
  const ask = ++sharingAsk;
  if (!id) {
    sharedNote.textContent = "";
    splitButton.hidden = true;
    return;
  }
  const open = currentProject();
  void songsUsing(id, { id: open.id, materials: rollPanel.materials }).then((songs) => {
    if (ask !== sharingAsk) return;
    const others = songs.filter((p) => p.id !== open.id);
    sharedNote.textContent = others.length ? `ほかのプロジェクトでも使用: ${others.map((p) => p.name).join("、")}(ここでの変更はそちらの音にも届きます)` : "";
    splitButton.hidden = !others.length;
  });
}


/** The material library: every material with the songs that use it; into this song, or removed for good. */
async function openLibraryPanel(): Promise<void> {
  const open = { id: currentProject().id, materials: rollPanel.materials };
  const rows = await Promise.all(
    libraryList().map(async (entry) => {
      const songs = await songsUsing(entry.id, open);
      const here = library.has(entry.id);
      const add = button(here ? "このプロジェクトで使用中" : "このプロジェクトに加える", `small${here ? "" : " primary"}`, async () => {
        libraryDialog.hidden = true;
        await addFromLibrary(entry.id);
      });
      add.disabled = here;
      const where = songs.length ? `。使っているプロジェクト(${songs.map((p) => p.name).join("、")})でこの素材を鳴らしているトラックは無音になります` : "";
      const remove = armedButton(
        "削除",
        "もう一度押すと削除",
        "small",
        async () => {
          if (here) {
            dropMaterial(entry.id);
            await flushAll();
          }
          await removeFromLibrary(entry.id);
          void openLibraryPanel();
        },
        `「${entry.name}」の音声とサンプリング済音源の設定が消え、元に戻せません${where}`,
      );
      // (The song's last material stays: the page always has something to play.)
      if (here && library.size < 2) {
        remove.disabled = true;
        remove.title = "このプロジェクトの素材がこれだけなので削除できません。別の素材を加えてから削除してください";
      }
      const used = songs.length ? `使用: ${songs.map((p) => p.name).join("、")}` : "どのプロジェクトでも使っていません";
      return el("div", { className: `project-row${here ? " open" : ""}` }, [
        el("span", { className: "project-name", textContent: entry.builtin ? `${entry.name}(新しいプロジェクトはこれで始まります)` : entry.name }),
        el("span", { className: "fine", textContent: `${(entry.frames / entry.sampleRate).toFixed(1)} 秒・${used}` }),
        el("span", { className: "row tight" }, [add, remove]),
      ]);
    }),
  );
  libraryDialog.replaceChildren(
    el("div", { className: "row" }, [el("span", { className: "control-label", textContent: "素材ライブラリ" }), el("span", { className: "spacer" }), button("閉じる", "small", () => (libraryDialog.hidden = true))]),
    el("p", { className: "fine", textContent: "素材とそのサンプリング済音源の設定は、すべてのプロジェクトで共有です。あるプロジェクトで直すと、その素材を使うほかのプロジェクトの音も変わります。プロジェクトごとに変えたいときは、素材の欄の「このプロジェクト用に分ける」でコピーしてください。プロジェクトから外しても、ここには残ります。" }),
    el("div", { className: "project-list" }, rows.length ? rows : [el("p", { className: "fine", textContent: "まだ素材がありません。" })]),
  );
  showPanel(libraryDialog);
}

async function openFile(file: File): Promise<void> {
  if (file.name.toLowerCase().endsWith(".json") || file.type === "application/json") {
    try {
      const settings = parseSettings(await file.text());
      if (!material) {
        status.textContent = `設定ファイル「${file.name}」は、素材(${settings.material.name || "名前なし"})を開いてから読み込んでください。`;
        return;
      }
      applySettings(settings);
      status.textContent = `設定ファイル「${file.name}」を読み込みました(音源 ${settings.cuts.length} 個)。`;
    } catch (error) {
      status.textContent = `設定を読み込めませんでした: ${error instanceof Error ? error.message : error}`;
    }
    return;
  }
  try {
    status.textContent = `「${file.name}」を読み込んでいます…`;
    const { channels, sampleRate, truncated } = await decode(file);
    if (channels[0].length / sampleRate > MAX_MATERIAL_SEC) {
      longClip = { file, truncated };
      showPicker(file.name, channels, sampleRate);
      return;
    }
    longClip = null;
    rePickButton.hidden = true;
    pickerPanel.hidden = true;
    await load(file.name, channels, sampleRate);
  } catch (error) {
    if (error instanceof TooLongError) status.textContent = `読み込めませんでした: ${error.message}`;
    else status.textContent = `読み込めませんでした(${formatHint(file)}): ${error instanceof Error ? error.message : error}`;
  }
}

fileInput.addEventListener("change", () => {
  const files = [...(fileInput.files ?? [])];
  fileInput.value = "";
  openFiles(files);
});

const dropPlace = (e: DragEvent) => (e.dataTransfer?.types.includes("Files") ? rollPanel.placeAt(e.clientX, e.clientY, e.shiftKey || e.ctrlKey) : null);
document.addEventListener("dragover", (event) => {
  event.preventDefault();
  rollPanel.showPlace(dropPlace(event));
});
document.addEventListener("dragleave", (event) => {
  if (!event.relatedTarget) rollPanel.showPlace(null);
});
document.addEventListener("drop", (event) => {
  event.preventDefault();
  const to = dropPlace(event);
  rollPanel.showPlace(null);
  // (A folder is a drum kit only where the kit is being made.)
  const kit = droppedKit(event.dataTransfer, view === "kit");
  if (kit) void kit.then(openKitImport);
  else openFiles([...(event.dataTransfer?.files ?? [])], to);
});

// ---------------------------------------------------------------- editor & keys

editor.onMarkersChange = (next, final) => {
  markers = next;
  if (final && material && params.rootMode === "auto") {
    // The root leans on the sustain, so it follows when the sustain moves.
    const root = rootFor(material, next, params);
    if (root) {
      cuts[current].detectedRoot = root.midi;
      params = { ...params, root: root.midi };
    }
  }
  sendInstrument();
};

editor.onRootChange = (root, final) => {
  // Dragging the dotted line: the root is set by hand from here on.
  params = { ...params, root, rootMode: "manual" };
  if (final) sendInstrument();
  else {
    rootLabel.textContent = pitchLabel(root);
    rootSource.textContent = "(手動)";
    piano.setRoot(root);
  }
};

// A fade grip dragged in the lane: the attack and the fade-out follow (the sliders too, once it's let go).
editor.onLevelChange = (level, final) => {
  if (!final) return;
  update((p) => {
    const bpm = exportSettings.bpm;
    const was = ampAt(p.amp, bpm);
    // (A fade set in beats stays in beats: the nearest length the menu has.)
    if (Math.abs(level.attackSec - was.attack) > 1e-6) {
      if (p.amp.attackBeats) p.amp.attackBeats = nearestFadeBeats(level.attackSec, bpm);
      else p.amp.attack = level.attackSec;
    }
    // Below the release the fade-out does nothing (the release is at least as long): that is "off".
    const shown = isHeld(makeModeOf(p)) ? Math.max(was.release, was.fadeOut) : was.fadeOut;
    if (Math.abs(level.fadeOutSec - shown) > 1e-6) {
      const off = level.fadeOutSec <= was.release + 1e-6;
      if (p.amp.fadeOutBeats && !off) p.amp.fadeOutBeats = nearestFadeBeats(level.fadeOutSec, bpm);
      else {
        delete p.amp.fadeOutBeats;
        p.amp.fadeOut = off ? 0 : level.fadeOutSec;
      }
    }
  });
  refreshControls();
};

// Seeking on the editor: the top strip for the original (display time), the lane for the result (output time).
// Playing the same thing: it jumps there. Playing the other: that stops and this starts from there. Stopped: the cue is set.
editor.onSeek = (kind, sec, how) => {
  if (!material || !markers) return;
  const bufferSec = kind === "original" ? displayToBuffer(sec) : sec;
  if (playing && playing.kind === kind) {
    // Playing this already: jump there (and a double tap restarts there too).
    cue = bufferSec;
    playStartCue = cue;
    showSeek(cue);
    client.seekPreview(cue);
    return;
  }
  if (playing) client.stopPreview();
  setPreviewMode(kind);
  cue = bufferSec;
  showSeek(cue);
  editor.setPlayhead(kind === "result" ? { kind: "output", sec } : { kind: "display", sec });
  if (how === "play") void (kind === "original" ? playOriginal() : listen());
};

editor.onSelect = (next) => {
  selection = next;
  refreshFixBar();
};

client.onStatus = (voices) => (voiceCount.textContent = String(voices));
client.onError = (message) => (status.textContent = `音声を開始できませんでした: ${message}`);

function showPcState(): void {
  const s = pcKeys.state;
  pcToggle.textContent = `PC キーボード演奏: ${s.enabled ? "オン" : "オフ"}(M)`;
  pcState.textContent = s.enabled && !SMALL_SCREEN ? `A = ${pitchLabel(s.baseNote)}(Z/X でオクターブ)・強さ ${Math.round(s.velocity * 100)}%(C/V)` : "";
  if (!s.enabled) imeWarning.hidden = true;
}
pcKeys.onChange = showPcState;
pcKeys.onNote = (n, down) => {
  imeWarning.hidden = true;
  piano.showPressed(n, down);
};
pcKeys.onIme = () => (imeWarning.hidden = false);
showPcState();

// ---------------------------------------------------------------- benchmark (?bench)

/** How much of real time 24 voices take on this device (on this thread, which is a fair stand-in for the audio thread). */
function benchmark(): void {
  if (!material || !markers) return;
  const engine = new Engine(material.source.sampleRate);
  engine.setSource(material.source);
  engine.setInstrument(markers, { ...params, maxVoices: 24 });
  for (let v = 0; v < 24; v++) engine.noteOn(Math.round(params.root) - 12 + v, 0.8);
  const l = new Float32Array(128);
  const r = new Float32Array(128);
  const blocks = Math.round(material.source.sampleRate / 128); // 1 second
  const started = performance.now();
  for (let b = 0; b < blocks; b++) engine.render(l, r);
  const elapsed = performance.now() - started;
  benchResult.textContent = `24 ボイスで実時間の ${((elapsed / 1000) * 100).toFixed(1)}%(1 秒分を ${Math.round(elapsed)} ms で計算)`;
}

// ---------------------------------------------------------------- PWA

/** This page's build (vite.config.ts); "dev" while developing. */
declare const __BUILD_ID__: string;

/**
 * A new release (design.md 37): version.json names the newest build; when it is not this page's, a bar says so with
 * a button that saves and reloads (a page left open would go on running the old code).
 */
function watchForRelease(): void {
  if (__BUILD_ID__ === "dev") return;
  const bar = el("div", { className: "release-bar", role: "status", hidden: true }, [
    el("span", { textContent: "新しい版があります。読み込み直すと使えます(作業中の内容は保存してから読み込み直します)。" }),
    button("読み込み直す", "small primary", () => {
      void rollPanel
        .flush()
        .then(() => whenSaved())
        .finally(() => location.reload());
    }),
  ]);
  document.body.append(bar);
  const check = async () => {
    try {
      const response = await fetch(`${import.meta.env.BASE_URL}version.json?t=${Date.now()}`, { cache: "no-store" });
      if (!response.ok) return;
      const { build } = (await response.json()) as { build?: string };
      if (build && build !== __BUILD_ID__) bar.hidden = false;
    } catch {
      // offline: nothing to say
    }
  };
  void check();
  window.setInterval(() => void check(), 10 * 60 * 1000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void check();
  });
}
watchForRelease();

/**
 * The same project (or the shared materials) changed in another tab (design.md 37): this tab's copy is old, so the
 * store stops taking its writes, and a bar says so with a button that loads it again (without saving).
 */
for (const type of ["pointerdown", "keydown"]) window.addEventListener(type, startAnnouncing, { capture: true, once: true });
watchOtherTabs(
  (key) => key === `project:${currentProject().id}` || key.startsWith("settings:") || key.startsWith("audio:") || key === "materialLibrary",
  () => {
    const bar = el("div", { className: "release-bar stale-bar", role: "alert" }, [
      el("span", { textContent: "別のタブでこのプロジェクト(または素材)が変更されました。このタブの内容は古いので、上書きしないよう保存を止めています。" }),
      button("読み込み直す", "small primary", () => location.reload()),
    ]);
    document.body.append(bar);
  },
);

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {
    // offline use is a convenience, not a requirement
  });
}

refreshControls();
refreshExport();

// The project comes back: its tracks, then its materials (the one being edited last, so it is the one shown).
void (async () => {
  const opened = await openProjects();
  await openLibrary(PIANO_NAME);
  await openDrumLibrary();
  rollPanel.useStore(projectKey(opened.id));
  rollPanel.onSaved = touchProject;
  refreshProjectButton();
  const project = await rollPanel.restore();
  // The long recordings (原曲・伴奏) first: kept for the audio tracks, never analysed or opened in the editor.
  for (const m of project.materials.filter((x) => x.long)) {
    const audio = (await kept(`audio:${m.id}`)) as { name: string; sampleRate: number; channels: Float32Array[] } | undefined;
    if (audio?.channels?.length) registerLongAudio(m.id, audio.name, audio.channels, audio.sampleRate);
    else rollPanel.removeMaterial(m.id);
  }
  const order = [...project.materials].filter((x) => !x.long).sort((a, b) => Number(a.id === project.editing) - Number(b.id === project.editing));
  for (const m of order) {
    let audio = (await kept(`audio:${m.id}`)) as { name: string; sampleRate: number; channels: Float32Array[] } | undefined;
    if (!audio?.channels?.length) {
      rollPanel.removeMaterial(m.id);
      continue;
    }
    const stored = await kept(`settings:${m.id}`);
    let settings: SettingsFile | null = null;
    try {
      settings = typeof stored === "string" ? parseSettings(stored) : null;
    } catch {
      settings = null;
    }
    if (m.id === project.editing || m === order.at(-1)) await load(audio.name, audio.channels, audio.sampleRate, { id: m.id, settings });
    else await loadInBackground(m.id, audio.name, audio.channels, audio.sampleRate, settings);
    if (!inLibrary(m.id)) void addToLibrary({ id: m.id, name: audio.name, sampleRate: audio.sampleRate, frames: audio.channels[0].length });
  }
  // The material to show had no audio left (a save cut short): show another one of the project.
  if (!material && library.size > 0) {
    switchMaterialFrom([...library.keys()].at(-1)!);
    refreshMaterialSelect();
    emptyState.hidden = true;
    workspace.hidden = false;
  }
  // A new project (or one whose materials are all gone): it starts on the built-in piano, ready to play.
  if (library.size === 0) {
    await loadPiano();
    if (material) status.textContent = "内蔵のピアノ音で始めています。鍵盤で弾いたり、打ち込みで曲を作ったりできます。自分の声や効果音は「素材を開く」から追加できます。";
    else emptyState.hidden = false;
  }
  refreshInstruments();
  refreshMaterialSelect();
  const notice = safeSession(NOTICE_KEY);
  if (notice) {
    status.textContent = notice;
    safeSession(NOTICE_KEY, null);
  }
  await loadKitAudio();
  allLoaded = true;
  void letReplacedGo();
  // The kit's sounds are in: the tracks are given them (they played the plain drums until now), the keyboard too.
  rollPanel.updateKit(() => {});
})();
