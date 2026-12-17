// A plain drum's 種類 (design.md 69): a few ready sounds for each kind of drum — a tight snare, a fat one, a
// rimshot, an 808's — so the kit's character can be chosen without knowing what each knob does. A type is not a
// setting of its own: choosing one sets the knobs that make a drum's character (高さ, 長さ, アタック, 明るさ, 歪み and
// the kind's own), which stay open to the hand; the type shown is the one whose values the knobs hold, or none.
// What is not character is left alone: パン, 逆再生, 強さで音色, 揺らぎ and the drum's FX. 音量 is set so the drum is
// heard as loud as it was (a driven snare is 11 dB louder than the plain one at the same 音量): choosing a type
// changes what the drum sounds like, not the kit's balance.

import { drumKindOf, sanitizeTone, TONE_KNOBS, toneOf, type DrumKind, type DrumTone } from "../song/drumSynth";
import { PERCUSSION_KEYS } from "../song/drumParts";
import { SHAPE_DEFAULT, type KitSlot } from "./kit";
import { kitTargetDb } from "./kitBalance";

// A recording has its list too (design.md 70): its 響き — the same idea over the knobs a recording has (長さ, アタック,
// 明るさ, 太さ, 歪み, 音程の落ち方, 共鳴), by what the key is for: a recording on the kick's key can be given a
// kick's body, one on the snare's a shell's ring. Its 高さ is left: that is the recording's own pitch.

/** The shape knobs a plain drum's type sets (one it does not name goes to its rest value). */
export const TYPE_KNOBS = ["tune", "decay", "attackDb", "bright", "low", "drive"] as const;
/** The shape knobs a recording's 響き sets. */
export const SOUND_KNOBS = ["decay", "attackDb", "bright", "low", "drive", "drop", "res", "resNote", "resSec"] as const;
export type TypeKnob = (typeof TYPE_KNOBS)[number] | (typeof SOUND_KNOBS)[number];
const REST: Record<TypeKnob, number> = SHAPE_DEFAULT;
const knobsOf = (recorded: boolean): readonly TypeKnob[] => (recorded ? SOUND_KNOBS : TYPE_KNOBS);

