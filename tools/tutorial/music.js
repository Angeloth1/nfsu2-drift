// The install tutorial's soundtrack, synthesized here (no samples): node tools/tutorial/music.js OUT.wav
// A night-drive electronic beat at 128 BPM in E minor (Em C G D), its sections on the scenes of timeline.js, and the
// sounds of the picture (whooshes, clicks, typing) on its cues. Deterministic: the same file every time.
'use strict';
const fs = require('fs');
const T = require('./timeline.js');

const SR = 44100, N = Math.ceil((T.END + 1.5) * SR);
const L = new Float32Array(N), R = new Float32Array(N);       // the dry mix
const SL = new Float32Array(N), SRb = new Float32Array(N);    // the reverb send
const DUCK = new Float32Array(N).fill(1);                     // the kick's sidechain, for bass, pad and lead
let seed = 12345;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
const midi = (m) => 440 * Math.pow(2, (m - 69) / 12);

// A state-variable filter (topology preserving).
function svf() {
  let ic1 = 0, ic2 = 0;
  return (x, fc, q = 0.707) => {
    const g = Math.tan(Math.PI * Math.min(fc, SR * 0.45) / SR), k = 1 / q;
    const a1 = 1 / (1 + g * (g + k)), a2 = g * a1, a3 = g * a2;
    const v3 = x - ic2, v1 = a1 * ic1 + a2 * v3, v2 = ic2 + a2 * ic1 + a3 * v3;
    ic1 = 2 * v1 - ic1; ic2 = 2 * v2 - ic2;
    return { lp: v2, bp: v1, hp: x - k * v1 - v2 };
  };
}
const put = (i, l, r, send = 0) => {
  if (i < 0 || i >= N) return;
  L[i] += l; R[i] += r; SL[i] += l * send; SRb[i] += r * send;
};
const sec = (t) => Math.round(t * SR);
// Bars where a part plays (from timeline.js scenes).
const scene = (id) => T.SCENES.find((s) => s.id === id);
const barOf = (t) => Math.floor(t / T.BAR + 1e-9);

// ---- Drums ----
function kick(t0, vel = 1) {
  const i0 = sec(t0);
  let ph = 0;
  for (let n = 0; n < sec(0.45); n++) {
    const t = n / SR, f = 44 + 120 * Math.exp(-t / 0.03);
    ph += (2 * Math.PI * f) / SR;
    const s = Math.tanh(1.8 * Math.sin(ph) * Math.exp(-t / 0.26)) * 0.9 + rnd() * Math.exp(-t / 0.002) * 0.25;
    put(i0 + n, s * vel, s * vel);
  }
  for (let n = 0; n < sec(0.3); n++) {
    const t = n / SR, i = i0 + n;
    if (i < N) DUCK[i] = Math.min(DUCK[i], 1 - 0.65 * vel * Math.exp(-t / 0.11));
  }
}
function snare(t0, vel = 1) {
  const i0 = sec(t0), f = svf();
  let ph = 0;
  for (let n = 0; n < sec(0.35); n++) {
    const t = n / SR;
    ph += (2 * Math.PI * (180 + 40 * Math.exp(-t / 0.02))) / SR;
    const tone = Math.sin(ph) * Math.exp(-t / 0.07) * 0.45;
    const nz = f(rnd(), 2200, 0.8).bp * Math.exp(-t / 0.13) * 1.5;
    const s = (tone + nz) * vel * 0.8;
    put(i0 + n, s, s, 0.35);
  }
}
function hat(t0, vel = 0.5, open = false) {
  const i0 = sec(t0), f = svf(), pan = 0.15;
  for (let n = 0; n < sec(open ? 0.3 : 0.06); n++) {
    const t = n / SR;
    const s = f(rnd(), 8000, 0.9).hp * Math.exp(-t / (open ? 0.12 : 0.022)) * vel * 0.5;
    put(i0 + n, s * (1 - pan), s * (1 + pan), 0.1);
  }
}

