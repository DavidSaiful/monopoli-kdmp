/* =====================================================================
 * sound.js — Efek suara sintetis (Web Audio API), tanpa file MP3.
 * Pemakaian: import { sfx } from './sound.js'; sfx.dice(); sfx.toggle();
 * ===================================================================== */

class SoundFX {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.noiseBuffer = null;
    this.muted = localStorage.getItem('kdmp_muted') === '1';
  }

  /** Browser mewajibkan interaksi pengguna sebelum audio aktif. */
  unlock() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!this.ctx) {
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.55;
      this.master.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
  }

  setMuted(muted) {
    this.muted = muted;
    localStorage.setItem('kdmp_muted', muted ? '1' : '0');
    if (!muted) this.unlock();
  }

  toggle() {
    this.setMuted(!this.muted);
    return this.muted;
  }

  play(name) {
    if (typeof this[name] === 'function' && !name.startsWith('_')) this[name]();
  }

  _ready() {
    if (this.muted) return null;
    if (!this.ctx) this.unlock();
    if (!this.ctx) return null;
    if (this.ctx.state !== 'running') this.ctx.resume().catch(() => {});
    return this.ctx;
  }

  _tone(freq, { type = 'sine', at = 0, dur = 0.15, vol = 0.25, to = null, attack = 0.01 } = {}) {
    const c = this._ready();
    if (!c) return;
    const t0 = c.currentTime + at;
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (to) osc.frequency.exponentialRampToValueAtTime(to, t0 + dur);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(vol, t0 + Math.min(attack, dur / 2));
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(gain).connect(this.master);
    osc.start(t0);
    osc.stop(t0 + dur + 0.05);
  }

  _noise({ at = 0, dur = 0.05, vol = 0.3, freq = 2000, q = 1, type = 'bandpass' } = {}) {
    const c = this._ready();
    if (!c) return;
    if (!this.noiseBuffer) {
      const len = c.sampleRate;
      const buf = c.createBuffer(1, len, c.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      this.noiseBuffer = buf;
    }
    const t0 = c.currentTime + at;
    const src = c.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = c.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = freq;
    filter.Q.value = q;
    const gain = c.createGain();
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(vol, t0 + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(filter).connect(gain).connect(this.master);
    src.start(t0, Math.random() * 0.5, dur + 0.05);
  }

  /* ---------- Efek suara permainan ---------- */
  dice() {
    for (let i = 0; i < 9; i++) {
      const at = i * 0.07 + Math.random() * 0.02;
      this._noise({ at, dur: 0.04, vol: 0.5, freq: 1500 + Math.random() * 2500, q: 3 });
      this._tone(180 + Math.random() * 220, { type: 'triangle', at, dur: 0.04, vol: 0.08 });
    }
  }

  step() {
    this._tone(620, { type: 'triangle', dur: 0.07, vol: 0.14, to: 880 });
  }

  coin() {
    this._tone(988, { type: 'square', dur: 0.08, vol: 0.1 });
    this._tone(1319, { type: 'square', at: 0.08, dur: 0.28, vol: 0.1 });
  }

  pay() {
    this._tone(523, { type: 'triangle', dur: 0.12, vol: 0.2 });
    this._tone(392, { type: 'triangle', at: 0.1, dur: 0.12, vol: 0.2 });
    this._tone(262, { type: 'triangle', at: 0.2, dur: 0.28, vol: 0.2 });
  }

  invest() {
    [523, 659, 784, 1047].forEach((f, i) => this._tone(f, { type: 'triangle', at: i * 0.08, dur: 0.24, vol: 0.18 }));
    this._noise({ at: 0.32, dur: 0.18, vol: 0.12, freq: 6000, type: 'highpass' });
  }

  alarm() {
    for (let i = 0; i < 4; i++) {
      this._tone(880, { type: 'sawtooth', at: i * 0.36, dur: 0.18, vol: 0.1, to: 660 });
      this._tone(660, { type: 'sawtooth', at: i * 0.36 + 0.18, dur: 0.18, vol: 0.1, to: 880 });
    }
  }

  card() {
    this._noise({ dur: 0.25, vol: 0.22, freq: 3000, type: 'highpass' });
    this._tone(1200, { at: 0.05, dur: 0.15, vol: 0.08, to: 1800 });
  }

  chat() {
    this._tone(880, { dur: 0.06, vol: 0.1 });
    this._tone(1175, { at: 0.06, dur: 0.1, vol: 0.1 });
  }

  reaction() {
    this._tone(1400, { type: 'sine', dur: 0.12, vol: 0.1, to: 2000 });
  }

  click() {
    this._tone(1000, { type: 'square', dur: 0.03, vol: 0.04 });
  }

  error() {
    this._tone(220, { type: 'square', dur: 0.15, vol: 0.08 });
  }

  bankrupt() {
    this._tone(400, { type: 'sawtooth', dur: 0.9, vol: 0.12, to: 70 });
    this._noise({ at: 0.1, dur: 0.6, vol: 0.1, freq: 300, type: 'lowpass' });
  }

  win() {
    const notes = [523, 659, 784, 1047, 784, 1047, 1319];
    notes.forEach((f, i) => this._tone(f, { type: 'square', at: i * 0.14, dur: 0.22, vol: 0.09 }));
    [523, 659, 784, 1047].forEach((f) => this._tone(f, { type: 'triangle', at: 1.0, dur: 1.2, vol: 0.12 }));
  }
}

export const sfx = new SoundFX();
