// 簡易ドラムのセット (design.md 99): the whole plain kit chosen at once — a real kit, an 808, a hard one — as a type
// (kitTypes.ts) for each drum, and how much a strike's strength and its repeats change the sound. Like a type it is
// no setting of its own: it sets what the drums are, each can be changed after, and the set shown is the one the
// drums hold, or none. It is laid under the slots for every GM key (Kit.base; design.md 100), so a drum the song first
// strikes later is the set's as well; only drums that have a slot of their own are changed in place. Keys that play a recording are not touched, nor is any drum's パン, FX or what lies under it.

import { drumKindOf, type DrumKind } from "../song/drumSynth";
import { COMMON_KEYS, newSlot, shapeFor, soundKey, type Kit, type KitSlot } from "./kit";
import { chooseType, typeOf, typesFor, type DrumType } from "./kitTypes";
import { drumName } from "../song/parts";

export interface KitSet {
  id: string;
  label: string;
  /** The type of each kind of drum (none: 標準). */
  types: Partial<Record<DrumKind, string>>;
  /** The types of keys that are not as the rest of their kind (a ride among the cymbals). */
  keys?: Partial<Record<number, string>>;
  velTone: number;
  vary: number;
}

const REAL_CYMBALS: Partial<Record<number, string>> = { 51: "realRide", 59: "realRide", 53: "bell", 55: "realSplash", 52: "realChina" };

export const KIT_SETS: readonly KitSet[] = [
  { id: "standard", label: "標準", types: {}, velTone: 0, vary: 0 },
  {
    id: "real", label: "生ドラム", velTone: 0.6, vary: 0.5, keys: REAL_CYMBALS,
    types: { kick: "real", snare: "real", clap: "real", rim: "real", hat: "real", openHat: "real", cymbal: "real", tom: "real", cowbell: "real", click: "own" },
  },
  {
    id: "rock", label: "生ドラム・ロック(太く強い)", velTone: 0.5, vary: 0.4, keys: REAL_CYMBALS,
    types: { kick: "rock", snare: "rock", clap: "real", rim: "real", hat: "crisp", openHat: "half", cymbal: "real", tom: "rock", cowbell: "real", click: "own" },
  },
  {
    id: "edm", label: "EDM(締まって前に出る)", velTone: 0.2, vary: 0.2, keys: REAL_CYMBALS,
    types: { kick: "edm", snare: "edm", clap: "edm", rim: "hard", hat: "crisp", openHat: "909", cymbal: "real", tom: "edm", click: "own" },
  },
  {
    id: "909", label: "909 風(4 つ打ち)", velTone: 0, vary: 0.1,
    types: { kick: "909", snare: "909", clap: "909", rim: "hard", hat: "909", openHat: "909", cymbal: "909", tom: "edm", click: "own" },
  },
  {
    id: "808", label: "808 風(軽く乾いた、低く長いキック)", velTone: 0, vary: 0,
    types: { kick: "808", snare: "808", hat: "808", openHat: "808", cymbal: "808", tom: "808", click: "own" },
  },
  {
    id: "trap", label: "トラップ(倍音つきの 808 と鋭いスネア)", velTone: 0.4, vary: 0.2,
    types: { kick: "sub", snare: "trap", clap: "909", rim: "hard", hat: "tight", openHat: "short", cymbal: "real", tom: "808", click: "own" },
  },
  {
    id: "hardcore", label: "ハードコア(歪んだキック)", velTone: 0, vary: 0.1, keys: REAL_CYMBALS,
    types: { kick: "hardcore", snare: "edm", clap: "edm", rim: "hard", hat: "909", openHat: "909", cymbal: "real", tom: "edm", click: "own" },
  },
  {
    id: "gate", label: "80 年代風(ゲートリバーブのスネア)", velTone: 0.3, vary: 0.2, keys: REAL_CYMBALS,
    types: { kick: "rock", snare: "gate", clap: "909", rim: "real", hat: "real", openHat: "real", cymbal: "real", tom: "synth", cowbell: "real", click: "own" },
  },
  {
    id: "lofi", label: "ローファイ(こもって荒い)", velTone: 0.5, vary: 0.5,
    types: { kick: "soft", snare: "lofi", clap: "big", rim: "wood", hat: "dark", openHat: "dark", cymbal: "real", tom: "acoustic", cowbell: "dirty", click: "ownSoft" },
  },
  {
    id: "chip", label: "ゲーム機風", velTone: 0, vary: 0,
    types: { kick: "chip", snare: "chip", clap: "chip", rim: "chip", hat: "chip", openHat: "chip", cymbal: "chip", tom: "chip", cowbell: "chip", click: "ownChip" },
  },
];

/** The type a set gives a key (標準 where the set names none, or one the key does not have). */
export function setType(set: KitSet, key: number): DrumType {
  const id = set.keys?.[key] ?? set.types[drumKindOf(key)];
  const types = typesFor(key);
  return types.find((t) => t.id === id) ?? types[0];
}

/** A set's 揺らぎ on a key: none on a crash — struck once in a while, and every take of it kept is seconds long. */
const varyOn = (set: KitSet, key: number) => (drumKindOf(key) === "cymbal" && key !== 51 && key !== 59 ? 0 : set.vary);

/** Every GM drum key. */
export const GM_KEYS: readonly number[] = Array.from({ length: 47 }, (_, i) => 35 + i);

/** The keys a set is shown by: the common drums, those the kit or the song has — but not one that plays a recording. */
export function setKeys(kit: Kit, used: Iterable<number>): number[] {
  return [...new Set([...COMMON_KEYS, ...kit.slots.map((s) => s.key), ...used])].filter((key) => soundKey(kit, key) === null).sort((a, b) => a - b);
}

/**
 * Every plain drum made into the set's, each as loud as it was (chooseType; `level`: a hit as the kit balance measures
 * one): those with a slot in place, the rest through the kit's base. A key that has no slot and takes its partner's
 * settings keeps taking them.
 */
export function applyKitSet(kit: Kit, set: KitSet, level: (key: number, slot: KitSlot) => number): void {
  const make = (slot: KitSlot) => {
    chooseType(slot, setType(set, slot.key), (s) => level(slot.key, s));
    slot.velTone = set.velTone;
    slot.vary = varyOn(set, slot.key);
    return slot;
  };
  for (const slot of kit.slots) if (soundKey(kit, slot.key) === null) make(slot);
  const plain = (key: number) => setType(set, key).id === "standard" && !set.velTone && !varyOn(set, key);
  const base = GM_KEYS.filter((key) => !plain(key)).map((key) => make(newSlot(key, null, drumName(key))));
  if (base.length) kit.base = base;
  else delete kit.base;
}

/** The set the plain drums hold; null when they are of more than one, or changed by hand. */
export function kitSetOf(kit: Kit, used: Iterable<number>): KitSet | null {
  const keys = setKeys(kit, used);
  if (!keys.length) return null;
  const held = keys.map((key) => {
    const slot = shapeFor(kit, key);
    return { key, type: typeOf(key, slot), velTone: slot?.velTone ?? 0, vary: slot?.vary ?? 0 };
  });
  return KIT_SETS.find((set) => held.every((h) => h.type === setType(set, h.key) && h.velTone === set.velTone && h.vary === varyOn(set, h.key))) ?? null;
}
