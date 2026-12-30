import { describe, expect, it } from "vitest";
import { remapMaterials } from "./projects";
import { emptyProject, newAudioTrack, newTrack, sanitizeProject } from "../daw/model";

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
