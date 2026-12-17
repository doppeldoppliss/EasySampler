// The plain drums (簡易ドラム) made ahead of time, one hit per GM key (design.md 63): the same noise and swept
// sines as the backing synth's drums — at the default settings a kick, a snare, a hat, a tom or a cymbal comes out
// sample for sample as that synth plays it — with a few knobs per kind (how far the kick's pitch falls, its click,
// the snare's share of noise, the metal in a hat) and a pitch and a length for all, and with sounds of their own
// for the clap, the rim and the cowbell (which the backing synth plays as a snare or a click).
// A snare is two sounds, the shell and the wires under it (design.md 69): the shell's overtones and how long they
// ring, the wires' length and band, and the shell's pitch falling into the note have a knob each.
// Then made to stand on its own (design.md 99): the attack, the body and the tail of each drum apart — a beater's
// knock, a kick that holds before it falls away, wires that rattle, a cymbal's plate, more hands in a clap — and an
// instrument for each key of hand percussion. Every one of those knobs rests at "as it was".
// Not in the audio thread: a hit is rendered once when its settings change and played as a sample.

import { addBurst, addModes, Filter, plateModes, renderPercussion, whiteNoise, type Mode } from "./drumParts";

const DRUM_LEVEL = 0.35;
/** Where the noise starts to fall away (Hz), as in the backing synth. */
const NOISE_TOP_HZ = 14000;
const TAU = 2 * Math.PI;

export type DrumKind = "kick" | "snare" | "clap" | "rim" | "hat" | "openHat" | "cymbal" | "tom" | "cowbell" | "click";

export function drumKindOf(key: number): DrumKind {
  if (key === 35 || key === 36) return "kick";
  if (key === 39) return "clap";
  if (key === 37) return "rim";
  if (key === 38 || key === 40) return "snare";
  if (key === 42 || key === 44) return "hat";
  if (key === 46) return "openHat";
  if (key === 49 || key === 51 || key === 52 || key === 53 || key === 55 || key === 57 || key === 59) return "cymbal";
  if (key === 56) return "cowbell";
  if (key >= 41 && key <= 50) return "tom";
  return "click";
}

/** Seconds to about −60 dB. */
const DECAY: Record<DrumKind, number> = { kick: 0.35, snare: 0.18, clap: 0.22, rim: 0.05, hat: 0.05, openHat: 0.3, cymbal: 1.2, tom: 0.3, cowbell: 0.35, click: 0.06 };
const LEVEL: Record<DrumKind, number> = { kick: 1, snare: 1, clap: 0.9, rim: 0.8, hat: 0.5, openHat: 1, cymbal: 0.4, tom: 1, cowbell: 0.6, click: 0.5 };

/** A plain drum's own knobs (see TONE_RANGE for how far each goes); one left out is its kind's default. */
export interface DrumTone {
  /** Kick, tom: how far the pitch falls into the note (1 = as it was: a kick from 150 Hz to 45). */
  sweep?: number;
  /** Kick: a click of noise on the attack. */
  click?: number;
  /** Snare: the share of noise against the drum's body (0.7 as it was). */
  snap?: number;
  /** Hats, cymbals: metal (six square waves, as an 808's) in place of noise. */
  metal?: number;
  /** Snare: the shell's overtones (a drumhead's next two modes), ringing on after the note — a rimshot, a head not damped. */
  ring?: number;
  /** Snare: how long the wires (the noise) last against the shell (1 = as long, as it was). */
  wire?: number;
  /** Snare: the wires' lows taken off (0 = none, as it was), to a thin, crisp hiss. */
  crisp?: number;
  /** Snare: how far above its note the shell starts (it falls in over a few ms; 0 = it does not, as it was). */
  drop?: number;
  /** What strikes it — a beater, a stick — heard at the attack: short modes and a tick over the drum. */
  crack?: number;
  /** Kick, tom: how long the pitch takes to fall (1 = as it was: half the way in 40 ms). */
  fall?: number;
  /** Kick, tom: a second, far quicker fall from far higher — the "tok" at the front. */
  knock?: number;
  /** Kick, tom, snare (its wires): the level held before it dies away. */
  hold?: number;
  /** Kick, tom: overtones of the body, so it is heard where its lowest note is not (a phone). */
  over?: number;
  /** Kick: the air moved and the shell's low rumble, as a microphone before a real one hears. */
  air?: number;
  /** Snare: the wires' noise broken into grains — beads and coils against the head. */
  rattle?: number;
  /** Hats, cymbals, cowbell: a metal body's own modes in place of noise (or of the two square waves). */
  plate?: number;
  /** Cymbals: the bell — a few strong, long tones. */
  bell?: number;
  /** Clap: more hands, each a little off. */
  hands?: number;
  /** Clap: how far apart the hands are (1 = as it was). */
  spread?: number;
  /** Clap: the tail after them (1 = as it was). */
  room?: number;
  /** Rim: a wooden body ringing in place of the two tones. */
  wood?: number;
  /** Percussion: the key's own instrument in place of the tick every one of them was. */
  own?: number;
  /** All: fewer samples and fewer steps, as a game machine's sound chip. */
  chip?: number;
}
export type ToneKnob = keyof DrumTone;

