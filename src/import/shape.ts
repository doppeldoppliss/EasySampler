// What a sampler does to a recording as it plays it, as far as a drum hit needs it (design.md 101): a volume
// envelope and one filter, both the same for the whole hit.

export interface Envelope {
  /** Seconds. */
  attack: number;
  hold: number;
  /** From full to `sustain` (an amplitude, 0–1), evenly in dB. */
  decay: number;
  sustain: number;
}

export interface Filter {
  type: "low" | "high";
  hz: number;
  /** Resonance at the corner (dB over flat). */
  resonanceDb: number;
}

/** The filter over a whole hit, in place: two poles (12 dB an octave). */
export function filtered(x: Float32Array, { type, hz, resonanceDb }: Filter, sampleRate: number): void {
  if (type === "low" ? hz >= 0.45 * sampleRate : hz <= 10) return;
  const w = (2 * Math.PI * Math.min(hz, 0.45 * sampleRate)) / sampleRate;
  const q = Math.SQRT1_2 * 10 ** (resonanceDb / 20);
  const alpha = Math.sin(w) / (2 * q);
  const cos = Math.cos(w);
  const a0 = 1 + alpha;
  const edge = (type === "low" ? 1 - cos : 1 + cos) / 2 / a0;
  const mid = (type === "low" ? 2 : -2) * edge;
  const a1 = (-2 * cos) / a0;
  const a2 = (1 - alpha) / a0;
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = x[i];
    const y = edge * v + mid * x1 + edge * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = v;
    y2 = y1;
    y1 = y;
    x[i] = y;
  }
}
