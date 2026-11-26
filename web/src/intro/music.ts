import { audio } from "./sfx";

/**
 * "Sakura Tap": an original, calm Japanese-style loop built live with WebAudio (no samples, no licensing).
 * A deep, slowly breathing drone (root, fifth and octave, gently detuned) carries it; sparse koto-like plucks on the
 * yo pentatonic scale and a breathy flute float over it, all through a long, soft reverb. About 54 bpm. Starts on the first tap or key press (browsers block autoplay).
 */

// D yo scale (D E G A B) across three octaves
const SCALE = [146.83, 164.81, 196.0, 220.0, 246.94, 293.66, 329.63, 392.0, 440.0, 493.88, 587.33, 659.26];
// 16-bar melody in scale steps (-1 = rest), 8 eighths per bar
const MELODY: number[][] = [
  [7, -1, 6, -1, 5, -1, 6, -1], [8, -1, -1, 7, 6, -1, -1, -1], [5, -1, 6, -1, 7, -1, 9, -1], [8, -1, -1, -1, 7, -1, -1, -1],
  [6, -1, 5, -1, 3, -1, 5, -1], [6, -1, -1, 5, 3, -1, -1, -1], [2, -1, 3, -1, 5, -1, 6, -1], [5, -1, -1, -1, -1, -1, -1, -1],
  [9, -1, 8, -1, 7, -1, 8, -1], [10, -1, -1, 9, 8, -1, -1, -1], [7, -1, 8, -1, 9, -1, 11, -1], [10, -1, -1, -1, 9, -1, -1, -1],
  [8, -1, 7, -1, 5, -1, 6, -1], [7, -1, -1, 6, 5, -1, -1, -1], [3, -1, 2, -1, 1, -1, 2, -1], [0, -1, -1, -1, -1, -1, -1, -1],
];
// drone root per bar (scale index): a slow walk D, G, A, D
const ROOTS = [0, 0, 2, 2, 0, 0, 3, 0, 0, 0, 2, 2, 3, 3, 2, 0];
// flute: a long note on beat 1 of every other bar
const FLUTE = [-1, 9, -1, 8, -1, 7, -1, 5, -1, 11, -1, 10, -1, 8, -1, 7];

const EIGHTH = 60 / 54 / 2; // slow: 54 bpm

let master: GainNode | null = null;
let wet: ConvolverNode | null = null;
let timer: number | null = null;
let step = 0;
let nextAt = 0;
let playing = false;
const listeners = new Set<(on: boolean) => void>();

function reverb(a: AudioContext) {
  const len = a.sampleRate * 4.5;
  const buf = a.createBuffer(2, len, a.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.6);
  }
  const c = a.createConvolver();
  c.buffer = buf;
  return c;
}

function out(a: AudioContext) {
  if (master) return master;
  master = a.createGain();
  master.gain.value = 0;
  const dry = a.createGain();
  dry.gain.value = 0.6;
  wet = reverb(a);
  const wetGain = a.createGain();
  wetGain.gain.value = 0.7;
  master.connect(dry).connect(a.destination);
  master.connect(wet).connect(wetGain).connect(a.destination);
  return master;
}

/** Koto-ish pluck: a bright attack that dies fast, two slightly detuned partials. */
function pluck(a: AudioContext, f: number, t: number, vel = 0.11) {
  const m = out(a);
  const lp = a.createBiquadFilter();
  lp.type = "lowpass";
  lp.frequency.setValueAtTime(f * 6, t);
  lp.frequency.exponentialRampToValueAtTime(f * 1.5, t + 0.6);
  lp.connect(m);
  for (const [mul, type, g] of [[1, "triangle", vel], [2.003, "sine", vel * 0.35]] as const) {
    const o = a.createOscillator();
    const e = a.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f * mul, t);
    e.gain.setValueAtTime(0, t);
    e.gain.linearRampToValueAtTime(g, t + 0.005);
    e.gain.exponentialRampToValueAtTime(0.0001, t + 1.6);
    o.connect(e).connect(lp);
    o.start(t);
    o.stop(t + 1.7);
  }
}

