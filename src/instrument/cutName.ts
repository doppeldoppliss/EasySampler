/**
 * What a サンプリング済音源 is called where the song lists the sounds (design.md 74): a name the user gave it
 * comes first.
 */

/** The names the app gives a cut itself: 音源 3, 音源 3(C4) — and a copy of one (… のコピー). */
const GIVEN_BY_APP = /^(音源|区間) \d+([(\uFF08][A-G]#?-?\d+[)\uFF09])?( のコピー)*$/;

/** A name of the user's: not empty, and not one the app gives by itself. */
export function cutIsNamed(name: string): boolean {
  const n = name.trim();
  return n !== "" && !GIVEN_BY_APP.test(n);
}

/**
 * The label of each cut of each material, in the order given. A cut the user named is called by that name alone.
 * One left with the app's name is called by its material's — with its own after it when the material has several
 * cuts or there are several materials (as it was before). A given name that two labels would share gets its
 * material's name back in front, so the two can be told apart.
 */
export function cutLabels(materials: readonly { name: string; cuts: readonly { name: string }[] }[]): string[][] {
  const multi = materials.length > 1;
  const full = (m: { name: string }, name: string, index: number) => `${m.name} / ${name.trim() || `音源 ${index + 1}`}`;
  const first = materials.map((m) => m.cuts.map((c, i) => (cutIsNamed(c.name) ? c.name.trim() : multi || m.cuts.length > 1 ? full(m, c.name, i) : m.name)));
  const count = new Map<string, number>();
  for (const label of first.flat()) count.set(label, (count.get(label) ?? 0) + 1);
  return first.map((list, k) => list.map((label, i) => ((count.get(label) ?? 0) > 1 && cutIsNamed(materials[k].cuts[i].name) ? full(materials[k], materials[k].cuts[i].name, i) : label)));
}

/**
 * What a material is called where one is chosen to edit (the 素材 view's list): the names the user gave its cuts
 * come first — up to `most` of them, the rest counted — with the material's own after them. A material whose cuts
 * have no such name goes by its own name alone.
 */
export function materialLabel(name: string, cuts: readonly { name: string }[], most = 3): string {
  const named = cuts.map((c) => c.name.trim()).filter(cutIsNamed);
  if (!named.length) return name;
  return `${named.slice(0, most).join("・")}${named.length > most ? ` ほか ${named.length - most}` : ""}(${name})`;
}
