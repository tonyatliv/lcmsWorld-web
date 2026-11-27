/**
 * Secret flight mode: synthesised sound (Web Audio, no sound files).
 * Plane: two detuned sawtooth engines through a throttle-opened low-pass,
 * amplitude-buzzed at the propeller blade rate, plus wind noise with speed.
 * Helicopter: rotor thumps scheduled at the blade rate, turbine whine, wind.
 * One-shots: crash (noise sweep + boom), landing thud, stall-warning beeps.
 */

export interface SoundState {
  craft: "plane" | "heli";
  /** 0..1 */
  throttle: number;
  /** speed in spans/s */
  speed: number;
  /** helicopter: 0..1 collective / effort */
  load: number;
  stall: boolean;
  /** false while the wreck burns */
  alive: boolean;
  /** 0..1: rain hiss (storm is a steady 1) */
  rain?: number;
}

const STORE_KEY = "lcmsFlightSound";

export function soundPreference(): boolean {
  try {
    return localStorage.getItem(STORE_KEY) !== "0";
  } catch {
    return true;
  }
}

function savePreference(on: boolean): void {
  try {
    localStorage.setItem(STORE_KEY, on ? "1" : "0");
  } catch {
    // private window or blocked storage: the choice lasts for this flight only
  }
}

export class FlightAudio {
  private ctx: AudioContext;
  private master: GainNode;
  private noise: AudioBuffer;
  private engA: OscillatorNode;
  private engB: OscillatorNode;
  private engFilter: BiquadFilterNode;
  private engGain: GainNode;
  private buzz: OscillatorNode;
  private buzzGain: GainNode;
  private windFilter: BiquadFilterNode;
  private windGain: GainNode;
  private whine: OscillatorNode;
  private whineGain: GainNode;
  private thumpFilter: BiquadFilterNode;
  private rainFilter: BiquadFilterNode;
  private rainGain: GainNode;
  private nextThump = 0;
  private nextBeep = 0;
  on: boolean;

  constructor(on: boolean) {
    this.on = on;
    const ctx = new AudioContext();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = on ? 0.5 : 0;
    const comp = ctx.createDynamicsCompressor();
    this.master.connect(comp).connect(ctx.destination);

    // 2 s of white noise, shared by every noise voice
    this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const ch = this.noise.getChannelData(0);
    for (let i = 0; i < ch.length; i++) ch[i] = Math.random() * 2 - 1;

    // piston engine
    this.engGain = ctx.createGain();
    this.engGain.gain.value = 0;
    this.engFilter = ctx.createBiquadFilter();
    this.engFilter.type = "lowpass";
    this.engFilter.Q.value = 2;
    this.engA = ctx.createOscillator();
    this.engA.type = "sawtooth";
    this.engB = ctx.createOscillator();
    this.engB.type = "sawtooth";
    this.engB.detune.value = 12;
    this.engA.connect(this.engFilter);
    this.engB.connect(this.engFilter);
    this.engFilter.connect(this.engGain).connect(this.master);
    // propeller buzz: amplitude modulation of the engine
    this.buzz = ctx.createOscillator();
    this.buzzGain = ctx.createGain();
    this.buzzGain.gain.value = 0;
    this.buzz.connect(this.buzzGain).connect(this.engGain.gain);

    // wind
    const wind = ctx.createBufferSource();
    wind.buffer = this.noise;
    wind.loop = true;
    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = "bandpass";
    this.windFilter.Q.value = 0.7;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0;
    wind.connect(this.windFilter).connect(this.windGain).connect(this.master);

    // turbine whine (helicopter)
    this.whine = ctx.createOscillator();
    this.whine.type = "triangle";
    this.whineGain = ctx.createGain();
    this.whineGain.gain.value = 0;
    this.whine.connect(this.whineGain).connect(this.master);

    this.thumpFilter = ctx.createBiquadFilter();
    this.thumpFilter.type = "lowpass";
    this.thumpFilter.frequency.value = 260;
    this.thumpFilter.connect(this.master);

    // rain: the same looping noise, band-passed up to a hiss, gain by the weather
    const rain = ctx.createBufferSource();
    rain.buffer = this.noise;
    rain.loop = true;
    this.rainFilter = ctx.createBiquadFilter();
    this.rainFilter.type = "bandpass";
    this.rainFilter.frequency.value = 3600;
    this.rainFilter.Q.value = 0.4;
    this.rainGain = ctx.createGain();
    this.rainGain.gain.value = 0;
    rain.connect(this.rainFilter).connect(this.rainGain).connect(this.master);
    rain.start();

    for (const o of [this.engA, this.engB, this.buzz, this.whine]) o.start();
    wind.start();
  }

