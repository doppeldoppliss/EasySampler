// A plain drum's 種類 (design.md 69): a few ready sounds for each kind of drum — a tight snare, a fat one, a
// rimshot, an 808's — so the kit's character can be chosen without knowing what each knob does. A type is not a
// setting of its own: choosing one sets the knobs that make a drum's character (高さ, 長さ, アタック, 明るさ, 歪み and
// the kind's own), which stay open to the hand; the type shown is the one whose values the knobs hold, or none.
// What is not character is left alone: パン, 逆再生, 強さで音色, 揺らぎ and the drum's FX. 音量 is set so the drum is
// heard as loud as it was (a driven snare is 11 dB louder than the plain one at the same 音量): choosing a type
// changes what the drum sounds like, not the kit's balance.

import { drumKindOf, sanitizeTone, TONE_KNOBS, toneOf, type DrumKind, type DrumTone } from "../song/drumSynth";
import type { KitSlot } from "./kit";

/** The shape knobs a type sets (one it does not name goes to its rest value). */
export const TYPE_KNOBS = ["tune", "decay", "attackDb", "bright", "drive"] as const;
export type TypeKnob = (typeof TYPE_KNOBS)[number];
const REST: Record<TypeKnob, number> = { tune: 0, decay: 1, attackDb: 0, bright: 0, drive: 0 };

export interface DrumType {
  id: string;
  /** What the list says: the name, and in a word what it sounds like. */
  label: string;
  shape?: Partial<Record<TypeKnob, number>>;
  tone?: DrumTone;
}

/** The plain drum as it is: every kind's first type. */
const STANDARD: DrumType = { id: "standard", label: "標準" };

/** Each kind's types, the plain drum first. (Values on the sliders' steps, so a slider shows what a type set.) */
export const DRUM_TYPES: Record<DrumKind, readonly DrumType[]> = {
  kick: [
    STANDARD,
    { id: "808", label: "808 風(低く長い)", shape: { tune: -2, decay: 2.2, bright: -2 }, tone: { sweep: 0.6 } },
    { id: "hard", label: "硬い(4 つ打ち向き)", shape: { decay: 0.8, attackDb: 3, drive: 0.3 }, tone: { sweep: 1.4, click: 0.5 } },
    { id: "acoustic", label: "生ドラム風(短く、当たりつき)", shape: { tune: 3, decay: 0.55 }, tone: { sweep: 0.5, click: 0.7 } },
    { id: "dist", label: "歪み(荒い)", shape: { decay: 1.2, bright: 3, drive: 0.9 }, tone: { sweep: 1.6 } },
    { id: "soft", label: "丸い(控えめ)", shape: { decay: 0.9, attackDb: -4, bright: -6 }, tone: { sweep: 0.4 } },
  ],
  snare: [
    STANDARD,
    { id: "tight", label: "タイト(高く短い)", shape: { tune: 4, decay: 0.6, attackDb: 2 }, tone: { wire: 0.8, crisp: 0.4, drop: 0.2 } },
    { id: "fat", label: "ファット(低く太い)", shape: { tune: -5, decay: 1.5 }, tone: { snap: 0.6, ring: 0.15, wire: 1.3 } },
    { id: "rimshot", label: "リムショット(カーン)", shape: { tune: 3, attackDb: 4, bright: 2 }, tone: { snap: 0.5, ring: 0.8, wire: 0.7, drop: 0.3 } },
    { id: "808", label: "808 風(軽く乾いた)", shape: { tune: -1, decay: 0.8 }, tone: { snap: 0.55, ring: 0.4, wire: 0.7, crisp: 0.6 } },
    { id: "909", label: "909 風(パンと鳴る)", shape: { decay: 1.1, attackDb: 3, drive: 0.2 }, tone: { snap: 0.75, wire: 1.2, crisp: 0.25, drop: 0.8 } },
    { id: "loose", label: "ゆるい(スナッピー長め)", shape: { tune: -2 }, tone: { snap: 0.85, wire: 2.5, crisp: 0.3 } },
    { id: "lofi", label: "ローファイ(こもって荒い)", shape: { decay: 0.9, bright: -7, drive: 0.6 }, tone: { snap: 0.8 } },
  ],
  tom: [
    STANDARD,
    { id: "acoustic", label: "生ドラム風(当たり強め)", shape: { decay: 0.8, attackDb: 4, bright: 2 }, tone: { sweep: 1.3 } },
    { id: "808", label: "808 風(丸く長い)", shape: { decay: 1.5, bright: -4 }, tone: { sweep: 0.5 } },
    { id: "synth", label: "シンセタム(ピュン)", shape: { tune: 2, decay: 1.2 }, tone: { sweep: 2 } },
    { id: "short", label: "短い(タイト)", shape: { decay: 0.5, attackDb: 2 } },
  ],
  hat: [
    STANDARD,
    { id: "808", label: "808 風(金属的)", tone: { metal: 1 } },
    { id: "tight", label: "タイト(短く細い)", shape: { tune: 3, decay: 0.5, bright: 3 } },
    { id: "loose", label: "ゆるい(少し開いた)", shape: { decay: 2.5 }, tone: { metal: 0.3 } },
    { id: "hard", label: "硬い(当たり強め)", shape: { tune: 4, attackDb: 4 }, tone: { metal: 0.6 } },
    { id: "dark", label: "暗い(ローファイ)", shape: { tune: -4, bright: -8, drive: 0.3 } },
  ],
  openHat: [
    STANDARD,
    { id: "808", label: "808 風(金属的)", tone: { metal: 1 } },
    { id: "short", label: "短い(ハーフオープン)", shape: { decay: 0.45 } },
    { id: "long", label: "長い(シャーン)", shape: { decay: 1.8 }, tone: { metal: 0.3 } },
    { id: "dark", label: "暗い(ローファイ)", shape: { tune: -4, bright: -8, drive: 0.3 } },
  ],
  cymbal: [
    STANDARD,
    { id: "808", label: "808 風(金属的)", tone: { metal: 0.8 } },
    { id: "splash", label: "短い(スプラッシュ風)", shape: { tune: 5, decay: 0.4, bright: 2 } },
    { id: "china", label: "荒い(チャイナ風)", shape: { tune: -3, attackDb: 3, drive: 0.6 }, tone: { metal: 0.5 } },
    { id: "ride", label: "ライド風(チーン、長い)", shape: { tune: 2, decay: 1.3, attackDb: 4, bright: -3 }, tone: { metal: 0.6 } },
  ],
  clap: [
    STANDARD,
    { id: "tight", label: "タイト(短い)", shape: { decay: 0.5, bright: 2 } },
    { id: "big", label: "太い(低め)", shape: { tune: -5, decay: 1.2, drive: 0.3 } },
    { id: "long", label: "長い(部屋鳴り)", shape: { decay: 2.2 } },
    { id: "thin", label: "細い(高め)", shape: { tune: 5, decay: 0.8, bright: 3 } },
  ],
  rim: [
    STANDARD,
    { id: "wood", label: "木の音(低め)", shape: { tune: -7, decay: 1.6, bright: -3 } },
    { id: "hard", label: "硬い(高め)", shape: { tune: 4, attackDb: 4 } },
    { id: "long", label: "響く(クラーベ風)", shape: { tune: 2, decay: 2.5, bright: -2 } },
  ],
  cowbell: [
    STANDARD,
    { id: "high", label: "高い(小さいベル)", shape: { tune: 5, decay: 0.7 } },
    { id: "low", label: "低い(大きいベル)", shape: { tune: -5, decay: 1.3 } },
    { id: "short", label: "短い(ミュート)", shape: { decay: 0.35 } },
    { id: "dirty", label: "歪み(荒い)", shape: { drive: 0.6 } },
  ],
  click: [
    STANDARD,
    { id: "short", label: "短い", shape: { decay: 0.5 } },
    { id: "long", label: "長い(シェイカー風)", shape: { decay: 2.5, bright: -2 } },
    { id: "dark", label: "暗い(低め)", shape: { tune: -5, bright: -8 } },
    { id: "bright", label: "明るい(高め)", shape: { tune: 4, bright: 4 } },
  ],
};

