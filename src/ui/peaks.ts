// A recording's outline (design.md 96): the lowest and highest sample of each short piece, and of longer and longer
// ones, so that a clip is drawn at any zoom without reading it all. Made once per recording.

const CELL = 64;
const STEP = 8;

export class Peaks {
  readonly length: number;
  /** The loudest sample (a quiet recording is drawn as tall as a loud one). */
  readonly top: number;
  private readonly x: Float32Array;
  private readonly levels: { size: number; low: Float32Array; high: Float32Array }[] = [];

  constructor(x: Float32Array) {
    this.x = x;
    this.length = x.length;
    const n = Math.ceil(x.length / CELL);
    let low = new Float32Array(n);
    let high = new Float32Array(n);
    let top = 0;
    for (let k = 0; k < n; k++) {
      let a = Infinity;
      let b = -Infinity;
      for (let i = k * CELL; i < Math.min(x.length, (k + 1) * CELL); i++) {
        if (x[i] < a) a = x[i];
        if (x[i] > b) b = x[i];
      }
      low[k] = a;
      high[k] = b;
      top = Math.max(top, -a, b);
    }
    this.top = top;
    for (let size = CELL; ; size *= STEP) {
      this.levels.push({ size, low, high });
      if (low.length <= STEP) break;
      const m = Math.ceil(low.length / STEP);
      const nextLow = new Float32Array(m).fill(Infinity);
      const nextHigh = new Float32Array(m).fill(-Infinity);
      for (let k = 0; k < low.length; k++) {
        const j = Math.floor(k / STEP);
        if (low[k] < nextLow[j]) nextLow[j] = low[k];
        if (high[k] > nextHigh[j]) nextHigh[j] = high[k];
      }
      low = nextLow;
      high = nextHigh;
    }
  }

  /** The lowest and highest between two samples (null outside the recording). */
  between(a: number, b: number): [number, number] | null {
    if (b <= 0 || a >= this.length) return null;
    const from = Math.max(0, Math.floor(a));
    const to = Math.min(this.length, Math.max(from + 1, Math.ceil(b)));
    if (from >= to) return null;
    let low = Infinity;
    let high = -Infinity;
    if (to - from < CELL * 2) {
      for (let i = from; i < to; i++) {
        if (this.x[i] < low) low = this.x[i];
        if (this.x[i] > high) high = this.x[i];
      }
      return [low, high];
    }
    // The longest pieces of which at least two fit: the outline's edge is off by less than one.
    let level = this.levels[0];
    for (const l of this.levels) if (l.size * 2 <= to - from) level = l;
    for (let k = Math.floor(from / level.size); k < Math.min(level.low.length, Math.ceil(to / level.size)); k++) {
      if (level.low[k] < low) low = level.low[k];
      if (level.high[k] > high) high = level.high[k];
    }
    return [low, high];
  }
}

const made = new WeakMap<Float32Array, Peaks>();

export function peaksOf(x: Float32Array): Peaks {
  let p = made.get(x);
  if (!p) made.set(x, (p = new Peaks(x)));
  return p;
}