// ---- Synths ----
const CHORDS = [[52, 55, 59], [48, 52, 55], [55, 59, 62], [50, 54, 57]];     // Em C G D (pad, around E3)
const ROOTS = [28, 24, 31, 26];                                            // E1 C1 G1 D1 + an octave in the pattern
function bassNote(t0, dur, m, bright = 1) {
  const i0 = sec(t0), f = svf(), fr = midi(m);
  let p1 = 0, p2 = 0, p3 = 0;
  for (let n = 0; n < sec(dur + 0.03); n++) {
    const t = n / SR;
    p1 = (p1 + (fr * 1.004) / SR) % 1; p2 = (p2 + (fr * 0.996) / SR) % 1; p3 += (2 * Math.PI * fr * 0.5) / SR;
    const saw = (p1 * 2 - 1) + (p2 * 2 - 1);
    const cut = (180 + 1700 * bright * Math.exp(-t / 0.08));
    const env = Math.min(1, t / 0.003) * (t > dur ? Math.max(0, 1 - (t - dur) / 0.03) : 1);
    const s = Math.tanh(1.6 * (f(saw, cut, 1.4).lp * 0.55 + Math.sin(p3) * 0.5)) * env * 0.42;
    const i = i0 + n;
    if (i < N) put(i, s * DUCK[i], s * DUCK[i]);
  }
}
function padChord(t0, dur, notes, level = 0.07) {
  const i0 = sec(t0);
  const voices = notes.flatMap((m) => [[midi(m) * 1.003, 0.8], [midi(m) * 0.997, 1.2], [midi(m + 12) * 1.001, 1]]);
  const ph = voices.map(() => Math.random() * 0 + 0.37), fL = svf(), fR = svf();
  for (let n = 0; n < sec(dur + 0.6); n++) {
    const t = n / SR;
    let l = 0, r = 0;
    voices.forEach(([fr, pan], k) => {
      ph[k] = (ph[k] + fr / SR) % 1;
      const v = ph[k] * 2 - 1;
      l += v * (2 - pan) * 0.5; r += v * pan * 0.5;
    });
    const env = Math.min(1, t / 0.35) * (t > dur ? Math.max(0, 1 - (t - dur) / 0.6) : 1);
    const cut = 700 + 500 * Math.sin(t * 0.9);
    const i = i0 + n, d = i < N ? DUCK[i] : 1;
    put(i, fL(l, cut).lp * env * level * d, fR(r, cut).lp * env * level * d, 0.6);
  }
}
function lead(t0, dur, m, level = 0.11, pan = 0) {
  const i0 = sec(t0), f = svf(), fr = midi(m);
  let p = 0, q = 0;
  for (let n = 0; n < sec(dur + 0.25); n++) {
    const t = n / SR;
    p = (p + fr / SR) % 1; q = (q + (fr * 1.006) / SR) % 1;
    const v = (p < 0.5 ? 1 : -1) * 0.6 + (q * 2 - 1) * 0.5;
    const env = Math.exp(-t / 0.16) * Math.min(1, t / 0.002);
    const s = f(v, 900 + 3800 * Math.exp(-t / 0.1), 1.1).lp * env * level;
    const i = i0 + n, d = i < N ? 0.5 + 0.5 * DUCK[i] : 1;
    put(i, s * (1 - pan) * d, s * (1 + pan) * d, 0.45);
  }
}

