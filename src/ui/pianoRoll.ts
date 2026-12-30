// The piano roll (design.md 13, phase 1): notes on a beat grid, edited with a
// mouse or a finger.
//
// Mouse / pen (after Domino): click on empty grid = a note there (the length
// and velocity set for new notes); drag on empty = select a box (Shift adds);
// drag a note = move the selection (Ctrl at the start = a copy; Ctrl pressed
// during the drag, or Alt = off the grid); drag a note's right end = change
// the length; double-click a note = delete; right-click = the menu (on a note:
// its length and velocity become the ones for new notes, a "dropper"); a
// right-click during a drag cancels it. Finger: tap = a note, drag on empty =
// scroll (or select, with 範囲選択 on), long-press = the menu.
// Drum rows: a click on a row's name selects its notes (Shift adds).
// The ruler: tap = play from there, double-tap = start playing, drag = loop range.
// Scrolling: the bars along the right and bottom edges (drag the thumb, or
// press the track to jump there), the wheel (Shift = sideways), a middle-
// button drag, or a finger dragged on empty grid.
// The velocity lane (強弱, when shown) under the notes: drag across it to set
// each note's velocity (only the selected notes', when some are selected).
// Or a line (automation: volume, pan) in that lane: tap = a point there, drag
// a point = move it, double-tap / double-click / right-click a point = remove it.
// An audio track's clips (design.md 96; `clips` set), after REAPER: one tall row of waveforms. A click on a clip puts
// the position there (a double-click plays from there), both its edges drag — cutting it, or with Alt (or 伸縮 on)
// stretching it —, S cuts it at the position; Shift or Ctrl during a drag = off the grid, and edges stick to each other.
// The border of two that touch moves both. W puts a stretch marker at the position: dragged, it stretches what is
// beside it (Ctrl = the marker alone, put right), Alt-click removes it. A selected clip shows its fades' handles in
// its top corners and, at the bottom, the place that goes on the beat (拍に置く点). 狙う線 (design.md 98, `setAims`): the
// melody's notes and the drums as lines across the clips, stuck to before the grid; under the clips, how far off them
// the markers and places on the beat are.
// Keys (when the roll has the focus): Delete, Ctrl+A / C / X / V / D, arrows
// (Shift = an octave), Ctrl+Z / Y, Space = play / stop, Esc,
// Ctrl+PageUp / PageDown = the track before / after.

import { clampPitch, DEFAULT_VELOCITY, MIN_LENGTH, newId, overlaps, shifted, snap, snapDown, songEnd, sortNotes, type BeatPoint, type Note, type Tempo } from "../daw/model";
import { aimedAt, nearestAim, offText, type AimKind, type AimLine } from "../daw/aims";
import type { Edge } from "../daw/clips";
import { cssVar } from "./dom";
import type { Peaks } from "./peaks";

const KEYS_W = 44;
const RULER_H = 24;
const COARSE = typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches;
const ROW_H = COARSE ? 20 : 13;
const EDGE_MOUSE = 6;
const EDGE_TOUCH = 14;
const TAP_PX = COARSE ? 10 : 4;
const DOUBLE_TAP_MS = 350;
/** A clip's edge sticks to another clip's within this many pixels. */
const STICK_PX = 8;
/** An audio track's row: as tall as there is room for, within this. */
const CLIP_ROW_MIN = 72;
/** The strip of another track's waveform over the clips (原曲の波形). */
const REF_H = 64;
const CLIP_ROW_MAX = 240;
const CLIP_LABEL_H = 16;
/** Two clips' border is both's within this many pixels of it; further in, the edge of the one. */
const BORDER_PX = COARSE ? 6 : 3;
/** The place on the beat is taken hold of this near the clip's bottom. */
const HEAD_H = COARSE ? 26 : 14;
/** Speeds nearer to the recording's than this are not marked as stretched. */
const SAME_RATE = 0.02;
/** 狙う線: each kind's colour, and the dashes that let one show over another on the same beat. */
export const AIM_COLORS: Record<AimKind, string> = { melody: "--band-sustain", kick: "--key-root", snare: "--band-tail", beat: "--muted" };
const AIM_DASH: Record<AimKind, number[]> = { melody: [], kick: [10, 8], snare: [3, 6], beat: [] };
/** How far off: a line of words under the clips this tall, and how many there is room kept for. */
const OFF_H = 15;
const OFF_ROWS = 2;
/** A finger held still this long opens the menu (as a right-click does). */
const LONG_PRESS_MS = 550;
/** The scroll bars' thickness, and the shortest a thumb gets. */
const SCROLLBAR = COARSE ? 14 : 10;
const MIN_THUMB = COARSE ? 36 : 24;
const NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const isBlack = (pitch: number) => [1, 3, 6, 8, 10].includes(((pitch % 12) + 12) % 12);

type Drag =
  | { kind: "pending"; x: number; y: number; shift: boolean; fine: boolean }
  | { kind: "pan"; x: number; y: number; beat: number; top: number }
  | { kind: "box"; x0: number; y0: number; x1: number; y1: number; add: Set<number> }
  | { kind: "move"; anchor: Note; x: number; y: number; orig: Map<number, Note>; moved: boolean; lastPitch: number; ctrl: boolean }
  | { kind: "resize"; anchor: Note; orig: Map<number, Note>; ctrl: boolean; edge: Edge; stretch: boolean; x: number; moved: boolean }
  | { kind: "border"; left: Note; right: Note; stretch: boolean; ctrl: boolean; x: number; moved: boolean }
  | { kind: "mark"; clip: Note; index: number; slide: boolean; x: number; moved: boolean }
  | { kind: "head"; clip: Note; x: number; moved: boolean }
  | { kind: "fade"; clip: Note; side: Edge; x: number; moved: boolean }
  | { kind: "ruler"; x: number; moved: boolean }
  | { kind: "velocity"; x: number; value: number }
  | { kind: "point"; index: number; moved: boolean; x: number; y: number; added: boolean }
  | { kind: "scrollH"; grab: number }
  | { kind: "scrollV"; grab: number };

/** A line (automation) shown in the lane in place of the velocities. */
export interface LaneLine {
  label: string;
  points: BeatPoint[];
  min: number;
  max: number;
  /** The value marked across the lane (the fader's level, the centre); a point dragged near it snaps to it. */
  guide: number;
  format: (value: number) => string;
}

/** What the roll asks about an audio track's clips (the panel knows the tempo and the recordings). */
export interface ClipTools {
  /** The clips with the held one's edge at a beat: cut, or stretched. */
  edge(clips: readonly Note[], held: Note, edge: Edge, at: number, stretch: boolean): Note[];
  split(clip: Note, at: number): [Note, Note] | null;
  sec(beat: number): number;
  /** The clips moved by some beats, each as long as it was (`was`: the tempo they were copied at). */
  moved(clips: readonly Note[], beats: number, was?: Tempo): Note[];
  tempo(): Tempo;
  /** A clip's recording as drawn, or null when it is not there. */
  wave(clip: Note): { peaks: Peaks; sampleRate: number } | null;
  /** What of its recording (seconds) a clip plays at a beat, and its stretches: the beat each begins at and its speed. */
  plays(clip: Note): { source: (beat: number) => number; parts: { beat: number; rate: number }[] };
  moveMark(clip: Note, index: number, at: number, slide: boolean): Note;
  removeMark(clip: Note, index: number): Note;
  addMark(clip: Note, at: number): Note | null;
  /** The beat of it that goes on the grid. */
  head(clip: Note): number;
  setHead(clip: Note, at: number): Note;
  /** Clips that run into one another cross over. */
  crossfade: boolean;
}

/** What is under the pointer on a clip besides its body and its edges. */
type ClipHold = { kind: "mark"; note: Note; index: number } | { kind: "head"; note: Note } | { kind: "fade"; note: Note; side: Edge } | { kind: "border"; left: Note; right: Note };

export interface Loop {
  start: number;
  end: number;
  on: boolean;
}

export class PianoRoll {
  readonly element: HTMLDivElement;
  private readonly canvas: HTMLCanvasElement;
  /** Something was changed (after a gesture or a command, not during a drag). */
  onChange: (notes: Note[]) => void = () => {};
  /** What was copied is not for this track. */
  onPasteRefused: () => void = () => {};
  /** The ruler was tapped (play = double tap). */
  onSeek: (beat: number, play: boolean) => void = () => {};
  /** A clip was clicked: the position goes there (without playing on from there). */
  onCursor: (beat: number) => void = () => {};
  onLoopChange: (loop: Loop) => void = () => {};
  /** A pitch to sound briefly (a note placed or moved, a key on the left). */
  onPreview: (pitch: number) => void = () => {};
  onTogglePlay: () => void = () => {};
  /** Ctrl+Z / Ctrl+Y on the roll: the song's undo (the panel keeps it). */
  onUndoKey: (redo: boolean) => void = () => {};
  /** Selection or history changed (for the buttons around the roll). */
  onStateChange: () => void = () => {};
  /** The menu asked for (a right-click, a long press) at a page position, on a note or on empty grid. */
  onMenu: (clientX: number, clientY: number, note: Note | null, beat: number, mark: number | null) => void = () => {};
  /** The length or velocity for new notes changed (a note resized, or picked with the dropper). */
  onDefaultsChange: () => void = () => {};
  /** Ctrl+PageUp / PageDown: the track before / after. */
  onTrackStep: (delta: number) => void = () => {};

  /** Snap in beats (0 = off). */
  grid = 0.25;
  /** Finger drag on empty grid selects instead of scrolling. */
  selectMode = false;
  /** Length of the next note placed (follows the last one resized, or the one picked). */
  lastLength = 1;
  /** Velocity of the next note placed (0–1). */
  defaultVelocity = DEFAULT_VELOCITY;
  /**
   * A drum track's rows ↔ GM keys (set by the panel; null for a melodic track): the clipboard keeps
   * keys, so notes pasted into another track land on the same drums (or pitches), or not at all.
   */
  pitchToKey: ((pitch: number) => number) | null = null;
  keyToPitch: ((key: number) => number | null) | null = null;
  /** Other tracks' notes, drawn faintly behind (オニオンスキン), or none. */
  private ghosts: readonly { start: number; length: number; pitch: number }[] = [];
  /** 狙う線, in order (null: not shown; none: the beats are what is measured against). */
  private aims: readonly AimLine[] | null = null;
  /** Another audio track's clips, shown over this one's (原曲の波形), and its name; or null. */
  private ref: { name: string; clips: readonly Note[] } | null = null;
  /** The places pointed at to fit the song's bars to (design.md 113), with their signs. */
  private pins: readonly { beat: number; label: string }[] = [];
  /** A right-click that cancelled a drag: no menu for it. */
  private menuSuppressed = false;
  private longPress = 0;
  /** The velocity lane is shown under the notes. */
  private velocityLane = false;
  /** Where something held over the roll would be put (beats; its length when known), or null. */
  private dropMark: { beat: number; length: number | null } | null = null;
  /** An audio track: its clips' tools (null: notes). */
  clips: ClipTools | null = null;
  /** 伸縮: a clip's edge dragged stretches it (Alt does the other of the two). */
  stretchMode = false;
  /** S on an audio track: cut at the position. */
  onCutKey: () => void = () => {};
  /** W on an audio track: a stretch marker at the position. */
  onMarkKey: () => void = () => {};
  /** A label drawn in a note (an audio clip: its material's name). */
  noteLabel: ((note: Note) => string) | null = null;

  /** The tempo changes, marked on the ruler. */
  private tempoMarks: { beat: number; bpm: number }[] = [];

  setTempoMarks(marks: readonly { beat: number; bpm: number }[]): void {
    this.tempoMarks = marks.map((m) => ({ ...m }));
    this.draw();
  }

  /** The song's markers (Aメロ, サビ…), named on the ruler. */
  private markers: { beat: number; name: string }[] = [];

  setMarkers(markers: readonly { beat: number; name: string }[]): void {
    this.markers = markers.map((m) => ({ ...m }));
    this.draw();
  }

  /** A line shown in the lane instead (null: none). */
  private line: LaneLine | null = null;
  /** The line's points when a drag started (a cancelled drag puts them back). */
  private lineStart: BeatPoint[] = [];
  private lastPointTap = { at: 0, index: -1 };
  /** A line's points changed (a point added, moved or removed). */
  onLineChange: (points: BeatPoint[]) => void = () => {};

  get showVelocity(): boolean {
    return this.velocityLane && !this.line;
  }

  set showVelocity(on: boolean) {
    this.velocityLane = on;
    if (on) this.line = null;
    this.draw();
  }

