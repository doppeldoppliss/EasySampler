// WAV and AIFF read here, not by the browser (design.md 101): every sample as it is in the file, at its own rate —
// a hit's first milliseconds are its attack, and a browser may resample, shift or refuse a file (Chrome reads no
// AIFF). What is compressed (FLAC, MP3…) is left to the browser.

import { PackError } from "./pack";

export interface FileAudio {
  channels: Float32Array[];
  sampleRate: number;
}

/** The samples of a WAV or AIFF; null when it is neither (or a kind of it the browser is to try). */
export function readPcm(bytes: Uint8Array): FileAudio | null {
  if (bytes.length < 12) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const id = (at: number) => String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
  if (id(0) === "RIFF" && id(8) === "WAVE") return readWav(view, id);
  if (id(0) === "FORM" && (id(8) === "AIFF" || id(8) === "AIFC")) return readAiff(view, id);
  return null;
}

function readWav(view: DataView, id: (at: number) => string): FileAudio | null {
  let format = 0;
  let count = 0;
  let sampleRate = 0;
  let bits = 0;
  for (let at = 12; at + 8 <= view.byteLength; ) {
    const size = view.getUint32(at + 4, true);
    const body = at + 8;
    if (id(at) === "fmt ") {
      format = view.getUint16(body, true);
      count = view.getUint16(body + 2, true);
      sampleRate = view.getUint32(body + 4, true);
      bits = view.getUint16(body + 14, true);
      // (WAVE_FORMAT_EXTENSIBLE: the kind is the first two bytes of its sub-format.)
      if (format === 0xfffe && size >= 26) format = view.getUint16(body + 24, true);
    } else if (id(at) === "data") {
      // (A file cut short, or one written while recording: what is there.)
      return samples(view, body, Math.min(size, view.byteLength - body), count, sampleRate, bits, format === 3 ? "float" : format === 1 ? "int" : null, true);
    }
    at = body + size + (size & 1);
  }
  return null;
}

function readAiff(view: DataView, id: (at: number) => string): FileAudio | null {
  let count = 0;
  let sampleRate = 0;
  let bits = 0;
  let kind: "int" | "float" | null = "int";
  let little = false;
  let sound: [number, number] | null = null;
  for (let at = 12; at + 8 <= view.byteLength; ) {
    const size = view.getUint32(at + 4);
    const body = at + 8;
    if (id(at) === "COMM") {
      count = view.getUint16(body);
      bits = view.getUint16(body + 6);
      // (An 80-bit float: the exponent, then 64 bits of which the upper 32 are more than enough.)
      sampleRate = Math.round(view.getUint32(body + 10) * 2 ** ((view.getUint16(body + 8) & 0x7fff) - 16383 - 31));
      if (id(8) === "AIFC" && size >= 22) {
        const type = id(body + 18);
        if (type === "able") throw new PackError("Ableton Live 専用に保護された録音なので、開きません。");
        little = type === "sowt";
        kind = type === "NONE" || type === "twos" || little ? "int" : /^fl(32|64)$/i.test(type) ? "float" : null;
      }
    } else if (id(at) === "SSND") sound = [body + 8 + view.getUint32(body), Math.min(size - 8, view.byteLength - body - 8)];
    at = body + size + (size & 1);
  }
  return sound && samples(view, sound[0], sound[1], count, sampleRate, bits, kind, little);
}

function samples(view: DataView, from: number, size: number, count: number, sampleRate: number, bits: number, kind: "int" | "float" | null, little: boolean): FileAudio | null {
  const width = Math.ceil(bits / 8);
  if (!kind || !count || !sampleRate || (kind === "float" ? bits !== 32 && bits !== 64 : width < 1 || width > 4)) return null;
  const frame = width * count;
  const frames = Math.floor(size / frame);
  // (8 bits: unsigned in a WAV, signed in an AIFF.)
  const read =
    kind === "float" ? (bits === 32 ? (at: number) => view.getFloat32(at, little) : (at: number) => view.getFloat64(at, little))
    : width === 1 ? (little ? (at: number) => (view.getUint8(at) - 128) / 128 : (at: number) => view.getInt8(at) / 128)
    : width === 2 ? (at: number) => view.getInt16(at, little) / 32768
    : width === 3 ? (little ? (at: number) => (view.getInt8(at + 2) * 65536 + view.getUint16(at, true)) / 8388608 : (at: number) => (view.getInt8(at) * 65536 + view.getUint16(at + 1)) / 8388608)
    : (at: number) => view.getInt32(at, little) / 2147483648;
  const channels = Array.from({ length: count }, (_, c) => {
    const out = new Float32Array(frames);
    for (let i = 0, at = from + c * width; i < frames; i++, at += frame) out[i] = read(at);
    return out;
  });
  return { channels, sampleRate };
}

/** A FLAC's own sample rate (a kit counts where a hit begins in the file's own samples), or null. */
export function flacRate(bytes: Uint8Array): number | null {
  if (bytes.length < 22 || String.fromCharCode(...bytes.subarray(0, 4)) !== "fLaC") return null;
  return (bytes[18] << 12) | (bytes[19] << 4) | (bytes[20] >> 4) || null;
}
