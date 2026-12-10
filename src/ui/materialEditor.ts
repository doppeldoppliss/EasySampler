// The material editor (素材エディタ, design.md 7.2): the waveform, the
// material's own pitch curve (orange, thin dashed) and the curve after
// flattening (yellow, thick solid — VocalShifter's colours, told apart by
// line as well as colour), the detected root (dotted) and the target note
// (solid), and the synthesis markers as labelled bands with draggable edges.
//
// Time on screen is the material as it will play: removed stretches are
// closed up, with a seam mark where a cut was made. The view can be zoomed
// (Ctrl + wheel, pinch, the +/− buttons) and panned (wheel, two fingers).
//
// Gestures on the plot: drag a handle (the cut and the markers), drag the
// dotted root line up and down (semitones; Alt for cents; double-click
// snaps it to the nearest semitone), or drag across the plot to select a
// stretch of time for a hand correction or a removal.

import { onMaterialGrid, pitchLabel } from "../analysis/pitch";
import type { PitchTrack } from "../analysis/pyin";
import { collapsedTime, expandedTime, normalizeRemoved, type OutputLayout } from "../instrument/layout";
import { clampMarkers } from "../instrument/markers";
import type { Markers, TimeRange } from "../instrument/types";
import { cssVar, el } from "./dom";

export interface EditorMaterial {
  mono: Float32Array;
  sampleRate: number;
  track: PitchTrack;
}

/** Seconds of source time. */
export interface TimeSelection {
  from: number;
  to: number;
}

export interface Vibrato {
  depthCents: number;
  rateHz: number;
  delaySec: number;
}

/** The level over the output (the 水位 in the "after" lane): attack, decay to the sustain level, and the fade at the end. */
export interface LevelShape {
  attackSec: number;
  decaySec: number;
  sustain: number;
  fadeOutSec: number;
}

/** Where playback is: in display time (the material as shown) or in output time (the "after" lane). */
export type Playhead = { kind: "display"; sec: number } | { kind: "output"; sec: number } | null;

type Handle = Exclude<keyof Markers, "removed" | "tailStart">;
/** The grips on the level line: where the fade-in ends, where the fade-out starts. */
type LaneGrip = "fadeIn" | "fadeOut";
/** The longest each fade may be dragged to (seconds), and the grip's reach. */
const MAX_FADE_IN_SEC = 2;
const MAX_FADE_OUT_SEC = 3;

const STRIP_HEIGHT = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches ? 44 : 36;
/** The "after" lane at the bottom: how the output lays out in time. */
const LANE_HEIGHT = 30;
/** The time ruler across the top of the plot: tap to set the play position, double-tap to play from there, drag to scrub. */
const RULER_HEIGHT = 24;
const HANDLE_REACH_MOUSE = 8;
/** On touch the nearest handle within this (CSS px) is grabbed — inside the marker strip only. */
const HANDLE_REACH_TOUCH = 30;
/** A drag shorter than this (CSS px) is a tap: it clears the selection (fingers wobble more than mice). */
const TAP_PX_MOUSE = 4;
const TAP_PX_TOUCH = 10;
/** Two taps this close in time and space are a double tap. */
const DOUBLE_TAP_MS = 350;
const DOUBLE_TAP_PX = 24;
/** The closest zoom: this many seconds across the plot. */
const MIN_VIEW_SEC = 0.05;

// The handles each way of playing uses (no tailStart: 語尾 was taken out; no attack: nothing plays by it).
/** The markers in their order in time (a moved one pushes its neighbours, shown or not). */
const MARKER_ORDER: Handle[] = ["rangeStart", "attack", "sustainStart", "sustainEnd", "rangeEnd"];
/** 録音の終わりまで: the range only (it plays once, at the recording's pace, from end to end). */
const RANGE_HANDLES: Handle[] = ["rangeStart", "rangeEnd"];
/** 伸ばす: the head and the sustain (nothing past the sustain sounds). */
const HELD_HANDLES: Handle[] = ["rangeStart", "sustainStart", "sustainEnd"];
/** 頭部だけ: the head only. */
const HEAD_HANDLES: Handle[] = ["rangeStart", "sustainStart"];

export class MaterialEditor {
  readonly element: HTMLElement;
  private canvas: HTMLCanvasElement;
  private material: EditorMaterial | null = null;
  private markers: Markers | null = null;
  private removed: TimeRange[] = [];
  /** Bumped whenever the material or the display mapping (removed stretches) changes: the waveform columns are redone. */
  private mappingVersion = 0;
  private columns: { key: string; lo: Float32Array; hi: Float32Array } | null = null;
  /** Which parts play (鳴らす部分); a part switched off keeps its waveform and handles but loses its band label. */
  private parts = { sustain: true, tail: true };
  private root = 60;
  /** The note the file is tuned to: where the edited curve is drawn. */
  private target = 60;
  private flatten = 0;
  /** The head drawn as recorded (持続部だけシンセ化). */
  private headKept = false;
  /** The stretches without a pitch are forced onto the note (強制シンセ化): drawn as a line on it, not as dots. */
  private pitchlessForced = false;
  /** How a detected pitch becomes the output pitch (the yellow curve); null = flatten toward the target. */
  private selection: TimeSelection | null = null;
  private layout: OutputLayout | null = null;
  private vibrato: Vibrato | null = null;
  private level: LevelShape | null = null;
  private playhead: Playhead = null;
  /** The visible window, in display seconds. */
  private view = { start: 0, end: 1 };
  private dragging: { handle: Handle; pointerId: number } | null = null;
  private rootDrag: { pointerId: number; grid: number } | null = null;
  /** The material's detected pitch: dragging the root moves it by semitones from this, its cents kept (design.md 60). */
  private detectedRoot: number | null = null;
  private selecting: { pointerId: number; anchor: number; anchorX: number; moved: boolean } | null = null;
  /** Two fingers: pinch to zoom, move to pan. */
  private pointers = new Map<number, number>();
  private pinch: { span: number; start: number; distance: number; centerX: number } | null = null;
  private hover: Handle | "root" | LaneGrip | "seek" | null = null;
  /** Scrubbing: the top strip seeks the original (display seconds), the lane seeks the result (output seconds). */
  private seekDrag: { kind: "original" | "result"; pointerId: number; sec: number; startX: number; moved: boolean } | null = null;
  /** The last tap on the ruler or lane, for double taps. */
  private lastTap: { at: number; x: number; kind: "original" | "result" } | null = null;
  /** Whether the fade grips are shown and grabbable (only while the user is working on the fades). */
  private showGrips = false;
  /** The "判定 …" label chip from the last draw (CSS px): the only place the root line can be grabbed. */
  private rootChip = { x: 0, y: 0, w: 0, h: 0 };
  /** Dragging a fade grip in the "after" lane. */
  private laneDrag: { grip: LaneGrip; pointerId: number; startSec: number; startX: number } | null = null;
  /** The pitch scale of the last draw (CSS px), for turning a pointer's y into a pitch. */
  private scale = { lo: 48, hi: 72, plotHeightCss: 1 };
  /** The "after" lane's horizontal mapping from the last draw (device px). */
  private laneMap = { x: 0, width: 1, totalSec: 1 };
  onMarkersChange: (markers: Markers, final: boolean) => void = () => {};
  onRootChange: (root: number, final: boolean) => void = () => {};
  /** A fade grip was dragged: the level with its new attack / fade-out (seconds). */
  onLevelChange: (level: LevelShape, final: boolean) => void = () => {};
  /** A press or drag in the seek strip (display seconds of the original) or in the lane (output seconds of the result). */
  onSeek: (kind: "original" | "result", sec: number, how: "tap" | "drag" | "end" | "play") => void = () => {};