export interface DrumType {
  id: string;
  /** What the list says: the name, and in a word what it sounds like. */
  label: string;
  shape?: Partial<Record<TypeKnob, number>>;
  /** (A plain drum's only.) */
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
    { id: "real", label: "生ドラム(胴と空気)", shape: { tune: 4, decay: 0.75, low: 2 }, tone: { sweep: 0.5, fall: 0.35, crack: 0.45, over: 0.25, air: 0.6 } },
    { id: "rock", label: "生ドラム・ロック(太く強い)", shape: { tune: 2, decay: 0.9, low: 3, drive: 0.2 }, tone: { sweep: 0.8, fall: 0.35, crack: 0.8, hold: 0.2, over: 0.35, air: 0.45 } },
    { id: "909", label: "909 風(張りのある 4 つ打ち)", shape: { tune: 2, decay: 1.1, drive: 0.15 }, tone: { sweep: 1.6, fall: 0.45, knock: 0.3, click: 0.3, hold: 0.25, over: 0.2 } },
    { id: "edm", label: "EDM(締まって前に出る)", shape: { tune: 2, decay: 0.9, attackDb: 2, drive: 0.25 }, tone: { sweep: 1.8, fall: 0.3, knock: 0.7, crack: 0.2, hold: 0.5, over: 0.4 } },
    { id: "sub", label: "808 風・倍音つき(スマホでも聞こえる)", shape: { tune: -2, decay: 2.6, drive: 0.35 }, tone: { sweep: 0.8, fall: 0.5, knock: 0.25, hold: 0.3, over: 0.8 } },
    { id: "hardcore", label: "ハードコア(歪んで伸びる)", shape: { tune: 4, decay: 1.4, bright: 3, drive: 1 }, tone: { sweep: 2, fall: 1.2, knock: 0.6, hold: 0.5, over: 0.6 } },
    { id: "chip", label: "ゲーム機風", shape: { tune: 5, decay: 0.6 }, tone: { sweep: 2, fall: 0.8, over: 0.5, chip: 0.8 } },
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
    { id: "real", label: "生ドラム(響き線の粒)", shape: { tune: 1, decay: 1.1 }, tone: { snap: 0.65, ring: 0.3, drop: 0.25, crack: 0.5, wire: 1.4, crisp: 0.15, rattle: 0.7 } },
    { id: "rock", label: "生ドラム・ロック(太く強い)", shape: { tune: -2, decay: 1.4, attackDb: 2, low: 3, drive: 0.25 }, tone: { snap: 0.65, ring: 0.25, drop: 0.5, crack: 0.8, wire: 1.5, rattle: 0.5, hold: 0.1 } },
    { id: "gate", label: "ゲートリバーブ風(ダン)", shape: { tune: -2, decay: 1.2, attackDb: 2 }, tone: { snap: 0.75, drop: 0.5, crack: 0.5, wire: 0.5, rattle: 0.2, hold: 1 } },
    { id: "edm", label: "EDM(太く前に出る)", shape: { tune: 1, decay: 1.2, attackDb: 3, low: 3, drive: 0.3 }, tone: { snap: 0.65, drop: 1, crack: 0.6, wire: 1.4, crisp: 0.2, hold: 0.3 } },
    { id: "trap", label: "トラップ(鋭く乾いた)", shape: { tune: 5, decay: 0.8, attackDb: 3, bright: 2 }, tone: { snap: 0.7, ring: 0.2, drop: 0.6, crack: 1, wire: 0.9, crisp: 0.5 } },
    { id: "chip", label: "ゲーム機風", shape: { decay: 0.9 }, tone: { snap: 0.9, drop: 0.5, chip: 0.8 } },
  ],
  tom: [
    STANDARD,
    { id: "acoustic", label: "生ドラム風(当たり強め)", shape: { decay: 0.8, attackDb: 4, bright: 2 }, tone: { sweep: 1.3 } },
    { id: "808", label: "808 風(丸く長い)", shape: { decay: 1.5, bright: -4 }, tone: { sweep: 0.5 } },
    { id: "synth", label: "シンセタム(ピュン)", shape: { tune: 2, decay: 1.2 }, tone: { sweep: 2 } },
    { id: "short", label: "短い(タイト)", shape: { decay: 0.5, attackDb: 2 } },
    { id: "real", label: "生ドラム(皮の響き)", shape: { decay: 1.5 }, tone: { sweep: 0.5, fall: 0.6, crack: 0.5, over: 0.15, ring: 0.35 } },
    { id: "rock", label: "生ドラム・ロック(太く強い)", shape: { tune: -3, decay: 1.8, low: 3, drive: 0.2 }, tone: { sweep: 0.8, fall: 0.6, crack: 0.8, hold: 0.15, over: 0.25, ring: 0.2 } },
    { id: "edm", label: "EDM(張りのある)", shape: { decay: 1.3, drive: 0.25 }, tone: { sweep: 1.8, fall: 0.6, knock: 0.4, hold: 0.4, over: 0.3 } },
    { id: "chip", label: "ゲーム機風", shape: { tune: 3 }, tone: { sweep: 2, over: 0.5, chip: 0.8 } },
  ],
  hat: [
    STANDARD,
    { id: "808", label: "808 風(金属的)", tone: { metal: 1 } },
    { id: "tight", label: "タイト(短く細い)", shape: { tune: 3, decay: 0.5, bright: 3 } },
    { id: "loose", label: "ゆるい(少し開いた)", shape: { decay: 2.5 }, tone: { metal: 0.3 } },
    { id: "hard", label: "硬い(当たり強め)", shape: { tune: 4, attackDb: 4 }, tone: { metal: 0.6 } },
    { id: "dark", label: "暗い(ローファイ)", shape: { tune: -4, bright: -8, drive: 0.3 } },
    { id: "real", label: "生ドラム(金属の板)", shape: { decay: 1.4 }, tone: { plate: 0.85, crack: 0.4 } },
    { id: "crisp", label: "生ドラム・タイト(チッ)", shape: { tune: 2, decay: 0.7, bright: 2 }, tone: { plate: 0.7, crack: 0.7 } },
    { id: "909", label: "909 風(明るく粗い)", shape: { decay: 1.2, bright: 2 }, tone: { metal: 0.5, plate: 0.3, crack: 0.2 } },
    { id: "chip", label: "ゲーム機風", shape: { decay: 0.8 }, tone: { chip: 0.6 } },
  ],
  openHat: [
    STANDARD,
    { id: "808", label: "808 風(金属的)", tone: { metal: 1 } },
    { id: "short", label: "短い(ハーフオープン)", shape: { decay: 0.45 } },
    { id: "long", label: "長い(シャーン)", shape: { decay: 1.8 }, tone: { metal: 0.3 } },
    { id: "dark", label: "暗い(ローファイ)", shape: { tune: -4, bright: -8, drive: 0.3 } },
    { id: "real", label: "生ドラム(金属の板)", shape: { decay: 1.8 }, tone: { plate: 0.85, crack: 0.3 } },
    { id: "half", label: "生ドラム・半開き(ジャッ)", shape: { tune: -2, decay: 0.9, drive: 0.2 }, tone: { plate: 0.6, crack: 0.5 } },
    { id: "909", label: "909 風(明るく粗い)", shape: { decay: 1.3, bright: 2 }, tone: { metal: 0.5, plate: 0.3 } },
    { id: "chip", label: "ゲーム機風", shape: { decay: 0.8 }, tone: { chip: 0.6 } },
  ],
  cymbal: [
    STANDARD,
    { id: "808", label: "808 風(金属的)", tone: { metal: 0.8 } },
    { id: "splash", label: "短い(スプラッシュ風)", shape: { tune: 5, decay: 0.4, bright: 2 } },
    { id: "china", label: "荒い(チャイナ風)", shape: { tune: -3, attackDb: 3, drive: 0.6 }, tone: { metal: 0.5 } },
    { id: "ride", label: "ライド風(チーン、長い)", shape: { tune: 2, decay: 1.3, attackDb: 4, bright: -3 }, tone: { metal: 0.6 } },
    { id: "real", label: "生ドラム(クラッシュ)", shape: { decay: 2.4 }, tone: { plate: 0.9, crack: 0.3 } },
    { id: "realRide", label: "生ドラム(ライド)", shape: { decay: 2.5 }, tone: { plate: 0.8, bell: 0.2, crack: 1 } },
    { id: "bell", label: "生ドラム(ライドのカップ)", shape: { decay: 1.8 }, tone: { plate: 0.6, bell: 1, crack: 0.8 } },
    { id: "realSplash", label: "生ドラム(スプラッシュ)", shape: { tune: 6, decay: 0.7, bright: 1 }, tone: { plate: 0.85, crack: 0.4 } },
    { id: "realChina", label: "生ドラム(チャイナ)", shape: { tune: -4, decay: 1.3, attackDb: 2, drive: 0.5 }, tone: { plate: 0.8, crack: 0.5 } },
    { id: "909", label: "909 風(明るく粗い)", shape: { decay: 1.4, bright: 2 }, tone: { metal: 0.35, plate: 0.35 } },
    { id: "chip", label: "ゲーム機風", shape: { decay: 0.6 }, tone: { chip: 0.6 } },
  ],
  clap: [
    STANDARD,
    { id: "tight", label: "タイト(短い)", shape: { decay: 0.5, bright: 2 } },
    { id: "big", label: "太い(低め)", shape: { tune: -5, decay: 1.2, drive: 0.3 } },
    { id: "long", label: "長い(部屋鳴り)", shape: { decay: 2.2 } },
    { id: "thin", label: "細い(高め)", shape: { tune: 5, decay: 0.8, bright: 3 } },
    { id: "real", label: "生の手拍子(数人)", shape: { decay: 0.8 }, tone: { hands: 0.5, spread: 1.2, room: 0.5 } },
    { id: "crowd", label: "大勢の手拍子", shape: { decay: 1.4, tune: -2 }, tone: { hands: 1, spread: 2.2, room: 0.7 } },
    { id: "909", label: "909 風(パン)", shape: { decay: 1.1, attackDb: 2, drive: 0.15 }, tone: { spread: 0.9, room: 1.3 } },
    { id: "edm", label: "EDM(太く広い)", shape: { tune: -3, decay: 1.5, attackDb: 3, low: 2, drive: 0.3 }, tone: { hands: 0.4, spread: 1.1, room: 1.2 } },
    { id: "chip", label: "ゲーム機風", shape: { decay: 0.8 }, tone: { chip: 0.8 } },
  ],
  rim: [
    STANDARD,
    { id: "wood", label: "木の音(低め)", shape: { tune: -7, decay: 1.6, bright: -3 } },
    { id: "hard", label: "硬い(高め)", shape: { tune: 4, attackDb: 4 } },
    { id: "long", label: "響く(クラーベ風)", shape: { tune: 2, decay: 2.5, bright: -2 } },
    { id: "real", label: "生ドラム(木の胴)", shape: { decay: 1.8 }, tone: { wood: 1, crack: 0.5 } },
    { id: "chip", label: "ゲーム機風", tone: { chip: 0.8 } },
  ],
  cowbell: [
    STANDARD,
    { id: "high", label: "高い(小さいベル)", shape: { tune: 5, decay: 0.7 } },
    { id: "low", label: "低い(大きいベル)", shape: { tune: -5, decay: 1.3 } },
    { id: "short", label: "短い(ミュート)", shape: { decay: 0.35 } },
    { id: "dirty", label: "歪み(荒い)", shape: { drive: 0.6 } },
    { id: "real", label: "生の楽器(金物)", tone: { plate: 1 } },
    { id: "chip", label: "ゲーム機風", tone: { chip: 0.8 } },
  ],
  click: [
    STANDARD,
    { id: "short", label: "短い", shape: { decay: 0.5 } },
    { id: "long", label: "長い(シェイカー風)", shape: { decay: 2.5, bright: -2 } },
    { id: "dark", label: "暗い(低め)", shape: { tune: -5, bright: -8 } },
    { id: "bright", label: "明るい(高め)", shape: { tune: 4, bright: 4 } },
    { id: "chip", label: "ゲーム機風", tone: { chip: 0.8 } },
  ],
};

