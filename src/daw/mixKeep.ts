// One mix, many masters (design.md 121): the automatic mixing measures the same song through master after master —
// its EQ, its finish, its air five times over, its width, its rounding, its limiter, its scenes — and each time
// every track was played again, for minutes on a long song. The tracks' own mix is kept while a run lasts, and
// played again only when something in it has changed; the master is then put on that. The same samples come out.

import type { MeasureAsk, RenderMeasure } from "./measureSong";
import { songEnd, type MixedSong, type RenderedSong, type RenderTrack, type SongRenderInput } from "./songRender";

/** What makes a mix: everything a render takes but the master. */
export type MixInput = Omit<SongRenderInput, "masterFx" | "masterAuto" | "mixed" | "until" | "window" | "raw" | "loudness">;

/**
 * Whether two render inputs would give the same samples: the same values all through. Recordings are compared by
 * being the same one, or by their samples (a drum's hit is made again now and then, the same).
 */
export function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (ArrayBuffer.isView(a) || ArrayBuffer.isView(b)) {
    if (!(a instanceof Float32Array) || !(b instanceof Float32Array) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  // (A key left out and one set to undefined say the same.)
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) if (!sameValue(x[k], y[k])) return false;
  return true;
}

/** The values as they are now (a knob turned later does not turn these); the recordings themselves are not copied. */
function frozen(v: unknown, key = ""): unknown {
  if (typeof v !== "object" || v === null || ArrayBuffer.isView(v) || key === "source") return v;
  if (Array.isArray(v)) return v.map((x) => frozen(x));
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, frozen(x, k)]));
}

/** How much work a track is, roughly: the time its notes sound (a cut's voices are worked out sample by sample; a hit or a clip is read). */
const workOf = (t: RenderTrack) => t.notes.reduce((sum, n) => sum + n.end - n.start + 0.2, 0) * (t.samples || t.clips ? 0.15 : 1) + 1;

/**
 * The song's heard tracks shared out in up to `most` renders whose sounds add up to the mix (all a mix is, the shared
 * room too): the heaviest first, each to the lightest share. What a track ducks to comes along unheard, as in a stem.
 */
export function sharedOut(tracks: readonly RenderTrack[], most: number): RenderTrack[][] {
  const soloing = tracks.some((t) => t.solo);
  const heard = tracks.filter((t) => t.notes.length && !t.mute && (!soloing || t.solo));
  const shares = Array.from({ length: Math.max(1, Math.min(most, heard.length)) }, () => ({ work: 0, ids: new Set<string>() }));
  for (const t of [...heard].sort((a, b) => workOf(b) - workOf(a))) {
    const least = shares.reduce((a, b) => (b.work < a.work ? b : a));
    least.work += workOf(t);
    least.ids.add(t.id);
  }
  return shares.map(({ ids }) => {
    const keys = new Set<string>();
    const follow = (t: RenderTrack | undefined) => {
      const duck = t?.fx?.duck;
      if (!duck?.on || duck.source === "beat") return;
      for (const key of tracks) {
        if (keys.has(key.id) || (duck.source === "kick" ? !key.samples : key.id !== duck.source)) continue;
        keys.add(key.id);
        if (duck.source !== "kick") follow(key);
      }
    };
    for (const t of heard) if (ids.has(t.id)) follow(t);
    return tracks.filter((t) => ids.has(t.id) || keys.has(t.id)).map((t) => ({ ...t, mute: !ids.has(t.id), solo: false }));
  });
}

/** The renders of a song's shares, added up. */
function addedUp(parts: readonly RenderedSong[]): MixedSong {
  const longest = parts.reduce((a, b) => (b.channels[0].length > a.channels[0].length ? b : a));
  for (const p of parts) {
    if (!p.ended) throw new Error("曲の終わりが分かりませんでした");
    if (p === longest) continue;
    p.channels.forEach((c, side) => {
      const x = longest.channels[side];
      for (let i = 0; i < c.length; i++) x[i] += c[i];
    });
  }
  const ends = parts.map((p) => p.ended!);
  return {
    channels: longest.channels,
    endFrame: Math.max(...ends.map((e) => e.endFrame)),
    quietFrame: ends.some((e) => e.quietFrame < 0) ? -1 : Math.max(...ends.map((e) => e.quietFrame)),
    tailSec: Math.max(...ends.map((e) => e.tailSec)),
    trackFx: ends.some((e) => e.trackFx),
  };
}

export interface MixRenderer {
  (input: SongRenderInput, want: "song", progress?: (share: number) => void): Promise<RenderedSong>;
  (input: SongRenderInput, want: "measure", progress?: (share: number) => void, ask?: MeasureAsk): Promise<RenderMeasure>;
}

export class MixKeeper {
  private kept: { input: MixInput; mixed: Promise<MixedSong> } | null = null;
  private holding = 0;
  private readonly render: MixRenderer;
  private readonly parts: number;

  /** `parts`: how many renders go side by side. */
  constructor(render: MixRenderer, parts = 1) {
    this.render = render;
    this.parts = parts;
  }

  /** While `job` runs the last mix is kept (it is tens of MB: not a moment longer). */
  async during<T>(job: () => Promise<T>): Promise<T> {
    this.holding++;
    try {
      return await job();
    } finally {
      if (--this.holding === 0) this.kept = null;
    }
  }

  /** The tracks' mix, before the master. */
  async mix(input: MixInput, progress?: (share: number) => void): Promise<MixedSong> {
    if (this.kept && sameValue(this.kept.input, input)) return this.kept.mixed;
    const shares = sharedOut(input.tracks, this.parts);
    const done = shares.map(() => 0);
    // (Each as long as the song: a long sound struck early rings on under the others.)
    const until = songEnd(input);
    const part = async (tracks: RenderTrack[], k: number) => {
      const song = await this.render({ ...input, tracks, until, masterFx: null, raw: true }, "song", (share) => {
        done[k] = share;
        // (The bar is the slowest share's.)
        progress?.(Math.min(0.99, ...done));
      });
      done[k] = 1;
      return song;
    };
    const mixed = Promise.all(shares.map(part)).then(addedUp);
    const kept = { input: frozen(input) as MixInput, mixed };
    if (this.holding) this.kept = kept;
    // (One that failed is not kept: the next asks again.)
    mixed.catch(() => this.kept === kept && (this.kept = null));
    return mixed;
  }

  /** A mix made another way (one track of the kept one exchanged). */
  put(input: MixInput, mixed: MixedSong): void {
    if (this.holding) this.kept = { input: frozen(input) as MixInput, mixed: Promise.resolve(mixed) };
  }

  /** The song measured through this master. */
  async measure(input: MixInput, master: Pick<SongRenderInput, "masterFx" | "masterAuto">, progress?: (share: number) => void, ask: MeasureAsk = {}): Promise<RenderMeasure> {
    const mixed = await this.mix(input, progress);
    progress?.(1);
    return this.render({ ...input, ...master, tracks: [], mixed, raw: true }, "measure", undefined, ask);
  }
}

/**
 * A mix with one part's sound taken out and another's put in: what the parts add up to is all a mix is. Written over
 * the mix given (a song's length of sound is tens of MB, and a phone has not many of those).
 */
export function exchanged(mixed: MixedSong, out: RenderedSong, into: RenderedSong): MixedSong {
  mixed.channels.forEach((x, side) => {
    const a = out.channels[side];
    const b = into.channels[side];
    for (let i = 0; i < x.length; i++) x[i] += (i < b.length ? b[i] : 0) - (i < a.length ? a[i] : 0);
  });
  return mixed;
}
