// A recording read at another speed (design.md 96): an audio track's clip stretched or squeezed on the timeline.
// With its pitch kept, short stretches of the recording are joined where it best continues itself (WSOLA: nothing of
// it needs the recording's pitch, so a voice over music works as a plain one does); without, it is simply read
// faster or slower, as a tape is. At speed 1 it is the recording, sample for sample.

/** A joint's length in output seconds: one stretch runs into the next over this long (and this often it is looked at whether to join). */
const HOP_SEC = 0.006;
/** How much of the recording is compared to find a joint (source seconds): more than a voice's longest period. */
const COMPARE_SEC = 0.02;
/** How far from where it should be the reading may stand (source seconds, to either side): more than half the longest period of a voice. */
const REACH_SEC = 0.012;
/** A consonant's burst (an onset) is played whole: a joint falls before it or this long after it (source seconds)… */
const BURST_SEC = 0.01;
/** …unless the reading would be further off its place than this. */
const HOLD_SEC = 0.08;
/** With one coming up, the reading is brought back to its place first when it is this far off (source seconds): the burst comes on time. */
const NEAR_SEC = 0.0015;
/** A stretch marker coming up within this many joints: the reading runs up to it at the recording's own speed, to be there on time… */
const RUN_UP = 5;
/** …as near as this (source seconds): what is left to fit the wave. */
const MARK_REACH_SEC = 0.003;
/** An onset: this short a piece of the recording ONSET times as strong as any of the pieces just before it. */
const CELL_SEC = 0.002;
const BEFORE_SEC = 0.016;
const ONSET = 5;
const ONSET_FLOOR = 1e-6;
/** What a place as far off as the reading may stand costs against one right on it (of a likeness of 1). */
const FAR = 0.25;
/** The search: every STEP-th place, compared by every SKIP-th sample; then every place around the best. */
const STEP = 4;
const SKIP = 4;

export const RATE_MIN = 0.25;
export const RATE_MAX = 4;

export class StretchReader {
  private readonly channels: readonly Float32Array[];
  private rate: number;
  private readonly keepPitch: boolean;
  /** Where the reading should be (source samples): what the clip has reached. */
  pos: number;
  private readonly hop: number;
  private readonly reach: number;
  private readonly cell: number;
  private readonly compare: number;
  private readonly sampleRate: number;
  /** Where the stretch now played began in the source, the one it takes over from, and how far into it the output is. */
  private from: number;
  private last = -1;
  private into = 0;
  /** Nothing but the recording so far: at speed 1 it is copied sample for sample. */
  private plain: boolean;
  /** Places that have to come on time (source samples, in order): the clip's stretch markers. */
  private readonly heads: readonly number[];

  constructor(channels: readonly Float32Array[], sampleRate: number, start: number, rate: number, keepPitch: boolean, heads: readonly number[] = []) {
    this.channels = channels;
    this.sampleRate = sampleRate;
    this.compare = Math.max(8, Math.round(COMPARE_SEC * sampleRate));
    this.cell = Math.max(2, Math.round(CELL_SEC * sampleRate));
    this.rate = rate;
    this.keepPitch = keepPitch;
    this.plain = rate === 1;
    this.heads = heads;
    this.pos = this.from = start;
    this.hop = Math.max(8, Math.round(HOP_SEC * sampleRate));
    this.reach = Math.max(4, Math.round(REACH_SEC * sampleRate));
  }

  /** From here on at another speed, the place it should be at being `pos` (a stretch marker reached). */
  turn(pos: number, rate: number): void {
    if (this.plain && rate !== 1) {
      this.plain = false;
      this.from = Math.round(this.pos);
      this.last = -1;
      this.into = 0;
    }
    this.pos = this.plain ? Math.round(pos) : pos;
    this.rate = rate;
  }