/** A percussion key's own instrument (design.md 99), in a few ways: listed first, before the tick every one of them was. */
const OWN_TYPES: readonly DrumType[] = [
  { id: "own", label: "その楽器の音", tone: { own: 1 } },
  { id: "ownTight", label: "その楽器の音・短く鋭く", shape: { decay: 0.6, attackDb: 3, bright: 2 }, tone: { own: 1 } },
  { id: "ownSoft", label: "その楽器の音・丸く", shape: { attackDb: -4, bright: -6 }, tone: { own: 1 } },
  { id: "ownLong", label: "その楽器の音・長く", shape: { decay: 1.8 }, tone: { own: 1 } },
  { id: "ownChip", label: "その楽器の音・ゲーム機風", tone: { own: 1, chip: 1 } },
];
const PERCUSSION_TYPES: readonly DrumType[] = [...DRUM_TYPES.click.slice(0, 1), ...OWN_TYPES, ...DRUM_TYPES.click.slice(1)];

/** The recording as it is: every list of 響き starts with it. */
const AS_IS: DrumType = { id: "asis", label: "そのまま" };

/** What a key is for, as far as a recording's 響き goes: a low drum, a snare-like one, a tom-like one, or a high one. */
export type SoundRole = "kick" | "snare" | "tom" | "high";
const ROLE: Record<DrumKind, SoundRole> = { kick: "kick", snare: "snare", clap: "snare", rim: "snare", tom: "tom", cowbell: "tom", hat: "high", openHat: "high", cymbal: "high", click: "high" };

