// The drum kit (design.md 13.2): one per project, a sound per GM drum key.
// Drum sounds are not materials: no pitch analysis, no synthesis — each is a
// recording played once, as it is, when its key is struck (by the keyboard in
// the kit view, or by a drum track's notes, whose pitch is the GM key). A key
// with no sound of its own plays the plain drum sound (簡易ドラム), so a MIDI
// file's drums sound right away.
// Each key's hit is shaped by its slot (design.md 63): a pitch, a length, its attack, its highs, a drive, a pan,
// played backwards — and, for a plain drum, the knobs of its kind. The hit is made ahead (kitBake.ts) and played
// as a sample, so none of it costs anything while the song plays.

import { sanitizeFx } from "../export/settings";
import type { FxSettings } from "../instrument/types";
import { sanitizeTone, type DrumTone } from "../song/drumSynth";
import { drumName } from "../song/parts";

export interface KitSlot {
  /** The GM drum key (35 = acoustic kick … 81). */
  key: number;
  /** The recording it plays (kept as audio:<id>), or null for the plain drum sound. */
  sample: string | null;
  /** What the sound is called (the file's name, or what it was cut from). */
  name: string;
  /** Linear volume (1 = as recorded). */
  gain: number;
  /** The part of the recording played (seconds from its start); end 0 = to its end. */
  start: number;
  end: number;
  /** Fade at the end (seconds). */
  fade: number;
  /**
   * 高さ (semitones). A recording is read faster or slower (its length changes with it, as on a sampler); a plain
   * drum's pitches move and its length stays.
   */
  tune: number;
  /** 長さ: 1 = as it is; under 1 it dies away sooner. A plain drum can also ring longer (to 4); a recording cannot. */
  decay: number;
  /** アタック (dB): the hit's attack brought out or held back. */
  attackDb: number;
  /** 明るさ (dB): the highs, on a shelf from BRIGHT_HZ. */
  bright: number;
  /** 太さ (dB; design.md 70): the lows, on a shelf from LOW_HZ. */
  low: number;
  /** 歪み (0–1): driven into a soft clip, its peak kept where it was. */
  drive: number;
  /**
   * A recording's 響き (design.md 70) — what a plain drum has in its own knobs, for a sound that was recorded.
   * 音程の落ち方 (0–1): it starts higher (an octave at 1) and falls to its pitch within a few hundredths of a second.
   */
  drop: number;
  /** 共鳴 (0–1): the recording rings on at one pitch, as a drum's shell does when struck (1 = the ring as loud as the recording). */
  res: number;
  /** 共鳴の高さ: the pitch it rings at (a MIDI note; 33 = A1, 55 Hz — a kick's body; 55 = G3 — a snare's). */
  resNote: number;
  /** 共鳴の長さ: seconds for the ring to die away (to −60 dB). */
  resSec: number;
  /** パン (−1 left … 1 right), inside the drum track's own. */
  pan: number;
  /** Played backwards. */
  reverse: boolean;
  /** A plain drum's own knobs (the kick's fall and click, the snare's noise, a hat's metal). */
  tone: DrumTone;
  /**
   * 強さで音色 (0–1; design.md 68): how much a strike's strength changes the sound, not only its level — soft ones
   * rounder, hard ones sharper; a note of the usual strength (80%) stays as shaped. 0: the level only, as it was.
   */
  velTone: number;
  /** 揺らぎ (0–1; design.md 68): how far a few takes of the hit differ (pitch, highs, level; a plain drum's noise too) — they follow one another. 0: one hit. */
  vary: number;
  /**
   * The key's own effects (design.md 64): the rack a track has, run over its one hit and made part of it, tail and
   * all. Absent: none. (Its transient marked `auto`: the kick's attack the automatic mixing put in — design.md 65.)
   */
  fx?: FxSettings;
  /**
   * The 音量 the automatic mixing's kit balance set (design.md 65). While `gain` still equals it — or was never
   * moved from 100% — the balance may set it again; one moved by hand since is left alone.
   */
  balanced?: number;
  /**
   * 重ねる音 (design.md 93): sounds struck with the key's own, every time — a second snare under the snare. Each is
   * a sound of its own (a recording with its cut and shape, or a plain drum: its `key` says only which drum's
   * synthesis, as a library sound's does) with its own 音量; the key's 音量 and パン move them with it, its 音作り and
   * FX do not. One hit is made of all of them ahead (kitBake.ts), so the song has one row and one note for it.
   * (A layer has no layers of its own.)
   */
  layers?: KitSlot[];
  /**
   * A recording that holds more than one strike (design.md 101): a drum of an imported kit, recorded from soft to
   * hard, each strength a few times over. All of them are in the one recording, one after another; `start` and `end`
   * are the usual strength's first, which is what plays wherever one hit is asked for.
   */
  strikes?: Strike[];
  /** The kit it was imported from (its name): sounds of others' making, which may not be handed on (design.md 101). */
  pack?: string;
}