/** Each kind's knobs, in the order shown. */
export const TONE_KNOBS: Record<DrumKind, readonly ToneKnob[]> = {
  kick: ["sweep", "fall", "knock", "crack", "click", "hold", "over", "air", "chip"],
  tom: ["sweep", "fall", "knock", "crack", "hold", "over", "ring", "chip"],
  snare: ["snap", "ring", "drop", "crack", "wire", "crisp", "rattle", "hold", "chip"],
  hat: ["metal", "plate", "crack", "chip"],
  openHat: ["metal", "plate", "crack", "chip"],
  cymbal: ["metal", "plate", "bell", "crack", "chip"],
  clap: ["hands", "spread", "room", "chip"],
  rim: ["wood", "crack", "chip"],
  cowbell: ["plate", "chip"],
  click: ["own", "chip"],
};
export const TONE_RANGE: Record<ToneKnob, { min: number; max: number; label: string; title: string }> = {
  sweep: { min: 0, max: 2, label: "音程の落ち方", title: "叩いた瞬間の高さから、どれだけ下がって落ち着くか(100% が元の音。0% は下がらない)" },
  click: { min: 0, max: 1, label: "クリック", title: "アタックに雑音のクリックを足す" },
  snap: { min: 0, max: 1, label: "雑音の割合", title: "胴鳴り(低い音)と雑音(スナッピー)の割合。70% が元の音" },
  metal: { min: 0, max: 1, label: "金属感", title: "雑音の代わりに、金属的な倍音(矩形波 6 本)を混ぜる" },
  ring: { min: 0, max: 1, label: "胴の余韻", title: "胴の倍音を足して、余韻を長く残します(リムショットや、ミュートしていない皮の「カーン」)。0% が元の音" },
  wire: { min: 0.3, max: 3, label: "スナッピーの長さ", title: "雑音(スナッピー)が、胴鳴りに対してどれだけ長く残るか。100% が同じ長さ(元の音)" },
  crisp: { min: 0, max: 1, label: "スナッピーの細さ", title: "雑音の低いほうを削って、シャリッと細くします。0% が元の音" },
  drop: { min: 0, max: 1, label: "音程の落ち方", title: "叩いた瞬間だけ胴の音程を高くして、すぐ落とします(「パン」という当たり)。0% が元の音" },
  crack: { min: 0, max: 1, label: "当たりの芯", title: "叩くもの(ビーター・スティック)の音を頭に足します。「コッ」「カッ」「チッ」という硬い当たりで、ほかの音に埋もれにくくなります" },
  fall: { min: 0.1, max: 3, label: "落ちる時間", title: "音程が落ちるのにかかる時間。短いと「ドッ」と締まり、長いと「ドゥーン」と尾を引きます。100% が元の音" },
  knock: { min: 0, max: 1, label: "頭のノック", title: "叩いた瞬間だけ、とても高い音程から一気に落とします(打ち込みのキックの「トッ」「ベチッ」)" },
  hold: { min: 0, max: 1, label: "張り", title: "すぐに減衰せず、大きさを保ってから消えます。キックとタムは胴が張って太く、スネアはスナッピーが「ダン」と詰まった音(ゲートリバーブ風)になります" },
  over: { min: 0, max: 1, label: "胴の倍音", title: "低い胴鳴りに倍音を足します。スマホなど低音の出ないスピーカーでも聞こえやすくなります" },
  air: { min: 0, max: 1, label: "空気", title: "押し出される空気と胴のざわめきを足します(マイクで録った生のキックの感じ)" },
  rattle: { min: 0, max: 1, label: "響き線の粒", title: "スナッピーの雑音を、響き線がぶつかる細かい粒に変えます。「ザー」ではなく「ジャリッ」に" },
  plate: { min: 0, max: 1, label: "板の響き", title: "雑音の代わりに、叩かれた金属の板が持つたくさんの倍音を鳴らします。高い音ほど早く消え、生のシンバルに近づきます" },
  bell: { min: 0, max: 1, label: "カップの響き", title: "真ん中のふくらみ(カップ)を叩いた「カーン」「チーン」という、はっきりした音を足します" },
  hands: { min: 0, max: 1, label: "人数", title: "手を増やします。少しずつずれた手拍子が重なります" },
  spread: { min: 0.3, max: 3, label: "ばらけ方", title: "手拍子どうしのずれの大きさ。100% が元の音" },
  room: { min: 0, max: 2, label: "余韻の量", title: "手拍子の後ろの余韻の大きさ。100% が元の音" },
  wood: { min: 0, max: 1, label: "木の胴", title: "決まった 2 音の代わりに、木の胴が鳴る音にします" },
  own: { min: 0, max: 1, label: "楽器の音", title: "どの打楽器も同じ「チッ」の代わりに、その楽器の音(コンガ、タンバリン、ウッドブロック、トライアングルなど)を鳴らします" },
  chip: { min: 0, max: 1, label: "ゲーム機風", title: "音の細かさを落として、昔のゲーム機のようなザラついた音にします" },
};
const TONE_DEFAULT: Required<DrumTone> = {
  sweep: 1, click: 0, snap: 0.7, metal: 0, ring: 0, wire: 1, crisp: 0, drop: 0,
  crack: 0, fall: 1, knock: 0, hold: 0, over: 0, air: 0, rattle: 0, plate: 0, bell: 0, hands: 0, spread: 1, room: 1, wood: 0, own: 0, chip: 0,
};