/** Breathy flute: sine with slow vibrato and a soft swell. */
function flute(a: AudioContext, f: number, t: number, dur: number) {
  const m = out(a);
  const o = a.createOscillator();
  const vib = a.createOscillator();
  const vibG = a.createGain();
  const e = a.createGain();
  o.type = "sine";
  o.frequency.setValueAtTime(f, t);
  vib.frequency.value = 4.8;
  vibG.gain.setValueAtTime(0, t);
  vibG.gain.linearRampToValueAtTime(f * 0.008, t + dur * 0.6);
  vib.connect(vibG).connect(o.frequency);
  e.gain.setValueAtTime(0, t);
  e.gain.linearRampToValueAtTime(0.035, t + dur * 0.4);
  e.gain.linearRampToValueAtTime(0.025, t + dur * 0.8);
  e.gain.linearRampToValueAtTime(0, t + dur);
  o.connect(e).connect(m);
  o.start(t); vib.start(t);
  o.stop(t + dur + 0.05); vib.stop(t + dur + 0.05);
}

/** Breathing drone: root, fifth and octave, each a pair of slightly detuned sines, swelling in and out. */
function drone(a: AudioContext, f: number, t: number, dur: number) {
  const m = out(a);
  const lp = a.createBiquadFilter();
  lp.type = "lowpass";
  lp.frequency.value = 700;
  lp.connect(m);
  for (const [mul, g] of [[0.25, 0.05], [0.5, 0.07], [0.75, 0.035], [1, 0.018]] as const) {
    for (const det of [-3, 3]) {
      const o = a.createOscillator();
      const e = a.createGain();
      o.type = mul <= 0.25 ? "sine" : "triangle";
      o.frequency.value = f * mul;
      o.detune.value = det;
      e.gain.setValueAtTime(0, t);
      e.gain.linearRampToValueAtTime(g, t + dur * 0.45);
      e.gain.linearRampToValueAtTime(g * 0.7, t + dur * 0.85);
      e.gain.linearRampToValueAtTime(0, t + dur + 1.8);
      o.connect(e).connect(lp);
      o.start(t);
      o.stop(t + dur + 1.9);
    }
  }
}

function schedule() {
  const a = audio();
  if (!a || !playing) return;
  while (nextAt < a.currentTime + 0.4) {
    const bar = Math.floor(step / 8) % MELODY.length, e = step % 8;
    const n = MELODY[bar]![e]!;
    if (n >= 0 && (e % 4 === 0 || (bar + e) % 3 === 0)) pluck(a, SCALE[n]!, nextAt, e === 0 ? 0.08 : 0.055);
    if (e === 0) {
      drone(a, SCALE[ROOTS[bar]!]!, nextAt, EIGHTH * 8);
      const fl = FLUTE[bar]!;
      if (fl >= 0) flute(a, SCALE[fl]!, nextAt + EIGHTH, EIGHTH * 6);
    }
    if (e === 4 && bar % 4 === 3) pluck(a, SCALE[ROOTS[bar]!]! / 2, nextAt, 0.07); // a low accent at phrase ends
    nextAt += EIGHTH;
    step++;
  }
}

export function startMusic() {
  const a = audio();
  if (!a || playing) return;
  const m = out(a);
  playing = true;
  nextAt = a.currentTime + 0.1;
  m.gain.cancelScheduledValues(a.currentTime);
  m.gain.setValueAtTime(m.gain.value, a.currentTime);
  m.gain.linearRampToValueAtTime(0.9, a.currentTime + 2.5);
  timer = window.setInterval(schedule, 100);
  schedule();
  try { localStorage.setItem("tapfun-music", "on"); } catch {}
  listeners.forEach((f) => f(true));
}

export function stopMusic() {
  const a = audio();
  playing = false;
  if (timer) clearInterval(timer);
  timer = null;
  if (a && master) {
    master.gain.cancelScheduledValues(a.currentTime);
    master.gain.setValueAtTime(master.gain.value, a.currentTime);
    master.gain.linearRampToValueAtTime(0, a.currentTime + 0.8);
  }
  try { localStorage.setItem("tapfun-music", "off"); } catch {}
  listeners.forEach((f) => f(false));
}

export const musicOn = () => playing;
export const musicWanted = () => { try { return localStorage.getItem("tapfun-music") !== "off"; } catch { return true; } };
export function onMusic(f: (on: boolean) => void) { listeners.add(f); return () => { listeners.delete(f); }; }

/** A soft in-key pluck for a B or S tap (only while the music plays, so it blends in). */
export function tapNote(buy: boolean) {
  const a = audio();
  if (!a || !playing) return;
  const pool = buy ? [7, 8, 9] : [3, 4, 5];
  pluck(a, SCALE[pool[Math.floor(Math.random() * pool.length)]!]!, a.currentTime, 0.06);
}
