import { describe, expect, it } from "vitest";
import { mergeIndex, remapMaterials } from "./projects";
import { emptyProject, newAudioTrack, newTrack, sanitizeProject } from "../daw/model";

describe("the list of songs with two tabs open", () => {
  const entry = (id: string, name = id, updatedAt = 1) => ({ id, name, createdAt: 1, updatedAt });

  it("keeps a song another tab made, renamed or removed when this one saves its own", () => {
    const own = [entry("a", "a", 5), entry("b"), entry("c")];
    const stored = [entry("a"), entry("b", "renamed"), entry("made")];
    expect(mergeIndex(stored, own, ["a"], "a")).toEqual([entry("a", "a", 5), entry("b", "renamed"), entry("made")]);
  });

  it("takes this tab's own song made or removed, and never loses the open one", () => {
    expect(mergeIndex([entry("a"), entry("b")], [entry("a"), entry("new")], ["b", "new"], "a").map((e) => e.id)).toEqual(["a", "new"]);
    expect(mergeIndex([entry("b")], [entry("a"), entry("b")], [], "a").map((e) => e.id)).toEqual(["b", "a"]);
    expect(mergeIndex([], [entry("a")], [], "a").map((e) => e.id)).toEqual(["a"]);
  });
});

describe("a project under new material ids (a copy, or one opened from a file)", () => {
  it("everything that names a material follows: tracks, 音階セット, audio tracks and their clips", () => {
    const p = emptyProject();
    p.materials = [{ id: "voice", name: "声" }, { id: "song", name: "原曲", long: true }];
    p.editing = "voice";
    const shared = { material: "song", offset: 1 };
    const lead = newTrack("メロディ", "voice/c1");
    lead.chop.slots[0] = "voice/c2";
    p.tracks = [lead, { ...newAudioTrack("原曲"), instrument: "song", notes: [0, 4].map((start, i) => ({ id: i + 1, start, length: 4, pitch: 0, velocity: 1, clip: shared })) }];
    const was = JSON.stringify(p);
    const copy = sanitizeProject(remapMaterials(p, new Map([["voice", "v2"], ["song", "s2"]])));
    expect(copy.materials.map((m) => m.id)).toEqual(["v2", "s2"]);
    expect(copy.editing).toBe("v2");
    expect([copy.tracks[0].instrument, copy.tracks[0].chop.slots[0], copy.tracks[1].instrument]).toEqual(["v2/c1", "v2/c2", "s2"]);
    expect(copy.tracks[1].notes.map((n) => [n.clip?.material, n.clip?.offset])).toEqual([["s2", 1], ["s2", 1]]);
    expect(JSON.stringify(p)).toBe(was);
    // One not given a new id keeps its own (the library's, in a copy).
    expect(sanitizeProject(remapMaterials(p, new Map([["song", "s2"]]))).tracks[0].instrument).toBe("voice/c1");
  });
});
