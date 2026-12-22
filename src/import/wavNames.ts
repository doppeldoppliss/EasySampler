// A folder of recordings with no file to say what they are (design.md 101): their names say it. Files are one drum's
// strengths and takes only where their names mark them so — Snare_vl3_rr2, Kick-vel127, Hat_soft — for a plain
// number at the end (Kick 01, Kick 02) is most often another sound.

import { keyFromName } from "../daw/kit";
import { baseName, isAudioPath, stem, type Pack } from "./pack";
import type { DrumSource, Region } from "./kitSource";

const DYNAMICS = ["ppp", "pp", "p", "mp", "mf", "f", "ff", "fff"];
const SPOKEN: Record<string, number> = { ghost: 0, softest: 0, soft: 1, light: 1, medium: 2, med: 2, normal: 2, hard: 3, loud: 3, hardest: 4 };

interface Named {
  path: string;
  folder: string;
  /** The name without its marks: files of one drum share it. */
  base: string;
  strength: number | null;
  /** What the strength was marked by: only marks of a kind are compared. */
  by: string;
  take: number;
  key: number | null;
}

export function nameParts(path: string): Named {
  const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  const rest: string[] = [];
  let strength: number | null = null;
  let by = "";
  let take = 0;
  let key: number | null = null;
  // (Marks run together are read apart: vl3rr2.)
  const words = stem(path)
    .replace(/((?:vl|vel|velocity|layer|lyr|dyn|v)\d+)(?=rr?\d)/gi, "$1_")
    .split(/[\s_\-.()[\]]+/)
    .filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    const word = words[i].toLowerCase();
    // (A mark and its number may be two words: "vel 64".)
    const joined = /^(vl|vel|velocity|layer|lyr|dyn|rr|key|note|midi)$/.test(word) && /^\d+$/.test(words[i + 1] ?? "") ? word + words[++i] : word;
    const m = /^(vl|vel|velocity|layer|lyr|dyn|v|rr|r|key|note|midi)(\d+)$/.exec(joined);
    if (m && /^(key|note|midi)$/.test(m[1])) key = Number(m[2]);
    else if (m && /^rr?$/.test(m[1])) take = Number(m[2]);
    else if (m) [strength, by] = [Number(m[2]), m[1] === "v" ? "v" : "number"];
    else if (i > 0 && DYNAMICS.includes(word)) [strength, by] = [DYNAMICS.indexOf(word), "dynamics"];
    else if (i > 0 && word in SPOKEN) [strength, by] = [SPOKEN[word], "spoken"];
    else rest.push(joined === word ? words[i] : joined);
  }
  return { path, folder, base: rest.join(" "), strength, by, take, key: key !== null && key <= 127 ? key : null };
}

/** The folders a pack's recordings are in, to choose one from: each with how many there are. */
export function wavFolders(pack: Pack): { folder: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const f of pack.files) {
    if (!isAudioPath(f.path)) continue;
    const folder = f.path.includes("/") ? f.path.slice(0, f.path.lastIndexOf("/")) : "";
    counts.set(folder, (counts.get(folder) ?? 0) + 1);
  }
  return [...counts].map(([folder, count]) => ({ folder, count })).sort((a, b) => a.folder.localeCompare(b.folder, "en", { numeric: true }));
}

/** The recordings in a folder (null: in all of them) as drums. */
export function wavDrums(pack: Pack, folder: string | null): DrumSource[] {
  const files = pack.files.filter((f) => isAudioPath(f.path)).map((f) => nameParts(f.path)).filter((n) => folder === null || n.folder === folder);
  const groups = new Map<string, Named[]>();
  for (const n of files) {
    const id = `${n.folder}/${n.base.toLowerCase()}`;
    groups.set(id, [...(groups.get(id) ?? []), n]);
  }
  const drums: DrumSource[] = [];
  const add = (id: string, label: string, members: readonly Named[]) => {
    const first = members[0];
    drums.push({ id, label, key: first.key ?? keyFromName(label) ?? keyFromName(baseName(first.folder)), regions: laid(members) });
  };
  for (const [id, members] of groups) {
    const name = members[0].base || stem(members[0].path);
    const kinds = new Set(members.map((m) => m.by));
    const levels = new Set(members.map((m) => m.strength));
    // ("v2" is a version as often as a strength: three of them are a set of strengths, two are two sounds.)
    const sure = kinds.size === 1 && !(kinds.has("v") && levels.size < 3);
    // (Two files with the same marks, such as another format's copy, are not two takes.)
    const twice = new Set(members.map((m) => `${m.strength}/${m.take}`)).size < members.length;
    if (members.length === 1 || (sure && !twice)) add(id, members.length === 1 ? stem(members[0].path) : name, members);
    else for (const m of members) add(m.path, stem(m.path), [m]);
  }
  return drums.sort((a, b) => a.id.localeCompare(b.id, "en", { numeric: true }));
}

/** One drum's files over the strengths: evenly, or by the velocities they name (…, vel64, vel127: each up to its own). */
function laid(members: readonly Named[]): Region[] {
  const levels = [...new Set(members.map((m) => m.strength ?? 0))].sort((a, b) => a - b);
  const top = levels[levels.length - 1];
  const named = levels.length > 1 && top > 32 && top <= 127;
  return members.map((m) => {
    const at = levels.indexOf(m.strength ?? 0);
    const takes = members.filter((x) => (x.strength ?? 0) === levels[at]).sort((a, b) => a.take - b.take);
    const edge = (i: number) => (i < 0 ? 0 : i === levels.length - 1 ? 127 : named ? levels[i] : Math.round((127 * (i + 1)) / levels.length));
    return {
      low: edge(at - 1) + 1,
      high: edge(at),
      ...(takes.length > 1 ? { seq: { at: takes.indexOf(m) + 1, of: takes.length } } : {}),
      sample: m.path,
      gain: () => 1,
      pan: 0,
      cents: 0,
    };
  });
}
