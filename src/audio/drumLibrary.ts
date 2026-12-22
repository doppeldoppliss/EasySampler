// The drum sound library (design.md 79): a kit key's sound — its recording, if it has one, with its shape and its
// own FX — kept once for every project in the browser, as the materials are (library.ts). Unlike a material, a
// sound put on a key is a copy: a kit belongs to its project (the automatic mixing sets its levels and its kick's
// attack per song), so a change made there stays there, and the library's sound stays as it was saved.

import { sanitizeKit, type KitSlot } from "../daw/kit";
import { DEFAULT_FX } from "../instrument/types";
import { forget, keep, kept } from "./store";

export interface DrumSound {
  /** Its id in the library (its recording, when it has one, is kept as audio:<id>). */
  id: string;
  name: string;
  /**
   * The sound's settings: `sample` its own id or null (a plain drum). A library sound has no key to the user (design.md
   * 90): `key` says only which drum a plain drum's synthesis is (and which 響き list a recording's knobs were chosen
   * from) — never where it goes.
   */
  slot: KitSlot;
  /** Its recording's length (seconds), 0 for a plain drum. */
  seconds: number;
  addedAt: number;
}

type StoredAudio = { name: string; sampleRate: number; channels: Float32Array[] };

const INDEX = "drumLibrary";

let entries: DrumSound[] = [];

/**
 * A key's slot as a sound of its own: what a song's automatic mixing put on it is left behind — the level the kit
 * balance set (a level set by hand stays), the kick's measured attack (a transient marked `auto`).
 */
export function soundOf(slot: KitSlot, name: string, id: string | null): KitSlot {
  const out = structuredClone(slot);
  if (out.balanced !== undefined && Math.abs(out.gain - out.balanced) < 1e-6) out.gain = 1;
  delete out.balanced;
  // (The sounds laid under a key are sounds of their own: a library sound is one sound — design.md 93.)
  delete out.layers;
  if (out.fx?.transient.auto) out.fx.transient = { ...DEFAULT_FX.transient };
  if (out.fx && !Object.values(out.fx).some((group) => (group as { on?: boolean }).on)) delete out.fx;
  return { ...out, name, sample: id };
}

/** A library sound put on a key: its settings there, playing the kit's own copy of the recording (`sample`). */
export function placed(sound: DrumSound, key: number, sample: string | null): KitSlot {
  return { ...structuredClone(sound.slot), key, sample, name: sound.name };
}

/** What was stored, read back (anything that is not a sound is dropped; each slot held to the kit's ranges). */
export function sanitizeDrumLibrary(raw: unknown): DrumSound[] {
  if (!Array.isArray(raw)) return [];
  const out: DrumSound[] = [];
  const seen = new Set<string>();
  for (const e of raw) {
    if (!e || typeof e !== "object") continue;
    const o = e as Record<string, unknown>;
    if (typeof o.id !== "string" || !o.id || seen.has(o.id)) continue;
    const slot = sanitizeKit({ slots: [o.slot] }).slots[0];
    if (!slot) continue;
    seen.add(o.id);
    const recorded = slot.sample !== null;
    out.push({
      id: o.id,
      name: typeof o.name === "string" && o.name.trim() ? o.name : slot.name,
      slot: { ...slot, sample: recorded ? o.id : null },
      seconds: recorded && typeof o.seconds === "number" && Number.isFinite(o.seconds) ? Math.max(0, o.seconds) : 0,
      addedAt: typeof o.addedAt === "number" && Number.isFinite(o.addedAt) ? o.addedAt : 0,
    });
  }
  return out;
}

/** A name not taken in the list: the name itself, or with the first free number after it. */
export function freeName(name: string, taken: readonly string[]): string {
  if (!taken.includes(name)) return name;
  for (let n = 2; ; n++) if (!taken.includes(`${name} ${n}`)) return `${name} ${n}`;
}

/** Reads the library: at start, and before every change (another tab may have added to it since). */
export async function openDrumLibrary(): Promise<void> {
  entries = sanitizeDrumLibrary(await kept(INDEX));
}

/** The sounds, newest first. */
export function drumLibraryList(): readonly DrumSound[] {
  return [...entries].sort((a, b) => b.addedAt - a.addedAt);
}

/**
 * A key's sound into the library, under a name of its own (a name already there gets a number): its recording is
 * copied, so taking it off the kit — or deleting the project — leaves the library's.
 */
export async function addDrumSound(id: string, slot: KitSlot, name: string, audio: StoredAudio | null): Promise<DrumSound> {
  await openDrumLibrary();
  const called = freeName(name.trim() || slot.name, entries.map((e) => e.name));
  const sound: DrumSound = {
    id,
    name: called,
    slot: soundOf(slot, called, audio ? id : null),
    // (A recording of many strikes: the usual one's.)
    seconds: audio ? (slot.strikes ? slot.end - slot.start : audio.channels[0].length / audio.sampleRate) : 0,
    addedAt: Date.now(),
  };
  if (audio) await keep(`audio:${id}`, { name: called, sampleRate: audio.sampleRate, channels: audio.channels });
  entries.push(sound);
  await keep(INDEX, entries);
  return sound;
}

/** A library sound's recording, or null (a plain drum, or one whose recording is gone). */
export async function drumSoundAudio(sound: DrumSound): Promise<StoredAudio | null> {
  if (!sound.slot.sample) return null;
  const audio = (await kept(`audio:${sound.id}`)) as StoredAudio | undefined;
  return audio?.channels?.length ? audio : null;
}

export async function renameDrumSound(id: string, name: string): Promise<void> {
  await openDrumLibrary();
  const entry = entries.find((e) => e.id === id);
  const called = name.trim();
  if (!entry || !called || called === entry.name) return;
  entry.name = freeName(called, entries.filter((e) => e !== entry).map((e) => e.name));
  entry.slot.name = entry.name;
  await keep(INDEX, entries);
}

/** Removes a sound from the library, its recording with it (kits that took it have their own copies). */
export async function removeDrumSound(id: string): Promise<void> {
  await openDrumLibrary();
  const entry = entries.find((e) => e.id === id);
  if (!entry) return;
  entries = entries.filter((e) => e !== entry);
  await keep(INDEX, entries);
  if (entry.slot.sample) await forget(`audio:${id}`);
}