  /** Reads `frames` samples into left and right (silence past the recording's end). */
  read(left: Float32Array, right: Float32Array, frames: number): void {
    const l = this.channels[0];
    const r = this.channels[1] ?? l;
    if (this.plain) {
      for (let i = 0; i < frames; i++) {
        left[i] = l[this.pos] ?? 0;
        right[i] = r[this.pos] ?? 0;
        this.pos++;
      }
      return;
    }
    if (!this.keepPitch) {
      for (let i = 0; i < frames; i++) {
        left[i] = between(l, this.pos);
        right[i] = r === l ? left[i] : between(r, this.pos);
        this.pos += this.rate;
      }
      return;
    }
    for (let i = 0; i < frames; i++) {
      if (this.into === this.hop) this.next();
      const a = this.from + this.into;
      let x = l[a] ?? 0;
      let y = r[a] ?? 0;
      if (this.last >= 0) {
        const w = 0.5 - 0.5 * Math.cos((Math.PI * (this.into + 0.5)) / this.hop);
        const b = this.last + this.into;
        x = x * w + (l[b] ?? 0) * (1 - w);
        y = y * w + (r[b] ?? 0) * (1 - w);
      }
      left[i] = x;
      right[i] = y;
      this.into++;
      this.pos += this.rate;
    }
  }

  /**
   * The next stretch: the recording simply goes on while it is near enough to where it should be, else from the
   * place there that continues it best. A sound setting in near the joint moves it: never skipped over, never begun
   * twice.
   */
  private next(): void {
    const natural = this.from + this.hop;
    const ideal = Math.round(this.pos);
    if (this.runUp(natural)) return;
    const off = ideal - natural;
    const near = Math.round(NEAR_SEC * this.sampleRate);
    this.into = 0;
    let to = ideal;
    let least = -this.reach;
    let most = this.reach;
    let span = this.compare;
    let join = Math.abs(off) > this.reach;
    // From where the recording, going on as it is, comes to the sound setting in at `at` just when that is due.
    const before = (at: number) => Math.round(Math.min(at - this.hop, Math.max(ideal - 2 * this.reach, at + this.cell - (at + this.cell - ideal) / this.rate)));
    if (join && Math.abs(off) <= HOLD_SEC * this.sampleRate) {
      if (off > 0) {
        // Skipping ahead: no further than just before the next sound.
        const at = this.onset(natural, ideal + this.hop + this.reach, false);
        if (at >= 0 && at < natural + this.hop) join = false;
        else if (at >= 0) {
          to = before(at);
          most = Math.min(most, at - this.hop - to);
          join = to - natural > near;
        }
      } else {
        // Going back over it: not to before a sound that has been heard (or is being).
        const at = this.onset(ideal - this.reach, natural + this.hop, true);
        if (at >= natural) join = false;
        else if (at >= 0) {
          const after = at + Math.round(BURST_SEC * this.sampleRate);
          to = Math.max(ideal, after);
          least = Math.max(least, after - to);
          join = natural - to > near;
        }
      }
    } else if (!join) {
      const high = Math.max(natural, ideal) + this.hop;
      const at = this.onset(Math.min(natural, ideal), high + Math.ceil(this.hop * Math.max(1, this.rate)) + this.hop, false);
      if (at >= high) {
        to = before(at);
        most = Math.min(most, at - this.hop - to);
        join = Math.abs(natural - to) > near;
        // (Compared up to the sound coming: with it, only the same place would be like it.)
        span = Math.min(span, at - Math.max(natural, to));
      }
    }
    if (!join) {
      this.from = natural;
      this.last = -1;
      return;
    }
    // The place that continues it best — of two about as good the nearer, and in silence or noise (nothing alike) its own.
    let best = to;
    let score = this.alike(natural, to, span);
    const look = (d: number, around: number) => {
      const s = this.alike(natural, around + d, span) - (FAR * Math.abs(around + d - to)) / this.reach;
      if (s > score + 1e-6) {
        score = s;
        best = around + d;
      }
    };
    for (let d = least; d <= most; d += STEP) look(d, to);
    const around = best;
    for (let d = 1 - STEP; d < STEP; d++) if (d) look(d, around);
    this.last = natural;
    this.from = Math.max(0, best);
  }