/** A drumhead's second and third modes against its first (an ideal membrane's), and how loud a snare's 胴の余韻 makes each. */
const RING_MODES: readonly { ratio: number; level: number }[] = [
  { ratio: 1.593, level: 0.55 },
  { ratio: 2.136, level: 0.35 },
];
/** A snare's 音程の落ち方: the shell's pitch comes down to its note with this time constant (seconds). */
const DROP_SEC = 0.012;

export function toneOf(tone: DrumTone | undefined, knob: ToneKnob): number {
  const v = tone?.[knob];
  const r = TONE_RANGE[knob];
  return typeof v === "number" && Number.isFinite(v) ? Math.max(r.min, Math.min(r.max, v)) : TONE_DEFAULT[knob];
}

/** A stored tone, repaired: only the known knobs, inside their ranges, the defaults left out. */
export function sanitizeTone(raw: unknown): DrumTone {
  const out: DrumTone = {};
  if (!raw || typeof raw !== "object") return out;
  for (const knob of Object.keys(TONE_RANGE) as ToneKnob[]) {
    const v = (raw as Record<string, unknown>)[knob];
    if (typeof v !== "number" || !Number.isFinite(v)) continue;
    const r = TONE_RANGE[knob];
    const clamped = Math.max(r.min, Math.min(r.max, v));
    if (clamped !== TONE_DEFAULT[knob]) out[knob] = clamped;
  }
  return out;
}

export interface DrumOptions {
  tone?: DrumTone;
  /** Semitones: the drum's pitches (and where its noise falls away) move, its length stays. */
  tune?: number;
  /** Its length, as a multiple of the kind's own (1). */
  decay?: number;
  /** Another take (design.md 68): its noise is other noise. 0, or none: the backing synth's own. */
  take?: number;
}