  setOn(on: boolean): void {
    this.on = on;
    savePreference(on);
    this.master.gain.setTargetAtTime(on ? 0.5 : 0, this.ctx.currentTime, 0.05);
    if (on) void this.ctx.resume();
  }

  pause(p: boolean): void {
    void (p ? this.ctx.suspend() : this.ctx.resume());
  }

  update(s: SoundState): void {
    const ctx = this.ctx;
    if (ctx.state === "suspended" && this.on) void ctx.resume(); // autoplay policy: retry after a key press
    const now = ctx.currentTime;
    const tc = 0.08;
    const plane = s.craft === "plane" && s.alive;
    const heli = s.craft === "heli" && s.alive;
    // engine
    const f = 48 + 95 * s.throttle + 1.5 * s.speed;
    this.engA.frequency.setTargetAtTime(f, now, tc);
    this.engB.frequency.setTargetAtTime(f * 0.5, now, tc);
    this.engFilter.frequency.setTargetAtTime(300 + 1600 * s.throttle, now, tc);
    this.engGain.gain.setTargetAtTime(plane ? 0.07 + 0.1 * s.throttle : 0, now, tc);
    this.buzz.frequency.setTargetAtTime(f * 0.5, now, tc);
    this.buzzGain.gain.setTargetAtTime(plane ? 0.05 + 0.05 * s.throttle : 0, now, tc);
    // wind
    const w = Math.min(1, s.speed / 12);
    this.windFilter.frequency.setTargetAtTime(350 + 900 * w, now, tc);
    this.windGain.gain.setTargetAtTime(s.alive ? 0.04 + 0.3 * w * w : 0, now, tc);
    // helicopter
    this.whine.frequency.setTargetAtTime(900 + 250 * s.load, now, 0.3);
    this.whineGain.gain.setTargetAtTime(heli ? 0.012 + 0.012 * s.load : 0, now, tc);
    if (heli) {
      const rate = 7.5 + 2 * s.load; // blade passes per second
      if (this.nextThump < now) this.nextThump = now + 0.02;
      while (this.nextThump < now + 0.12) {
        this.thump(this.nextThump, 0.35 + 0.35 * s.load);
        this.nextThump += 1 / rate;
      }
    }
    // rain hiss
    this.rainGain.gain.setTargetAtTime(Math.max(0, s.rain ?? 0) * 0.16, now, 0.6);
    // stall warning
    if (s.stall && s.alive && plane) {
      if (this.nextBeep < now) this.nextBeep = now + 0.02;
      while (this.nextBeep < now + 0.12) {
        this.beep(this.nextBeep, 880, 0.12, 0.08);
        this.nextBeep += 0.3;
      }
    }
  }

  private noiseBurst(t: number, dur: number): AudioBufferSourceNode {
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    src.start(t, Math.random(), dur);
    return src;
  }

  private thump(t: number, level: number): void {
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(level, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.09);
    this.noiseBurst(t, 0.1).connect(g).connect(this.thumpFilter);
  }