/** One strength of a recording's strikes: played from this strength (0–1) up to the next one's; its takes (seconds) follow one another. */
export interface Strike {
  from: number;
  takes: { start: number; end: number }[];
}
/** The most strengths, and takes of each, a key keeps. */
export const STRIKES_MAX = 16;

/** An imported kit as the project remembers it: its name, and what came with it about its use. */
export interface KitPack {
  name: string;
  /** The licence and readme texts found in it ("" = none were). */
  licence: string;
}
/** How much of a kit's licence text is kept (characters). */
export const LICENCE_MAX = 40000;

/** The recordings of imported kits among a kit's (its keys' own, and those laid under them). */
export function packSampleIds(kit: Kit): string[] {
  const ids = kit.slots.flatMap((s) => [s, ...(s.layers ?? [])]).flatMap((s) => (s.pack && s.sample ? [s.sample] : []));
  return [...new Set(ids)];
}

/**
 * A kit without the recordings of imported kits, to hand a project on (design.md 101): their keys keep everything
 * else — the settings, which kit's sound it was — and play the plain drum until that kit is imported again.
 */
export function withoutPacks(kit: Kit): Kit {
  const strip = (s: KitSlot): KitSlot => {
    if (!s.pack) return s;
    const { strikes: _, ...rest } = s;
    return { ...rest, sample: null, start: 0, end: 0 };
  };
  return { ...kit, slots: kit.slots.map((s) => ({ ...strip(s), ...(s.layers ? { layers: s.layers.filter((l) => !l.pack) } : {}) })) };
}

/** How many sounds a key can have under its own. */
export const LAYERS_MAX = 3;

/** Every recording a kit plays (sample ids): its keys' own, and those laid under them. */
export function kitSampleIds(kit: Kit): string[] {
  const ids = kit.slots.flatMap((s) => [s.sample, ...(s.layers ?? []).map((l) => l.sample)]);
  return [...new Set(ids.filter((id): id is string => typeof id === "string"))];
}

/**
 * A key's own sound and 音作り taken off: its slot goes — unless sounds are laid under it, which stay, under the
 * plain drum as it is (as the chosen set makes it).
 */
export function clearOwnSound(kit: Kit, key: number): void {
  const slot = slotFor(kit, key);
  if (!slot) return;
  if (!slot.layers?.length) kit.slots = kit.slots.filter((s) => s.key !== key);
  else kit.slots = kit.slots.map((s) => (s === slot ? { ...plainSlot(kit, key), layers: slot.layers } : s));
}

/** The effects one hit cannot take: they keep to the song's beats, or listen to another track (a drum track's own do those). */
export const SONG_ONLY_FX = ["stutter", "gate", "duck"] as const;

/** The effects a slot puts on its hit — its rack with what only a track can do left off — or null when none is on. */
export function hitFx(slot: KitSlot | undefined): FxSettings | null {
  const fx = slot?.fx;
  if (!fx) return null;
  const rack: FxSettings = { ...fx, stutter: { ...fx.stutter, on: false }, gate: { ...fx.gate, on: false }, duck: { ...fx.duck, on: false } };
  return Object.values(rack).some((group) => (group as { on?: boolean }).on) ? rack : null;
}