  /** Shows a line in the lane (null: the lane goes back to velocities, or away). */
  setLine(line: LaneLine | null): void {
    if (this.drag?.kind === "point") this.drag = null;
    this.line = line ? { ...line, points: line.points.map((q) => ({ ...q })) } : null;
    this.draw();
  }

  get lineShown(): boolean {
    return this.line !== null;
  }

  /** The lane's height (0 when hidden). */
  private get laneH(): number {
    if (this.line) return COARSE ? 96 : 80;
    return this.velocityLane ? (COARSE ? 76 : 60) : 0;
  }

  /** The lane's value range on screen: its top and bottom y. */
  private lineBox(): { top: number; bottom: number } {
    const ch = this.canvas.clientHeight;
    return { top: ch - this.laneH + 10, bottom: ch - 8 };
  }

  private lineValueAt(y: number): number {
    const line = this.line!;
    const { top, bottom } = this.lineBox();
    const share = Math.max(0, Math.min(1, (bottom - y) / Math.max(1, bottom - top)));
    const v = line.min + share * (line.max - line.min);
    // Near the guide (100 %, the centre): exactly on it.
    return Math.abs(v - line.guide) < (line.max - line.min) * 0.03 ? line.guide : v;
  }

  private lineY(value: number): number {
    const line = this.line!;
    const { top, bottom } = this.lineBox();
    return bottom - ((value - line.min) / Math.max(1e-9, line.max - line.min)) * (bottom - top);
  }

  /** The point under (x, y), or -1. */
  private pointAt(x: number, y: number): number {
    if (!this.line) return -1;
    const reach = COARSE ? 18 : 9;
    let best = -1;
    let bestD = reach;
    this.line.points.forEach((q, i) => {
      const dist = Math.hypot(this.xOf(q.beat) - x, this.lineY(q.value) - y);
      if (dist <= bestD) {
        best = i;
        bestD = dist;
      }
    });
    return best;
  }

  private removePoint(index: number): void {
    if (!this.line || index < 0) return;
    this.line.points.splice(index, 1);
    this.onLineChange(this.line.points.map((q) => ({ ...q })));
    this.draw();
  }

  private notesList: Note[] = [];
  private selected = new Set<number>();
  private clipboard: Note[] = [];
  /** The tempo the clips on it were laid at. */
  private clipboardTempo: Tempo | undefined;
  private beatsPerBar = 4;
  private loop: Loop = { start: 0, end: 16, on: false };
  private playhead: number | null = null;
  private root: number | null = null;
  /** Leftmost beat shown, and the pitch whose row's top is at the ruler's bottom. */
  private scrollBeat = 0;
  private topPitch = 84;
  private pxPerBeat = COARSE ? 56 : 48;
  private drag: Drag | null = null;
  /** Drum rows (top to bottom), or null for the keyboard. In row mode a note's pitch is its row's index. */
  private rowNames: string[] | null = null;
  /** Row mode: the first row shown. */
  private scrollRow = 0;

  private get keysW(): number {
    // (Short row names, e.g. an audio track's one row: a narrow column.)
    if (this.rowNames && this.rowNames.length > 0 && this.rowNames.every((n) => n.length <= 3)) return KEYS_W + 8;
    return this.rowNames ? (COARSE ? 96 : 120) : KEYS_W;
  }

  /** Where the rows begin: under the ruler, and under the other track's waveform when it is shown. */
  private get rowsTop(): number {
    return RULER_H + (this.clips && this.ref ? REF_H : 0);
  }

  private inRef(x: number, y: number): boolean {
    return x >= this.keysW && y >= RULER_H && y < this.rowsTop;
  }

  private get rowH(): number {
    if (this.clips) return Math.max(CLIP_ROW_MIN, Math.min(CLIP_ROW_MAX, this.canvas.clientHeight - this.rowsTop - this.laneH - SCROLLBAR - 4 - (this.aims ? OFF_ROWS * OFF_H + 2 : 0)));
    return this.rowNames ? (COARSE ? 34 : 26) : ROW_H;
  }

  private clampP(pitch: number): number {
    return this.rowNames ? Math.max(0, Math.min(this.rowNames.length - 1, Math.round(pitch))) : clampPitch(pitch);
  }

  /** Drum rows (names, top to bottom), or null for the keyboard. */
  setRows(names: string[] | null): void {
    this.rowNames = names ? [...names] : null;
    this.scrollRow = Math.max(0, Math.min(this.scrollRow, (names?.length ?? 1) - 1));
    this.draw();
  }

  get rowCount(): number | null {
    return this.rowNames?.length ?? null;
  }

  /** A frame() asked for before the roll had a size (it was hidden): done on the first sized draw. */
  private pendingFrame: number | null = null;
  /** The user scrolled or zoomed: the view is theirs, a new root does not move it. */
  private viewTouched = false;
  private lastRulerTap = 0;
  private gestureStart = "";