  private beep(t: number, freq: number, dur: number, level: number): void {
    const o = this.ctx.createOscillator();
    o.type = "square";
    o.frequency.value = freq;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(level, t);
    g.gain.setValueAtTime(0, t + dur);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + dur + 0.01);
  }

  crash(): void {
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.setValueAtTime(4000, t);
    lp.frequency.exponentialRampToValueAtTime(150, t + 1.8);
    const g = ctx.createGain();
    g.gain.setValueAtTime(1.0, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 2.2);
    this.noiseBurst(t, 2.2).connect(lp).connect(g).connect(this.master);
    const boom = ctx.createOscillator();
    boom.frequency.setValueAtTime(75, t);
    boom.frequency.exponentialRampToValueAtTime(28, t + 1);
    const bg = ctx.createGain();
    bg.gain.setValueAtTime(0.9, t);
    bg.gain.exponentialRampToValueAtTime(0.001, t + 1.2);
    boom.connect(bg).connect(this.master);
    boom.start(t);
    boom.stop(t + 1.3);
  }

  land(): void {
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(110, t);
    o.frequency.exponentialRampToValueAtTime(45, t + 0.15);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.5, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + 0.25);
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.25, t);
    ng.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
    this.noiseBurst(t, 0.15).connect(ng).connect(this.thumpFilter);
  }

  /** a bright two-note chime, a little higher for each ring of the level */
  ding(step: number): void {
    const t = this.ctx.currentTime;
    const base = 660 * Math.pow(2, Math.min(step, 14) / 12);
    this.bell(t, base, 0.25, 0.6);
    this.bell(t + 0.07, base * 1.5, 0.18, 0.5);
  }

  /** level complete: a rising arpeggio */
  fanfare(): void {
    const t = this.ctx.currentTime;
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => this.bell(t + i * 0.12, f, 0.22, i === 3 ? 1.2 : 0.4));
  }

  /** the last seconds: a short tick */
  tick(urgent: boolean): void {
    this.beep(this.ctx.currentTime, urgent ? 1320 : 990, 0.04, 0.07);
  }

  /** time up: a falling tone */
  fail(): void {
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = "sawtooth";
    o.frequency.setValueAtTime(440, t);
    o.frequency.exponentialRampToValueAtTime(110, t + 0.9);
    const lp = ctx.createBiquadFilter();
    lp.frequency.value = 1200;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.18, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 1.0);
    o.connect(lp).connect(g).connect(this.master);
    o.start(t);
    o.stop(t + 1.05);
  }

  /** countdown: 3, 2, 1 low; GO high */
  count(go: boolean): void {
    this.bell(this.ctx.currentTime, go ? 1046.5 : 523.25, 0.2, go ? 0.6 : 0.25);
  }

  private bell(t: number, freq: number, level: number, dur: number): void {
    const ctx = this.ctx;
    for (const [mul, lv] of [[1, 1], [2.76, 0.25], [5.4, 0.08]] as const) {
      const o = ctx.createOscillator();
      o.type = "sine";
      o.frequency.value = freq * mul;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(level * lv, t + 0.005);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur / mul + 0.05);
      o.connect(g).connect(this.master);
      o.start(t);
      o.stop(t + dur / mul + 0.1);
    }
  }

  /** thunder, `delay` seconds after the flash (distance): a long rolling rumble */
  thunder(delay: number, big: boolean): void {
    const ctx = this.ctx;
    const t = ctx.currentTime + Math.max(0, delay);
    const dur = big ? 2.6 : 1.7;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.setValueAtTime(900, t);
    lp.frequency.exponentialRampToValueAtTime(90, t + dur);
    const g = ctx.createGain();
    // the crack, then three rolling rumbles as it echoes
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(big ? 0.8 : 0.45, t + 0.06);
    g.gain.exponentialRampToValueAtTime(0.06, t + 0.35);
    g.gain.exponentialRampToValueAtTime(big ? 0.4 : 0.22, t + 0.6);
    g.gain.exponentialRampToValueAtTime(0.05, t + 1.0);
    g.gain.exponentialRampToValueAtTime(big ? 0.25 : 0.12, t + 1.4);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    this.noiseBurst(t, dur).connect(lp).connect(g).connect(this.master);
    const sub = ctx.createOscillator();
    sub.frequency.setValueAtTime(45, t);
    sub.frequency.exponentialRampToValueAtTime(22, t + dur);
    const sg = ctx.createGain();
    sg.gain.setValueAtTime(0.0001, t);
    sg.gain.exponentialRampToValueAtTime(big ? 0.5 : 0.25, t + 0.1);
    sg.gain.exponentialRampToValueAtTime(0.001, t + dur);
    sub.connect(sg).connect(this.master);
    sub.start(t);
    sub.stop(t + dur + 0.05);
  }

  dispose(): void {
    void this.ctx.close();
  }
}
