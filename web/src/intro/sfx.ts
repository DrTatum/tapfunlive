/** Original synth cues for the intro, built from WebAudio oscillators. No samples. */
let ctx: AudioContext | null = null;

export function audio(): AudioContext | null {
  try {
    ctx ??= new (window.AudioContext || (window as any).webkitAudioContext)();
    if (ctx.state === "suspended") ctx.resume();
    return ctx;
  } catch {
    return null;
  }
}

function tone(freq: number, at: number, dur: number, type: OscillatorType, gain = 0.12, slideTo?: number) {
  const a = audio();
  if (!a) return;
  const t = a.currentTime + at;
  const o = a.createOscillator();
  const g = a.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(gain, t + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(a.destination);
  o.start(t);
  o.stop(t + dur + 0.05);
}

/** Console power-on: a low hum swelling up. */
export function powerOn() {
  tone(55, 0, 0.9, "sawtooth", 0.05, 110);
  tone(110, 0.05, 0.7, "triangle", 0.06, 220);
}

/** One blip per letter as it lands. */
export function blip(i: number) {
  const scale = [523.25, 659.25, 783.99, 1046.5];
  tone(scale[i % scale.length], 0, 0.14, "square", 0.06);
  tone(scale[i % scale.length] * 2, 0.02, 0.1, "triangle", 0.04);
}

/** The logo chime: a bright rising arpeggio that resolves on a held chord. */
export function chime() {
  const notes = [392, 523.25, 659.25, 783.99, 1046.5];
  notes.forEach((f, i) => tone(f, i * 0.07, 0.5, "triangle", 0.08));
  [523.25, 659.25, 783.99].forEach((f) => tone(f, 0.38, 1.4, "sine", 0.06));
  tone(1567.98, 0.42, 0.9, "sine", 0.03);
}

/** Anime "kira" sparkle for PRESS START. */
export function sparkle() {
  [2093, 2637, 3136].forEach((f, i) => tone(f, i * 0.05, 0.25, "sine", 0.04));
}

export function tapSfx(buy: boolean) {
  if (buy) tone(660, 0, 0.08, "square", 0.05, 990);
  else tone(440, 0, 0.09, "square", 0.05, 260);
}
