const test = require("node:test");
const assert = require("node:assert/strict");
const Bass = require("../bass.js");
const BassAudio = require("../bass-audio.js");

// Kompakter Fake-AudioContext ohne createBuffer (Rausch-Pfade fallen weg).
class FakeParam {
  constructor(value) {
    this.value = value;
    this.events = [];
  }
  setValueAtTime(value, time) {
    this.events.push({ method: "set", value, time });
    this.value = value;
  }
  linearRampToValueAtTime(value, time) {
    this.events.push({ method: "lin", value, time });
  }
  exponentialRampToValueAtTime(value, time) {
    this.events.push({ method: "exp", value, time });
  }
}

function makeContext() {
  const nodes = [];
  const connectable = (kind, extra) => ({
    kind,
    connections: [],
    connect(target) { this.connections.push(target); },
    disconnect() { this.connections = []; },
    ...extra,
  });
  return {
    currentTime: 0,
    sampleRate: 44100,
    state: "running",
    nodes,
    destination: connectable("destination", {}),
    createOscillator() {
      const node = connectable("osc", {
        type: "sine",
        frequency: new FakeParam(440),
        started: [],
        stopped: [],
        start(time) { this.started.push(time); },
        stop(time) { this.stopped.push(time); },
      });
      nodes.push(node);
      return node;
    },
    createGain() {
      const node = connectable("gain", { gain: new FakeParam(1) });
      nodes.push(node);
      return node;
    },
    createBiquadFilter() {
      const node = connectable("filter", {
        type: "lowpass",
        frequency: new FakeParam(350),
        Q: new FakeParam(1),
        gain: new FakeParam(0),
      });
      nodes.push(node);
      return node;
    },
    createWaveShaper() {
      const node = connectable("shaper", { curve: null, oversample: "none" });
      nodes.push(node);
      return node;
    },
  };
}

function makeEngine() {
  const timers = { fn: null, cleared: [] };
  const engine = BassAudio.createEngine({
    setInterval: (fn) => { timers.fn = fn; return 1; },
    clearInterval: (id) => { timers.cleared.push(id); },
  });
  return { engine, timers };
}

const kind = (ctx, name) => ctx.nodes.filter((node) => node.kind === name);

test("start plant den ersten Schritt mit Oszillator, Filter und Gain", () => {
  const ctx = makeContext();
  const output = { kind: "output", connections: [] };
  const { engine } = makeEngine();
  const bass = Bass.createBass();
  engine.start(ctx, bass, output);

  assert.equal(engine.getStatus().running, true);
  const oscs = kind(ctx, "osc");
  assert.equal(oscs.length, 1, "Schritt 0 ist aktiv und wird geplant");
  const osc = oscs[0];
  assert.equal(osc.type, "sawtooth");
  assert.ok(Math.abs(osc.frequency.value - 55) < 1e-9, "A1 = 55 Hz");
  assert.deepEqual(osc.started, [0.06], "Start mit START_OFFSET");
  assert.deepEqual(osc.stopped, [0.06 + 0.15 * 0.9], "Stop nach Gate 0,9 einer 16tel bei 100 BPM");

  const filter = kind(ctx, "filter")[0];
  assert.equal(filter.type, "lowpass");
  assert.ok(Math.abs(filter.Q.value - 5) < 1e-9, "Q = 0,5 + 0,3 * 15");
  assert.ok(osc.connections.includes(filter), "Oszillator -> Filter");
  const gain = kind(ctx, "gain")[0];
  assert.ok(filter.connections.includes(gain), "Filter -> Gain");
  assert.ok(gain.connections.includes(output), "Gain -> Mixer-Ausgang");
});

test("inaktive Schritte erzeugen keinen Ton", () => {
  const ctx = makeContext();
  const { engine } = makeEngine();
  engine.start(ctx, Bass.clearBass(Bass.createBass()), ctx.destination);
  assert.equal(kind(ctx, "osc").length, 0);
  assert.equal(engine.getStatus().running, true, "Scheduler laeuft trotzdem");
});

test("Akzent oeffnet das Filter und hebt den Gain-Peak", () => {
  const ctx = makeContext();
  const { engine } = makeEngine();
  const bass = Bass.clearBass(Bass.createBass());
  bass.steps[0] = { on: true, note: 0, accent: true };
  engine.start(ctx, bass, ctx.destination);

  const filter = kind(ctx, "filter")[0];
  // Akzent: Basis 500 * 2,5 = 1250, Filter-Huelle 0,3 oeffnet auf 1250 * 2,8 = 3500.
  // Gate 0,9: Notenlaenge 0,135 s, Rampe auf 0,8 * 0,135 = 0,108 s.
  assert.deepEqual(filter.frequency.events[0], { method: "set", value: 3500, time: 0.06 });
  const ramp = filter.frequency.events[1];
  assert.equal(ramp.method, "exp");
  assert.equal(ramp.value, 1250);
  assert.ok(Math.abs(ramp.time - (0.06 + 0.108)) < 1e-9, "Rampe nach 0,8 der Gate-Laenge");
  const gain = kind(ctx, "gain")[0];
  const peak = gain.gain.events.find((event) => event.method === "lin");
  assert.equal(peak.value, 0.9, "Akzent-Peak 0,9 statt 0,55");
});

test("Scheduler plant bei fortschreitender Zeit weitere Schritte", () => {
  const ctx = makeContext();
  const { engine, timers } = makeEngine();
  engine.start(ctx, Bass.createBass(), ctx.destination);
  assert.equal(kind(ctx, "osc").length, 1);

  ctx.currentTime = 1;
  timers.fn();
  // Schritte 3 und 6 der Standard-Line liegen im neuen Horizont.
  assert.equal(kind(ctx, "osc").length, 3);
  assert.equal(engine.getStatus().currentStep, 8);
});