/**
 * A recording's 響き, by the key's role (values on the sliders' steps). 共鳴の高さ is a MIDI note: 31–33 a kick's
 * body (49–55 Hz), 45 a tom's (110 Hz), 55 a snare's shell (196 Hz), 64 its ring (330 Hz), 96 a ping (2.1 kHz).
 */
export const SOUND_TYPES: Record<SoundRole, readonly DrumType[]> = {
  kick: [
    AS_IS,
    { id: "thick", label: "太く(低音を足す)", shape: { low: 6, bright: -3 } },
    { id: "body", label: "胴鳴りを足す(ドン)", shape: { low: 3, res: 0.7, resNote: 33, resSec: 0.3 } },
    { id: "808", label: "808 風(長い低音)", shape: { bright: -2, res: 1, resNote: 31, resSec: 0.8 } },
    { id: "punch", label: "当たり強め(短く)", shape: { decay: 0.5, attackDb: 4, drop: 0.4 } },
    { id: "soft", label: "丸く(控えめ)", shape: { attackDb: -5, bright: -10 } },
  ],
  snare: [
    AS_IS,
    { id: "tight", label: "タイト(短く鋭く)", shape: { decay: 0.5, attackDb: 4, bright: 2 } },
    { id: "fat", label: "太く(胴を足す)", shape: { low: 5, res: 0.5, resNote: 55, resSec: 0.15 } },
    { id: "ring", label: "カーン(胴を響かせる)", shape: { bright: 2, res: 0.8, resNote: 64, resSec: 0.3 } },
    { id: "crack", label: "パン(当たり強め)", shape: { decay: 0.7, attackDb: 5, drop: 0.5 } },
    { id: "lofi", label: "ローファイ(こもって荒い)", shape: { bright: -7, drive: 0.6 } },
  ],
  tom: [
    AS_IS,
    { id: "body", label: "胴鳴りを足す(ポン)", shape: { res: 0.8, resNote: 45, resSec: 0.35 } },
    { id: "fall", label: "落ちる(ピュン)", shape: { drop: 0.8, res: 0.4, resNote: 45, resSec: 0.3 } },
    { id: "tight", label: "タイト(短く鋭く)", shape: { decay: 0.5, attackDb: 4 } },
    { id: "lofi", label: "ローファイ(こもって荒い)", shape: { bright: -7, drive: 0.6 } },
  ],
  high: [
    AS_IS,
    { id: "thin", label: "細く短く(チッ)", shape: { decay: 0.4, bright: 4, low: -12 } },
    { id: "metal", label: "金属的(チーン)", shape: { low: -8, res: 0.6, resNote: 96, resSec: 0.15 } },
    { id: "hard", label: "当たり強め", shape: { attackDb: 5, low: -6 } },
    { id: "dark", label: "暗く(ローファイ)", shape: { bright: -8, drive: 0.3 } },
  ],
};