// ---- Effects of the picture ----
function riser(t0, dur, level = 0.22) {
  const i0 = sec(t0), f = svf();
  for (let n = 0; n < sec(dur); n++) {
    const x = n / sec(dur);
    const s = f(rnd(), 300 * Math.pow(30, x), 2.5).bp * x * x * level;
    put(i0 + n, s, s, 0.5);
  }
}
function whoosh(t0, level = 0.34) {
  const i0 = sec(t0), f = svf(), D = 0.7;
  for (let n = 0; n < sec(D); n++) {
    const x = n / sec(D), env = Math.sin(Math.PI * Math.min(1, x * 1.6)) * (1 - x) * 1.4;
    const s = f(rnd(), 7000 * Math.pow(0.08, x), 1.6).bp * env * level;
    put(i0 + n, s * (1.4 - x), s * (0.6 + x), 0.25);                         // left to right
  }
}
function impact(t0, level = 0.9) {
  const i0 = sec(t0), f = svf();
  let ph = 0;
  for (let n = 0; n < sec(1.6); n++) {
    const t = n / SR;
    ph += (2 * Math.PI * (38 + 60 * Math.exp(-t / 0.08))) / SR;
    const s = (Math.sin(ph) * Math.exp(-t / 0.5) + f(rnd(), 600 * Math.exp(-t / 0.3) + 80).lp * Math.exp(-t / 0.25) * 0.8) * level;
    put(i0 + n, Math.tanh(s), Math.tanh(s), 0.3);
  }
}
function click(t0, level = 0.35) {
  const i0 = sec(t0);
  for (let n = 0; n < sec(0.03); n++) {
    const t = n / SR, s = (Math.sin(2 * Math.PI * 2400 * t) * 0.6 + rnd() * 0.4) * Math.exp(-t / 0.006) * level;
    put(i0 + n, s, s, 0.2);
  }
}
function key(t0) {
  const i0 = sec(t0), f = svf(), lvl = 0.12 + 0.05 * rnd();
  for (let n = 0; n < sec(0.025); n++) {
    const t = n / SR, s = f(rnd(), 3500, 1).bp * Math.exp(-t / 0.005) * lvl;
    put(i0 + n, s, s, 0.05);
  }
}
function tick(t0) {
  const i0 = sec(t0);
  for (let n = 0; n < sec(0.12); n++) {
    const t = n / SR, s = Math.sin(2 * Math.PI * 1320 * t) * Math.exp(-t / 0.04) * 0.14;
    put(i0 + n, s, s, 0.5);
  }
}

// ---- The arrangement ----
const B = T.BEAT, S16 = B / 4;
const intro = scene('intro'), settings = scene('settings'), finish = scene('finish'), outro = scene('outro');
// Breakbeat in 16ths: K kick, S snare, g ghost snare.
const DRUMS = ['K.........K.S...', '..K.S..g..K...S.'];
const BASS = [1, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1, 0, 1, 1, 0];               // 1 = a note on this 16th
const OCT = [0, 0, 0, 12, 0, 0, 0, 0, 0, 0, 0, 12, 0, 0, 7, 0];

for (let bar = 0; bar < outro.bar; bar++) {
  const t = bar * T.BAR, c = bar % 4;
  const inIntro = bar < intro.bar + intro.bars;
  const calm = bar >= settings.bar && bar < settings.bar + 4;               // the settings start quieter
  const big = bar >= finish.bar;
  const lastOfScene = T.SCENES.some((s) => s.bar + s.bars - 1 === bar);

  padChord(t, T.BAR - 0.05, CHORDS[c], inIntro ? 0.05 : 0.06);
  // Bass: filtered pulse in the intro, the full pattern after.
  for (let k = 0; k < 16; k++) {
    if (inIntro) { if (k % 4 === 0 && bar >= 1) bassNote(t + k * S16, S16 * 1.5, ROOTS[c] + 12, 0.2 + 0.2 * (bar - 1)); continue; }
    if (!BASS[k]) continue;
    bassNote(t + k * S16, S16 * 0.9, ROOTS[c] + 12 + OCT[k], calm ? 0.45 : 1);
  }
  // Drums.
  if (inIntro) {
    if (bar >= 2) for (let k = 0; k < 8; k++) hat(t + k * 2 * S16, 0.25 + 0.1 * (k % 2));
    if (bar === 3) for (let k = 8; k < 16; k++) snare(t + k * S16, 0.2 + 0.06 * (k - 8));   // roll into the drop
    continue;
  }
  const pat = DRUMS[bar % 2];
  for (let k = 0; k < 16; k++) {
    const ch = pat[k];
    if (lastOfScene && k >= 12) { snare(t + k * S16, 0.35 + 0.15 * (k - 12)); continue; }   // a fill before the next scene
    if (ch === 'K' && !(calm && k !== 0)) kick(t + k * S16);
    if (ch === 'S') snare(t + k * S16, calm ? 0.6 : 1);
    if (ch === 'g') snare(t + k * S16, 0.18);
    if (k % 2 === 0) hat(t + k * S16, k % 4 === 2 ? 0.55 : 0.32);
    if (k % 4 === 2 && big) hat(t + k * S16, 0.25, true);
    else if (k % 2 === 1 && !calm) hat(t + k * S16, 0.14);
  }
  // Lead: an arpeggio in the finish, and a small call every other bar in the steps.
  if (big) {
    const notes = CHORDS[c].map((m) => m + 12);
    for (let k = 0; k < 16; k++) {
      const m = notes[[0, 1, 2, 1, 0, 2, 1, 2][k % 8]] + (k >= 12 ? 12 : 0);
      lead(t + k * S16, S16, m, 0.075, k % 2 ? 0.3 : -0.3);
    }
  } else if (!calm && bar % 2 === 1) {
    const notes = CHORDS[c].map((m) => m + 12);
    [[0, 0], [3, 1], [6, 2], [10, 1]].forEach(([k, j]) => lead(t + k * S16, S16 * 1.5, notes[j], 0.06));
  }
}
// The outro: the chord held, the beat gone, and a last hit.
padChord(outro.t0, outro.t1 - outro.t0, CHORDS[0], 0.08);
bassNote(outro.t0, 1.2, ROOTS[0] + 12, 0.6);
kick(outro.t0, 1);
riser(intro.t1 - T.BAR, T.BAR);
riser(finish.t0 - T.BAR, T.BAR, 0.18);

