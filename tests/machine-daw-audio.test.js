const test = require("node:test");
const assert = require("node:assert/strict");
const MachineDaw = require("../machine-daw.js");
const MachineDawAudio = require("../machine-daw-audio.js");

// ---------------------------------------------------------------------------
// Fake Web Audio API (kompakt, analog zu tests/machine-audio.test.js)
// ---------------------------------------------------------------------------

class FakeParam {
  constructor(value) {
    this.value = value;
    this.events = [];
  }
  setValueAtTime(value, time) {
    this.events.push({ type: "set", value, time });
    this.value = value;
  }
  linearRampToValueAtTime(value, time) {
    this.events.push({ type: "ramp", value, time });
    this.value = value;
  }
  cancelScheduledValues(time) {
    this.events.push({ type: "cancel", time });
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

class FakeAudioContext {
  constructor() {
    this.currentTime = 1;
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
  createOscillator() {
    const node = this._register(new FakeNode(this, "oscillator"));
    node.type = "sine";
    node.frequency = new FakeParam(440);
    node.detune = new FakeParam(0);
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
    return this._register(new FakeNode(this, "compressor"));
  }
  createAnalyser() {
    const node = this._register(new FakeNode(this, "analyser"));
    node.fftSize = 1024;
    node.frequencyBinCount = 512;
    node.getByteTimeDomainData = (array) => {
      for (let i = 0; i < array.length; i++) array[i] = 128 + (i % 16) - 8;
    };
    node.getByteFrequencyData = (array) => {
      for (let i = 0; i < array.length; i++) array[i] = (i * 3) % 256;
    };
    return node;
  }
}

function startEngine() {
  const daw = MachineDaw.createDaw();
  const engine = MachineDawAudio.createEngine();
  const context = new FakeAudioContext();
  engine.start(context, MachineDaw.getSnapshot(daw));
  return { daw, engine, context };
}

test("start baut Master-Kette, Modul-Kanaele und Kabel", () => {
  const { engine, context } = startEngine();
  const status = engine.getStatus();
  assert.equal(status.running, true);
  assert.equal(status.contextState, "running");

  const kinds = context.nodes.map((node) => node.kind);
  assert.ok(kinds.includes("compressor"));
  assert.ok(kinds.includes("analyser"));
  assert.ok(kinds.filter((kind) => kind === "gain").length >= 6 * 3, "Bus-, Kanal- und Pan-Gains");
  assert.ok(kinds.includes("biquadFilter"));
  assert.ok(kinds.includes("waveShaper"));
  assert.ok(kinds.includes("delay"));
  assert.ok(kinds.includes("oscillator"), "LFO laeuft");

  // Default-Kabel: osc -> filter muss als Verbindung existieren.
  const gains = context.nodes.filter((node) => node.kind === "gain");
  const wired = gains.some((gain) => gain.connections.some((target) => target.kind === "biquadFilter"));
  assert.ok(wired, "irgendein Gain speist das Filter");
  engine.stop();
});

test("noteOn erzeugt Stimmen pro Oszillator, noteOff gibt sie frei", () => {
  const { engine, context } = startEngine();
  engine.noteOn(60, 0.9);
  let status = engine.getStatus();
  assert.equal(status.voices, 1, "ein Oszillator im Default-Rack");
  assert.equal(status.heldNotes, 1);

  const oscillators = context.nodes.filter((node) => node.kind === "oscillator");
  const voice = oscillators[oscillators.length - 1];
  assert.equal(voice.startCalls.length, 1);
  assert.ok(Math.abs(voice.frequency.value - MachineDaw.noteToFrequency(60)) < 0.01);
  assert.equal(voice.type, "sawtooth");

  engine.noteOff(60);
  status = engine.getStatus();
  assert.equal(status.heldNotes, 0);
  assert.equal(status.voices, 0);
  assert.equal(voice.stopCalls.length, 1, "Voice wird gestoppt");
  assert.ok(voice.stopCalls[0] > context.currentTime, "Stop nach Release");
  engine.stop();
});

test("sync ohne Strukturwechsel aktualisiert nur Parameter", () => {
  const { daw, engine, context } = startEngine();
  const nodesBefore = context.nodes.length;
  MachineDaw.setModuleParam(daw, MachineDaw.getSnapshot(daw).modules.find((m) => m.type === "filter").id, "frequency", 4000);
  engine.sync(MachineDaw.getSnapshot(daw));
  assert.equal(context.nodes.length, nodesBefore, "kein Rebuild");
  const filter = context.nodes.find((node) => node.kind === "biquadFilter");
  assert.equal(filter.frequency.value, 4000);
  engine.stop();
});

test("sync mit Strukturwechsel baut den Graphen neu und haelt Noten", () => {
  const { daw, engine, context } = startEngine();
  engine.noteOn(64, 0.8);
  const nodesBefore = context.nodes.length;

  const osc = MachineDaw.getSnapshot(daw).modules.find((m) => m.type === "osc").id;
  const delay = MachineDaw.getSnapshot(daw).modules.find((m) => m.type === "delay").id;
  MachineDaw.connect(daw, osc, delay); // zusaetzliches Kabel
  engine.sync(MachineDaw.getSnapshot(daw));

  assert.ok(context.nodes.length > nodesBefore, "neue Nodes nach Rebuild");
  assert.equal(engine.getStatus().voices, 1, "gehaltene Note wurde erneut angeschlagen");
  assert.equal(engine.getStatus().heldNotes, 1);
  engine.stop();
});

test("Mute und Solo wirken auf die Kanal-Gains", () => {
  const { daw, engine, context } = startEngine();
  const osc = MachineDaw.getSnapshot(daw).modules.find((m) => m.type === "osc");
  MachineDaw.setChannel(daw, osc.id, { mute: true });
  engine.sync(MachineDaw.getSnapshot(daw));
  const channelGains = context.nodes.filter((node) => node.kind === "gain" && node.gain.value === 0);
  assert.ok(channelGains.length >= 1, "stummer Kanal hat Gain 0");
  engine.stop();
});

test("stop räumt den Graphen ab", () => {
  const { engine, context } = startEngine();
  engine.noteOn(60, 0.8);
  engine.stop();
  assert.equal(engine.getStatus().running, false);
  assert.equal(engine.getStatus().voices, 0);
  const connected = context.nodes.filter((node) => !node.disconnected && node.kind !== "destination");
  assert.equal(connected.length, 0, "alle Nodes getrennt");
});

test("Analyser liefert Wellenform, Frequenzdaten und Pegel", () => {
  const { engine } = startEngine();
  const waveform = engine.getWaveform();
  assert.ok(waveform instanceof Uint8Array);
  assert.equal(waveform.length, 2048);
  const frequency = engine.getFrequencyData();
  assert.ok(frequency instanceof Uint8Array);
  assert.ok(frequency.length > 0);
  const level = engine.getLevel();
  assert.ok(level > 0 && level <= 1, `Pegel ${level}`);
  engine.stop();
  assert.equal(engine.getWaveform(), null, "nach Stop kein Analyser");
});

test("start ohne Kontext wirft, Doppeltstart ersetzt den Graphen", () => {
  const engine = MachineDawAudio.createEngine();
  assert.throws(() => engine.start(null, MachineDaw.getSnapshot(MachineDaw.createDaw())));
  const { engine: running, context } = startEngine();
  const before = context.nodes.length;
  running.start(context, MachineDaw.getSnapshot(MachineDaw.createDaw()));
  assert.equal(running.getStatus().running, true);
  assert.ok(context.nodes.length > before, "neuer Graph nach Neustart");
  running.stop();
});

test("Routing: nur Kettenenden speisen den Master, Kabel hinter dem Kanalzug", () => {
  const { daw, engine, context } = startEngine();
  const snapshot = MachineDaw.getSnapshot(daw);
  const byType = (type) => snapshot.modules.find((m) => m.type === type).id;

  // Nach Rebuilds sind alte Nodes disconnected; den aktuellen Master-Gain
  // (der Gain, der den aktiven Kompressor speist) jeweils neu bestimmen.
  const currentMaster = () => {
    const comp = context.nodes.filter((n) => n.kind === "compressor" && !n.disconnected).pop();
    return context.nodes.filter((n) => !n.disconnected && n.connections.includes(comp)).pop();
  };
  const feeders = () => context.nodes.filter((n) => !n.disconnected && n.connections.includes(currentMaster()));

  // Default-Rack ist eine Serienkette osc->filter->drive->delay->output:
  // nur das Output-Modul (Kettenende) speist den Master, kein trockener
  // Parallel-Pfad mehr von osc/filter/drive/delay.
  assert.equal(feeders().length, 1, "nur ein Kettenende speist den Master");
  assert.equal(feeders()[0].kind, "stereoPanner", "der Panner des Output-Moduls");

  // Kabel werden hinter dem Kanalzug abgegriffen: die Kabelquelle ist ein
  // Panner, nicht der nackte Output-Bus.
  const filterNode = context.nodes.find((node) => node.kind === "biquadFilter");
  const filterInput = context.nodes.find((node) => node.kind === "gain" && node.connections.includes(filterNode));
  const cableSource = context.nodes.find((node) => node.connections.includes(filterInput));
  assert.equal(cableSource.kind, "stereoPanner", "Kabel kommt post-Panner");

  // Kabel delay->output kappen: delay wird zum Kettenende und speist nun
  // zusaetzlich den Master.
  MachineDaw.disconnect(daw, byType("delay"), byType("output"));
  engine.sync(MachineDaw.getSnapshot(daw));
  assert.equal(feeders().length, 2, "delay und output speisen als Kettenenden");

  // Alle Kabel kappen: jedes Nicht-LFO-Modul ist Kettenende.
  for (const connection of [...MachineDaw.getSnapshot(daw).connections]) {
    MachineDaw.disconnect(daw, connection.from, connection.to);
  }
  engine.sync(MachineDaw.getSnapshot(daw));
  assert.equal(feeders().length, 5, "osc/filter/drive/delay/output speisen, LFO nicht");
  engine.stop();
});