/** The types of the plain drum on `key`, or — `recorded` — the 響き of a recording on it. */
export function typesFor(key: number, recorded = false): readonly DrumType[] {
  if (recorded) return SOUND_TYPES[ROLE[drumKindOf(key)]];
  return PERCUSSION_KEYS.includes(key) ? PERCUSSION_TYPES : DRUM_TYPES[drumKindOf(key)];
}

/** A type's value of a shape knob. */
const shapeOf = (type: DrumType, knob: TypeKnob) => type.shape?.[knob] ?? REST[knob];

/** A slot made into a type: the character knobs take the type's values (the rest of the slot stays). */
export function applyType(slot: KitSlot, type: DrumType, recorded = false): void {
  for (const knob of knobsOf(recorded)) slot[knob] = shapeOf(type, knob);
  if (!recorded) slot.tone = sanitizeTone(type.tone);
}

/** 音量's top on a plain drum's slider: a type's level is not made up past it. */
const GAIN_MAX = 2;

/**
 * A type chosen in the page: the slot made into it, its 音量 moved so the hit is as loud as it was — by `level`,
 * the slot's hit as the kit balance measures one (dB). A 音量 the kit balance may set (never moved from 100%, or
 * as the balance left it) stays one it may set. (A percussion key's tick made into its instrument takes the
 * instrument's place in a kit, not the tick's: a conga is no louder than a tick only by mistake.)
 */
export function chooseType(slot: KitSlot, type: DrumType, level: (slot: KitSlot) => number, recorded = false): void {
  const seat = () => (recorded ? 0 : kitTargetDb(slot.key, slot.tone));
  const before = level(slot) - seat();
  applyType(slot, type, recorded);
  const after = level(slot) - seat();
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
 * The type a plain drum's knobs hold — the plain drum itself for a key with no slot — or, `recorded`, the 響き a
 * recording's hold; null when they were set by hand to something no type is.
 */
export function typeOf(key: number, slot: KitSlot | undefined, recorded = false): DrumType | null {
  const types = typesFor(key, recorded);
  if (!slot) return types[0];
  // (Only the kind's own knobs: one left from another kind of drum is not heard. Nor is how 共鳴 rings, with none.)
  const tone = recorded ? [] : TONE_KNOBS[drumKindOf(key)];
  const unheard = (t: DrumType, k: TypeKnob) => (k === "resNote" || k === "resSec") && slot.res === 0 && shapeOf(t, "res") === 0;
  return types.find((t) => knobsOf(recorded).every((k) => slot[k] === shapeOf(t, k) || unheard(t, k)) && tone.every((k) => toneOf(slot.tone, k) === toneOf(t.tone, k))) ?? null;
}