/** A square wave (±1) at `phase` (0–1), its steps smoothed over a sample each side (PolyBLEP). */
function square(phase: number, dt: number): number {
  return (phase < 0.5 ? 1 : -1) + blep(phase, dt) - blep((phase + 0.5) % 1, dt);
}
function blep(t: number, dt: number): number {
  if (t < dt) {
    const x = t / dt;
    return x + x - x * x - 1;
  }
  if (t > 1 - dt) {
    const x = (t - 1) / dt;
    return x * x + x + x + 1;
  }
  return 0;
}

/** The six square waves of an 808's cymbal (Hz). */
const METAL_HZ = [205.3, 304.4, 369.6, 522.7, 540, 800];

/** What strikes each kind (当たりの芯): its modes (Hz, level, seconds to −60 dB), and the tick of noise with them. */
const STRIKER: Partial<Record<DrumKind, { modes: readonly (readonly [number, number, number])[]; tickHz: number; tick: number; tau: number; gain: number }>> = {
  // A felt or wooden beater on a heavy head.
  kick: { modes: [[980, 1, 0.035], [2150, 0.7, 0.024], [3900, 0.45, 0.016]], tickHz: 2500, tick: 0.5, tau: 0.0015, gain: 0.75 },
  // A stick on a head.
  tom: { modes: [[760, 0.8, 0.04], [1580, 0.8, 0.03], [3300, 0.5, 0.018]], tickHz: 2500, tick: 0.5, tau: 0.0015, gain: 0.6 },
  snare: { modes: [[820, 0.7, 0.04], [1690, 1, 0.032], [3350, 0.8, 0.02]], tickHz: 3000, tick: 0.9, tau: 0.002, gain: 0.8 },
  rim: { modes: [[1150, 0.8, 0.03], [2900, 1, 0.02], [5200, 0.6, 0.012]], tickHz: 4000, tick: 0.8, tau: 0.001, gain: 0.8 },
  // A stick's tip on metal.
  hat: { modes: [[5200, 0.6, 0.012], [8300, 1, 0.01]], tickHz: 7000, tick: 1.2, tau: 0.001, gain: 0.7 },
  openHat: { modes: [[5200, 0.6, 0.012], [8300, 1, 0.01]], tickHz: 7000, tick: 1.2, tau: 0.001, gain: 0.5 },
  cymbal: { modes: [[2900, 0.7, 0.02], [5300, 1, 0.014]], tickHz: 4500, tick: 1.2, tau: 0.0012, gain: 0.9 },
};
/** 頭のノック: how many times the drum's note it starts above it, and its fall's time constant (seconds). */
const KNOCK_TIMES = 14;
const KNOCK_SEC = 0.0032;
/** 張り at 100%: the level held for this share of the drum's length. */
const HOLD_SHARE = 0.6;
/** A bell's tones against its first (Hz), their levels and lengths (against the cymbal's). */
const BELL_HZ = 640;
const BELL: readonly (readonly [number, number, number])[] = [[1, 0.4, 0.8], [1.49, 0.8, 1], [2.09, 1, 0.9], [2.56, 0.8, 0.8], [3.39, 0.9, 0.65], [4.5, 0.7, 0.5], [5.83, 0.6, 0.35], [7.9, 0.4, 0.25]];
/** A sheet-metal bell struck with a stick: its tones (Hz), levels, lengths. */
const COWBELL: readonly (readonly [number, number, number])[] = [[562, 1, 1], [845, 0.95, 0.8], [1390, 0.4, 0.5], [2210, 0.5, 0.35], [3150, 0.3, 0.25], [4230, 0.25, 0.18]];
/** A rim and the shell under it (Hz). */
const RIM_WOOD: readonly (readonly [number, number, number])[] = [[465, 0.8, 1.3], [1180, 1, 1], [2030, 0.6, 0.7], [3420, 0.35, 0.45]];

const energy = (x: Float32Array) => {
  let s = 0;
  for (let i = 0; i < x.length; i++) s += x[i] * x[i];
  return s;
};

/**
 * One hit of the plain drum on `key` (mono, as loud as the backing synth plays it at full velocity), from its start
 * to where it has died away.
 */