/** The types of the drum on `key`. */
export function typesFor(key: number): readonly DrumType[] {
  return DRUM_TYPES[drumKindOf(key)];
}

/** A type's value of a shape knob. */
const shapeOf = (type: DrumType, knob: TypeKnob) => type.shape?.[knob] ?? REST[knob];

/** A slot made into a type: the character knobs take the type's values (the rest of the slot stays). */
export function applyType(slot: KitSlot, type: DrumType): void {
  for (const knob of TYPE_KNOBS) slot[knob] = shapeOf(type, knob);
  slot.tone = sanitizeTone(type.tone);
}

/** 音量's top on a plain drum's slider: a type's level is not made up past it. */
const GAIN_MAX = 2;

/**
 * A type chosen in the page: the slot made into it, its 音量 moved so the hit is as loud as it was — by `level`,
 * the slot's hit as the kit balance measures one (dB). A 音量 the kit balance may set (never moved from 100%, or
 * as the balance left it) stays one it may set.
 */
export function chooseType(slot: KitSlot, type: DrumType, level: (slot: KitSlot) => number): void {
  const before = level(slot);
  applyType(slot, type);
  const after = level(slot);
  if (!Number.isFinite(before) || !Number.isFinite(after)) return;
  const free = slot.gain === 1 || slot.balanced === slot.gain;
  let gain = Math.min(GAIN_MAX, Math.max(0.01, Math.round(slot.gain * 10 ** ((before - after) / 20) * 1e4) / 1e4));
  // (There and back again is 100% again, not 100.02%.)
  if (Math.abs(gain - 1) < 0.003) gain = 1;
  slot.gain = gain;
  if (free) slot.balanced = gain;
  else delete slot.balanced;
}

/**
 * The type a plain drum's knobs hold — the plain drum itself for a key with no slot — or null when they were set
 * by hand to something no type is.
 */
export function typeOf(key: number, slot: KitSlot | undefined): DrumType | null {
  const types = typesFor(key);
  if (!slot) return types[0];
  // (Only the kind's own knobs: one left from another kind of drum is not heard.)
  const knobs = TONE_KNOBS[drumKindOf(key)];
  return types.find((t) => TYPE_KNOBS.every((k) => slot[k] === shapeOf(t, k)) && knobs.every((k) => toneOf(slot.tone, k) === toneOf(t.tone, k))) ?? null;
}