for (const [t, kind] of T.SOUNDS) {
  ({ whoosh, impact, click, key, tick })[kind](t);
}

// ---- Reverb on the send (Schroeder: 4 combs, 2 allpasses per side), then the master ----
function reverb(input, spread) {
  const out = new Float32Array(N);
  const combs = [1557, 1617, 1491, 1422].map((d) => ({ b: new Float32Array(d + spread), i: 0, fb: 0.8, lp: 0 }));
  const aps = [556, 441].map((d) => ({ b: new Float32Array(d + spread), i: 0 }));
  for (let n = 0; n < N; n++) {
    let y = 0;
    for (const c of combs) {
      const o = c.b[c.i];
      c.lp = o * 0.7 + c.lp * 0.3;
      c.b[c.i] = input[n] * 0.5 + c.lp * c.fb;
      c.i = (c.i + 1) % c.b.length;
      y += o;
    }
    for (const a of aps) {
      const o = a.b[a.i], v = y + o * 0.5;
      a.b[a.i] = v; a.i = (a.i + 1) % a.b.length;
      y = o - v * 0.5;
    }
    out[n] = y;
  }
  return out;
}
const rl = reverb(SL, 0), rr = reverb(SRb, 23);
let peak = 0;
for (let n = 0; n < N; n++) {
  L[n] = Math.tanh((L[n] + rl[n] * 0.22) * 0.55);
  R[n] = Math.tanh((R[n] + rr[n] * 0.22) * 0.55);
  peak = Math.max(peak, Math.abs(L[n]), Math.abs(R[n]));
}
// Fade in the first 0.3 s and out over the last 2 s, and bring the peak to -1 dBFS.
const gain = 0.89 / peak, fadeOut = sec(T.END - 2), endS = sec(T.END + 1.2);
const buf = Buffer.alloc(44 + N * 4);
buf.write('RIFF', 0); buf.writeUInt32LE(36 + N * 4, 4); buf.write('WAVEfmt ', 8);
buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22); buf.writeUInt32LE(SR, 24);
buf.writeUInt32LE(SR * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36);
buf.writeUInt32LE(N * 4, 40);
for (let n = 0; n < N; n++) {
  let g = gain * Math.min(1, n / sec(0.3));
  if (n > fadeOut) g *= Math.max(0, 1 - (n - fadeOut) / (endS - fadeOut));
  buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, L[n] * g)) * 32767), 44 + n * 4);
  buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, R[n] * g)) * 32767), 46 + n * 4);
}
fs.writeFileSync(process.argv[2] || 'music.wav', buf);
console.log(`${(N / SR).toFixed(1)} s, peak before gain ${peak.toFixed(2)}`);