export function renderDrum(key: number, sampleRate: number, options: DrumOptions = {}): Float32Array {
  const kind = drumKindOf(key);
  const sr = sampleRate;
  const ratio = 2 ** (Math.max(-24, Math.min(24, options.tune ?? 0)) / 12);
  const t60 = DECAY[kind] * Math.max(0.1, Math.min(4, options.decay ?? 1));
  const decay = Math.exp(Math.log(0.001) / (t60 * sr));
  const level = DRUM_LEVEL * LEVEL[kind];
  const tone = (knob: ToneKnob) => toneOf(options.tone, knob);

  // The noise: white (the backing synth's generator and seed), its top rounded off.
  const take = Math.max(0, Math.round(options.take ?? 0));
  const seed = (0x1234567 + Math.imul(take, 0x2545f491)) >>> 0 || 0x1234567;
  const white = whiteNoise(seed);
  // (What was added since draws on noise of its own, so that the old parts keep theirs.)
  const other = whiteNoise(seed ^ 0x5bd1e995);
  const top = new Filter("low", Math.max(500, Math.min(NOISE_TOP_HZ * ratio, 0.42 * sr)), Math.SQRT1_2, sr);
  const noise = () => top.tick(white());

  // (A snare lasts as long as the longer of its two sounds: the wires, or the shell with its overtones ringing.)
  const has = (knob: ToneKnob) => TONE_KNOBS[kind].includes(knob);
  const hold = has("hold") ? tone("hold") * HOLD_SHARE : 0;
  const ringing = has("ring") ? 1 + tone("ring") : 1;
  const longest = kind === "snare" ? Math.max(1, tone("wire") + hold, ringing) : Math.max(1 + hold, ringing);
  const tailAt = CLAP_TAIL_AT * (kind === "clap" ? tone("spread") : 1);
  const percussion = kind === "click" && tone("own") > 0 ? renderPercussion(key, sr, ratio, Math.max(0.1, Math.min(4, options.decay ?? 1)), take) : null;
  const length = Math.max(1, Math.floor((kind === "clap" ? tailAt + t60 : t60 * longest) * sr), percussion?.length ?? 0);
  const out = new Float32Array(length);
  const holdFor = Math.round(hold * t60 * sr);
  let env = 1;

  switch (kind) {
    case "kick":
    case "tom": {
      const sweep = tone("sweep");
      // (The kick falls from 150 Hz to 45; a tom, by its key, to 0.6 of where it starts.)
      const endHz = (kind === "kick" ? 45 : (120 + (key - 41) * 12) * (1 - 0.4 * Math.min(1, sweep))) * ratio;
      const startHz = kind === "kick" ? endHz * (1 + (150 / 45 - 1) * sweep) : (120 + (key - 41) * 12) * ratio * (1 + 0.4 * Math.max(0, sweep - 1));
      const stepEnd = endHz / sr;
      let step = startHz / sr;
      let phase = 0;
      const sweepMul = Math.exp(Math.log(0.5) / (0.04 * tone("fall") * sr));
      const click = kind === "kick" ? tone("click") : 0;
      const over = 1.3 * tone("over");
      const knockMul = Math.exp(-1 / (KNOCK_SEC * sr));
      let above = (tone("knock") * KNOCK_TIMES * endHz) / sr;
      const ring = kind === "tom" ? tone("ring") : 0;
      const ringDecay = Math.exp(Math.log(0.001) / (t60 * (1 + ring) * sr));
      const modes = RING_MODES.map(() => 0);
      let ringEnv = 1;
      const clickMul = Math.exp(-1 / (0.003 * sr));
      let clickEnv = 0.8 * click;
      for (let i = 0; i < length; i++) {
        if (i >= holdFor) env *= decay;
        // (胴の倍音: the sine bent by itself — overtones at whole multiples, fewer as it dies away.)
        let s = over > 0 ? Math.sin(TAU * phase + over * (0.4 + 0.6 * env) * Math.sin(TAU * phase)) : Math.sin(TAU * phase);
        phase += step + above;
        above *= knockMul;
        if (kind === "tom") s = 0.8 * s + 0.2 * noise();
        if (click > 0) {
          s += clickEnv * noise();
          clickEnv *= clickMul;
        }
        out[i] = s * env * level;
        if (ring > 0) {
          ringEnv *= ringDecay;
          for (let k = 0; k < modes.length; k++) {
            out[i] += 0.8 * ring * RING_MODES[k].level * Math.sin(TAU * modes[k]) * ringEnv * level;
            modes[k] += step * RING_MODES[k].ratio;
          }
        }
        step = stepEnd + (step - stepEnd) * sweepMul;
      }
      const air = kind === "kick" ? tone("air") : 0;
      if (air > 0) {
        const low = [0, 1].map(() => new Filter("low", 420 * ratio, Math.SQRT1_2, sr));
        const high = new Filter("high", 70, Math.SQRT1_2, sr);
        const airMul = Math.exp(-1 / (0.2 * t60 * sr));
        // (As loud for any rate: noise cut to a band has less of itself the wider the band it is cut from.)
        let e = 0.55 * air * level * Math.sqrt(sr / 840);
        for (let i = 0; i < length; i++) {
          out[i] += high.tick(low[1].tick(low[0].tick(other()))) * e;
          e *= airMul;
        }
      }
      break;
    }
    case "snare": {
      const snap = tone("snap");
      const ring = tone("ring");
      const wire = tone("wire");
      const crisp = tone("crisp");
      const drop = tone("drop");
      let phase = 0;
      const rattle = tone("rattle");
      if (ring === 0 && wire === 1 && crisp === 0 && drop === 0 && rattle === 0 && hold === 0) {
        // The snare as it was: one tone and the noise, dying away together.
        for (let i = 0; i < length; i++) {
          env *= decay;
          const s = snap * noise() + (1 - snap) * Math.sin(TAU * phase);
          phase += (190 * ratio) / sr;
          out[i] = s * env * level;
        }
        break;
      }
      // The shell and the wires apart: each its own length; the shell's overtones ring on past its first tone.
      const wireDecay = Math.exp(Math.log(0.001) / (t60 * wire * sr));
      const ringDecay = Math.exp(Math.log(0.001) / (t60 * (1 + ring) * sr));
      const thin = crisp > 0 ? [0, 1].map(() => new Filter("high", 300 * 20 ** crisp, Math.SQRT1_2, sr)) : [];
      const fall = Math.exp(-1 / (DROP_SEC * sr));
      const modes = RING_MODES.map(() => 0);
      // 響き線の粒: beads meeting the head, thick and fast at first and fewer later, heard through two resonances.
      const beads = rattle > 0 ? [new Filter("band", 2600 * ratio, 0.9, sr), new Filter("band", 6200 * ratio, 1.1, sr)] : [];
      let wireEnv = 1;
      let ringEnv = 1;
      let above = drop;
      for (let i = 0; i < length; i++) {
        env *= decay;
        if (i >= holdFor) wireEnv *= wireDecay;
        ringEnv *= ringDecay;
        let n = noise();
        if (rattle > 0) {
          const often = Math.min(0.5, ((1200 + 9000 * wireEnv) / sr));
          const bead = Math.abs(other()) < often ? (other() * 1.4) / Math.sqrt(often) : 0;
          n = (1 - rattle) * n + rattle * 1.15 * (beads[0].tick(bead) + 0.9 * beads[1].tick(bead));
        }
        for (const f of thin) n = f.tick(n);
        const step = (190 * ratio * (1 + above)) / sr;
        above *= fall;
        let shell = Math.sin(TAU * phase) * env;
        phase += step;
        if (ring > 0) {
          for (let k = 0; k < modes.length; k++) {
            shell += ring * RING_MODES[k].level * Math.sin(TAU * modes[k]) * ringEnv;
            modes[k] += step * RING_MODES[k].ratio;
          }
        }
        out[i] = (snap * n * wireEnv + (1 - snap) * shell) * level;
      }
      break;
    }
    case "hat":
    case "openHat":
    case "cymbal":
    case "click": {
      // The noise's first difference: tilted toward the highs.
      let last = 0;
      for (let i = 0; i < length; i++) {
        const n = noise();
        out[i] = (n - last) * 0.5;
        last = n;
      }
      const metal = kind === "click" ? 0 : tone("metal");
      if (metal > 0) {
        // Six squares through a high-pass (what is left is their upper harmonics), as loud as the noise they replace.
        const hp = [0, 1].map(() => new Filter("high", (kind === "cymbal" ? 3000 : 7000) * ratio, Math.SQRT1_2, sr));
        const phases = METAL_HZ.map((_, k) => (k * 0.37) % 1);
        const m = new Float32Array(length);
        let sumN = 0;
        let sumM = 0;
        for (let i = 0; i < length; i++) {
          let s = 0;
          for (let k = 0; k < METAL_HZ.length; k++) {
            const dt = (METAL_HZ[k] * ratio) / sr;
            s += square(phases[k], dt);
            phases[k] = (phases[k] + dt) % 1;
          }
          m[i] = hp[1].tick(hp[0].tick(s / METAL_HZ.length));
          sumN += out[i] * out[i];
          sumM += m[i] * m[i];
        }
        const match = sumM > 0 ? Math.sqrt(sumN / sumM) : 0;
        for (let i = 0; i < length; i++) out[i] = (1 - metal) * out[i] + metal * match * m[i];
      }
      for (let i = 0; i < length; i++) {
        env *= decay;
        out[i] = out[i] * env * level;
      }
      const plate = kind === "click" ? 0 : tone("plate");
      if (plate > 0) {
        // A plate's modes, as strong over the hit as the noise they replace — a little of it left for the wash.
        const body = new Float32Array(length);
        const cymbal = kind === "cymbal";
        const modes = cymbal ? plateModes(330 * ratio, Math.min(15500, 14500 * ratio), 190, t60, take, 0x3c6ef3 + key) : plateModes(2600 * ratio, Math.min(16500, 15500 * ratio), 150, t60 * 1.25, take, 0x3c6ef3);
        addModes(body, modes, 1, sr);
        const match = Math.sqrt(energy(out) / Math.max(1e-12, energy(body)));
        // (The wash goes before the modes do: left to its own length, it would be all that is heard of the highs.)
        const sooner = Math.exp((1.5 * plate * Math.log(0.001)) / (t60 * sr));
        let wash = 1 - 0.8 * plate;
        for (let i = 0; i < length; i++) {
          out[i] = wash * out[i] + plate * match * body[i];
          wash *= sooner;
        }
      }
      const bell = kind === "cymbal" ? tone("bell") : 0;
      if (bell > 0) {
        // (Its first tone by the cymbal: a ride's bell, a splash's higher.)
        const modes: Mode[] = BELL.map(([r, g, l]) => ({ hz: BELL_HZ * ratio * (key === 55 ? 1.5 : 1) * r, level: g, t60: t60 * l }));
        addModes(out, modes, 0.2 * bell * level, sr);
      }
      if (percussion) {
        const own = tone("own");
        for (let i = 0; i < length; i++) out[i] = (1 - own) * out[i] + own * DRUM_LEVEL * (percussion[i] ?? 0);
      }
      break;
    }
    case "clap": {
      // Hands not quite together: three short bursts of band-passed noise, then the room's tail.
      const band = new Filter("band", 1200 * ratio, 1.4, sr);
      const air = new Filter("high", 5000 * ratio, Math.SQRT1_2, sr);
      const burst = Math.exp(-1 / (0.0035 * sr));
      const spread = tone("spread");
      const gap = Math.round(CLAP_GAP * spread * sr);
      const tail = Math.round(tailAt * sr);
      const room = tone("room");
      let e = 1;
      let peak = 0;
      for (let i = 0; i < length; i++) {
        if (i < tail) e = i % gap === 0 ? 1 : e * burst;
        else e = i === tail ? room : e * decay;
        const n = white();
        out[i] = (band.tick(n) + 0.12 * air.tick(n)) * e;
        peak = Math.max(peak, Math.abs(out[i]));
      }
      const hands = Math.round(tone("hands") * 8);
      if (hands > 0) {
        // Each of the others: when it lands, how big the hands are, how hard.
        for (let h = 0; h < hands; h++) {
          const at = Math.round((0.5 + 0.5 * other()) * 1.6 * tailAt * sr);
          const palm = new Filter("band", (1250 + 550 * other()) * ratio, 1.6, sr);
          const g = 0.65 + 0.25 * other();
          const mul = Math.exp(-1 / ((0.006 + 0.003 * other()) * sr));
          let k = g;
          for (let i = at; i < length && k > 1e-3 * g; i++) {
            const n = other();
            out[i] += (palm.tick(n) + 0.1 * n) * k;
            k *= mul;
          }
        }
        peak = 0;
        for (let i = 0; i < length; i++) peak = Math.max(peak, Math.abs(out[i]));
      }
      const g = peak > 0 ? level / peak : 0;
      for (let i = 0; i < length; i++) out[i] *= g;
      break;
    }
    case "rim": {
      // A stick on the rim: two short tones and a tick of noise.
      for (let i = 0; i < length; i++) {
        env *= decay;
        const t = i / sr;
        const s = 0.6 * Math.sin(TAU * 1700 * ratio * t) + 0.3 * Math.sin(TAU * 430 * ratio * t) + 0.25 * noise();
        out[i] = s * env * level;
      }
      const wood = tone("wood");
      if (wood > 0) {
        const body = new Float32Array(length);
        addModes(body, RIM_WOOD.map(([hz, g, l]) => ({ hz: hz * ratio, level: g, t60: t60 * l })), 0.55 * level, sr);
        addBurst(body, other, 2500, 0.0012, 0.4 * level, sr);
        for (let i = 0; i < length; i++) out[i] = (1 - wood) * out[i] + wood * body[i];
      }
      break;
    }
    case "cowbell": {
      // Two squares a fifth-and-a-bit apart (an 808's), rounded off; a quick fall, then the ring.
      const round = new Filter("low", 5000 * ratio, Math.SQRT1_2, sr);
      const body = new Filter("high", 400 * ratio, Math.SQRT1_2, sr);
      const quick = Math.exp(-1 / (0.012 * sr));
      let fast = 1;
      let p1 = 0;
      let p2 = 0.37;
      const d1 = (540 * ratio) / sr;
      const d2 = (800 * ratio) / sr;
      for (let i = 0; i < length; i++) {
        env *= decay;
        fast *= quick;
        const s = body.tick(round.tick(0.5 * (square(p1, d1) + square(p2, d2))));
        p1 = (p1 + d1) % 1;
        p2 = (p2 + d2) % 1;
        out[i] = s * (0.65 * fast + 0.35 * env) * level;
      }
      const plate = tone("plate");
      if (plate > 0) {
        const body = new Float32Array(length);
        addModes(body, COWBELL.map(([hz, g, l]) => ({ hz: hz * ratio, level: g, t60: t60 * l })), 0.35 * level, sr);
        addBurst(body, other, 3000, 0.0012, 0.3 * level, sr);
        for (let i = 0; i < length; i++) out[i] = (1 - plate) * out[i] + plate * body[i];
      }
      break;
    }
  }
  const striker = STRIKER[kind];
  const crack = has("crack") ? tone("crack") : 0;
  if (striker && crack > 0) {
    const g = crack * striker.gain * level;
    // (Moved half as far as the drum: a higher drum is struck with the same stick.)
    addModes(out, striker.modes.map(([hz, l, sec]) => ({ hz: hz * Math.sqrt(ratio), level: l, t60: sec })), g, sr);
    addBurst(out, other, striker.tickHz, striker.tau, g * striker.tick, sr);
  }
  const chip = tone("chip");
  if (chip > 0) coarsen(out, chip, sr);
  // (It stops at −60 dB: the last few ms go to nothing, so the end is no step.)
  const fade = Math.min(length, Math.round(0.003 * sr));
  for (let i = 0; i < fade; i++) out[length - 1 - i] *= i / fade;
  return out;
}

/** ゲーム機風: each sample held for a few (24 kHz down to 5.5 kHz at 100%), in steps (8 bits down to 4) of its peak. */
function coarsen(x: Float32Array, amount: number, sampleRate: number): void {
  let peak = 0;
  for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]));
  if (peak === 0) return;
  const each = sampleRate / (24000 * (5.5 / 24) ** amount);
  const steps = 2 ** (7 - 4 * amount);
  let next = 0;
  let held = 0;
  for (let i = 0; i < x.length; i++) {
    if (i >= next) {
      held = (Math.round((x[i] / peak) * steps) / steps) * peak;
      next += each;
    }
    x[i] = held;
  }
}

/** A clap's bursts: how far apart, and where its tail begins (seconds). */
const CLAP_GAP = 0.011;
const CLAP_TAIL_AT = 0.033;