/** The shape's ranges (the kit view's sliders and a stored kit are held to them). */
export const SHAPE_RANGE = {
  tune: { min: -24, max: 24 },
  decay: { min: 0.1, max: 4 },
  attackDb: { min: -12, max: 12 },
  bright: { min: -12, max: 12 },
  low: { min: -12, max: 12 },
  drive: { min: 0, max: 1 },
  drop: { min: 0, max: 1 },
  res: { min: 0, max: 1 },
  resNote: { min: 24, max: 96 },
  resSec: { min: 0.05, max: 1.5 },
  pan: { min: -1, max: 1 },
  velTone: { min: 0, max: 1 },
  vary: { min: 0, max: 1 },
} as const;
export type ShapeKnob = keyof typeof SHAPE_RANGE;
/** Each knob at rest: the hit as it is. */
export const SHAPE_DEFAULT: Record<ShapeKnob, number> = { tune: 0, decay: 1, attackDb: 0, bright: 0, low: 0, drive: 0, drop: 0, res: 0, resNote: 45, resSec: 0.3, pan: 0, velTone: 0, vary: 0 };
/** The knobs that say how 共鳴 rings: heard only while there is some. */
const RING_KNOBS: readonly ShapeKnob[] = ["resNote", "resSec"];

/** Whether a slot changes its hit at all (a slot without a recording that does not is the plain drum as it is). */
export function isShaped(slot: KitSlot): boolean {
  return (Object.keys(SHAPE_DEFAULT) as ShapeKnob[]).some((k) => slot[k] !== SHAPE_DEFAULT[k] && (slot.res > 0 || !RING_KNOBS.includes(k))) || slot.reverse || slot.gain !== 1 || Object.keys(slot.tone).length > 0 || hitFx(slot) !== null;
}

export interface Kit {
  slots: KitSlot[];
  /**
   * What the plain drums are under the slots (design.md 100): the 簡易ドラムのセット chosen, as a slot per GM key — so a
   * drum first struck after the set was chosen is the set's too. Kept as slots, not as the set's name: a set retuned
   * later does not change a song made with it. Absent: the plain drum of the key (標準).
   */
  base?: KitSlot[];
  /** The kits sounds were imported from (design.md 101). */
  packs?: KitPack[];
  /** Keys that do not sound in the song (design.md 87); the kit view's ▶ and the keyboard still play them. */
  mute?: number[];
  /** With any here, only these keys sound among the drums (a muted one stays silent), and the drum tracks count as soloed (model.ts soloOf). */
  solo?: number[];
}

/** Whether a key's notes sound in the song: not muted, and — when any key is soloed — one of those. */
export function kitHears(kit: Kit, key: number): boolean {
  if (kit.mute?.includes(key)) return false;
  return !kit.solo?.length || kit.solo.includes(key);
}

/** A key's mute or solo switched (the list kept in order, dropped when empty). */
export function toggleKitKey(kit: Kit, what: "mute" | "solo", key: number): void {
  const now = kit[what] ?? [];
  const next = now.includes(key) ? now.filter((k) => k !== key) : [...now, key].sort((a, b) => a - b);
  if (next.length) kit[what] = next;
  else delete kit[what];
}

/** The keys a kit shows first: the common GM drums, kick up. */
export const COMMON_KEYS = [36, 38, 42, 46, 39, 37, 49, 51, 45, 47, 50, 44, 54, 56, 57, 59];

export function emptyKit(): Kit {
  return { slots: [] };
}

export function slotFor(kit: Kit, key: number): KitSlot | undefined {
  return kit.slots.find((s) => s.key === key);
}

/** What the chosen set makes a key's plain drum (none: 標準). */
export function baseFor(kit: Kit, key: number): KitSlot | undefined {
  return kit.base?.find((s) => s.key === key);
}

/** A plain drum shaped as another slot is: a key that took its partner's settings gets a slot of its own. */
export function plainCopy(from: KitSlot, key: number): KitSlot {
  const { strikes: _, pack: __, ...rest } = structuredClone(from);
  return { ...rest, key, sample: null, name: drumName(key) };
}