test("update aendert Tempo und stop räumt den Timer ab", () => {
  const ctx = makeContext();
  const { engine, timers } = makeEngine();
  engine.start(ctx, Bass.createBass(), ctx.destination);
  assert.ok(Math.abs(engine.stepDuration() - 0.15) < 1e-9);

  engine.update(Bass.setParam(Bass.createBass(), "tempo", 120));
  assert.ok(Math.abs(engine.stepDuration() - 0.125) < 1e-9);
  assert.equal(engine.getStatus().tempo, 120);

  engine.stop();
  assert.deepEqual(timers.cleared, [1]);
  assert.equal(engine.getStatus().running, false);
});

test("Rechteck-Wellenform wird an den Oszillator gereicht", () => {
  const ctx = makeContext();
  const { engine } = makeEngine();
  const bass = Bass.setParam(Bass.createBass(), "waveform", "square");
  engine.start(ctx, bass, ctx.destination);
  assert.equal(kind(ctx, "osc")[0].type, "square");
});

test("klangdesign: sub-oktave, glide, drive und variable spurlaenge", () => {
  const ctx = makeContext();
  const { engine } = makeEngine();
  let bass = Bass.clearBass(Bass.createBass());
  bass.steps[0] = { on: true, note: 0, accent: false };
  bass = Bass.setParam(bass, "sub", 0.6);
  bass = Bass.setParam(bass, "drive", 0.7);
  bass = Bass.setParam(bass, "waveform", "square");
  engine.start(ctx, bass, ctx.destination);
  const oscs = kind(ctx, "osc");
  assert.equal(oscs.length, 2, "Haupt- plus Sub-Oszillator");
  assert.equal(oscs[0].type, "square", "Wellenform wird gemappt");
  assert.equal(oscs[1].type, "sine");
  assert.ok(Math.abs(oscs[1].frequency.value - 27.5) < 1e-9, "Sub eine Oktave tiefer");
  const shaper = kind(ctx, "shaper")[0];
  assert.ok(shaper && shaper.curve instanceof Float32Array, "Drive-Kurve gesetzt");
  engine.stop();

  // Glide: zweiter Ton rutscht von der ersten Frequenz.
  const ctx2 = makeContext();
  const { engine: engine2 } = makeEngine();
  let bass2 = Bass.clearBass(Bass.createBass());
  bass2.steps[0] = { on: true, note: 0, accent: false };
  bass2.steps[1] = { on: true, note: 7, accent: false };
  bass2 = Bass.setParam(bass2, "glide", 0.1);
  engine2.start(ctx2, bass2, ctx2.destination);
  ctx2.currentTime = 0.2;
  engine2._schedule();
  const glideOsc = kind(ctx2, "osc")[1];
  const events = glideOsc.frequency.events;
  assert.equal(events[0].method, "set");
  assert.ok(Math.abs(events[0].value - 55) < 1e-9, "Glide startet bei alter Frequenz");
  assert.equal(events[1].method, "exp");
  assert.ok(events[1].value > 55, "Glide ziel hoeher");

  // Variable Laenge: 32 Schritte loopen ueber steps.length.
  const ctx3 = makeContext();
  const { engine: engine3, timers } = makeEngine();
  let bass3 = Bass.resizeBass(Bass.clearBass(Bass.createBass()), 32);
  bass3.steps[31] = { on: true, note: 0, accent: false };
  engine3.start(ctx3, bass3, ctx3.destination);
  assert.equal(engine3.getStatus().steps, 32);
  ctx3.currentTime = 31 * 0.15 + 0.05;
  timers.fn();
  assert.ok(kind(ctx3, "osc").length >= 1, "Schritt 31 wird geplant");
  engine3.stop();
});

test("startStep: folgende Spur startet phasengleich zur Beat-Position", () => {
  const ctx = makeContext();
  const { engine } = makeEngine();
  const bass = Bass.createBass();
  // Start an Position 5: Schritt 5 ist in der Standard-Line stumm und wird
  // beim sofortigen Schedule-Durchlauf verarbeitet (Index rueckt auf 6 vor).
  engine.start(ctx, bass, ctx.destination, 5);
  assert.equal(engine.getStatus().currentStep, 6, "Offset 5 verarbeitet, naechster Schritt 6");
  assert.equal(kind(ctx, "osc").length, 0, "Schritt 5 ist stumm");
  ctx.currentTime = 0.2;
  engine._schedule();
  assert.equal(kind(ctx, "osc").length, 1, "Schritt 6 wird geplant");
  engine.stop();

  // Offset ausserhalb der Laenge wird zyklisch gebrochen: 19 mod 16 = 3,
  // Schritt 3 der Standard-Line ist aktiv.
  const ctx2 = makeContext();
  const { engine: engine2 } = makeEngine();
  engine2.start(ctx2, bass, ctx2.destination, 19);
  assert.equal(kind(ctx2, "osc").length, 1, "Schritt 3 (19 mod 16) wird geplant");
  assert.equal(engine2.getStatus().currentStep, 4);
  engine2.stop();

  // Ohne Offset wie gehabt bei 0.
  const ctx3 = makeContext();
  const { engine: engine3 } = makeEngine();
  engine3.start(ctx3, bass, ctx3.destination);
  assert.equal(engine3.getStatus().currentStep, 1, "Schritt 0 verarbeitet, naechster 1");
  engine3.stop();
});
