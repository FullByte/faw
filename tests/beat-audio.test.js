const test = require("node:test");
const assert = require("node:assert/strict");
const Beat = require("../beat.js");
const BeatAudio = require("../beat-audio.js");

// ---------------------------------------------------------------------------
// Fake Web Audio API (Spiegel von tests/machine-audio.test.js)
// ---------------------------------------------------------------------------

class FakeParam {
  constructor(value) {
    this.value = value;
    this.events = [];
  }
  setValueAtTime(value, time) {
    this.events.push({ type: "setValueAtTime", value, time });
    this.value = value;
  }
  linearRampToValueAtTime(value, time) {
    this.events.push({ type: "linearRampToValueAtTime", value, time });
  }
  exponentialRampToValueAtTime(value, time) {
    this.events.push({ type: "exponentialRampToValueAtTime", value, time });
  }
  cancelScheduledValues(time) {
    this.events.push({ type: "cancelScheduledValues", time });
  }
}

class FakeNode {
  constructor(context, kind) {
    this.context = context;
    this.kind = kind;
    this.connections = [];
    this.disconnected = false;
    this.startCalls = [];
    this.stopCalls = [];
  }
  connect(target) {
    this.connections.push(target);
    return target;
  }
  disconnect() {
    this.disconnected = true;
    this.connections = [];
  }
  start(when) {
    this.startCalls.push(when === undefined ? 0 : when);
  }
  stop(when) {
    this.stopCalls.push(when === undefined ? 0 : when);
  }
}

class FakeBuffer {
  constructor(numberOfChannels, length, sampleRate) {
    this.numberOfChannels = numberOfChannels;
    this.length = length;
    this.sampleRate = sampleRate;
    this.channels = [];
    for (let c = 0; c < numberOfChannels; c++) {
      this.channels.push(new Float32Array(length));
    }
  }
  getChannelData(channel) {
    return this.channels[channel];
  }
}

class FakeAudioContext {
  constructor() {
    this.currentTime = 0;
    this.sampleRate = 44100;
    this.state = "running";
    this.nodes = [];
    this.destination = this._register(new FakeNode(this, "destination"));
  }
  _register(node) {
    this.nodes.push(node);
    return node;
  }
  createGain() {
    const node = this._register(new FakeNode(this, "gain"));
    node.gain = new FakeParam(1);
    return node;
  }
  createBufferSource() {
    const node = this._register(new FakeNode(this, "bufferSource"));
    node.buffer = null;
    node.loop = false;
    node.playbackRate = new FakeParam(1);
    return node;
  }
  createBiquadFilter() {
    const node = this._register(new FakeNode(this, "biquadFilter"));
    node.type = "lowpass";
    node.frequency = new FakeParam(350);
    node.Q = new FakeParam(1);
    return node;
  }
  createWaveShaper() {
    const node = this._register(new FakeNode(this, "waveShaper"));
    node.curve = null;
    node.oversample = "none";
    return node;
  }
  createStereoPanner() {
    const node = this._register(new FakeNode(this, "stereoPanner"));
    node.pan = new FakeParam(0);
    return node;
  }
  createDelay(maxDelay) {
    const node = this._register(new FakeNode(this, "delay"));
    node.delayTime = new FakeParam(0);
    return node;
  }
  createDynamicsCompressor() {
    const node = this._register(new FakeNode(this, "compressor"));
    node.threshold = new FakeParam(-24);
    return node;
  }
  createAnalyser() {
    const node = this._register(new FakeNode(this, "analyser"));
    node.fftSize = 1024;
    node.getByteTimeDomainData = (array) => {
      for (let i = 0; i < array.length; i++) array[i] = (i * 7 + 13) % 256;
    };
    return node;
  }
  createOscillator() {
    const node = this._register(new FakeNode(this, "oscillator"));
    node.type = "sine";
    node.frequency = new FakeParam(440);
    return node;
  }
  createBuffer(numberOfChannels, length, sampleRate) {
    return new FakeBuffer(numberOfChannels, length, sampleRate);
  }
}

function makeTimers() {
  const timers = new Map();
  let nextId = 1;
  return {
    timers,
    setInterval: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearInterval: (id) => {
      timers.delete(id);
    },
    fireAll: () => {
      for (const timer of [...timers.values()]) timer.fn();
    },
  };
}

function onlyTrack(instrument, steps, extra = {}) {
  return Beat.normalizePattern({
    tempo: 120,
    swing: 0,
    tracks: [{ instrument, steps, ...extra }],
  });
}