/** A slot for a key that has none yet: the plain drum as the chosen set makes it. */
export function plainSlot(kit: Kit, key: number): KitSlot {
  return structuredClone(baseFor(kit, key)) ?? newSlot(key, null, drumName(key));
}

export function newSlot(key: number, sample: string | null, name: string): KitSlot {
  return { key, sample, name, gain: 1, start: 0, end: 0, fade: 0.01, ...SHAPE_DEFAULT, reverse: false, tone: {} };
}

const NAME_KEYS: [RegExp, number][] = [
  [/open.?h|o\.?h\.?h|ohh|(hat|hh).?open|オープン/i, 46],
  [/pedal|ペダル/i, 44],
  [/kick|bass.?drum|\bbd\b|キック|バスドラ/i, 36],
  [/snare|\bsd\b|snr|スネア/i, 38],
  [/clap|\bcp\b|クラップ|手拍子/i, 39],
  [/rim|(side|cross).?stick|リム/i, 37],
  [/h\.?h|hi.?hat|hat|chh|ハイハット|ハット/i, 42],
  [/crash|クラッシュ/i, 49],
  [/ride|ライド/i, 51],
  [/low.?tom|floor|ロータム/i, 45],
  [/hi.?tom|high.?tom|ハイタム/i, 50],
  [/tom|タム/i, 47],
  [/tamb|タンバリン/i, 54],
  [/cow|カウベル/i, 56],
  [/splash|スプラッシュ/i, 55],
  [/china|チャイナ/i, 52],
];

/** The drum a name says (a file's, a folder's), or null when it says none. */
export function keyFromName(name: string): number | null {
  return NAME_KEYS.find(([pattern]) => pattern.test(name))?.[1] ?? null;
}

/** The key a sound is likely for, from its name (a file name): the named drum, or the next common key not taken. */
export function guessKey(name: string, taken: ReadonlySet<number>): number {
  for (const [pattern, key] of NAME_KEYS) if (pattern.test(name) && !taken.has(key)) return key;
  for (const [pattern, key] of NAME_KEYS) if (pattern.test(name)) return key;
  return COMMON_KEYS.find((k) => !taken.has(k)) ?? Math.min(81, 35 + taken.size);
}

/** A drum track's rows (GM keys, top to bottom): the core drums, the kit's keys, and the keys its notes use. */
export function drumRows(kit: Kit, notes: readonly { pitch: number }[]): number[] {
  const keys = new Set<number>([...COMMON_KEYS.slice(0, 7), ...kit.slots.map((s) => s.key), ...notes.map((n) => n.pitch)]);
  return [...keys].sort((a, b) => a - b);
}

/**
 * Keys that are the same drum played another way (GM has two kicks, two snares — acoustic and electric — two of
 * each tom, two crashes, two rides): a key without a sound of its own plays its partner's, so a MIDI file whose
 * snare is on 40 sounds with the snare put on 38. The hi-hats are not here: closed, pedal and open are different.
 */
export const KEY_FAMILIES: readonly (readonly number[])[] = [
  [36, 35],
  [38, 40],
  [41, 43],
  [45, 47],
  [48, 50],
  [49, 57],
  [51, 59],
];

/** The key whose sound a key plays: its own, else its partner's (KEY_FAMILIES), else null (the plain drum sound). */
export function soundKey(kit: Kit, key: number, ready: (key: number) => boolean = () => true): number | null {
  const has = (k: number) => !!slotFor(kit, k)?.sample && ready(k);
  if (has(key)) return key;
  const family = KEY_FAMILIES.find((f) => f.includes(key));
  return family?.find((k) => k !== key && has(k)) ?? null;
}

/**
 * The slot that shapes a key's hit: its own, else (a key with neither a slot nor a partner's recording) its
 * partner's — the electric snare takes the snare's settings, the second kick the kick's — else the chosen set's.
 */
export function shapeFor(kit: Kit, key: number): KitSlot | undefined {
  const own = slotFor(kit, key);
  if (own) return own;
  const family = KEY_FAMILIES.find((f) => f.includes(key));
  for (const k of family ?? []) {
    const partner = k !== key ? slotFor(kit, k) : undefined;
    if (partner) return partner;
  }
  return baseFor(kit, key);
}