  /** Shows the fade grips in the lane (while the フェード group is open, or a fade is set). */
  setFadeGrips(on: boolean): void {
    if (on === this.showGrips) return;
    this.showGrips = on;
    this.draw();
  }
  onSelect: (selection: TimeSelection | null) => void = () => {};
  onViewChange: (view: { start: number; end: number; total: number }) => void = () => {};

  constructor() {
    this.canvas = el("canvas", { className: "editor-canvas", ariaLabel: "素材の波形とピッチカーブ" });
    this.canvas.tabIndex = -1;
    this.element = el("div", { className: "editor" }, [this.canvas]);
    this.canvas.addEventListener("pointerdown", (event) => this.down(event));
    this.canvas.addEventListener("pointermove", (event) => this.move(event));
    this.canvas.addEventListener("pointerup", (event) => this.up(event));
    this.canvas.addEventListener("pointercancel", (event) => this.up(event));
    this.canvas.addEventListener("wheel", (event) => this.wheel(event), { passive: false });
    this.canvas.addEventListener("dblclick", (event) => {
      if (this.nearRoot(event.clientX, event.clientY)) this.onRootChange(onMaterialGrid(this.root, this.detectedRoot ?? this.root), true);
    });
    new ResizeObserver(() => this.draw()).observe(this.canvas);
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => this.draw());
  }

  // ------------------------------------------------------------- state in

  setMaterial(material: EditorMaterial | null): void {
    this.material = material;
    this.selection = null;
    this.removed = [];
    this.mappingVersion++;
    this.view = { start: 0, end: this.displayDuration };
    this.playhead = null;
    this.draw();
    this.announceView();
  }

  /** `headKept`: the head is drawn with its contour as recorded (持続部だけシンセ化), the shaping from the sustain on. */
  setState(markers: Markers, root: number, flatten: number, target = root, headKept = false): void {
    this.headKept = headKept;
    this.markers = markers;
    const removed = normalizeRemoved(markers.removed, markers.rangeStart, markers.rangeEnd);
    if (JSON.stringify(removed) !== JSON.stringify(this.removed)) this.mappingVersion++;
    this.removed = removed;
    this.root = root;
    this.target = target;
    this.flatten = flatten;
    this.clampView();
    this.draw();
  }

  /** The detected pitch the root's drag keeps the cents of (null: the root's own, as the drag starts). */
  setDetectedRoot(detected: number | null): void {
    this.detectedRoot = detected;
  }

  /** Whether the stretches without a pitch (consonants, breath) are forced onto the note. */
  setPitchless(forced: boolean): void {
    if (forced === this.pitchlessForced) return;
    this.pitchlessForced = forced;
    this.draw();
  }

  /** Which parts play: a part switched off loses its band label (nothing else changes). */
  setParts(parts: { sustain: boolean; tail: boolean }): void {
    if (parts.sustain === this.parts.sustain && parts.tail === this.parts.tail) return;
    this.parts = { ...parts };
    this.draw();
  }

  setSelection(selection: TimeSelection | null): void {
    this.selection = selection;
    this.draw();
  }

  /** What the output will look like (the lane at the bottom), the vibrato drawn over its sustain, and the level. */
  setLayout(layout: OutputLayout | null, vibrato: Vibrato | null, level: LevelShape | null = null): void {
    this.layout = layout;
    this.vibrato = vibrato;
    this.level = level;
    this.draw();
  }

  setPlayhead(playhead: Playhead): void {
    this.playhead = playhead;
    this.draw();
  }

  // ------------------------------------------------------------- time

  private get duration(): number {
    return this.material ? this.material.mono.length / this.material.sampleRate : 1;
  }

  /** The material's length as shown (removed stretches closed up). */
  get displayDuration(): number {
    return collapsedTime(this.duration, this.removed);
  }

  /** Source time → display time. */
  disp(t: number): number {
    return collapsedTime(t, this.removed);
  }

  /** Display time → source time. */
  src(d: number): number {
    return expandedTime(d, this.removed);
  }

  /** The source time at a pointer's x (never inside a removed stretch, clamped to the material). */
  private timeAt(clientX: number): number {
    const box = this.canvas.getBoundingClientRect();
    const d = this.view.start + ((clientX - box.left) / box.width) * (this.view.end - this.view.start);
    return Math.max(0, Math.min(this.duration, this.src(Math.max(0, Math.min(this.displayDuration, d)))));
  }

  private displayAt(clientX: number): number {
    const box = this.canvas.getBoundingClientRect();
    return this.view.start + ((clientX - box.left) / box.width) * (this.view.end - this.view.start);
  }

  private pitchAt(clientY: number): number {
    const box = this.canvas.getBoundingClientRect();
    const y = Math.max(0, Math.min(this.scale.plotHeightCss, clientY - box.top));
    return this.scale.lo + (1 - y / this.scale.plotHeightCss) * (this.scale.hi - this.scale.lo);
  }

  // ------------------------------------------------------------- view (zoom / pan)

  /** Zooms by `factor` (> 1 closer) around a display time; the buttons use the middle of the view. */
  zoom(factor: number, aroundDisplaySec = (this.view.start + this.view.end) / 2): void {
    const span = this.view.end - this.view.start;
    const next = Math.max(MIN_VIEW_SEC, Math.min(this.displayDuration, span / factor));
    const share = (aroundDisplaySec - this.view.start) / span;
    this.view = { start: aroundDisplaySec - share * next, end: aroundDisplaySec + (1 - share) * next };
    this.clampView();
    this.draw();
    this.announceView();
  }

  zoomAll(): void {
    this.view = { start: 0, end: this.displayDuration };
    this.draw();
    this.announceView();
  }

  /** Shows the selection, or the used range, filling the plot. */
  zoomToRange(from: number, to: number): void {
    const a = this.disp(from);
    const b = this.disp(to);
    const pad = Math.max(0.01, (b - a) * 0.05);
    this.view = { start: a - pad, end: b + pad };
    this.clampView();
    this.draw();
    this.announceView();
  }

  panBy(displaySec: number): void {
    const span = this.view.end - this.view.start;
    this.view = { start: this.view.start + displaySec, end: this.view.end + displaySec };
    this.clampView();
    if (this.view.end - this.view.start !== span) this.view.end = this.view.start + span;
    this.draw();
    this.announceView();
  }

  private clampView(): void {
    const total = this.displayDuration;
    let span = Math.max(MIN_VIEW_SEC, Math.min(total, this.view.end - this.view.start));
    if (!Number.isFinite(span) || span <= 0) span = total;
    let start = this.view.start;
    if (start + span > total) start = total - span;
    if (start < 0) start = 0;
    this.view = { start, end: start + span };
  }

  private announceView(): void {
    this.onViewChange({ ...this.view, total: this.displayDuration });
  }

  private wheel(event: WheelEvent): void {
    if (!this.material) return;
    const horizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY);
    if (event.ctrlKey || event.metaKey) {
      // Pinch on a trackpad arrives as Ctrl + wheel too.
      event.preventDefault();
      this.zoom(Math.exp(-event.deltaY * 0.01), this.displayAt(event.clientX));
    } else if (event.shiftKey || horizontal) {
      event.preventDefault();
      const span = this.view.end - this.view.start;
      const delta = horizontal ? event.deltaX : event.deltaY;
      this.panBy((delta / this.canvas.clientWidth) * span * (event.deltaMode === 1 ? 20 : 1));
    }
    // A plain vertical wheel scrolls the page, as everywhere else.
  }

  // ------------------------------------------------------------- pointer

  private handleAt(event: PointerEvent): Handle | null {
    if (!this.markers) return null;
    const box = this.canvas.getBoundingClientRect();
    const x = event.clientX - box.left;
    const y = event.clientY - box.top;
    if (y > box.height - LANE_HEIGHT) return null; // the "after" lane has nothing to grab
    const inPlot = y < box.height - LANE_HEIGHT - STRIP_HEIGHT;
    // A finger grabs handles only in the marker strip (the plot is for selecting); a mouse grabs a line in the
    // plot only right on it (a drag that starts a few px beside a marker is a selection), and in the strip with reach.
    const fine = event.pointerType === "mouse" || event.pointerType === "pen"; // a pencil points as precisely as a mouse
    if (!fine && inPlot) return null;
    const reach = fine ? (inPlot ? 3 : HANDLE_REACH_MOUSE) : HANDLE_REACH_TOUCH;
    let best: Handle | null = null;
    let bestDistance = reach;
    for (const handle of this.handles()) {
      const hx = this.xCss(this.markers[handle], box.width);
      const distance = Math.abs(hx - x);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = handle;
      }
    }
    return best;
  }

  /** Where a fade grip is: its output seconds and its x on screen (CSS px) — pinned inside the lane when the output runs past the view. */
  private laneGrip(grip: LaneGrip): { sec: number; x: number } | null {
    const layout = this.layout;
    const level = this.level;
    if (!layout || !level || layout.totalSec <= 0) return null;
    const dpr = window.devicePixelRatio || 1;
    const sec = grip === "fadeIn" ? level.attackSec : layout.totalSec - level.fadeOutSec;
    const x = (this.laneMap.x + (sec / layout.totalSec) * this.laneMap.width) / dpr;
    const width = this.canvas.clientWidth;
    const laneEnd = (this.laneMap.x + this.laneMap.width) / dpr;
    return { sec, x: Math.max(Math.min(8, laneEnd), Math.min(width - 8, laneEnd, x)) };
  }

  /** Output seconds under a pointer's x in the lane (clamped to the output). */
  private laneOutputSecAt(clientX: number): number {
    const dpr = window.devicePixelRatio || 1;
    const box = this.canvas.getBoundingClientRect();
    const x = (clientX - box.left) * dpr;
    const sec = ((x - this.laneMap.x) / this.laneMap.width) * this.laneMap.totalSec;
    return Math.max(0, Math.min(this.laneMap.totalSec, sec));
  }

  /** Display seconds under a pointer's x, clamped to what is shown. */
  private displaySecAt(clientX: number): number {
    return Math.max(0, Math.min(this.displayDuration, this.displayAt(clientX)));
  }

  /** Output seconds per CSS px in the lane. */
  private laneSecPerPx(): number {
    const dpr = window.devicePixelRatio || 1;
    return this.laneMap.totalSec / (this.laneMap.width / dpr);
  }

  private laneGripAt(event: PointerEvent): LaneGrip | null {
    if (!this.showGrips) return null;
    const fadeIn = this.laneGrip("fadeIn");
    const fadeOut = this.laneGrip("fadeOut");
    if (!fadeIn || !fadeOut) return null;
    const box = this.canvas.getBoundingClientRect();
    const y = event.clientY - box.top;
    if (y < box.height - LANE_HEIGHT) return null;
    const reach = event.pointerType === "mouse" || event.pointerType === "pen" ? HANDLE_REACH_MOUSE : HANDLE_REACH_TOUCH;
    const x = event.clientX - box.left;
    const dIn = Math.abs(fadeIn.x - x);
    const dOut = Math.abs(fadeOut.x - x);
    if (dIn > reach && dOut > reach) return null;
    return dIn <= dOut ? "fadeIn" : "fadeOut";
  }

  /** Whether a handle's line runs within reach of the pointer (any height). */
  private handleNear(event: PointerEvent): boolean {
    if (!this.markers) return false;
    const box = this.canvas.getBoundingClientRect();
    const x = event.clientX - box.left;
    return this.handles().some((h) => Math.abs(this.xCss(this.markers![h], box.width) - x) < HANDLE_REACH_MOUSE);
  }

  /**
   * The handles shown and reached. 録音の終わりまで plays the range through once, so it has the range's two ends
   * only; a cut that holds (伸ばす) never sounds past its sustain, so its range's end does nothing; one that plays
   * its head only (頭部だけ) has no sustain either. The others are not shown (they stay where they were, for the
   * settings that use them again).
   */
  private handles(): Handle[] {
    return this.parts.tail ? RANGE_HANDLES : this.parts.sustain ? HELD_HANDLES : HEAD_HANDLES;
  }

  /** Where the cut's sound ends in the material: the range's end for a one-shot, the sustain's end when held, the head's for 頭部だけ. */
  private playedEnd(markers: Markers): number {
    return this.parts.tail ? markers.rangeEnd : this.parts.sustain ? markers.sustainEnd : markers.sustainStart;
  }

  /** Source time → CSS px within a width. */
  private xCss(t: number, width: number): number {
    return ((this.disp(t) - this.view.start) / (this.view.end - this.view.start)) * width;
  }

  /** Over the "判定 …" chip (with a finger's worth of padding): the only grab for the root line, so a selection drag never moves it. */
  private nearRoot(clientX: number, clientY: number): boolean {
    if (!this.material) return false;
    const box = this.canvas.getBoundingClientRect();
    const x = clientX - box.left;
    const y = clientY - box.top;
    const pad = 8;
    const c = this.rootChip;
    return x >= c.x - pad && x <= c.x + c.w + pad && y >= c.y - pad && y <= c.y + c.h + pad;
  }

  private capture(event: PointerEvent): void {
    event.preventDefault();
    try {
      this.canvas.setPointerCapture(event.pointerId);
    } catch {
      // (a pointer that is already gone)
    }
  }

  private down(event: PointerEvent): void {
    if (event.button !== 0 && event.pointerType === "mouse") return;
    if (!this.markers || !this.material) return;
    this.canvas.focus({ preventScroll: true });
    this.pointers.set(event.pointerId, event.clientX);
    if (this.pointers.size === 2) {
      // A second finger: whatever the first was doing becomes a pinch / pan.
      this.capture(event);
      this.dragging = null;
      this.rootDrag = null;
      this.laneDrag = null;
      this.seekDrag = null;
      this.selecting = null;
      const [a, b] = [...this.pointers.values()];
      this.pinch = { span: this.view.end - this.view.start, start: this.view.start, distance: Math.max(1, Math.abs(a - b)), centerX: (a + b) / 2 };
      return;
    }
    const boxAt = this.canvas.getBoundingClientRect();
    const yAt = event.clientY - boxAt.top;
    if (yAt < RULER_HEIGHT) {
      this.capture(event);
      const sec = this.displaySecAt(event.clientX);
      this.seekDrag = { kind: "original", pointerId: event.pointerId, sec, startX: event.clientX, moved: false };
      return;
    }
    const handle = this.handleAt(event);
    if (handle) {
      this.capture(event);
      this.dragging = { handle, pointerId: event.pointerId };
      return;
    }
    const grip = this.laneGripAt(event);
    if (!grip && yAt > boxAt.height - LANE_HEIGHT && this.layout && this.layout.totalSec > 0) {
      this.capture(event);
      const sec = this.laneOutputSecAt(event.clientX);
      this.seekDrag = { kind: "result", pointerId: event.pointerId, sec, startX: event.clientX, moved: false };
      return;
    }
    if (grip) {
      this.capture(event);
      // Relative: the grip moves by as much as the pointer does (so a grip pinned at the edge doesn't jump).
      this.laneDrag = { grip, pointerId: event.pointerId, startSec: this.laneGrip(grip)!.sec, startX: event.clientX };
      return;
    }
    this.capture(event);
    if (this.nearRoot(event.clientX, event.clientY)) {
      this.rootDrag = { pointerId: event.pointerId, grid: this.detectedRoot ?? this.root };
      return;
    }
    const box = this.canvas.getBoundingClientRect();
    if (event.clientY - box.top > this.scale.plotHeightCss) return; // the strip: nothing to select there
    if (event.pointerType !== "mouse" && this.handleNear(event)) return; // a finger near a handle's line in the plot: not a selection either
    this.selecting = { pointerId: event.pointerId, anchor: this.timeAt(event.clientX), anchorX: event.clientX, moved: false };
  }

  private move(event: PointerEvent): void {
    if (this.pointers.has(event.pointerId)) this.pointers.set(event.pointerId, event.clientX);
    if (this.pinch && this.pointers.size >= 2) {
      const [a, b] = [...this.pointers.values()];
      const distance = Math.max(1, Math.abs(a - b));
      const centerX = (a + b) / 2;
      const box = this.canvas.getBoundingClientRect();
      const span = Math.max(MIN_VIEW_SEC, Math.min(this.displayDuration, (this.pinch.span * this.pinch.distance) / distance));
      // Keep the display time under the original centre under the fingers' centre.
      const centerTime = this.pinch.start + ((this.pinch.centerX - box.left) / box.width) * this.pinch.span;
      const start = centerTime - ((centerX - box.left) / box.width) * span;
      this.view = { start, end: start + span };
      this.clampView();
      this.draw();
      this.announceView();
      return;
    }
    if (this.dragging?.pointerId === event.pointerId && this.markers) {
      const markers = this.moved(this.dragging.handle, this.timeAt(event.clientX));
      this.markers = markers;
      this.draw();
      this.onMarkersChange(markers, false);
      return;
    }
    if (this.seekDrag?.pointerId === event.pointerId) {
      const d = this.seekDrag;
      if (!d.moved && Math.abs(event.clientX - d.startX) < (event.pointerType === "mouse" ? TAP_PX_MOUSE : TAP_PX_TOUCH)) return;
      d.moved = true;
      d.sec = d.kind === "original" ? this.displaySecAt(event.clientX) : this.laneOutputSecAt(event.clientX);
      this.onSeek(d.kind, d.sec, "drag");
      return;
    }
    if (this.laneDrag?.pointerId === event.pointerId && this.level && this.layout) {
      const sec = this.laneDrag.startSec + (event.clientX - this.laneDrag.startX) * this.laneSecPerPx();
      const total = this.layout.totalSec;
      const level = { ...this.level };
      if (this.laneDrag.grip === "fadeIn") level.attackSec = Math.max(0.001, Math.min(MAX_FADE_IN_SEC, total * 0.9, sec));
      else level.fadeOutSec = Math.max(0, Math.min(MAX_FADE_OUT_SEC, total * 0.9, total - sec));
      this.level = level;
      this.draw();
      this.onLevelChange(level, false);
      return;
    }
    if (this.rootDrag?.pointerId === event.pointerId) {
      const pitch = this.pitchAt(event.clientY);
      // Semitones from the material's own pitch by default (its cents kept: design.md 60); Alt for cents (design.md 3).
      this.root = event.altKey ? Math.round(pitch * 100) / 100 : onMaterialGrid(pitch, this.rootDrag.grid);
      this.draw();
      this.onRootChange(this.root, false);
      return;
    }
    if (this.selecting?.pointerId === event.pointerId) {
      if (Math.abs(event.clientX - this.selecting.anchorX) >= (event.pointerType === "mouse" ? TAP_PX_MOUSE : TAP_PX_TOUCH)) this.selecting.moved = true;
      if (this.selecting.moved) {
        const t = this.timeAt(event.clientX);
        this.selection = { from: Math.min(this.selecting.anchor, t), to: Math.max(this.selecting.anchor, t) };
        this.draw();
      }
      return;
    }
    // Hovering: show what a press would grab.
    const boxH = this.canvas.getBoundingClientRect();
    const yH = event.clientY - boxH.top;
    let hover: Handle | "root" | LaneGrip | "seek" | null;
    if (yH < RULER_HEIGHT) hover = "seek";
    else {
      hover = this.handleAt(event) ?? this.laneGripAt(event) ?? (this.nearRoot(event.clientX, event.clientY) ? "root" : null);
      if (!hover && yH > boxH.height - LANE_HEIGHT && this.layout) hover = "seek";
    }
    if (hover !== this.hover) {
      this.hover = hover;
      this.canvas.style.cursor = hover === "root" ? "ns-resize" : hover === "seek" ? "pointer" : hover ? "ew-resize" : this.material ? "crosshair" : "default";
      this.draw();
    }
  }

  private up(event: PointerEvent): void {
    this.pointers.delete(event.pointerId);
    if (this.pinch) {
      if (this.pointers.size < 2) this.pinch = null;
      return;
    }
    if (this.dragging?.pointerId === event.pointerId && this.markers) {
      this.dragging = null;
      this.onMarkersChange(this.markers, true);
      return;
    }
    if (this.rootDrag?.pointerId === event.pointerId) {
      this.rootDrag = null;
      this.onRootChange(this.root, true);
      return;
    }
    if (this.seekDrag?.pointerId === event.pointerId) {
      const { kind, sec, moved } = this.seekDrag;
      this.seekDrag = null;
      if (moved) {
        this.onSeek(kind, sec, "end");
        return;
      }
      const now = performance.now();
      const again = this.lastTap && this.lastTap.kind === kind && now - this.lastTap.at < DOUBLE_TAP_MS && Math.abs(event.clientX - this.lastTap.x) < DOUBLE_TAP_PX;
      this.lastTap = again ? null : { at: now, x: event.clientX, kind };
      this.onSeek(kind, sec, again ? "play" : "tap");
      return;
    }
    if (this.laneDrag?.pointerId === event.pointerId) {
      this.laneDrag = null;
      if (this.level) this.onLevelChange(this.level, true);
      return;
    }
    if (this.selecting?.pointerId === event.pointerId) {
      const moved = this.selecting.moved;
      this.selecting = null;
      if (!moved) {
        // A tap on the waveform: the selection clears and the play position goes there (a second tap plays).
        this.selection = null;
        const sec = this.displaySecAt(event.clientX);
        const now = performance.now();
        const again = this.lastTap && this.lastTap.kind === "original" && now - this.lastTap.at < DOUBLE_TAP_MS && Math.abs(event.clientX - this.lastTap.x) < DOUBLE_TAP_PX;
        this.lastTap = again ? null : { at: now, x: event.clientX, kind: "original" };
        this.draw();
        this.onSelect(this.selection);
        this.onSeek("original", sec, again ? "play" : "tap");
        return;
      }
      this.draw();
      this.onSelect(this.selection);
    }
  }

  /** The markers with one moved; neighbours give way so the order holds. */
  private moved(handle: Handle, time: number): Markers {
    const index = MARKER_ORDER.indexOf(handle);
    const m = { ...this.markers!, [handle]: time };
    // Moving the sustain end drags a tail start that sat on it along (the usual case).
    if (handle === "sustainEnd") m.tailStart = time;
    for (let i = index + 1; i < MARKER_ORDER.length; i++) m[MARKER_ORDER[i]] = Math.max(m[MARKER_ORDER[i]], time);
    for (let i = index - 1; i >= 0; i--) m[MARKER_ORDER[i]] = Math.min(m[MARKER_ORDER[i]], time);
    return clampMarkers(m);
  }

  // ------------------------------------------------------------- drawing

  draw(): void {
    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.round(this.canvas.clientWidth * dpr));
    const height = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== width) this.canvas.width = width;
    if (this.canvas.height !== height) this.canvas.height = height;
    const g = this.canvas.getContext("2d")!;
    g.clearRect(0, 0, width, height);
    const material = this.material;
    const markers = this.markers;
    if (!material || !markers) return;

    const strip = STRIP_HEIGHT * dpr;
    const lane = LANE_HEIGHT * dpr;
    const plotHeight = height - strip - lane;
    const stripBottom = plotHeight + strip;
    const view = this.view;
    const span = view.end - view.start;
    /** Source time → device px. */
    const x = (t: number) => ((this.disp(t) - view.start) / span) * width;
    /** Display time → device px. */
    const xd = (d: number) => ((d - view.start) / span) * width;

    // Outside the range: shaded.
    g.fillStyle = cssVar("--outside");
    g.fillRect(0, 0, Math.max(0, x(markers.rangeStart)), stripBottom);
    g.fillRect(Math.min(width, x(this.playedEnd(markers))), 0, width, stripBottom);

    // Waveform (min/max per column), reading the source through the display mapping. The columns are
    // kept between redraws (the playhead and the hover redraw every frame; a minute of material is millions of samples).
    const columnKey = `${this.mappingVersion}|${view.start}|${view.end}|${width}`;
    let columns = this.columns;
    if (!columns || columns.key !== columnKey) {
      const samples = material.mono;
      const rate = material.sampleRate;
      const lo = new Float32Array(width);
      const hi = new Float32Array(width);
      for (let col = 0; col < width; col++) {
        const d0 = view.start + (col / width) * span;
        const d1 = view.start + ((col + 1) / width) * span;
        if (d1 < 0 || d0 > this.displayDuration) {
          lo[col] = Number.NaN; // nothing here
          continue;
        }
        const from = Math.max(0, Math.floor(this.src(d0) * rate));
        const to = Math.min(samples.length, Math.max(from + 1, Math.floor(this.src(d1) * rate) + 1));
        let l = 0;
        let h = 0;
        for (let i = from; i < to; i++) {
          const v = samples[i];
          if (v < l) l = v;
          else if (v > h) h = v;
        }
        lo[col] = l;
        hi[col] = h;
      }
      columns = this.columns = { key: columnKey, lo, hi };
    }
    g.fillStyle = cssVar("--wave");
    const mid = plotHeight / 2;
    for (let col = 0; col < width; col++) {
      const lo = columns.lo[col];
      if (Number.isNaN(lo)) continue;
      const hi = columns.hi[col];
      g.fillRect(col, mid - hi * mid * 0.9, 1, Math.max(1, (hi - lo) * mid * 0.9));
    }

    // Pitch scale: the voiced curve, the root and the target, with some room.
    const track = material.track;
    let minPitch = Math.min(this.root, this.target);
    let maxPitch = Math.max(this.root, this.target);
    for (const v of track.f0) {
      if (!Number.isFinite(v)) continue;
      minPitch = Math.min(minPitch, v);
      maxPitch = Math.max(maxPitch, v);
    }
    let lo = Math.floor(minPitch) - 2;
    let hi = Math.ceil(maxPitch) + 2;
    if (hi - lo < 8) {
      const centre = (hi + lo) / 2;
      lo = Math.floor(centre - 4);
      hi = Math.ceil(centre + 4);
    }
    this.scale = { lo, hi, plotHeightCss: plotHeight / dpr };
    const y = (midi: number) => plotHeight - ((midi - lo) / (hi - lo)) * plotHeight;

    // Semitone grid, C labelled.
    g.font = `${11 * dpr}px system-ui, sans-serif`;
    for (let m = lo; m <= hi; m++) {
      g.fillStyle = m % 12 === 0 ? cssVar("--grid-strong") : cssVar("--grid");
      g.fillRect(0, Math.round(y(m)), width, 1);
      if (m % 12 === 0 || hi - lo <= 12) {
        g.fillStyle = cssVar("--muted");
        g.fillText(pitchLabel(m), 4 * dpr, y(m) - 3 * dpr);
      }
    }

    // The selection (for a hand correction or a removal), in display time.
    if (this.selection) {
      const a = x(this.selection.from);
      const b = x(this.selection.to);
      g.fillStyle = cssVar("--accent");
      g.globalAlpha = 0.18;
      g.fillRect(a, 0, b - a, plotHeight);
      g.globalAlpha = 1;
      g.fillRect(a, 0, 1.5 * dpr, plotHeight);
      g.fillRect(b - 1.5 * dpr, 0, 1.5 * dpr, plotHeight);
    }

    // The detected root: dotted, labelled at the left (draggable). The target note (the file's pitch): solid accent, labelled at the right.
    g.font = `600 ${12 * dpr}px system-ui, sans-serif`;
    const line = (midi: number, label: string, color: string, dash: number[], side: "left" | "right", bold: boolean) => {
      g.strokeStyle = color;
      g.lineWidth = (bold ? 2.5 : 1.5) * dpr;
      g.setLineDash(dash);
      g.beginPath();
      g.moveTo(0, y(midi));
      g.lineTo(width, y(midi));
      g.stroke();
      g.setLineDash([]);
      const labelWidth = g.measureText(label).width;
      const lx = side === "right" ? width - labelWidth - 8 * dpr : 36 * dpr;
      if (side === "left") this.rootChip = { x: (lx - 4 * dpr) / dpr, y: (y(midi) - 16 * dpr) / dpr, w: (labelWidth + 8 * dpr) / dpr, h: (15 * dpr) / dpr };
      g.fillStyle = cssVar("--panel");
      g.fillRect(lx - 4 * dpr, y(midi) - 16 * dpr, labelWidth + 8 * dpr, 15 * dpr);
      g.fillStyle = color;
      g.fillText(label, lx, y(midi) - 4 * dpr);
    };
    const rootActive = this.hover === "root" || this.rootDrag !== null;
    line(this.root, `判定 ${pitchLabel(this.root)} ↕`, rootActive ? cssVar("--accent") : cssVar("--muted"), [2 * dpr, 4 * dpr], "left", rootActive);
    line(this.target, pitchLabel(this.target), cssVar("--accent"), [], "right", false);

    // The pitch curves, broken at removed stretches and outside the window.
    const inRemoved = (t: number) => this.removed.some((r) => t >= r.start && t < r.end);
    const curve = (value: (pitch: number) => number, from: number, to: number) => {
      g.beginPath();
      let drawing = false;
      for (let i = 0; i < track.f0.length; i++) {
        const t = i * track.hopSec;
        const pitch = track.f0[i];
        if (!Number.isFinite(pitch) || t < from || t > to || inRemoved(t)) {
          drawing = false;
          continue;
        }
        const px = x(t);
        if (px < -2 || px > width + 2) {
          drawing = false;
          continue;
        }
        if (drawing) g.lineTo(px, y(value(pitch)));
        else g.moveTo(px, y(value(pitch)));
        drawing = true;
      }
      g.stroke();
    };
    // The material's own pitch: orange, thin, dashed.
    g.strokeStyle = cssVar("--pitch-original");
    g.lineWidth = 1.5 * dpr;
    g.setLineDash([5 * dpr, 3 * dpr]);
    curve((p) => p, 0, this.duration);
    g.setLineDash([]);
    // After flattening, as it will be written (on the target note): yellow, thick, solid — within the range.
    g.strokeStyle = cssVar("--pitch-edited");
    g.lineWidth = 3 * dpr;
    const shapedFrom = this.headKept ? Math.min(markers.sustainStart, this.playedEnd(markers)) : markers.rangeStart;
    if (shapedFrom > markers.rangeStart) curve((p) => this.target + (p - this.root), markers.rangeStart, shapedFrom);
    curve((p) => this.target + (1 - this.flatten) * (p - this.root), shapedFrom, this.playedEnd(markers));

    // Where the material has no pitch (consonants, breath) there is no curve to draw, but the sound is there and plays:
    // marked on the target note — dotted (it stays noise, whatever its colour follows), or a thin line once 強制シンセ化
    // puts it on the note.
    // (In the curve's colour and as thick: the target note's own line runs under it.)
    g.strokeStyle = cssVar("--pitch-edited");
    g.lineWidth = (this.pitchlessForced ? 2 : 4) * dpr;
    g.setLineDash(this.pitchlessForced ? [] : [3 * dpr, 5 * dpr]);
    g.beginPath();
    const end = this.playedEnd(markers);
    let open: number | null = null;
    for (let i = 0; i <= track.f0.length; i++) {
      const t = i * track.hopSec;
      const pitchless = i < track.f0.length && !Number.isFinite(track.f0[i]) && t >= markers.rangeStart && t <= end && !inRemoved(t);
      if (pitchless && open === null) open = x(t);
      else if (!pitchless && open !== null) {
        const to = x(t);
        if (to > 0 && open < width) {
          g.moveTo(Math.max(0, open), y(this.target));
          g.lineTo(Math.min(width, to), y(this.target));
        }
        open = null;
      }
    }
    g.stroke();
    g.setLineDash([]);

    // Marker strip: the head and the sustain with labels, or (録音の終わりまで) the range as one band.
    const bands: [number, number, string, string][] = this.parts.tail
      ? [[markers.rangeStart, markers.rangeEnd, "--band-head", "鳴らす範囲"]]
      : [
          [markers.rangeStart, markers.sustainStart, "--band-head", "頭部"],
          [markers.sustainStart, markers.sustainEnd, "--band-sustain", "持続区間"],
        ];
    if (!this.parts.sustain) bands.length = 1;
    g.fillStyle = cssVar("--strip");
    g.fillRect(0, plotHeight, width, strip);
    g.font = `${11 * dpr}px system-ui, sans-serif`;
    for (const [from, to, color, text] of bands) {
      if (to <= from) continue;
      const a = x(from);
      const b = x(to);
      g.fillStyle = cssVar(color);
      g.fillRect(a, plotHeight + 4 * dpr, b - a, strip - 8 * dpr);
      g.globalAlpha = 0.14;
      g.fillRect(a, 0, b - a, plotHeight);
      g.globalAlpha = 1;
      const textWidth = g.measureText(text).width;
      if (b - a > textWidth + 6 * dpr) {
        g.fillStyle = cssVar("--band-text");
        g.fillText(text, Math.max(a, 0) + 4 * dpr, plotHeight + strip / 2 + 4 * dpr);
      }
    }

    // Seams: where a stretch was cut out (a dashed line and scissors at the top).
    g.font = `${12 * dpr}px system-ui, sans-serif`;
    for (const r of this.removed) {
      const sx = Math.round(x(r.start));
      if (sx < -10 * dpr || sx > width + 10 * dpr) continue;
      g.strokeStyle = cssVar("--warn");
      g.lineWidth = 1.5 * dpr;
      g.setLineDash([3 * dpr, 3 * dpr]);
      g.beginPath();
      g.moveTo(sx, 0);
      g.lineTo(sx, stripBottom);
      g.stroke();
      g.setLineDash([]);
      g.fillStyle = cssVar("--warn");
      g.fillText("✂", sx - 6 * dpr, 12 * dpr);
    }

    // The "after" lane: the output's parts laid out in time, the sustain's stretch written on it, the vibrato over it.
    g.fillStyle = cssVar("--strip");
    g.fillRect(0, stripBottom, width, lane);
    g.fillStyle = cssVar("--line");
    g.fillRect(0, stripBottom, width, 1 * dpr);
    const layout = this.layout;
    if (layout && layout.totalSec > 0) {
      // Same seconds-per-pixel as the plot, starting under the range start: a part played at its
      // own speed lines up with its band above; a stretched one runs on past it.
      const pxPerSec = width / span;
      const laneX = x(markers.rangeStart);
      const laneW = layout.totalSec * pxPerSec;
      this.laneMap = { x: laneX, width: laneW, totalSec: layout.totalSec };
      const px = (sec: number) => laneX + (sec / layout.totalSec) * laneW;
      g.font = `${10 * dpr}px system-ui, sans-serif`;
      /** Where the lane's name ends (it is drawn over the start of the lane). */
      const laneNameReserve = g.measureText("仕上がり").width + 8 * dpr;
      const ratio = (out: number, src: number) => (src > 0 ? `×${(out / src).toFixed(out / src >= 10 ? 0 : 1)}` : "");
      const parts: [number, number, string, string][] = [
        [0, layout.headSec, "--band-head", `頭部 ${ratio(layout.headSec, layout.headSrcSec)}`],
        [layout.headSec, layout.headSec + layout.sustainSec, "--band-sustain", `持続区間 ${layout.elastic ? `${ratio(layout.sustainSec, layout.sustainSrcSec)}(音の長さまで伸ばす)` : ratio(layout.sustainSec, layout.sustainSrcSec)}`],
      ];
      // 録音の終わりまで: the range as it is, one band.
      if (this.parts.tail) parts.splice(0, 2, [0, layout.totalSec, "--band-head", "鳴らす範囲(録音のまま)"]);
      g.font = `${11 * dpr}px system-ui, sans-serif`;
      for (const [from, to, color, text] of parts) {
        if (to - from <= 1e-6) continue;
        g.fillStyle = cssVar(color);
        g.fillRect(px(from), stripBottom + 4 * dpr, px(to) - px(from), lane - 8 * dpr);
        // The text starts where the part is visible: right of the lane's name, inside the plot.
        const textX = Math.max(px(from), laneNameReserve, 0) + 4 * dpr;
        const textWidth = g.measureText(text).width;
        if (Math.min(px(to), width) - textX > textWidth + 2 * dpr) {
          g.fillStyle = cssVar("--band-text");
          g.fillText(text, textX, stripBottom + lane / 2 + 4 * dpr);
        }
      }
      // The level (水位): the part colours are "filled" only up to the gain at that moment —
      // the attack rising, the decay settling, the fade at the end sinking to nothing.
      const level = this.level;
      if (level) {
        const top = stripBottom + 4 * dpr;
        const bandH = lane - 8 * dpr;
        const gainAt = (sec: number) => {
          let g = 1;
          if (level.attackSec > 0 && sec < level.attackSec) g = sec / level.attackSec;
          else if (level.decaySec > 0) g = level.sustain + (1 - level.sustain) * Math.exp(-(sec - level.attackSec) / level.decaySec);
          const left = layout.totalSec - sec;
          if (level.fadeOutSec > 0 && left < level.fadeOutSec) g *= Math.max(0, left / level.fadeOutSec);
          return Math.max(0, Math.min(1, g));
        };
        const x0 = Math.max(0, px(0));
        const x1 = Math.min(width, px(layout.totalSec));
        if (x1 > x0) {
          // Above the level: the strip colour, nearly solid, so the colour below reads as the amount.
          g.fillStyle = cssVar("--strip");
          g.globalAlpha = 0.82;
          g.beginPath();
          g.moveTo(x0, top);
          for (let xx = x0; xx <= x1; xx += 1 * dpr) g.lineTo(xx, top + (1 - gainAt((xx - laneX) / pxPerSec)) * bandH);
          g.lineTo(x1, top);
          g.closePath();
          g.fill();
          g.globalAlpha = 1;
          g.strokeStyle = cssVar("--text");
          g.globalAlpha = 0.55;
          g.lineWidth = 1 * dpr;
          g.beginPath();
          for (let xx = x0; xx <= x1; xx += 1 * dpr) {
            const yy = top + (1 - gainAt((xx - laneX) / pxPerSec)) * bandH;
            if (xx === x0) g.moveTo(xx, yy);
            else g.lineTo(xx, yy);
          }
          g.stroke();
          g.globalAlpha = 1;
          // The grips: where the fade-in ends and the fade-out starts, to drag (while the fades are being worked on).
          for (const grip of this.showGrips ? (["fadeIn", "fadeOut"] as const) : []) {
            const at = this.laneGrip(grip)!;
            const gx = at.x * dpr;
            const gy = top + (1 - gainAt(at.sec)) * bandH;
            const active = this.hover === grip || this.laneDrag?.grip === grip;
            g.beginPath();
            g.arc(gx, gy, (active ? 5 : 4) * dpr, 0, 2 * Math.PI);
            g.fillStyle = active ? cssVar("--accent") : cssVar("--handle");
            g.fill();
            g.lineWidth = 1.5 * dpr;
            g.strokeStyle = cssVar("--panel");
            g.stroke();
          }
        }
      }
      // The lane's name, over whatever is under it; and how much runs on past the right edge.
      g.font = `${10 * dpr}px system-ui, sans-serif`;
      const name = "仕上がり";
      const nameW = g.measureText(name).width + 8 * dpr;
      g.fillStyle = cssVar("--strip");
      g.fillRect(0, stripBottom + 1 * dpr, nameW, lane - 1 * dpr);
      g.fillStyle = cssVar("--muted");
      g.fillText(name, 4 * dpr, stripBottom + lane / 2 + 4 * dpr);
      const beyond = layout.totalSec - (width - laneX) / pxPerSec;
      if (beyond > 0.005) {
        const text = `あと${beyond.toFixed(1)}秒`;
        const tw = g.measureText(text).width + 10 * dpr;
        g.fillStyle = cssVar("--panel");
        g.fillRect(width - tw, stripBottom + 4 * dpr, tw, lane - 8 * dpr);
        g.fillStyle = cssVar("--text");
        g.fillText(text, width - tw + 5 * dpr, stripBottom + lane / 2 + 4 * dpr);
      }
      // The vibrato, as it will sound: from its delay, over the sustain (and the tail), at its rate and depth.
      const vib = this.vibrato;
      if (vib && vib.depthCents > 0 && layout.sustainSec > 0) {
        const from = Math.max(layout.headSec, vib.delaySec);
        const to = layout.headSec + layout.sustainSec + layout.tailSec;
        if (to > from) {
          g.strokeStyle = cssVar("--pitch-edited");
          g.lineWidth = 1.5 * dpr;
          g.beginPath();
          const midY = stripBottom + lane / 2;
          const amp = Math.min(lane * 0.4, (vib.depthCents / 100) * lane * 0.4);
          const steps = Math.max(2, Math.round(px(to) - px(from)));
          for (let i = 0; i <= steps; i++) {
            const t = from + ((to - from) * i) / steps;
            const fadeIn = Math.min(1, (t - from) / 0.15);
            const yy = midY - amp * fadeIn * Math.sin(2 * Math.PI * vib.rateHz * (t - from));
            if (i === 0) g.moveTo(px(t), yy);
            else g.lineTo(px(t), yy);
          }
          g.stroke();
        }
      }
    }

    // Handles: a line through the plot and the strip, a grip in the strip.
    // The range handles (the cut) are bigger, with a bracket at the top,
    // since they are the first thing to reach for.
    for (const handle of this.handles()) {
      const hx = Math.round(x(markers[handle]));
      if (hx < -12 * dpr || hx > width + 12 * dpr) continue;
      const active = this.dragging?.handle === handle || this.hover === handle;
      const isRange = handle === "rangeStart" || handle === "rangeEnd";
      g.fillStyle = active ? cssVar("--accent") : cssVar("--handle");
      g.fillRect(hx - (active || isRange ? 1 : 0.5) * dpr, 0, (active || isRange ? 2 : 1) * dpr, stripBottom);
      if (isRange) {
        const dir = handle === "rangeStart" ? 1 : -1;
        g.fillRect(hx - (dir > 0 ? 1 : 9) * dpr, 0, 10 * dpr, 3 * dpr);
        g.fillRect(hx - (dir > 0 ? 1 : 9) * dpr, plotHeight - 3 * dpr, 10 * dpr, 3 * dpr);
        g.fillRect(hx - 5 * dpr, plotHeight + 2 * dpr, 10 * dpr, strip - 4 * dpr);
      } else {
        g.fillRect(hx - 3 * dpr, plotHeight + 2 * dpr, 6 * dpr, strip / 2 - 4 * dpr);
      }
    }

    // The ruler along the top: time ticks (display time); tap to set the play position, double-tap to play, drag to scrub.
    const rulerH = RULER_HEIGHT * dpr;
    g.fillStyle = cssVar("--strip");
    g.globalAlpha = 0.85;
    g.fillRect(0, 0, width, rulerH);
    g.globalAlpha = 1;
    g.fillStyle = cssVar("--line");
    g.fillRect(0, rulerH - 1 * dpr, width, 1 * dpr);
    {
      const steps = [0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 30];
      const minPx = 56 * dpr;
      const step = steps.find((s) => (s / span) * width >= minPx) ?? steps[steps.length - 1];
      const decimals = step < 0.1 ? 2 : step < 1 ? 1 : 0;
      g.font = `${10 * dpr}px system-ui, sans-serif`;
      g.textBaseline = "alphabetic";
      for (let t = Math.ceil(view.start / step) * step; t <= view.end + 1e-9; t += step) {
        const tx = Math.round(xd(t));
        g.fillStyle = cssVar("--line");
        g.fillRect(tx, rulerH - 7 * dpr, 1 * dpr, 6 * dpr);
        g.fillStyle = cssVar("--muted");
        g.fillText(t.toFixed(decimals), tx + 3 * dpr, rulerH - 9 * dpr);
        // Half ticks.
        const half = Math.round(xd(t + step / 2));
        if (half < width) {
          g.fillStyle = cssVar("--line");
          g.fillRect(half, rulerH - 4 * dpr, 1 * dpr, 3 * dpr);
        }
      }
    }

    g.font = `${9 * dpr}px system-ui, sans-serif`;
    g.fillStyle = cssVar("--muted");
    g.fillText("元の音", 4 * dpr, 9 * dpr);

    // The playhead.
    if (this.playhead) {
      g.fillStyle = cssVar("--accent");
      if (this.playhead.kind === "display") {
        const px = Math.round(xd(this.playhead.sec));
        if (px >= 0 && px <= width) {
          g.fillRect(px - 1 * dpr, 0, 2 * dpr, stripBottom);
          g.beginPath();
          g.moveTo(px - 6 * dpr, 0);
          g.lineTo(px + 6 * dpr, 0);
          g.lineTo(px, 8 * dpr);
          g.fill();
        }
      } else if (layout) {
        const px = Math.round(this.laneMap.x + (this.playhead.sec / this.laneMap.totalSec) * this.laneMap.width);
        g.fillRect(px - 1 * dpr, stripBottom, 2 * dpr, lane);
      }
    }

    // Zoomed in: a thin bar at the very top shows where the window sits in the whole.
    if (span < this.displayDuration - 1e-6) {
      const total = this.displayDuration;
      g.fillStyle = cssVar("--line");
      g.fillRect(0, 0, width, 3 * dpr);
      g.fillStyle = cssVar("--accent");
      g.fillRect((view.start / total) * width, 0, Math.max(4 * dpr, (span / total) * width), 3 * dpr);
    }
  }
}