function oscillators(context) {
  return context.nodes.filter((node) => node.kind === "oscillator");
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test("start braucht einen AudioContext", () => {
  const engine = BeatAudio.createEngine({ random: () => 0.5 });
  assert.throws(() => engine.start(null, Beat.createDefaultPattern()), /AudioContext/);
});

test("start baut den Graphen und plant den ersten Schritt", () => {
  const timers = makeTimers();
  const context = new FakeAudioContext();
  const engine = BeatAudio.createEngine({ random: () => 0.5, setInterval: timers.setInterval, clearInterval: timers.clearInterval });
  engine.start(context, onlyTrack("kick", [1]));
  assert.equal(engine.getStatus().running, true);
  assert.equal(timers.timers.size, 1, "Scheduler-Timer läuft");
  const oscs = oscillators(context);
  assert.equal(oscs.length, 1, "Kick auf Schritt 0 erzeugt einen Oszillator");
  assert.ok(Math.abs(oscs[0].startCalls[0] - 0.0625) < 1e-9, "Start-Offset wie gehabt");
  assert.ok(oscs[0].stopCalls.length === 1, "Stimme stoppt sich selbst");
  assert.ok(engine.getWaveform() instanceof Uint8Array, "Analyser liefert Wellenform");
  engine.stop();
});

test("stille Schritte und gemutete Spuren erzeugen keine Stimmen", () => {
  const timers = makeTimers();
  const context = new FakeAudioContext();
  const engine = BeatAudio.createEngine({ random: () => 0.5, setInterval: timers.setInterval, clearInterval: timers.clearInterval });
  engine.start(context, onlyTrack("kick", [0, 0, 0], { muted: false }));
  assert.equal(oscillators(context).length, 0, "alle Steps aus -> keine Stimme");
  engine.stop();

  const context2 = new FakeAudioContext();
  const engine2 = BeatAudio.createEngine({ random: () => 0.5, setInterval: timers.setInterval, clearInterval: timers.clearInterval });
  engine2.start(context2, onlyTrack("kick", [1], { muted: true }));
  assert.equal(oscillators(context2).length, 0, "Mute unterdrueckt die Spur");
  engine2.stop();
});

test("Wahrscheinlichkeit 0 loest nie aus, 1 immer", () => {
  const timers = makeTimers();
  const context = new FakeAudioContext();
  const engine = BeatAudio.createEngine({ random: () => 0, setInterval: timers.setInterval, clearInterval: timers.clearInterval });
  engine.start(context, onlyTrack("kick", [{ velocity: 1, probability: 0 }]));
  assert.equal(oscillators(context).length, 0, "0 % triggern nie");
  engine.stop();

  const context2 = new FakeAudioContext();
  const engine2 = BeatAudio.createEngine({ random: () => 0.999, setInterval: timers.setInterval, clearInterval: timers.clearInterval });
  engine2.start(context2, onlyTrack("kick", [{ velocity: 1, probability: 1 }]));
  assert.equal(oscillators(context2).length, 1, "100 % triggern immer");
  engine2.stop();
});

test("Swing verschiebt ungerade Schritte nach hinten", () => {
  const timers = makeTimers();
  const context = new FakeAudioContext();
  const engine = BeatAudio.createEngine({ random: () => 0.5, setInterval: timers.setInterval, clearInterval: timers.clearInterval });
  // Nur Schritt 1 aktiv, Tempo 120 -> stepDur 0.125, Schritt 1 bei 0.1875.
  engine.start(context, { ...onlyTrack("kick", [0, 1]), swing: 0.5 });
  context.currentTime = 0.2;
  timers.fireAll();
  const oscs = oscillators(context);
  assert.equal(oscs.length, 1);
  const expected = 0.1875 + Beat.swingOffset(1, 0.125, 0.5);
  assert.ok(Math.abs(oscs[0].startCalls[0] - expected) < 1e-9, `Swing-Offset ${expected}`);
  engine.stop();
});

test("alle Instrumente erzeugen Stimmen", () => {
  for (const instrument of Beat.INSTRUMENTS.map((i) => i.id)) {
    const timers = makeTimers();
    const context = new FakeAudioContext();
    const engine = BeatAudio.createEngine({ random: () => 0.5, setInterval: timers.setInterval, clearInterval: timers.clearInterval });
    // FX-Spuren brauchen eine Effekt-Auswahl am Step.
    const steps = instrument === "fx" ? [{ velocity: 1, fx: "impact" }] : [1];
    engine.start(context, onlyTrack(instrument, steps));
    const voices = context.nodes.filter((node) => node.startCalls.length > 0);
    assert.ok(voices.length > 0, `${instrument} erzeugt eine Stimme`);
    engine.stop();
  }
});

test("fx-spur: effekt auswahl steuert die synthese, ohne auswahl bleibt es still", () => {
  const timers = makeTimers();
  const context = new FakeAudioContext();
  const engine = BeatAudio.createEngine({ random: () => 0.5, setInterval: timers.setInterval, clearInterval: timers.clearInterval });
  // Schritt 0 ohne FX-Auswahl: keine Stimme trotz Velocity.
  engine.start(context, onlyTrack("fx", [{ velocity: 1, fx: null }, { velocity: 1, fx: "zap" }]));
  assert.equal(oscillators(context).length, 0, "kein fx -> still");
  context.currentTime = 0.2; // Schritt 1 (zap) wird geplant
  timers.fireAll();
  const zaps = oscillators(context).filter((node) => node.type === "square");
  assert.equal(zaps.length, 1, "zap erzeugt einen Rechteck-Oszillator");
  assert.ok(zaps[0].frequency.events.some((event) => event.type === "exponentialRampToValueAtTime"),
    "zap faehrt den Pitch ab");
  engine.stop();
});

test("fx-spur: gebaute Pad-Parameter (Dauer/Intensitaet) steuern die Synthese", () => {
  const timers = makeTimers();
  const context = new FakeAudioContext();
  const engine = BeatAudio.createEngine({ random: () => 0.5, setInterval: timers.setInterval, clearInterval: timers.clearInterval });
  // Provider liefert den fx-State der Pads: zap mit 2 s Dauer und 50 % Intensitaet.
  const fxState = { params: { zap: { duration: 2, intensity: 0.5 } } };
  engine.start(context, onlyTrack("fx", [{ velocity: 1, fx: "zap" }]), null, null, () => fxState);
  const zaps = oscillators(context).filter((node) => node.type === "square");
  assert.equal(zaps.length, 1, "zap erzeugt einen Oszillator");
  // Schritt 0 startet bei START_OFFSET 0.0625: Rampe ueber 0.8 * 2 s, Stop bei 2 s + 0.05.
  const ramp = zaps[0].frequency.events.find((event) => event.type === "exponentialRampToValueAtTime");
  assert.ok(Math.abs(ramp.time - (0.0625 + 1.6)) < 1e-9, `Pitch-Rampe bei ${ramp.time}`);
  assert.ok(Math.abs(zaps[0].stopCalls[0] - (0.0625 + 2.05)) < 1e-9, `Stop bei ${zaps[0].stopCalls[0]}`);
  // Intensitaet: Peak = velocity 1 * 0.35 (zap) * 0.5 (Pad) = 0.175.
  const amp = zaps[0].connections[0];
  const peak = amp.gain.events.find((event) => event.type === "linearRampToValueAtTime" && event.value > 0);
  assert.ok(Math.abs(peak.value - 0.175) < 1e-9, `Peak ${peak.value}`);
  engine.stop();
});

test("modulation: LFO moduliert den Bus-Filter, Loop-Trigger sweeped bei Chain-Wiederholung", () => {
  const timers = makeTimers();
  const context = new FakeAudioContext();
  const engine = BeatAudio.createEngine({ random: () => 0.5, setInterval: timers.setInterval, clearInterval: timers.clearInterval });
  const mod = {
    lfo: { on: true, wave: "sine", rate: 2, sync: 0, depth: 0.5, target: "cutoff" },
    trigger: { on: true, target: "cutoff", depth: 0.5, decay: 1 },
  };
  engine.start(context, onlyTrack("kick", [1]), null, null, null, () => mod);
  const state = engine._state;
  assert.ok(state.lfo, "LFO-Oszillator angelegt");
  assert.equal(state.lfo.type, "sine");
  assert.ok(Math.abs(state.lfo.frequency.value - 2) < 1e-9, "freie Rate 2 Hz");
  assert.ok(Math.abs(state.lfoDepth.gain.value - 3000) < 1e-9, "Tiefe 0.5 * 6000 Hz");
  assert.ok(state.lfoDepth.connections.includes(state.filter.frequency), "LFO haengt am Bus-Filter");
  // Loop-Trigger: 16 Schritte bei Tempo 100 (0.15 s/Schritt) -> Wrap ca. 2.46 s.
  context.currentTime = 3;
  timers.fireAll();
  const sweep = state.filter.frequency.events.find((event) => event.type === "setValueAtTime" && event.value === 18000);
  assert.ok(sweep, "Trigger sweeped den Bus-Filter auf 18000 Hz (16000 + 0.5*6000, gedeckelt)");
  engine.stop();
  assert.equal(state.lfo, null, "LFO aufgeraeumt");
});

test("chain: scheduler spielt die slot-reihenfolge ab und loopt ueber die gesamtlaenge", () => {
  const timers = makeTimers();
  const context = new FakeAudioContext();
  const engine = BeatAudio.createEngine({ random: () => 0.5, setInterval: timers.setInterval, clearInterval: timers.clearInterval });
  // Slot A: Kick auf Schritt 0. Slot B: Kick auf Schritt 4. Chain [A, B].
  const patternA = onlyTrack("kick", [1]);
  const patternB = onlyTrack("kick", [0, 0, 0, 0, 1]);
  const song = Beat.normalizeSong({
    tempo: 120,
    swing: 0,
    edit: patternA,
    slots: [patternA, patternB, null, null],
    chain: [0, 1],
  });
  engine.start(context, song);
  assert.equal(engine.getStatus().stepCount, 32, "zwei Patterns = 32 Schritte");
  // Start plant Schritt 0 (Slot A, Kick) sofort.
  assert.equal(oscillators(context).length, 1);
  // Vorwärts spulen: Schritt 16..20 (Slot B) — Kick auf localStep 4 = global 20.
  context.currentTime = 20 * 0.125 - 0.01; // kurz vor globalem Schritt 20
  timers.fireAll();
  const starts = oscillators(context).map((node) => node.startCalls[0]);
  assert.ok(starts.some((time) => Math.abs(time - (0.0625 + 20 * 0.125)) < 1e-6),
    `Kick aus Slot B auf globalem Schritt 20: ${starts}`);
  engine.stop();
});

test("Bass nutze die Step-Tonhoehe", () => {
  const timers = makeTimers();
  const context = new FakeAudioContext();
  const engine = BeatAudio.createEngine({ random: () => 0.5, setInterval: timers.setInterval, clearInterval: timers.clearInterval });
  engine.start(context, onlyTrack("bass", [{ velocity: 1, pitch: 12 }]));
  const osc = oscillators(context)[0];
  assert.ok(Math.abs(osc.frequency.value - Beat.midiToFrequency(48)) < 1e-6, "Basis 36 + 12");
  engine.stop();
});

test("update und updateEffects wirken auf Pattern und Master-Kette", () => {
  const timers = makeTimers();
  const context = new FakeAudioContext();
  const engine = BeatAudio.createEngine({ random: () => 0.5, setInterval: timers.setInterval, clearInterval: timers.clearInterval });
  engine.start(context, onlyTrack("kick", [1]));
  engine.update({ ...onlyTrack("kick", [1]), tempo: 90 });
  assert.equal(engine.getStatus().tempo, 90);
  engine.updateEffects({ filterFrequency: 800, distortion: 0.5, pan: -0.5 });
  const filter = context.nodes.find((node) => node.kind === "biquadFilter" && node.type === "lowpass");
  assert.equal(filter.frequency.value, 800);
  const shaper = context.nodes.find((node) => node.kind === "waveShaper");
  assert.ok(shaper.curve instanceof Float32Array, "Distortion-Kurve gesetzt");
  const panner = context.nodes.find((node) => node.kind === "stereoPanner");
  assert.equal(panner.pan.value, -0.5);
  engine.stop();
});

test("stop raeumt Timer und Stimmen auf", () => {
  const timers = makeTimers();
  const context = new FakeAudioContext();
  const engine = BeatAudio.createEngine({ random: () => 0.5, setInterval: timers.setInterval, clearInterval: timers.clearInterval });
  engine.start(context, Beat.createDefaultPattern());
  engine.stop();
  assert.equal(engine.getStatus().running, false);
  assert.equal(timers.timers.size, 0, "Timer beendet");
  assert.equal(engine.getWaveform(), null, "kein Analyser nach stop");
  const disconnected = context.nodes.filter((node) => node.disconnected);
  assert.ok(disconnected.length > 0, "Nodes wurden getrennt");
});