  constructor() {
    this.canvas = document.createElement("canvas");
    this.canvas.className = "piano-roll-canvas";
    this.canvas.tabIndex = 0;
    this.canvas.setAttribute("aria-label", "ピアノロール");
    this.element = document.createElement("div");
    this.element.className = "piano-roll";
    this.element.append(this.canvas);
    this.canvas.addEventListener("pointerdown", (e) => this.down(e));
    this.canvas.addEventListener("pointermove", (e) => this.move(e));
    this.canvas.addEventListener("pointerup", (e) => this.up(e));
    this.canvas.addEventListener("pointercancel", () => this.cancel());
    this.canvas.addEventListener("dblclick", (e) => this.doubleClick(e));
    // (The middle button drags the view: not the browser's own auto-scroll.)
    this.canvas.addEventListener("mousedown", (e) => {
      if (e.button === 1) e.preventDefault();
    });
    this.canvas.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      if (this.menuSuppressed) {
        this.menuSuppressed = false;
        return;
      }
      const { x, y } = this.local(e);
      if (this.line && this.inLane(y)) {
        this.removePoint(this.pointAt(x, y));
        return;
      }
      this.menuAt(x, y, e.clientX, e.clientY);
    });
    this.canvas.addEventListener("wheel", (e) => this.wheel(e), { passive: false });
    this.canvas.addEventListener("keydown", (e) => this.key(e));
    new ResizeObserver(() => this.draw()).observe(this.canvas);
    window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener("change", () => this.draw());
  }

  // ------------------------------------------------------------- state in and out

  get notes(): Note[] {
    return this.notesList;
  }

  get selectionSize(): number {
    return this.selected.size;
  }

  /** The selected notes. */
  get picked(): readonly Note[] {
    return this.selection();
  }

  /** From the first selected note's start to the last one's end (beats), or null with nothing selected. */
  get selectionSpan(): { start: number; end: number } | null {
    const picked = this.notesList.filter((n) => this.selected.has(n.id));
    if (!picked.length) return null;
    return { start: Math.min(...picked.map((n) => n.start)), end: Math.max(...picked.map((n) => n.start + n.length)) };
  }

  /** Replaces the notes (a load, an import, the song's undo). */
  setNotes(notes: Note[]): void {
    // (A drag under way belongs to the notes being replaced: it ends here.)
    this.drag = null;
    this.clearLongPress();
    this.notesList = sortNotes(notes.map((n) => ({ ...n })));
    this.gestureStart = this.snapshot();
    this.selected.clear();
    this.draw();
    this.onStateChange();
  }

  /** Scrolls so the notes (or the given pitch) are in view. */
  frame(aroundPitch: number): void {
    if (this.canvas.clientHeight === 0) {
      this.pendingFrame = aroundPitch;
      return;
    }
    this.pendingFrame = null;
    this.viewTouched = false;
    if (this.rowNames) {
      this.scrollRow = 0;
      this.scrollBeat = this.notesList.length ? Math.max(0, snapDown(Math.min(...this.notesList.map((n) => n.start)), this.beatsPerBar)) : 0;
      this.draw();
      return;
    }
    const rows = this.visibleRows();
    if (this.notesList.length) {
      const lo = Math.min(...this.notesList.map((n) => n.pitch));
      const hi = Math.max(...this.notesList.map((n) => n.pitch));
      this.topPitch = Math.min(127, Math.max(hi + 2, Math.round((lo + hi) / 2 + rows / 2)));
      this.scrollBeat = Math.max(0, snapDown(Math.min(...this.notesList.map((n) => n.start)), this.beatsPerBar));
    } else {
      this.topPitch = Math.min(127, Math.round(aroundPitch + rows / 2));
    }
    this.draw();
  }

  setBeatsPerBar(beats: number): void {
    this.beatsPerBar = beats;
    this.draw();
  }

  setLoop(loop: Loop): void {
    this.loop = { ...loop };
    this.draw();
  }

  /** The playing position (beats), or null; `follow` scrolls along when it leaves the view. */
  setPlayhead(beat: number | null, follow = false): void {
    this.playhead = beat;
    if (follow && beat !== null) {
      const span = this.visibleBeats();
      if (beat < this.scrollBeat || beat > this.scrollBeat + span * 0.95) this.scrollBeat = Math.max(0, beat - span * 0.05);
    }
    this.draw();
  }

  /** The material's note (marked on the keys); an empty roll the user has not scrolled centres on it. */
  setRoot(pitch: number | null): void {
    if (pitch === this.root) return;
    this.root = pitch;
    if (pitch !== null && this.notesList.length === 0 && !this.viewTouched) this.frame(pitch);
    else this.draw();
  }

  /** Other tracks' notes to show faintly behind this one's (オニオンスキン); empty for none. */
  setGhosts(notes: readonly { start: number; length: number; pitch: number }[]): void {
    this.ghosts = notes;
    this.draw();
  }

  setPins(pins: readonly { beat: number; label: string }[]): void {
    if (!pins.length && !this.pins.length) return;
    this.pins = pins;
    this.draw();
  }

  /** Scrolls sideways so that a beat is in view (not at all when it is). */
  show(beat: number): void {
    const span = this.visibleBeats();
    if (beat < this.scrollBeat || beat > this.scrollBeat + span * 0.95) this.scrollBeat = Math.max(0, beat - span * 0.2);
    this.draw();
  }

  /** Another audio track's clips to show over this one's (null: none). */
  setRef(ref: { name: string; clips: readonly Note[] } | null): void {
    this.ref = ref;
    this.draw();
  }

  /** An audio track's 狙う線 (null: off). */
  setAims(lines: readonly AimLine[] | null): void {
    this.aims = lines;
    this.draw();
  }

  get hasClipboard(): boolean {
    return this.clipboard.length > 0;
  }

  // ------------------------------------------------------------- commands

  selectNone(): void {
    if (!this.selected.size) return;
    this.selected.clear();
    this.draw();
    this.onStateChange();
  }

  /** A drum row's notes (Shift: added to the selection). */
  selectRow(row: number, add = false): void {
    if (!add) this.selected.clear();
    for (const n of this.notesList) if (n.pitch === row) this.selected.add(n.id);
    this.draw();
    this.onStateChange();
  }

  /** Changes every selected note (all of them when none is selected) as one undoable step. */
  changeNotes(change: (n: Note) => void): number {
    const targets = this.selected.size ? this.selection() : this.notesList;
    this.edit(() => {
      for (const n of targets) {
        change(n);
        n.length = Math.max(MIN_LENGTH, n.length);
        n.velocity = Math.max(0.01, Math.min(1, n.velocity));
        n.pitch = this.clampP(n.pitch);
        n.start = Math.max(0, n.start);
      }
    });
    return targets.length;
  }

  /**
   * スライス: the selected notes (all when none is selected) that run across
   * the beat are cut there into two. Returns how many were cut.
   */
  sliceAt(beat: number): number {
    const across = (n: Note) => n.start < beat - 1e-9 && n.start + n.length > beat + 1e-9;
    let targets = (this.selected.size ? this.selection() : this.notesList).filter(across);
    const tools = this.clips;
    if (tools) {
      // (Clips: what is under the position, also when something else is selected. Then the right halves are selected: the next to be moved.)
      if (!targets.length) targets = this.notesList.filter(across);
      const halves = targets.map((n) => tools.split(n, beat)).filter((h) => h !== null);
      if (!halves.length) return 0;
      this.edit(() => {
        this.removeIds(new Set(halves.map(([a]) => a.id)));
        this.notesList.push(...halves.flat());
        this.selected = new Set(halves.map(([, b]) => b.id));
      });
      return halves.length;
    }
    if (!targets.length) return 0;
    this.edit(() => {
      for (const n of targets) {
        const right: Note = { ...n, id: newId(), start: beat, length: n.start + n.length - beat };
        n.length = beat - n.start;
        this.notesList.push(right);
        this.selected.add(right.id);
      }
    });
    return targets.length;
  }

  /** A stretch marker at a beat, on the clips there (the selected ones first). Returns how many got one. */
  markAt(beat: number): number {
    const tools = this.clips;
    if (!tools) return 0;
    const across = (n: Note) => n.start < beat && n.start + n.length > beat;
    let targets = this.selection().filter(across);
    if (!targets.length) targets = this.notesList.filter(across);
    return this.putClips(targets.map((n) => tools.addMark(n, beat)).filter((n) => n !== null));
  }

  /** Clips as they are to be from now on (by their ids), as one step. Returns how many. */
  putClips(clips: readonly Note[]): number {
    if (clips.length) this.edit(() => this.take(clips));
    return clips.length;
  }

  /** Clips each turned into the pieces given, all of them then selected. */
  replaceClips(pairs: readonly { was: Note; now: readonly Note[] }[]): void {
    this.edit(() => {
      this.removeIds(new Set(pairs.map((p) => p.was.id)));
      const now = pairs.flatMap((p) => p.now);
      this.notesList.push(...now);
      this.selected = new Set(now.map((n) => n.id));
    });
  }

  private take(clips: readonly Note[]): void {
    const put = new Map(clips.map((n) => [n.id, n]));
    for (const n of this.notesList) {
      const now = put.get(n.id);
      if (now) Object.assign(n, { start: now.start, length: now.length, clip: now.clip });
    }
  }

  /** The playing / step position (beats), or null. */
  get position(): number | null {
    return this.playhead;
  }

  /** Lengthens the notes that start at a beat on the given pitches (step input's タイ). */
  lengthenAt(start: number, pitches: readonly number[], by: number): void {
    this.edit(() => {
      for (const n of this.notesList) if (Math.abs(n.start - start) < 1e-9 && pitches.includes(n.pitch)) n.length = Math.max(MIN_LENGTH, n.length + by);
    });
  }

  selectAll(): void {
    this.selected = new Set(this.notesList.map((n) => n.id));
    this.draw();
    this.onStateChange();
  }

  deleteSelected(): void {
    if (this.selected.size) this.edit(() => this.removeIds(this.selected));
  }

  /** Copies of the selection right after it (Ctrl+D). */
  duplicateSelected(): void {
    const sel = this.selection();
    if (!sel.length) return;
    const from = Math.min(...sel.map((n) => n.start));
    const to = Math.max(...sel.map((n) => n.start + n.length));
    const step = this.grid > 0 ? Math.max(this.grid, snap(to - from, this.grid)) : to - from;
    this.edit(() => {
      const copies = this.clips ? shifted(this.clips.moved(sel, step), 0, 0) : shifted(sel, step, 0);
      this.notesList.push(...copies);
      this.selected = new Set(copies.map((n) => n.id));
    });
  }

  transposeSelected(semitones: number): void {
    if (!this.selected.size) return;
    this.edit(() => {
      for (const n of this.selection()) n.pitch = this.clampP(n.pitch + semitones);
    });
    const first = this.selection()[0];
    if (first) this.onPreview(first.pitch);
  }

  /** Moves the selection by beats (arrow keys). */
  nudgeSelected(beats: number): void {
    const sel = this.selection();
    if (!sel.length) return;
    const room = Math.min(...sel.map((n) => n.start));
    const d = Math.max(-room, beats);
    if (d === 0) return;
    this.edit(() => {
      if (this.clips) this.take(this.clips.moved(sel, d));
      else for (const n of sel) n.start += d;
    });
  }

  /**
   * Puts the selected notes (all of them when none is selected) on the grid:
   * each start to the nearest line, each end too (at least one step long).
   * Returns how many notes moved or changed length; nothing happens with no grid.
   */
  quantize(): number {
    const g = this.grid;
    if (!(g > 0)) return 0;
    const targets = this.selected.size ? this.selection() : this.notesList;
    let changed = 0;
    this.edit(() => {
      for (const n of targets) {
        const start = Math.max(0, snap(n.start, g));
        const length = Math.max(g, snap(n.start + n.length, g) - start);
        if (Math.abs(start - n.start) > 1e-9 || Math.abs(length - n.length) > 1e-9) changed++;
        n.start = start;
        n.length = length;
      }
    });
    return changed;
  }

  /** Sets the velocity of the selected notes (all of them when none is selected). */
  setVelocity(velocity: number): void {
    const v = Math.max(0.05, Math.min(1, velocity));
    const targets = this.selected.size ? this.selection() : this.notesList;
    this.edit(() => {
      for (const n of targets) n.velocity = v;
    });
  }

  /** The velocity shared by the selected notes, or null (none selected, or they differ). */
  get selectedVelocity(): number | null {
    const sel = this.selection();
    if (!sel.length) return null;
    const v = sel[0].velocity;
    return sel.every((n) => Math.abs(n.velocity - v) < 1e-6) ? v : null;
  }

  /** A note added from outside (step input): one undoable step; `chord` keeps the notes just added selected with it. */
  insertNote(start: number, length: number, pitch: number, velocity: number, chord = false): void {
    const note: Note = { id: newId(), start: Math.max(0, start), length: Math.max(MIN_LENGTH, length), pitch: this.clampP(pitch), velocity };
    this.edit(() => {
      this.notesList.push(note);
      if (!chord) this.selected.clear();
      this.selected.add(note.id);
    });
    // Keep it in view.
    if (!this.rowNames) {
      const rows = this.visibleRows();
      if (note.pitch > this.topPitch - 1 || note.pitch < this.topPitch - rows + 1) {
        this.topPitch = Math.min(127, note.pitch + Math.round(rows / 2));
        this.draw();
      }
    }
  }

  /** Removes the given note if it is still there (step input's 戻る). */
  removeNoteAt(start: number, pitch: number): boolean {
    const hit = this.notesList.find((n) => Math.abs(n.start - start) < 1e-9 && n.pitch === pitch);
    if (!hit) return false;
    this.edit(() => this.removeIds(new Set([hit.id])));
    return true;
  }

  copy(cut = false): void {
    const sel = this.selection();
    if (!sel.length) return;
    this.clipboard = sel.map((n) => ({ ...n, pitch: this.pitchToKey ? this.pitchToKey(n.pitch) : n.pitch }));
    this.clipboardTempo = this.clips?.tempo();
    if (cut) this.deleteSelected();
  }

  /** Pastes at the playhead (or the start of the view). */
  paste(): void {
    if (!this.clipboard.length) return;
    // (Clips on a track of notes would be silent notes, notes on an audio track clips of nothing.)
    if (this.clipboard.some((n) => !!n.clip !== !!this.clips)) return this.onPasteRefused();
    const from = Math.min(...this.clipboard.map((n) => n.start));
    const at = snap(this.playhead ?? this.scrollBeat, this.grid);
    // Keys back to this track's rows (or pitches); a drum this track has no row for is left out.
    const here = this.clipboard
      .map((n) => ({ ...n, pitch: this.keyToPitch ? this.keyToPitch(n.pitch) : n.pitch }))
      .filter((n): n is Note => n.pitch !== null)
      .map((n) => ({ ...n, pitch: this.clampP(n.pitch) }));
    if (!here.length) return;
    this.edit(() => {
      const copies = (this.clips ? shifted(this.clips.moved(here, at - from, this.clipboardTempo), 0, 0) : shifted(here, at - from, 0)).map((n) => ({ ...n, pitch: this.clampP(n.pitch) }));
      this.notesList.push(...copies);
      this.selected = new Set(copies.map((n) => n.id));
    });
  }

  zoom(factor: number, atX = this.keysW + (this.width() - this.keysW) / 2): void {
    const beat = this.beatAt(atX);
    // (Clips: in as far as a consonant.)
    this.pxPerBeat = Math.max(6, Math.min(this.clips ? 4000 : 400, this.pxPerBeat * factor));
    this.scrollBeat = Math.max(0, beat - (atX - this.keysW) / this.pxPerBeat);
    this.draw();
  }

  // ------------------------------------------------------------- editing plumbing

  private selection(): Note[] {
    return this.notesList.filter((n) => this.selected.has(n.id));
  }

  private snapshot(): string {
    return JSON.stringify(this.notesList);
  }

  private restore(state: string): void {
    this.notesList = (JSON.parse(state) as Note[]).map((n) => ({ ...n, id: newId() }));
    this.selected.clear();
    this.draw();
    this.onChange(this.notesList);
    this.onStateChange();
  }

  /** One change (a step of the song's undo). */
  private edit(change: () => void): void {
    const before = this.snapshot();
    change();
    sortNotes(this.notesList);
    if (this.snapshot() === before) return;
    this.draw();
    this.onChange(this.notesList);
    this.onStateChange();
  }

  private removeIds(ids: Set<number>): void {
    this.notesList = this.notesList.filter((n) => !ids.has(n.id));
    for (const id of ids) this.selected.delete(id);
  }

  // ------------------------------------------------------------- geometry

  private width(): number {
    return this.canvas.clientWidth;
  }

  private visibleRows(): number {
    return Math.max(1, (this.canvas.clientHeight - this.rowsTop - this.laneH) / this.rowH);
  }

  private visibleBeats(): number {
    return Math.max(0.5, (this.width() - this.keysW) / this.pxPerBeat);
  }

  private beatAt(x: number): number {
    return this.scrollBeat + (x - this.keysW) / this.pxPerBeat;
  }

  private xOf(beat: number): number {
    return this.keysW + (beat - this.scrollBeat) * this.pxPerBeat;
  }

  private pitchAt(y: number): number {
    if (this.rowNames) return this.clampP(Math.floor((y - this.rowsTop) / this.rowH) + this.scrollRow);
    return this.clampP(Math.ceil(this.topPitch - (y - RULER_H) / this.rowH));
  }

  private yOf(pitch: number): number {
    if (this.rowNames) return this.rowsTop + (pitch - this.scrollRow) * this.rowH;
    return RULER_H + (this.topPitch - pitch) * this.rowH;
  }

  /** The other clips' edge nearest a beat, when one is near enough to stick to. */
  private stick(beat: number, moving: ReadonlySet<number>): number | null {
    let best: number | null = null;
    let reach = STICK_PX / this.pxPerBeat;
    for (const n of this.notesList) {
      if (moving.has(n.id)) continue;
      for (const at of [n.start, n.start + n.length]) {
        if (Math.abs(at - beat) < reach) {
          reach = Math.abs(at - beat);
          best = at;
        }
      }
    }
    return best;
  }

  /** The 狙う線 a beat is near enough to stick to. (A grid finer than that: its own lines beside it can still be had.) */
  private stickAim(beat: number): number | null {
    if (!this.clips || !this.aims?.length) return null;
    const cell = this.grid * this.pxPerBeat;
    const reach = (cell > 0 ? Math.min(STICK_PX, Math.max(2, cell * 0.6)) : STICK_PX) / this.pxPerBeat;
    const at = nearestAim(this.aims, beat).beat;
    return Math.abs(at - beat) < reach ? at : null;
  }

  /** Of two places to stick to, the nearer. */
  private static nearer(beat: number, a: number | null, b: number | null): number | null {
    return a === null ? b : b === null || Math.abs(a - beat) <= Math.abs(b - beat) ? a : b;
  }

  /** A marker, a fade's handle, the place on the beat or a border under the pointer (an audio track). */
  private clipHoldAt(x: number, y: number, edgeReach = EDGE_MOUSE): ClipHold | null {
    const tools = this.clips;
    if (!tools || x < this.keysW || y < this.rowsTop || this.inLane(y)) return null;
    const top = this.yOf(0) + 2;
    const bottom = top + this.rowH - 5;
    if (y > bottom + 2) return null;
    for (let i = this.notesList.length - 1; i >= 0; i--) {
      const n = this.notesList[i];
      const x0 = this.xOf(n.start);
      const x1 = this.xOf(n.start + n.length);
      if (x < x0 - 1 || x > x1 + 2) continue;
      const sel = this.selected.has(n.id);
      const wide = x1 - x0 > edgeReach * 4;
      if (sel && wide && y < top + CLIP_LABEL_H) {
        const f = this.fadeX(n);
        if (Math.abs(x - f.in) <= edgeReach) return { kind: "fade", note: n, side: "start" };
        if (Math.abs(x - f.out) <= edgeReach) return { kind: "fade", note: n, side: "end" };
      }
      if ((sel || n.clip?.head !== undefined) && wide && y > bottom - HEAD_H && Math.abs(x - this.xOf(tools.head(n))) <= edgeReach) return { kind: "head", note: n };
      // (The nearest marker — between two close ones there is room left to take hold of the clip itself.)
      const places = [x0, ...(n.clip?.marks ?? []).map((m) => this.xOf(n.start + m.beat)), x1];
      for (let k = 1; k < places.length - 1; k++) {
        const reach = Math.min(edgeReach, (x < places[k] ? places[k] - places[k - 1] : places[k + 1] - places[k]) / 3);
        if (Math.abs(x - places[k]) <= Math.max(1.5, reach)) return { kind: "mark", note: n, index: k - 1 };
      }
    }
    for (const left of this.notesList) {
      const at = left.start + left.length;
      if (Math.abs(this.xOf(at) - x) > BORDER_PX) continue;
      const right = this.notesList.find((n) => n !== left && Math.abs(n.start - at) < 1e-6);
      if (right) return { kind: "border", left, right };
    }
    return null;
  }

  /** Where a clip's fades end (x). */
  private fadeX(n: Note): { in: number; out: number } {
    const tools = this.clips!;
    const at = (sec: number) => {
      // (Beats by their seconds: straight between the clip's ends is near enough for a handle.)
      const a = tools.sec(n.start);
      const b = tools.sec(n.start + n.length);
      return this.xOf(n.start + (n.length * sec) / Math.max(1e-9, b - a));
    };
    const len = tools.sec(n.start + n.length) - tools.sec(n.start);
    return { in: at(Math.min(len, n.clip?.fadeIn ?? 0)), out: at(Math.max(0, len - (n.clip?.fadeOut ?? 0))) };
  }

  private noteAt(x: number, y: number, edgeReach = EDGE_MOUSE): { note: Note; edge: Edge | null } | null {
    if (x < this.keysW || y < this.rowsTop || this.inLane(y)) return null;
    const pitch = this.pitchAt(y);
    if (this.clips) {
      // (An edge lying under another clip: there to be taken hold of all the same.)
      let best: { note: Note; edge: Edge } | null = null;
      let near = edgeReach;
      for (const n of this.notesList) {
        const x0 = this.xOf(n.start);
        const x1 = this.xOf(n.start + n.length);
        if (x1 - x0 <= edgeReach * 2) continue;
        const reach = Math.min(near, (x1 - x0) / 3);
        if (x >= x0 && x - x0 <= reach) [best, near] = [{ note: n, edge: "start" }, x - x0];
        else if (x <= x1 + 2 && x1 - x <= reach) [best, near] = [{ note: n, edge: "end" }, Math.abs(x1 - x)];
      }
      if (best) return best;
    }
    for (let i = this.notesList.length - 1; i >= 0; i--) {
      const n = this.notesList[i];
      if (n.pitch !== pitch) continue;
      const x0 = this.xOf(n.start);
      const x1 = this.xOf(n.start + n.length);
      if (x < x0 || x > x1 + 2) continue;
      if (x1 - x0 <= edgeReach * 2) return { note: n, edge: null };
      // (A clip's edges were looked for above; a short one's reach no further than a third of it, so it can still be moved.)
      return { note: n, edge: !this.clips && x >= x1 - edgeReach ? "end" : null };
    }
    return null;
  }

  /** Where the notes end at the bottom (the velocity lane, when shown, is under them). */
  private get notesBottom(): number {
    return this.canvas.clientHeight - this.laneH;
  }

  /** How far the song reaches sideways (beats): past the last note, the loop and the view. */
  private contentBeats(): number {
    return Math.max(songEnd(this.notesList) + this.beatsPerBar * 4, this.clips && this.ref ? songEnd([...this.ref.clips]) : 0, this.loop.end + this.beatsPerBar, this.scrollBeat + this.visibleBeats(), this.beatsPerBar * 8);
  }

  /** The sideways bar: its track (x0…x1 at y0…y1) and its thumb (a…b). */
  private hBar(): { x0: number; x1: number; y0: number; y1: number; a: number; b: number } {
    const x0 = this.keysW;
    const x1 = this.width() - SCROLLBAR;
    const y1 = this.notesBottom;
    const track = Math.max(1, x1 - x0);
    const total = this.contentBeats();
    const len = Math.min(track, Math.max(MIN_THUMB, (this.visibleBeats() / total) * track));
    const a = x0 + (this.scrollBeat / Math.max(1e-9, total - this.visibleBeats())) * (track - len);
    return { x0, x1, y0: y1 - SCROLLBAR, y1, a: Math.min(a, x1 - len), b: Math.min(a, x1 - len) + len };
  }

  /** The up-down bar (pitches, or a drum track's rows). */
  private vBar(): { x0: number; x1: number; y0: number; y1: number; a: number; b: number } {
    const x1 = this.width();
    const y0 = RULER_H;
    const y1 = this.notesBottom - SCROLLBAR;
    const track = Math.max(1, y1 - y0);
    const rows = this.visibleRows();
    const total = this.rowNames ? Math.max(rows, this.rowNames.length) : 128;
    const first = this.rowNames ? this.scrollRow : 127 - this.topPitch;
    const len = Math.min(track, Math.max(MIN_THUMB, (rows / total) * track));
    const room = Math.max(1e-9, total - rows);
    const a = y0 + (Math.max(0, Math.min(room, first)) / room) * (track - len);
    return { x0: x1 - SCROLLBAR, x1, y0, y1, a, b: a + len };
  }

  /** Scrolls so the sideways thumb's start is at x. */
  private scrollToH(thumbStart: number): void {
    const bar = this.hBar();
    const len = bar.b - bar.a;
    const share = Math.max(0, Math.min(1, (thumbStart - bar.x0) / Math.max(1, bar.x1 - bar.x0 - len)));
    this.scrollBeat = share * Math.max(0, this.contentBeats() - this.visibleBeats());
    this.viewTouched = true;
    this.clampView();
    this.draw();
  }

  private scrollToV(thumbStart: number): void {
    const bar = this.vBar();
    const len = bar.b - bar.a;
    const share = Math.max(0, Math.min(1, (thumbStart - bar.y0) / Math.max(1, bar.y1 - bar.y0 - len)));
    const rows = this.visibleRows();
    if (this.rowNames) this.scrollRow = share * Math.max(0, this.rowNames.length - rows);
    else this.topPitch = 127 - share * Math.max(0, 128 - rows);
    this.viewTouched = true;
    this.clampView();
    this.draw();
  }

  private inLane(y: number): boolean {
    return this.laneH > 0 && y >= this.canvas.clientHeight - this.laneH;
  }

  /** The velocity a height in the lane stands for. */
  private velocityAt(y: number): number {
    const ch = this.canvas.clientHeight;
    const top = ch - this.laneH + 6;
    const bottom = ch - 4;
    return Math.max(0.05, Math.min(1, (bottom - y) / Math.max(1, bottom - top)));
  }

  /** Sets the velocity of the notes that start between two x positions (the selected ones only, when some are). */
  private paintVelocity(xa: number, xb: number, value: number): void {
    const lo = Math.min(xa, xb) - 4;
    const hi = Math.max(xa, xb) + 4;
    const only = this.selected.size > 0;
    for (const n of this.notesList) {
      if (only && !this.selected.has(n.id)) continue;
      const x = this.xOf(n.start);
      if (x >= lo && x <= hi) n.velocity = value;
    }
  }

  private clampView(): void {
    this.scrollBeat = Math.max(0, this.scrollBeat);
    if (this.rowNames) {
      this.scrollRow = Math.max(0, Math.min(Math.max(0, this.rowNames.length - Math.floor(this.visibleRows())), Math.round(this.scrollRow)));
      return;
    }
    const rows = this.visibleRows();
    this.topPitch = Math.max(Math.min(127, rows - 1), Math.min(127, this.topPitch));
  }

  // ------------------------------------------------------------- dropped in

  /** The beat a clip let go of at a page position starts at: a clip's end or a line near by, else the grid (`free`: exactly there). */
  dropBeat(clientX: number, free: boolean): number {
    const raw = Math.max(0, this.beatAt(Math.max(this.keysW, clientX - this.canvas.getBoundingClientRect().left)));
    return free ? raw : Math.max(0, PianoRoll.nearer(raw, this.stick(raw, new Set()), this.stickAim(raw)) ?? snap(raw, this.grid));
  }

  /** Shows where something held over the roll would be put (null: nothing is held there). */
  showDrop(mark: { beat: number; length: number | null } | null): void {
    if (this.dropMark?.beat === mark?.beat && this.dropMark?.length === mark?.length) return;
    this.dropMark = mark;
    this.draw();
  }

  // ------------------------------------------------------------- pointer

  private local(e: PointerEvent | MouseEvent): { x: number; y: number } {
    const box = this.canvas.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  }

  /** The menu at a point: on a note, the dropper first (its length and velocity for new notes), and the note joins the selection. */
  private menuAt(x: number, y: number, clientX: number, clientY: number): void {
    const hold = this.clipHoldAt(x, y, COARSE ? EDGE_TOUCH : EDGE_MOUSE);
    const mark = hold?.kind === "mark" ? hold : null;
    const hit = mark ? { note: mark.note } : y >= RULER_H && !this.inLane(y) ? this.noteAt(x, y) : null;
    if (hit) {
      this.lastLength = hit.note.length;
      this.defaultVelocity = hit.note.velocity;
      this.onDefaultsChange();
      if (!this.selected.has(hit.note.id)) this.selected = new Set([hit.note.id]);
      this.draw();
      this.onStateChange();
    }
    this.onMenu(clientX, clientY, hit?.note ?? null, Math.max(0, this.beatAt(x)), mark?.index ?? null);
  }

  private clearLongPress(): void {
    clearTimeout(this.longPress);
    this.longPress = 0;
  }

  private down(e: PointerEvent): void {
    // A right-click during a drag cancels it (as in Domino); otherwise it is the menu (contextmenu).
    if (e.pointerType === "mouse" && e.button === 2) {
      if (this.drag && this.drag.kind !== "pending") {
        this.cancel();
        this.menuSuppressed = true;
      }
      return;
    }
    const middle = e.pointerType === "mouse" && e.button === 1;
    if (e.button !== 0 && e.pointerType === "mouse" && !middle) return;
    this.canvas.focus({ preventScroll: true });
    const { x, y } = this.local(e);
    const fine = e.pointerType === "mouse" || e.pointerType === "pen";
    this.canvas.setPointerCapture(e.pointerId);
    this.gestureStart = this.snapshot();
    if (middle) {
      // The middle button drags the view anywhere (and does not start the browser's auto-scroll).
      e.preventDefault();
      this.drag = { kind: "pan", x, y, beat: this.scrollBeat, top: this.rowNames ? this.scrollRow : this.topPitch };
      return;
    }
    // The scroll bars: drag the thumb, or press the track to bring the thumb there.
    const h = this.hBar();
    if (x >= h.x0 && x <= h.x1 && y >= h.y0 && y <= h.y1) {
      if (x < h.a || x > h.b) this.scrollToH(x - (h.b - h.a) / 2);
      this.drag = { kind: "scrollH", grab: x - this.hBar().a };
      return;
    }
    const v = this.vBar();
    if (x >= v.x0 && x <= v.x1 && y >= v.y0 && y <= v.y1) {
      if (y < v.a || y > v.b) this.scrollToV(y - (v.b - v.a) / 2);
      this.drag = { kind: "scrollV", grab: y - this.vBar().a };
      return;
    }
    if (y < RULER_H && x >= this.keysW) {
      this.drag = { kind: "ruler", x, moved: false };
      return;
    }
    if (this.inLane(y) && this.line) {
      if (x < this.keysW) {
        this.drag = null;
        return;
      }
      const line = this.line;
      this.lineStart = line.points.map((q) => ({ ...q }));
      let index = this.pointAt(x, y);
      const added = index < 0;
      if (added) {
        // A new point where it was tapped (on the grid).
        const beat = Math.max(0, snap(this.beatAt(x), e.altKey ? 0 : this.grid));
        const point = { beat, value: this.lineValueAt(y) };
        index = line.points.findIndex((q) => q.beat > beat);
        if (index < 0) index = line.points.length;
        line.points.splice(index, 0, point);
      }
      this.drag = { kind: "point", index, moved: false, x, y, added };
      this.draw();
      return;
    }
    if (this.inLane(y)) {
      // (a little into the keys too: the bar of a note at the left edge starts right on it)
      if (x < this.keysW - 8) {
        this.drag = null;
        return;
      }
      const value = this.velocityAt(y);
      this.drag = { kind: "velocity", x, value };
      this.paintVelocity(x, x, value);
      this.draw();
      return;
    }
    if (x < this.keysW) {
      // A drum row's name selects its notes; a key sounds its pitch.
      if (this.rowNames) this.selectRow(this.pitchAt(y), e.shiftKey);
      this.onPreview(this.pitchAt(y));
      this.drag = null;
      return;
    }
    if (e.pointerType === "touch") {
      this.clearLongPress();
      const clientX = e.clientX;
      const clientY = e.clientY;
      this.longPress = window.setTimeout(() => {
        this.longPress = 0;
        const d = this.drag;
        // Only a finger that stayed put: nothing moved, nothing scrolled.
        if (!d || (d.kind !== "pending" && !((d.kind === "move" || d.kind === "border" || d.kind === "mark" || d.kind === "head" || d.kind === "fade") && !d.moved) && d.kind !== "resize")) return;
        if (d.kind === "resize") this.restore(this.gestureStart);
        this.drag = null;
        this.menuAt(x, y, clientX, clientY);
      }, LONG_PRESS_MS);
    }
    const hold = e.shiftKey ? null : this.clipHoldAt(x, y, fine ? EDGE_MOUSE : EDGE_TOUCH);
    if (hold) {
      const ctrl = e.ctrlKey || e.metaKey;
      if (hold.kind === "border") this.drag = { kind: "border", left: { ...hold.left }, right: { ...hold.right }, stretch: this.stretchMode !== e.altKey, ctrl, x, moved: false };
      else {
        if (!this.selected.has(hold.note.id)) this.selected = new Set([hold.note.id]);
        if (hold.kind === "mark" && e.altKey) {
          this.drag = null;
          this.putClips([this.clips!.removeMark(hold.note, hold.index)]);
          return;
        }
        const clip = { ...hold.note };
        if (hold.kind === "mark") this.drag = { kind: "mark", clip, index: hold.index, slide: ctrl, x, moved: false };
        else if (hold.kind === "head") this.drag = { kind: "head", clip, x, moved: false };
        else this.drag = { kind: "fade", clip, side: hold.side, x, moved: false };
      }
      this.draw();
      this.onStateChange();
      return;
    }
    const hit = this.noteAt(x, y, fine ? EDGE_MOUSE : EDGE_TOUCH);
    if (hit) {
      if (e.shiftKey && fine) {
        if (this.selected.has(hit.note.id)) this.selected.delete(hit.note.id);
        else this.selected.add(hit.note.id);
        this.drag = null;
        this.draw();
        this.onStateChange();
        return;
      }
      if (!this.selected.has(hit.note.id)) this.selected = new Set([hit.note.id]);
      if ((e.ctrlKey || e.metaKey) && !hit.edge) {
        // Ctrl-drag: the copies move, the originals stay.
        const copies = shifted(this.selection(), 0, 0);
        this.notesList.push(...copies);
        const anchorCopy = copies[this.selection().indexOf(hit.note)] ?? copies[0];
        this.selected = new Set(copies.map((n) => n.id));
        this.startMove(anchorCopy, x, y, true);
      } else if (hit.edge) {
        this.drag = { kind: "resize", anchor: hit.note, orig: this.origOfSelection(), ctrl: e.ctrlKey || e.metaKey, edge: hit.edge, stretch: !!this.clips && this.stretchMode !== e.altKey, x, moved: false };
      } else this.startMove(hit.note, x, y, e.ctrlKey || e.metaKey);
      this.draw();
      this.onStateChange();
      return;
    }
    this.drag = { kind: "pending", x, y, shift: e.shiftKey, fine };
  }

  private startMove(anchor: Note, x: number, y: number, ctrl = false): void {
    this.drag = { kind: "move", anchor, x, y, orig: this.origOfSelection(), moved: false, lastPitch: anchor.pitch, ctrl };
  }

  /** Off the grid for this move: Alt, or Ctrl pressed after the drag began (Domino's temporary snap toggle). */
  private static free(e: PointerEvent, ctrlAtStart: boolean): boolean {
    return e.altKey || (!ctrlAtStart && (e.ctrlKey || e.metaKey));
  }

  private origOfSelection(): Map<number, Note> {
    return new Map(this.selection().map((n) => [n.id, { ...n }]));
  }

  private move(e: PointerEvent): void {
    const d = this.drag;
    const { x, y } = this.local(e);
    if (!d) {
      if (e.pointerType === "mouse") {
        const hold = this.clipHoldAt(x, y);
        const hit = this.noteAt(x, y);
        const h = this.hBar();
        const v = this.vBar();
        const onBar = (x >= h.x0 && x <= h.x1 && y >= h.y0 && y <= h.y1) || (x >= v.x0 && y >= v.y0 && y <= v.y1);
        this.canvas.style.cursor = onBar ? "default" : y < RULER_H ? "pointer" : hold ? (hold.kind === "border" ? "col-resize" : hold.kind === "mark" && e.altKey ? "not-allowed" : "ew-resize") : hit?.edge ? (this.clips && this.stretchMode !== e.altKey ? "col-resize" : "ew-resize") : hit ? "move" : "default";
      }
      return;
    }
    switch (d.kind) {
      case "pending": {
        if (Math.hypot(x - d.x, y - d.y) < TAP_PX) return;
        this.clearLongPress();
        if (d.fine || this.selectMode) this.drag = { kind: "box", x0: d.x, y0: d.y, x1: x, y1: y, add: d.shift ? new Set(this.selected) : new Set() };
        else this.drag = { kind: "pan", x: d.x, y: d.y, beat: this.scrollBeat, top: this.rowNames ? this.scrollRow : this.topPitch };
        this.move(e);
        return;
      }
      case "pan":
        this.viewTouched = true;
        this.scrollBeat = d.beat - (x - d.x) / this.pxPerBeat;
        if (this.rowNames) this.scrollRow = Math.round(d.top - (y - d.y) / this.rowH);
        else this.topPitch = d.top + (y - d.y) / this.rowH;
        this.clampView();
        this.draw();
        return;
      case "box": {
        d.x1 = x;
        d.y1 = y;
        const b0 = Math.min(this.beatAt(d.x0), this.beatAt(d.x1));
        const b1 = Math.max(this.beatAt(d.x0), this.beatAt(d.x1));
        const p0 = Math.min(this.pitchAt(d.y0), this.pitchAt(d.y1));
        const p1 = Math.max(this.pitchAt(d.y0), this.pitchAt(d.y1));
        this.selected = new Set(d.add);
        for (const n of this.notesList) if (n.pitch >= p0 && n.pitch <= p1 && n.start < b1 && n.start + n.length > b0) this.selected.add(n.id);
        this.draw();
        return;
      }
      case "move": {
        if (!d.moved && Math.hypot(x - d.x, y - d.y) < TAP_PX) return;
        d.moved = true;
        this.clearLongPress();
        const anchorOrig = d.orig.get(d.anchor.id)!;
        const raw = anchorOrig.start + (x - d.x) / this.pxPerBeat;
        const free = PianoRoll.free(e, d.ctrl) || (!!this.clips && e.shiftKey);
        // (A clip with a place of its own for the beat goes by that; what comes before it sticks out ahead.)
        const ahead = this.clips ? this.clips.head(anchorOrig) - anchorOrig.start : 0;
        const aim = free ? null : this.stickAim(raw + ahead);
        let dBeat = (free ? raw : (aim ?? snap(raw + ahead, this.grid)) - ahead) - anchorOrig.start;
        if (this.clips && !free && ahead === 0) {
          // Against a neighbour: its edge rather than the grid.
          const moving = new Set(d.orig.keys());
          const left = PianoRoll.nearer(raw, aim, this.stick(raw, moving));
          const right = this.stick(raw + anchorOrig.length, moving);
          if (left !== null) dBeat = left - anchorOrig.start;
          else if (right !== null) dBeat = right - anchorOrig.length - anchorOrig.start;
        }
        const earliest = Math.min(...[...d.orig.values()].map((n) => n.start));
        dBeat = Math.max(-earliest, dBeat);
        const dPitch = this.pitchAt(y) - this.pitchAt(d.y);
        if (this.clips) this.take(this.clips.moved([...d.orig.values()], dBeat));
        else for (const n of this.notesList) {
          const o = d.orig.get(n.id);
          if (!o) continue;
          n.start = o.start + dBeat;
          n.pitch = this.clampP(o.pitch + dPitch);
        }
        if (d.anchor.pitch !== d.lastPitch) {
          d.lastPitch = d.anchor.pitch;
          this.onPreview(d.anchor.pitch);
        }
        this.draw();
        return;
      }
      case "resize": {
        const anchorOrig = d.orig.get(d.anchor.id)!;
        if (this.clips) {
          if (!d.moved && Math.abs(x - d.x) < TAP_PX) return;
          d.moved = true;
          this.clearLongPress();
          const from = d.edge === "end" ? anchorOrig.start + anchorOrig.length : anchorOrig.start;
          const raw = from + (x - d.x) / this.pxPerBeat;
          const free = e.shiftKey || (!d.ctrl && (e.ctrlKey || e.metaKey));
          const at = free ? raw : (PianoRoll.nearer(raw, this.stick(raw, new Set(d.orig.keys())), this.stickAim(raw)) ?? snap(raw, this.grid));
          const held = [...d.orig.values()];
          const put = new Map(this.clips.edge(held, anchorOrig, d.edge, Math.max(0, at), d.stretch).map((n) => [n.id, n]));
          for (const n of this.notesList) {
            const now = put.get(n.id);
            if (now) Object.assign(n, { start: now.start, length: now.length, clip: now.clip });
          }
          this.draw();
          this.onStateChange();
          return;
        }
        const rawEnd = this.beatAt(x);
        const minLen = this.grid > 0 ? this.grid : MIN_LENGTH;
        const end = PianoRoll.free(e, d.ctrl) ? rawEnd : snap(rawEnd, this.grid);
        this.clearLongPress();
        const dLen = Math.max(minLen, end - anchorOrig.start) - anchorOrig.length;
        for (const n of this.notesList) {
          const o = d.orig.get(n.id);
          if (o) n.length = Math.max(minLen, o.length + dLen);
        }
        this.lastLength = d.anchor.length;
        this.onDefaultsChange();
        this.draw();
        return;
      }
      case "border":
      case "mark":
      case "head":
      case "fade": {
        if (!d.moved && Math.abs(x - d.x) < TAP_PX) return;
        d.moved = true;
        this.clearLongPress();
        this.dragHold(d, (x - d.x) / this.pxPerBeat, e);
        this.draw();
        this.onStateChange();
        return;
      }
      case "scrollH":
        this.scrollToH(x - d.grab);
        return;
      case "scrollV":
        this.scrollToV(y - d.grab);
        return;
      case "velocity": {
        d.value = this.velocityAt(y);
        this.paintVelocity(d.x, x, d.value);
        d.x = x;
        this.draw();
        return;
      }
      case "point": {
        const line = this.line;
        if (!line) return;
        if (!d.moved && Math.hypot(x - d.x, y - d.y) < TAP_PX) return;
        d.moved = true;
        // Between its neighbours (the points stay in order).
        const prev = line.points[d.index - 1]?.beat ?? 0;
        const next = line.points[d.index + 1]?.beat ?? Infinity;
        const beat = Math.max(prev, Math.min(next, Math.max(0, snap(this.beatAt(x), e.altKey ? 0 : this.grid))));
        line.points[d.index] = { beat, value: this.lineValueAt(y) };
        this.draw();
        return;
      }
      case "ruler": {
        if (!d.moved && Math.abs(x - d.x) < TAP_PX) return;
        d.moved = true;
        const g = Math.max(this.grid || 0.25, 0.25);
        const a = snapDown(Math.max(0, this.beatAt(Math.min(d.x, x))), g);
        const b = Math.max(a + g, snap(this.beatAt(Math.max(d.x, x)), g));
        this.loop = { start: a, end: b, on: true };
        this.draw();
        return;
      }
    }
  }

  /** A clip's marker, place on the beat, fade or border dragged by so many beats. */
  private dragHold(d: Extract<Drag, { kind: "border" | "mark" | "head" | "fade" }>, by: number, e: PointerEvent): void {
    const tools = this.clips;
    if (!tools) return;
    const free = e.shiftKey || (!(d.kind === "mark" ? d.slide : d.kind === "border" && d.ctrl) && (e.ctrlKey || e.metaKey));
    const onGrid = (beat: number) => Math.max(0, free ? beat : (this.stickAim(beat) ?? snap(beat, this.grid)));
    if (d.kind === "border") {
      const at = onGrid(d.right.start + by);
      let [left] = tools.edge([d.left], d.left, "end", at, d.stretch);
      // (Where the one can go no further, the other stays with it.)
      const [right] = tools.edge([d.right], d.right, "start", left.start + left.length, d.stretch);
      if (Math.abs(right.start - left.start - left.length) > 1e-6) [left] = tools.edge([d.left], d.left, "end", right.start, d.stretch);
      this.take([left, right]);
    } else if (d.kind === "mark") {
      const at = d.clip.start + (d.clip.clip?.marks?.[d.index]?.beat ?? 0) + by;
      // (Put right by hand and ear: a marker moved alone is not for the grid.)
      this.take([tools.moveMark(d.clip, d.index, d.slide ? at : onGrid(at), d.slide)]);
    } else if (d.kind === "head") this.take([tools.setHead(d.clip, Math.max(d.clip.start, tools.head(d.clip) + by))]);
    else {
      const a = tools.sec(d.clip.start);
      const b = tools.sec(d.clip.start + d.clip.length);
      const { fadeIn = 0, fadeOut = 0, ...clip } = d.clip.clip!;
      const moved = (by * (b - a)) / d.clip.length;
      const put = (v: number, other: number) => {
        const sec = Math.max(0, Math.min(b - a - other, v));
        return sec < 0.004 ? 0 : sec;
      };
      const f = d.side === "start" ? { fadeIn: put(fadeIn + moved, fadeOut), fadeOut } : { fadeIn, fadeOut: put(fadeOut - moved, fadeIn) };
      this.take([{ ...d.clip, clip: { ...clip, ...(f.fadeIn ? { fadeIn: f.fadeIn } : {}), ...(f.fadeOut ? { fadeOut: f.fadeOut } : {}) } }]);
    }
  }

  private up(e: PointerEvent): void {
    this.clearLongPress();
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    const { x, y } = this.local(e);
    switch (d.kind) {
      case "pending": {
        if (this.rowNames && this.rowNames.length === 0) return; // a drum track with no rows yet
        // Beside the clips: only the position goes there (recordings are dropped in, not tapped in).
        if (this.clips) {
          // (On the other track's waveform: exactly at what was pointed at, as on a clip.)
          this.onCursor(Math.max(0, this.inRef(x, y) ? this.beatAt(x) : snap(this.beatAt(x), this.grid)));
          this.draw();
          return;
        }
        // A tap on empty grid: a note there.
        const start = Math.max(0, snapDown(this.beatAt(x), this.grid));
        const note: Note = { id: newId(), start, length: this.lastLength, pitch: this.pitchAt(y), velocity: this.defaultVelocity };
        this.notesList.push(note);
        this.selected = new Set([note.id]);
        this.finishGesture();
        this.onPreview(note.pitch);
        return;
      }
      case "ruler": {
        if (d.moved) {
          this.onLoopChange({ ...this.loop });
          return;
        }
        const now = performance.now();
        const play = now - this.lastRulerTap < DOUBLE_TAP_MS;
        this.lastRulerTap = play ? 0 : now;
        this.onSeek(Math.max(0, snap(this.beatAt(x), this.grid)), play);
        return;
      }
      case "box":
      case "pan":
      case "scrollH":
      case "scrollV":
        this.draw();
        this.onStateChange();
        return;
      case "border":
      case "mark":
      case "head":
      case "fade":
        if (d.moved) this.finishGesture();
        else this.onCursor(Math.max(0, this.beatAt(x)));
        return;
      case "move":
      case "resize":
      case "velocity":
        // A click on a clip: the position is there, as exactly as it was pointed at.
        if (this.clips && d.kind !== "velocity" && !d.moved) {
          // (Ctrl, for a copy that went nowhere.)
          if (d.kind === "move" && d.ctrl) this.removeIds(new Set(d.orig.keys()));
          this.onCursor(Math.max(0, this.beatAt(x)));
          this.draw();
          return;
        }
        this.finishGesture();
        return;
      case "point": {
        if (!this.line) return;
        // A second tap on the same point (not moved) removes it.
        if (!d.moved && !d.added) {
          const now = performance.now();
          if (this.lastPointTap.index === d.index && now - this.lastPointTap.at < DOUBLE_TAP_MS) {
            this.lastPointTap = { at: 0, index: -1 };
            this.removePoint(d.index);
            return;
          }
          this.lastPointTap = { at: now, index: d.index };
          this.draw();
          return;
        }
        this.lastPointTap = { at: 0, index: -1 };
        this.onLineChange(this.line.points.map((q) => ({ ...q })));
        this.draw();
        return;
      }
    }
  }

  private cancel(): void {
    this.clearLongPress();
    if (this.drag?.kind === "point" && this.line) {
      this.line.points = this.lineStart.map((q) => ({ ...q }));
      this.drag = null;
      this.draw();
      return;
    }
    if (this.drag && this.drag.kind !== "pan" && this.drag.kind !== "pending" && this.drag.kind !== "scrollH" && this.drag.kind !== "scrollV") this.restore(this.gestureStart);
    this.drag = null;
  }

  /** A drag or a tap ended: one undoable step if anything changed. */
  private finishGesture(): void {
    sortNotes(this.notesList);
    if (this.snapshot() !== this.gestureStart) {
      this.onChange(this.notesList);
    }
    this.draw();
    this.onStateChange();
  }

  private doubleClick(e: MouseEvent): void {
    const { x, y } = this.local(e);
    if (this.line && this.inLane(y)) return; // (a point's double-tap is seen in up())
    const hit = this.noteAt(x, y);
    if (this.clips && (hit || this.inRef(x, y))) {
      this.onSeek(Math.max(0, this.beatAt(x)), true);
      return;
    }
    if (hit && !hit.edge) this.edit(() => this.removeIds(new Set([hit.note.id])));
  }

  private wheel(e: WheelEvent): void {
    const { x } = this.local(e);
    e.preventDefault();
    this.viewTouched = true;
    if (e.ctrlKey || e.metaKey) {
      this.zoom(Math.exp(-e.deltaY * 0.01), Math.max(this.keysW, x));
      return;
    }
    const unit = e.deltaMode === 1 ? 16 : 1;
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      const delta = (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) * unit;
      this.scrollBeat += delta / this.pxPerBeat;
    } else if (this.rowNames) this.scrollRow += Math.sign(e.deltaY);
    else this.topPitch -= (e.deltaY * unit) / this.rowH / 2;
    this.clampView();
    this.draw();
  }

  private key(e: KeyboardEvent): void {
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    let handled = true;
    if (k === "delete" || k === "backspace") this.deleteSelected();
    else if (k === "escape") {
      this.selected.clear();
      this.draw();
      this.onStateChange();
    } else if (k === " " || e.code === "Space") this.onTogglePlay();
    else if (mod && k === "a") this.selectAll();
    else if (mod && k === "c") this.copy();
    else if (mod && k === "x") this.copy(true);
    else if (mod && k === "v") this.paste();
    else if (mod && k === "d") this.duplicateSelected();
    else if (mod && (k === "y" || (k === "z" && e.shiftKey))) this.onUndoKey(true);
    else if (mod && k === "z") this.onUndoKey(false);
    else if (k === "arrowup" || k === "arrowdown") this.transposeSelected((k === "arrowup" ? 1 : -1) * (e.shiftKey ? 12 : 1));
    else if (k === "arrowleft" || k === "arrowright") this.nudgeSelected((k === "arrowright" ? 1 : -1) * (this.grid || 0.25));
    else if (!mod && k === "s" && this.clips) this.onCutKey();
    else if (!mod && k === "w" && this.clips) this.onMarkKey();
    else if (mod && (k === "pageup" || k === "pagedown")) this.onTrackStep(k === "pageup" ? -1 : 1);
    else handled = false;
    if (handled) {
      e.preventDefault();
      // (The page's own Space / Ctrl+Z belong to the material editor.)
      e.stopPropagation();
    }
  }

  // ------------------------------------------------------------- drawing

  /** A clip's outline between two x, up to `half` over and under `middle`, in the colour set. (false: its recording is not there.) */
  private drawWave(g: CanvasRenderingContext2D, n: Note, left: number, right: number, middle: number, half: number): boolean {
    const wave = this.clips!.wave(n);
    if (!wave || !n.clip) return false;
    const plays = this.clips!.plays(n);
    const sampleAt = (x: number) => plays.source(this.beatAt(x)) * wave.sampleRate;
    const tall = (half * Math.min(1, n.velocity)) / Math.max(1e-4, wave.peaks.top);
    let a = sampleAt(Math.floor(left));
    for (let x = Math.floor(left); x < right; x++) {
      const b = sampleAt(x + 1);
      const p = wave.peaks.between(a, b);
      a = b;
      if (p) g.fillRect(x, middle - p[1] * tall, 1, Math.max(1, (p[1] - p[0]) * tall));
    }
    return true;
  }

  /** 原曲の波形: the other track's clips in their strip, on the same beats (only to look at). */
  private drawRef(g: CanvasRenderingContext2D, cw: number): void {
    if (!this.clips || !this.ref) return;
    g.save();
    g.beginPath();
    g.rect(this.keysW, RULER_H, cw - this.keysW, REF_H);
    g.clip();
    g.fillStyle = cssVar("--outside");
    g.fillRect(this.keysW, RULER_H, cw - this.keysW, REF_H);
    g.fillStyle = cssVar("--muted");
    for (const n of this.ref.clips) {
      const left = Math.max(this.keysW, this.xOf(n.start));
      const right = Math.min(cw, this.xOf(n.start + n.length));
      if (right <= left) continue;
      g.globalAlpha = 0.8;
      if (!this.drawWave(g, n, left, right, RULER_H + REF_H / 2, REF_H / 2 - 3)) g.fillRect(left, RULER_H + REF_H / 2, right - left, 1);
    }
    g.restore();
  }

  /** An audio track's clip: its name (and speed) over the stretch of the recording it plays. */
  private drawClip(g: CanvasRenderingContext2D, n: Note, x0: number, x1: number, y: number, sel: boolean, cw: number): void {
    const tools = this.clips!;
    const left = Math.max(this.keysW, x0);
    const right = Math.min(cw, x1);
    const top = y + 2;
    const h = this.rowH - 5;
    const color = cssVar(sel ? "--warn" : "--accent");
    g.save();
    g.beginPath();
    g.rect(left, top, Math.max(2, right - left), h);
    g.clip();
    g.fillStyle = color;
    g.globalAlpha = sel ? 0.24 : 0.16;
    g.fillRect(left, top, right - left, h);
    g.globalAlpha = 1;
    g.fillRect(left, top, right - left, CLIP_LABEL_H);
    const plays = tools.plays(n);
    const middle = top + CLIP_LABEL_H + (h - CLIP_LABEL_H) / 2;
    if (!this.drawWave(g, n, left, right, middle, (h - CLIP_LABEL_H) / 2 - 2)) {
      g.globalAlpha = 0.5;
      g.fillRect(left, middle, right - left, 1);
      g.globalAlpha = 1;
    }
    const marked = plays.parts.length > 1;
    const speed = marked || plays.parts[0].rate === 1 ? "" : `×${plays.parts[0].rate.toFixed(2)} `;
    if (marked) {
      // Between its markers: how much each stretch is run faster (red) or slower (blue).
      g.font = "10px system-ui, sans-serif";
      plays.parts.forEach((p, i) => {
        const a = Math.max(left, this.xOf(p.beat));
        const b = Math.min(right, i + 1 < plays.parts.length ? this.xOf(plays.parts[i + 1].beat) : x1);
        if (b <= a || Math.abs(p.rate - 1) < SAME_RATE) return;
        g.fillStyle = cssVar(p.rate > 1 ? "--pitch-edited" : "--band-head");
        g.globalAlpha = Math.min(0.4, 0.1 + 0.2 * Math.abs(Math.log2(p.rate)));
        g.fillRect(a, top + CLIP_LABEL_H, b - a, h - CLIP_LABEL_H);
        g.globalAlpha = 1;
        g.fillRect(a, top + CLIP_LABEL_H, b - a, 3);
        if (b - a < 34) return;
        g.fillStyle = cssVar("--text");
        g.fillText(`×${p.rate.toFixed(2)}`, a + 5, top + CLIP_LABEL_H + 11);
      });
      for (const p of plays.parts.slice(1)) {
        const x = Math.round(this.xOf(p.beat));
        g.fillStyle = cssVar("--text");
        g.fillRect(x, top + CLIP_LABEL_H, 1, h - CLIP_LABEL_H);
        g.beginPath();
        g.moveTo(x - 5, top + CLIP_LABEL_H);
        g.lineTo(x + 6, top + CLIP_LABEL_H);
        g.lineTo(x + 0.5, top + CLIP_LABEL_H + 8);
        g.fill();
      }
    }
    this.drawFades(g, n, x0, x1, top, h, sel);
    const head = this.xOf(tools.head(n));
    if (sel || head > x0 + 0.5) {
      // 拍に置く点: what of the clip goes on the grid.
      g.fillStyle = cssVar("--text");
      g.globalAlpha = head > x0 + 0.5 ? 1 : 0.45;
      if (head > x0 + 0.5) for (let yy = top + CLIP_LABEL_H; yy < top + h; yy += 5) g.fillRect(Math.round(head), yy, 1, 2);
      g.beginPath();
      g.moveTo(head - 6, top + h);
      g.lineTo(head + 7, top + h);
      g.lineTo(head + 0.5, top + h - 9);
      g.fill();
      g.globalAlpha = 1;
    }
    g.fillStyle = cssVar("--accent-text");
    g.font = "11px system-ui, sans-serif";
    // (A selected one's fade handle stands in its corner.)
    if (right - left > 20) g.fillText(speed + (this.noteLabel?.(n) ?? ""), left + (sel ? 13 : 4), top + CLIP_LABEL_H / 2 + 0.5);
    g.restore();
    // Its edges, so that pieces cut from one another show as pieces.
    g.fillStyle = sel ? cssVar("--text") : color;
    if (x0 >= this.keysW) g.fillRect(Math.round(x0), top, 1, h);
    if (x1 <= cw && x1 > this.keysW) g.fillRect(Math.round(x1) - 1, top, 1, h);
    if (sel) {
      g.strokeStyle = cssVar("--text");
      g.lineWidth = 1;
      g.strokeRect(left + 0.5, top + 0.5, Math.max(2, right - left - 1), h - 1);
    }
  }

  /** A clip's own fades as lines, and (selected) the handles that set them. */
  private drawFades(g: CanvasRenderingContext2D, n: Note, x0: number, x1: number, top: number, h: number, sel: boolean): void {
    const f = this.fadeX(n);
    g.strokeStyle = cssVar("--text");
    g.lineWidth = 1.5;
    g.beginPath();
    if (f.in > x0 + 0.5) {
      g.moveTo(x0, top + h);
      g.lineTo(f.in, top + CLIP_LABEL_H);
    }
    if (f.out < x1 - 0.5) {
      g.moveTo(f.out, top + CLIP_LABEL_H);
      g.lineTo(x1, top + h);
    }
    g.stroke();
    if (!sel || x1 - x0 <= EDGE_MOUSE * 4) return;
    g.fillStyle = cssVar("--accent-text");
    for (const x of [Math.max(x0 + 5, f.in), Math.min(x1 - 5, f.out)]) {
      g.beginPath();
      g.arc(x, top + CLIP_LABEL_H / 2, 3.5, 0, Math.PI * 2);
      g.fill();
    }
  }

  /** Where clips run into one another: the crossover. */
  private drawCrossfades(g: CanvasRenderingContext2D, cw: number): void {
    if (!this.clips?.crossfade) return;
    const top = this.yOf(0) + 2 + CLIP_LABEL_H;
    const h = this.rowH - 5 - CLIP_LABEL_H;
    g.save();
    g.beginPath();
    g.rect(this.keysW, top, cw - this.keysW, h);
    g.clip();
    g.strokeStyle = cssVar("--text");
    g.lineWidth = 1.5;
    for (const o of overlaps(this.notesList.map((n) => ({ start: n.start, end: n.start + n.length })))) {
      const a = this.xOf(o.from);
      const b = this.xOf(o.to);
      if (b < this.keysW || a > cw) continue;
      g.beginPath();
      for (let k = 0; k <= 12; k++) {
        const t = k / 12;
        g.lineTo(a + (b - a) * t, top + h * (1 - Math.sin((t * Math.PI) / 2)));
      }
      for (let k = 0; k <= 12; k++) {
        const t = k / 12;
        if (k) g.lineTo(a + (b - a) * t, top + h * (1 - Math.cos((t * Math.PI) / 2)));
        else g.moveTo(a, top);
      }
      g.stroke();
    }
    g.restore();
  }

  /** 狙う線 across the clips: the stronger the sound, the fuller. */
  private drawAims(g: CanvasRenderingContext2D, cw: number, bottom: number): void {
    if (!this.aims) return;
    const from = this.beatAt(this.keysW) - 1;
    const to = this.beatAt(cw);
    const last = new Map<AimKind, number>();
    const colors = new Map((Object.keys(AIM_COLORS) as AimKind[]).map((k) => [k, cssVar(AIM_COLORS[k])]));
    g.save();
    g.beginPath();
    g.rect(this.keysW, RULER_H, cw - this.keysW, bottom - RULER_H);
    g.clip();
    g.lineWidth = 2;
    // (The melody's first: the drums' dashes go over it.)
    for (const drums of [false, true]) {
      for (const a of this.aims) {
        if (a.beat < from || a.beat > to || (a.kind !== "melody") !== drums) continue;
        const x = Math.round(this.xOf(a.beat));
        // (Too many to be told apart at this size.)
        if (x - (last.get(a.kind) ?? -9) < 4) continue;
        last.set(a.kind, x);
        g.strokeStyle = colors.get(a.kind)!;
        g.globalAlpha = 0.25 + 0.65 * a.strength ** 1.5;
        g.setLineDash(AIM_DASH[a.kind]);
        g.lineDashOffset = a.kind === "snare" ? -12 : 0;
        g.beginPath();
        g.moveTo(x, RULER_H);
        g.lineTo(x, bottom);
        g.stroke();
      }
    }
    g.restore();
  }

  /** The places under way in a drag (beats): said how far off whatever is nearest, and before the others. */
  private dragged(): number[] {
    const d = this.drag;
    const tools = this.clips;
    if (!tools || !d || !("moved" in d) || !d.moved) return [];
    const now = (n: Note) => this.notesList.find((x) => x.id === n.id) ?? n;
    if (d.kind === "mark") {
      const n = now(d.clip);
      const m = n.clip?.marks?.[d.index];
      return m ? [n.start + m.beat] : [];
    }
    if (d.kind === "head") return [tools.head(now(d.clip))];
    return d.kind === "move" ? [tools.head(now(d.anchor))] : [];
  }

  /** Under the clips: how far each marker and place on the beat is from the line nearest it. */
  private drawOffs(g: CanvasRenderingContext2D, cw: number, bottom: number): void {
    const tools = this.clips;
    const aims = this.aims;
    if (!aims || !tools) return;
    const held = this.dragged();
    const places = this.notesList.flatMap((n) => [...(n.clip?.marks ?? []).map((m) => n.start + m.beat), ...(n.clip?.head !== undefined ? [tools.head(n)] : [])]);
    const top = Math.min(this.yOf(0) + this.rowH, bottom - OFF_ROWS * OFF_H - 1);
    const ends: number[] = Array(OFF_ROWS).fill(-Infinity);
    const said: { x: number; row: number; w: number; text: string; line: AimLine; now: boolean }[] = [];
    g.save();
    g.beginPath();
    g.rect(this.keysW, RULER_H, cw - this.keysW, bottom - RULER_H);
    g.clip();
    g.font = "11px system-ui, sans-serif";
    g.textBaseline = "middle";
    const put = (beat: number, now: boolean) => {
      const x = this.xOf(beat);
      if (x < this.keysW || x > cw) return;
      const line = nearestAim(aims, beat);
      if (!now && !aimedAt(line, beat)) return;
      const text = offText(tools.sec(beat) - tools.sec(line.beat));
      const w = g.measureText(text).width + 14;
      const at = Math.max(this.keysW, Math.min(cw - w, x - 5));
      // (Where they crowd, a second row; and then no more until zoomed in. The one being dragged is always there.)
      const row = now ? 0 : ends.findIndex((end, r) => end < at && !said.some((s) => s.now && s.row === r && at < s.x + s.w && at + w > s.x));
      if (row < 0) return;
      if (!now) ends[row] = at + w;
      said.push({ x: at, row, w, text, line, now });
    };
    for (const beat of held) put(beat, true);
    // (A piece cut at a marker has its place on the beat there too: said once.)
    let was = -Infinity;
    for (const beat of places.sort((a, b) => a - b)) {
      if (beat - was > 1e-4 && !held.some((h) => Math.abs(h - beat) < 1e-4)) put(beat, false);
      was = beat;
    }
    for (const s of said) {
      const y = top + s.row * OFF_H;
      g.fillStyle = cssVar(s.now ? "--text" : "--panel");
      g.globalAlpha = s.now ? 1 : 0.88;
      g.fillRect(s.x, y, s.w, OFF_H - 1);
      g.globalAlpha = 1;
      g.fillStyle = cssVar(AIM_COLORS[s.line.kind]);
      g.fillRect(s.x, y, 4, OFF_H - 1);
      g.fillStyle = cssVar(s.now ? "--panel" : "--text");
      g.fillText(s.text, s.x + 8, y + OFF_H / 2);
    }
    g.restore();
  }

  draw(): void {
    const dpr = window.devicePixelRatio || 1;
    const cw = this.canvas.clientWidth;
    const ch = this.canvas.clientHeight;
    const W = Math.max(1, Math.round(cw * dpr));
    const H = Math.max(1, Math.round(ch * dpr));
    if (this.canvas.width !== W) this.canvas.width = W;
    if (this.canvas.height !== H) this.canvas.height = H;
    const g = this.canvas.getContext("2d");
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, cw, ch);
    if (this.pendingFrame !== null && ch > 0) {
      const p = this.pendingFrame;
      this.frame(p); // (draws again, sized)
      return;
    }
    this.clampView();

    const rowsMode = this.rowNames !== null;
    const firstPitch = Math.min(this.pitchAt(ch - 1), this.pitchAt(RULER_H));
    const lastPitch = rowsMode ? Math.min(this.rowNames!.length - 1, Math.max(this.pitchAt(ch - 1), this.pitchAt(RULER_H))) : Math.max(this.pitchAt(ch - 1), this.pitchAt(RULER_H));
    const laneTop = ch - this.laneH;
    // Rows: the black keys' rows shaded and a line under every C, or (drum rows) every other row shaded and a line under each.
    for (let p = firstPitch; p <= lastPitch; p++) {
      const y = this.yOf(p);
      if (rowsMode) {
        if (p % 2) {
          g.fillStyle = cssVar("--outside");
          g.fillRect(this.keysW, y, cw - this.keysW, this.rowH);
        }
        g.fillStyle = cssVar("--grid");
        g.fillRect(this.keysW, y + this.rowH - 1, cw - this.keysW, 1);
        continue;
      }
      if (isBlack(p)) {
        g.fillStyle = cssVar("--outside");
        g.fillRect(this.keysW, y, cw - this.keysW, this.rowH);
      }
      if (p % 12 === 0) {
        g.fillStyle = cssVar("--grid-strong");
        g.fillRect(this.keysW, y + this.rowH - 1, cw - this.keysW, 1);
      }
    }
    // The loop range, under everything.
    const lx0 = this.xOf(this.loop.start);
    const lx1 = this.xOf(this.loop.end);
    if (this.loop.on) {
      g.globalAlpha = 0.08;
      g.fillStyle = cssVar("--accent");
      g.fillRect(Math.max(this.keysW, lx0), RULER_H, Math.max(0, Math.min(cw, lx1) - Math.max(this.keysW, lx0)), ch - RULER_H);
      g.globalAlpha = 1;
    }
    this.drawRef(g, cw);
    // Vertical lines: the grid, the beats, the bars. (Over the other track's waveform.)
    const view0 = this.scrollBeat;
    const view1 = this.beatAt(cw);
    // (A grid too fine to be seen at this size: every second, fourth… of its lines.)
    let step = this.grid > 0 ? this.grid : 1;
    while (step < 1 && step * this.pxPerBeat < 6) step = Math.abs(0.5 / step - Math.round(0.5 / step)) < 1e-6 ? step * 2 : 1;
    if (step * this.pxPerBeat < 6) step = this.beatsPerBar;
    for (let b = snapDown(view0, step); b <= view1; b += step) {
      const x = Math.round(this.xOf(b));
      const bar = Math.abs(b / this.beatsPerBar - Math.round(b / this.beatsPerBar)) < 1e-6;
      const beat = Math.abs(b - Math.round(b)) < 1e-6;
      g.fillStyle = cssVar(bar ? "--grid-strong" : "--grid");
      g.globalAlpha = bar || beat ? 1 : 0.5;
      g.fillRect(x, RULER_H, 1, ch - RULER_H);
    }
    g.globalAlpha = 1;

    // Notes.
    const accent = cssVar("--accent");
    const selectedColor = cssVar("--warn");
    const text = cssVar("--text");
    g.font = `${Math.min(11, this.rowH - 3)}px system-ui, sans-serif`;
    g.textBaseline = "middle";
    if (!rowsMode && this.ghosts.length) {
      g.fillStyle = cssVar("--muted");
      for (const n of this.ghosts) {
        if (n.pitch < firstPitch || n.pitch > lastPitch) continue;
        const x0 = this.xOf(n.start);
        const x1 = this.xOf(n.start + n.length);
        if (x1 < this.keysW || x0 > cw) continue;
        const left = Math.max(this.keysW, x0);
        g.globalAlpha = 0.28;
        g.fillRect(left + 0.5, this.yOf(n.pitch) + 2, Math.max(2, x1 - left - 1), this.rowH - 4);
      }
      g.globalAlpha = 1;
    }
    for (const n of this.notesList) {
      if (n.pitch < firstPitch || n.pitch > lastPitch) continue;
      const x0 = this.xOf(n.start);
      const x1 = this.xOf(n.start + n.length);
      if (x1 < this.keysW || x0 > cw) continue;
      const y = this.yOf(n.pitch);
      const sel = this.selected.has(n.id);
      if (this.clips) {
        this.drawClip(g, n, x0, x1, y, sel, cw);
        continue;
      }
      g.globalAlpha = 0.45 + 0.55 * n.velocity;
      g.fillStyle = sel ? selectedColor : accent;
      g.fillRect(Math.max(this.keysW, x0) + 0.5, y + 1, Math.max(2, x1 - Math.max(this.keysW, x0) - 1), this.rowH - 2);
      g.globalAlpha = 1;
      if (sel) {
        g.strokeStyle = text;
        g.lineWidth = 1;
        g.strokeRect(Math.max(this.keysW, x0) + 0.5, y + 1.5, Math.max(2, x1 - Math.max(this.keysW, x0) - 1), this.rowH - 3);
      }
      if (!rowsMode && x1 - x0 > 28 && this.rowH >= 12) {
        g.fillStyle = cssVar("--accent-text");
        g.fillText(NAMES[n.pitch % 12] + (Math.floor(n.pitch / 12) - 1), Math.max(this.keysW, x0) + 3, y + this.rowH / 2);
      }
    }

    this.drawCrossfades(g, cw);
    if (this.clips && this.aims) {
      this.drawAims(g, cw, laneTop);
      this.drawOffs(g, cw, laneTop - SCROLLBAR);
    }
    if (this.rowsTop > RULER_H) {
      // Whose waveform it is, and where it ends.
      g.font = "10px system-ui, sans-serif";
      const w = Math.min(cw - this.keysW, g.measureText(this.ref!.name).width + 8);
      g.fillStyle = cssVar("--panel");
      g.globalAlpha = 0.85;
      g.fillRect(this.keysW, RULER_H, w, 14);
      g.globalAlpha = 1;
      g.fillStyle = text;
      g.fillText(this.ref!.name, this.keysW + 4, RULER_H + 7.5);
      g.fillStyle = cssVar("--grid-strong");
      g.fillRect(this.keysW, this.rowsTop - 1, cw - this.keysW, 1);
    }

    if (this.dropMark) {
      const x0 = Math.max(this.keysW, this.xOf(this.dropMark.beat));
      const x1 = Math.min(cw, this.xOf(this.dropMark.beat + (this.dropMark.length ?? 0)));
      g.fillStyle = cssVar("--accent");
      g.globalAlpha = 0.25;
      if (x1 > x0) g.fillRect(x0, RULER_H, x1 - x0, laneTop - RULER_H);
      g.globalAlpha = 1;
      g.fillRect(Math.round(x0) - 1, RULER_H, 3, laneTop - RULER_H);
    }

    // The scroll bars, over the grid's right and bottom edges.
    {
      const thumb = cssVar("--muted");
      for (const [bar, across] of [[this.hBar(), true], [this.vBar(), false]] as const) {
        g.globalAlpha = 0.12;
        g.fillStyle = thumb;
        g.fillRect(bar.x0, bar.y0, bar.x1 - bar.x0, bar.y1 - bar.y0);
        g.globalAlpha = this.drag?.kind === (across ? "scrollH" : "scrollV") ? 0.85 : 0.6;
        const r = (across ? bar.y1 - bar.y0 : bar.x1 - bar.x0) / 2 - 2;
        g.beginPath();
        if (across) g.roundRect(bar.a, bar.y0 + 2, Math.max(4, bar.b - bar.a), bar.y1 - bar.y0 - 4, r);
        else g.roundRect(bar.x0 + 2, bar.a, bar.x1 - bar.x0 - 4, Math.max(4, bar.b - bar.a), r);
        g.fill();
        g.globalAlpha = 1;
      }
    }

    // The selection box.
    const d = this.drag;
    if (d?.kind === "box") {
      g.strokeStyle = text;
      g.setLineDash([4, 3]);
      g.strokeRect(Math.min(d.x0, d.x1) + 0.5, Math.min(d.y0, d.y1) + 0.5, Math.abs(d.x1 - d.x0), Math.abs(d.y1 - d.y0));
      g.setLineDash([]);
    }

    // The keys on the left (or the drum rows' names).
    g.fillStyle = cssVar("--panel");
    g.fillRect(0, RULER_H, this.keysW, ch - RULER_H);
    if (rowsMode) {
      g.font = `${COARSE ? 13 : 12}px system-ui, sans-serif`;
      for (let p = firstPitch; p <= lastPitch; p++) {
        const y = this.yOf(p);
        g.fillStyle = cssVar(p % 2 ? "--outside" : "--panel");
        g.fillRect(0, y, this.keysW - 1, this.rowH);
        g.fillStyle = cssVar("--text");
        let label = this.rowNames![p] ?? "";
        while (label.length > 1 && g.measureText(label).width > this.keysW - 10) label = label.slice(0, -1);
        g.fillText(label === this.rowNames![p] ? label : `${label.slice(0, -1)}…`, 5, y + this.rowH / 2);
      }
      if (this.rowNames!.length === 0) {
        g.fillStyle = cssVar("--muted");
        g.fillText("行がありません", 5, RULER_H + 16);
      }
    } else for (let p = firstPitch; p <= lastPitch; p++) {
      const y = this.yOf(p);
      g.fillStyle = cssVar(p === this.root ? "--key-root" : isBlack(p) ? "--key-black" : "--key-white");
      g.fillRect(0, y, isBlack(p) ? this.keysW * 0.62 : this.keysW - 1, this.rowH - (isBlack(p) ? 1 : 0));
      if (p % 12 === 0 || p === this.root) {
        g.fillStyle = p === this.root ? cssVar("--accent-text") : cssVar("--muted");
        g.fillText(`${NAMES[p % 12]}${Math.floor(p / 12) - 1}`, 3, y + this.rowH / 2);
      }
    }
    if (this.rowsTop > RULER_H) {
      g.fillStyle = cssVar("--muted");
      g.fillText("原曲", 5, RULER_H + REF_H / 2);
    }
    g.fillStyle = cssVar("--line");
    g.fillRect(this.keysW - 1, RULER_H, 1, ch - RULER_H);

    // A line (automation): straight lines between its points, flat before the first and after the last.
    if (this.line) {
      const line = this.line;
      g.fillStyle = cssVar("--panel");
      g.fillRect(0, laneTop, cw, this.laneH);
      g.fillStyle = cssVar("--line");
      g.fillRect(0, laneTop, cw, 1);
      g.fillStyle = cssVar("--muted");
      g.font = `${COARSE ? 12 : 11}px system-ui, sans-serif`;
      g.fillText(line.label, 4, laneTop + 14);
      const { top, bottom } = this.lineBox();
      // The guide (100 %, the centre).
      const gy = Math.round(this.lineY(line.guide));
      g.fillStyle = cssVar("--grid");
      for (let x = this.keysW; x < cw; x += 6) g.fillRect(x, gy, 3, 1);
      g.fillText(line.format(line.guide), 4, gy + 4);
      if (line.points.length) {
        g.save();
        g.beginPath();
        g.rect(this.keysW, laneTop, cw - this.keysW, this.laneH);
        g.clip();
        g.strokeStyle = accent;
        g.lineWidth = 2;
        g.beginPath();
        const pts = line.points;
        g.moveTo(this.keysW, this.lineY(pts[0].value));
        for (const q of pts) g.lineTo(this.xOf(q.beat), this.lineY(q.value));
        g.lineTo(cw, this.lineY(pts[pts.length - 1].value));
        g.stroke();
        const radius = COARSE ? 6 : 4;
        pts.forEach((q, i) => {
          const px = this.xOf(q.beat);
          if (px < this.keysW - radius || px > cw + radius) return;
          g.fillStyle = d?.kind === "point" && d.index === i ? selectedColor : accent;
          g.beginPath();
          g.arc(px, this.lineY(q.value), radius, 0, Math.PI * 2);
          g.fill();
        });
        g.restore();
        if (d?.kind === "point" && pts[d.index]) {
          g.fillStyle = text;
          const q = pts[d.index];
          g.fillText(line.format(q.value), Math.min(cw - 50, this.xOf(q.beat) + 10), Math.max(top + 10, this.lineY(q.value) - 8));
        }
      } else {
        g.fillStyle = cssVar("--muted");
        g.fillText("タップで点を置き、点をドラッグして動かします(点をダブルタップ・右クリックで消す)", this.keysW + 8, (top + bottom) / 2 + 4);
      }
    }

    // The velocity lane: a bar per note, as high as it is strong.
    if (this.laneH > 0 && !this.line) {
      g.fillStyle = cssVar("--panel");
      g.fillRect(0, laneTop, cw, this.laneH);
      g.fillStyle = cssVar("--line");
      g.fillRect(0, laneTop, cw, 1);
      g.fillStyle = cssVar("--muted");
      g.font = `${COARSE ? 13 : 12}px system-ui, sans-serif`;
      g.fillText("強弱", 5, laneTop + this.laneH / 2);
      const top = laneTop + 6;
      const bottom = ch - 4;
      g.fillStyle = cssVar("--grid");
      g.fillRect(this.keysW, top, cw - this.keysW, 1);
      const barW = COARSE ? 6 : 4;
      for (const n of this.notesList) {
        const x = this.xOf(n.start);
        if (x < this.keysW - barW || x > cw) continue;
        const h = Math.max(2, n.velocity * (bottom - top));
        g.fillStyle = this.selected.has(n.id) ? selectedColor : accent;
        g.fillRect(Math.round(x), bottom - h, barW, h);
      }
      if (d?.kind === "velocity") {
        g.fillStyle = text;
        g.fillText(String(Math.round(d.value * 127)), Math.min(cw - 30, d.x + 8), top + 10);
      }
    }

    // The ruler: bar numbers and the loop.
    g.fillStyle = cssVar("--strip");
    g.fillRect(0, 0, cw, RULER_H);
    if (lx1 > this.keysW && lx0 < cw) {
      g.fillStyle = this.loop.on ? accent : cssVar("--muted");
      g.globalAlpha = this.loop.on ? 0.55 : 0.25;
      g.fillRect(Math.max(this.keysW, lx0), 3, Math.max(0, Math.min(cw, lx1) - Math.max(this.keysW, lx0)), RULER_H - 6);
      g.globalAlpha = 1;
    }
    g.fillStyle = cssVar("--muted");
    const barPx = this.beatsPerBar * this.pxPerBeat;
    const every = barPx >= 28 ? 1 : Math.ceil(28 / barPx);
    for (let bar = Math.floor(view0 / this.beatsPerBar); bar * this.beatsPerBar <= view1; bar++) {
      if (bar % every) continue;
      const x = this.xOf(bar * this.beatsPerBar);
      if (x < this.keysW - 1) continue;
      g.fillRect(Math.round(x), RULER_H - 8, 1, 8);
      g.fillText(String(bar + 1), x + 3, RULER_H / 2);
    }
    // Tempo changes: a mark and the new tempo, low on the ruler.
    g.fillStyle = cssVar("--warn");
    for (const m of this.tempoMarks) {
      const x = this.xOf(m.beat);
      if (x < this.keysW - 1 || x > cw) continue;
      g.fillRect(Math.round(x), 0, 2, RULER_H);
      g.fillText(`♩${+m.bpm.toFixed(1)}`, x + 4, RULER_H - 5);
    }
    // Markers: a flag and the name, high on the ruler.
    g.fillStyle = cssVar("--accent");
    for (const m of this.markers) {
      const x = this.xOf(m.beat);
      if (x < this.keysW - 1 || x > cw) continue;
      g.fillRect(Math.round(x), 0, 2, RULER_H);
      g.fillText(m.name, x + 4, 9);
    }
    g.fillStyle = cssVar("--line");
    g.fillRect(0, RULER_H - 1, cw, 1);

    for (const p of this.pins) {
      const x = Math.round(this.xOf(p.beat));
      if (x < this.keysW - 1 || x > cw) continue;
      g.fillStyle = cssVar("--pitch-edited");
      g.fillRect(x, RULER_H, 2, laneTop - RULER_H);
      g.fillRect(x, RULER_H, 16, 16);
      g.fillStyle = cssVar("--panel");
      g.font = "bold 11px system-ui, sans-serif";
      g.fillText(p.label, x + 5, RULER_H + 8.5);
    }

    // The playhead.
    if (this.playhead !== null) {
      const x = this.xOf(this.playhead);
      if (x >= this.keysW && x <= cw) {
        g.fillStyle = text;
        g.fillRect(Math.round(x), 0, 2, ch);
      }
    }
  }
}