/**
 * The key whose slot governs a key's hit: the one whose recording it plays (its own or a partner's), else its own
 * slot's, else a partner's whose settings it takes, else its own (none yet).
 */
export function shapingKey(kit: Kit, key: number): number {
  return soundKey(kit, key) ?? shapeFor(kit, key)?.key ?? key;
}

/** A key's own slot, made (the plain drum as it sounds, untouched) when it has none. */
export function ensureSlot(kit: Kit, key: number): KitSlot {
  let slot = slotFor(kit, key);
  if (!slot) {
    slot = plainSlot(kit, key);
    kit.slots.push(slot);
    kit.slots.sort((a, b) => a.key - b.key);
  }
  return slot;
}

/** A row's label: its GM name, and the sound on it (a partner's: said so). */
export function keyLabel(kit: Kit, key: number): string {
  const from = soundKey(kit, key);
  if (from === null) return `${drumName(key)}(簡易)`;
  const name = slotFor(kit, from)!.name;
  return from === key ? `${drumName(key)}: ${name}` : `${drumName(key)}: ${name}(${drumName(from)}の音)`;
}

/** A row's label with the sounds laid under the key counted: 「スネア: snare1 ＋1」. */
export function rowName(kit: Kit, key: number): string {
  const layers = slotFor(kit, key)?.layers?.length ?? 0;
  return `${keyLabel(kit, key)}${layers ? ` ＋${layers}` : ""}`;
}