  /** With a stretch marker coming up: on from the place that reaches it just when it is due. (False: none near.) */
  private runUp(natural: number): boolean {
    const mark = this.heads.find((h) => h > this.pos + 1);
    if (mark === undefined) return false;
    const left = (mark - this.pos) / this.rate;
    if (left < this.hop || left >= RUN_UP * this.hop) return false;
    const to = Math.round(mark - left);
    this.into = 0;
    // (Not in the middle of a consonant's burst, while there is another chance.)
    const burst = left >= 2 * this.hop && this.setsIn(natural - Math.round(BURST_SEC * this.sampleRate), natural + this.hop, false) >= 0;
    if (burst || Math.abs(natural - to) <= NEAR_SEC * this.sampleRate) {
      this.from = natural;
      this.last = -1;
      return true;
    }
    const reach = Math.round(MARK_REACH_SEC * this.sampleRate);
    const span = Math.max(this.hop, Math.min(this.compare, mark - Math.max(natural, to)));
    let best = to;
    let score = this.alike(natural, to, span);
    for (let d = -reach; d <= reach; d += 2) {
      const s = this.alike(natural, to + d, span) - (FAR * Math.abs(d)) / reach;
      if (s > score + 1e-6) {
        score = s;
        best = to + d;
      }
    }
    this.last = natural;
    this.from = Math.max(0, best);
    return true;
  }

  /** Where a sound sets in between a and b (source samples): the first place, or the last; -1 for nowhere. */
  private onset(a: number, b: number, last: boolean): number {
    const heard = this.setsIn(a, b, last);
    // (A marker is where the user says a sound begins: kept as one.)
    const marked = this.heads.filter((h) => h >= a && h <= b);
    if (!marked.length) return heard;
    const at = last ? marked[marked.length - 1] : marked[0];
    return heard < 0 ? at : last ? Math.max(heard, at) : Math.min(heard, at);
  }

  private setsIn(a: number, b: number, last: boolean): number {
    const back = Math.ceil(BEFORE_SEC / CELL_SEC);
    const from = Math.floor(a / this.cell) - back;
    const to = Math.floor(b / this.cell);
    const x = this.channels[0];
    const before: number[] = [];
    let found = -1;
    for (let k = from; k <= to; k++) {
      let e = 0;
      for (let i = Math.max(0, k * this.cell); i < (k + 1) * this.cell; i++) e += (x[i] ?? 0) ** 2;
      e /= this.cell;
      if (before.length === back) {
        if (e > ONSET_FLOOR && e > ONSET * Math.max(...before)) {
          // (It may have begun late in the piece before.)
          found = Math.max(0, (k - 1) * this.cell);
          if (!last) return found;
        }
        before.shift();
      }
      before.push(e);
    }
    return found;
  }

  /** How alike the recording is from a and from b on (1: the same but for its level; 0: nothing alike, or silence). */
  private alike(a: number, b: number, span: number): number {
    let dot = 0;
    let ea = 1e-6;
    let eb = 1e-6;
    for (const x of this.channels) {
      for (let i = 0; i < span; i += SKIP) {
        const p = x[a + i] ?? 0;
        const q = x[b + i] ?? 0;
        dot += p * q;
        ea += p * p;
        eb += q * q;
      }
    }
    return dot / Math.sqrt(ea * eb);
  }
}

/** A recording between its samples (a cubic through the four around). */
function between(x: Float32Array, at: number): number {
  const i = Math.floor(at);
  const t = at - i;
  const a = x[i - 1] ?? 0;
  const b = x[i] ?? 0;
  const c = x[i + 1] ?? 0;
  const d = x[i + 2] ?? 0;
  return b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
}