export function sanitizeKit(raw: unknown): Kit {
  const r = (raw && typeof raw === "object" ? raw : {}) as { slots?: unknown; base?: unknown; packs?: unknown; mute?: unknown; solo?: unknown };
  const keyList = (v: unknown) => (Array.isArray(v) ? [...new Set(v.filter((k): k is number => Number.isInteger(k) && k >= 0 && k <= 127))].sort((a, b) => a - b) : []);
  if (!Array.isArray(r.slots)) return emptyKit();
  const num = (v: unknown, d: number, lo: number, hi: number) => (typeof v === "number" && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : d);
  const seen = new Set<number>();
  const slots: KitSlot[] = [];
  // (A layer is a slot without layers of its own: `layer` true.)
  const slotOf = (s: unknown, layer: boolean): KitSlot | null => {
    if (!s || typeof s !== "object") return null;
    const o = s as Record<string, unknown>;
    const key = Math.round(num(o.key, -1, -1, 127));
    if (key < 0) return null;
    const layers = layer || !Array.isArray(o.layers) ? [] : o.layers.map((l) => slotOf(l, true)).filter((l): l is KitSlot => l !== null).slice(0, LAYERS_MAX);
    return {
      key,
      sample: typeof o.sample === "string" ? o.sample : null,
      name: typeof o.name === "string" ? o.name : drumName(key),
      gain: num(o.gain, 1, 0, 4),
      start: num(o.start, 0, 0, 600),
      end: num(o.end, 0, 0, 600),
      fade: num(o.fade, 0.01, 0, 5),
      tune: num(o.tune, 0, SHAPE_RANGE.tune.min, SHAPE_RANGE.tune.max),
      decay: num(o.decay, 1, SHAPE_RANGE.decay.min, SHAPE_RANGE.decay.max),
      attackDb: num(o.attackDb, 0, SHAPE_RANGE.attackDb.min, SHAPE_RANGE.attackDb.max),
      bright: num(o.bright, 0, SHAPE_RANGE.bright.min, SHAPE_RANGE.bright.max),
      low: num(o.low, 0, SHAPE_RANGE.low.min, SHAPE_RANGE.low.max),
      drive: num(o.drive, 0, SHAPE_RANGE.drive.min, SHAPE_RANGE.drive.max),
      drop: num(o.drop, 0, SHAPE_RANGE.drop.min, SHAPE_RANGE.drop.max),
      res: num(o.res, 0, SHAPE_RANGE.res.min, SHAPE_RANGE.res.max),
      resNote: num(o.resNote, SHAPE_DEFAULT.resNote, SHAPE_RANGE.resNote.min, SHAPE_RANGE.resNote.max),
      resSec: num(o.resSec, SHAPE_DEFAULT.resSec, SHAPE_RANGE.resSec.min, SHAPE_RANGE.resSec.max),
      pan: num(o.pan, 0, SHAPE_RANGE.pan.min, SHAPE_RANGE.pan.max),
      reverse: o.reverse === true,
      tone: sanitizeTone(o.tone),
      velTone: num(o.velTone, 0, SHAPE_RANGE.velTone.min, SHAPE_RANGE.velTone.max),
      vary: num(o.vary, 0, SHAPE_RANGE.vary.min, SHAPE_RANGE.vary.max),
      ...(o.fx && typeof o.fx === "object" ? { fx: sanitizeFx(o.fx) } : {}),
      ...(!layer && typeof o.balanced === "number" && Number.isFinite(o.balanced) ? { balanced: o.balanced } : {}),
      ...(layers.length ? { layers } : {}),
      ...(typeof o.sample === "string" ? strikesOf(o.strikes) : {}),
      ...(typeof o.pack === "string" && o.pack ? { pack: o.pack.slice(0, 200) } : {}),
    };
  };
  const strikesOf = (v: unknown): { strikes?: Strike[] } => {
    if (!Array.isArray(v)) return {};
    const strikes: Strike[] = [];
    for (const x of v.slice(0, STRIKES_MAX) as { from?: unknown; takes?: unknown }[]) {
      const takes = (Array.isArray(x?.takes) ? x.takes : [])
        .slice(0, STRIKES_MAX)
        .map((t: { start?: unknown; end?: unknown }) => ({ start: num(t?.start, 0, 0, 3600), end: num(t?.end, 0, 0, 3600) }))
        .filter((t: { start: number; end: number }) => t.end > t.start);
      if (takes.length) strikes.push({ from: num(x.from, 0, 0, 1), takes });
    }
    return strikes.length ? { strikes: strikes.sort((a, b) => a.from - b.from) } : {};
  };
  for (const s of r.slots) {
    const slot = slotOf(s, false);
    if (!slot || seen.has(slot.key)) continue;
    seen.add(slot.key);
    slots.push(slot);
  }
  // (The set's slots are plain drums and nothing else: no recording, nothing laid under.)
  const base = new Map<number, KitSlot>();
  for (const s of Array.isArray(r.base) ? r.base : []) {
    const slot = slotOf(s, true);
    if (slot && !base.has(slot.key)) base.set(slot.key, { ...slot, sample: null });
  }
  const packs = (Array.isArray(r.packs) ? r.packs : []).flatMap((p: { name?: unknown; licence?: unknown }) =>
    typeof p?.name === "string" && p.name ? [{ name: p.name.slice(0, 200), licence: typeof p.licence === "string" ? p.licence.slice(0, LICENCE_MAX) : "" }] : [],
  );
  const mute = keyList(r.mute);
  const solo = keyList(r.solo);
  return { slots: slots.sort((a, b) => a.key - b.key), ...(base.size ? { base: [...base.values()].sort((a, b) => a.key - b.key) } : {}), ...(packs.length ? { packs } : {}), ...(mute.length ? { mute } : {}), ...(solo.length ? { solo } : {}) };
}

/**
 * Where a hit begins (seconds): the first moment it rises above a small share
 * of its peak, a hair earlier so its attack is whole. 0 for silence.
 */
export function detectOnset(channels: readonly Float32Array[], sampleRate: number): number {
  const n = channels[0]?.length ?? 0;
  let peak = 0;
  for (const ch of channels) for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(ch[i]));
  if (peak < 1e-4) return 0;
  const threshold = Math.max(peak * 0.05, 1e-3);
  for (let i = 0; i < n; i++) {
    for (const ch of channels) {
      if (Math.abs(ch[i]) >= threshold) return Math.max(0, i - Math.round(0.002 * sampleRate)) / sampleRate;
    }
  }
  return 0;
}
