const test = require("node:test");
const assert = require("node:assert/strict");
const Melody = require("../melody.js");
const MelodyAudio = require("../melody-audio.js");

// Fake Web Audio API (Spiegel von tests/bass-audio.test.js)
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

function connectable(kind, extra) {
  return {
    kind,
    connections: [],
    connect(target) { this.connections.push(target); return target; },
    disconnect() { this.connections = []; },
    ...extra,
  };
}

function makeContext() {
  const nodes = [];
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
      });
      nodes.push(node);
      return node;
    },
  };
}

function makeEngine() {
  const timers = { fn: null, cleared: [] };
  const engine = MelodyAudio.createEngine({
    setInterval: (fn) => { timers.fn = fn; return 1; },
    clearInterval: (id) => { timers.cleared.push(id); },
  });
  return { engine, timers };
}

function kind(ctx, name) {
  return ctx.nodes.filter((node) => node.kind === name);
}

test("start plant aktive schritte beider spuren", () => {
  const ctx = makeContext();
  const { engine } = makeEngine();
  const melody = Melody.createMelody();
  engine.start(ctx, melody, ctx.destination);
  assert.equal(engine.getStatus().running, true);
  // Schritt 0: Spur 1 hat eine Note, Spur 2 nicht.
  const oscs = kind(ctx, "osc");
  assert.equal(oscs.length, 1, "nur Spur 1 spielt auf Schritt 0");
  assert.equal(oscs[0].type, "triangle", "Wellenform der Spur");
  assert.ok(Math.abs(oscs[0].frequency.value - Melody.midiToFrequency(60)) < 1e-9, "C4");
  assert.deepEqual(oscs[0].started, [0.06]);
  assert.equal(engine.getStatus().steps, 16);
  assert.equal(engine.getStatus().tracks, 2);
  engine.stop();
  assert.equal(engine.getStatus().running, false);
});

test("mute und inaktive schritte erzeugen keinen ton", () => {
  const ctx = makeContext();
  const { engine } = makeEngine();
  let melody = Melody.clearTrack(Melody.createMelody(), 0);
  melody = Melody.clearTrack(melody, 1);
  engine.start(ctx, melody, ctx.destination);
  assert.equal(kind(ctx, "osc").length, 0, "alles leer -> still");
  engine.stop();

  const ctx2 = makeContext();
  const { engine: engine2 } = makeEngine();
  let muted = Melody.createMelody();
  muted = Melody.setTrackParam(muted, 0, "muted", true);
  muted = Melody.setTrackParam(muted, 1, "muted", true);
  engine2.start(ctx2, muted, ctx2.destination);
  assert.equal(kind(ctx2, "osc").length, 0, "beide Spuren stumm");
  engine2.stop();
});

test("scheduler looft ueber die spurlaenge und plant weitere schritte", () => {
  const ctx = makeContext();
  const { engine, timers } = makeEngine();
  let melody = Melody.resizeMelody(Melody.createMelody(), 32);
  melody = Melody.clearTrack(melody, 0);
  melody = Melody.clearTrack(melody, 1);
  melody = Melody.setStepNote(melody, 1, 31, 12);
  engine.start(ctx, melody, ctx.destination);
  assert.equal(engine.getStatus().steps, 32);
  assert.equal(kind(ctx, "osc").length, 0, "Schritt 0 leer");
  // Tempo 100 -> 0,15 s pro Schritt; Schritt 31 bei 0,06 + 31*0,15.
  ctx.currentTime = 31 * 0.15;
  timers.fn();
  const oscs = kind(ctx, "osc");
  assert.equal(oscs.length, 1, "Schritt 31 wird geplant");
  assert.ok(Math.abs(oscs[0].started[0] - (0.06 + 31 * 0.15)) < 1e-9);
  engine.stop();
});

test("akzent oeffnet filter und hebt den peak, gain der spur skaliert", () => {
  const ctx = makeContext();
  const { engine } = makeEngine();
  let melody = Melody.clearTrack(Melody.createMelody(), 0);
  melody = Melody.clearTrack(melody, 1);
  melody = Melody.setStepNote(melody, 0, 0, 0);
  melody = Melody.toggleAccent(melody, 0, 0);
  melody = Melody.setTrackParam(melody, 0, "gain", 0.5);
  engine.start(ctx, melody, ctx.destination);
  const filter = kind(ctx, "filter")[0];
  assert.equal(filter.frequency.events[0].value, 5200, "Akzent oeffnet das Filter");
  const gain = kind(ctx, "gain")[0];
  const peak = gain.gain.events.find((event) => event.method === "lin");
  assert.ok(Math.abs(peak.value - 0.25) < 1e-9, "0,5 Akzent-Peak * 0,5 Spur-Gain");
  engine.stop();
});

test("update uebernimmt melodie und tempo", () => {
  const ctx = makeContext();
  const { engine } = makeEngine();
  engine.start(ctx, Melody.createMelody(), ctx.destination);
  const faster = Melody.setTempo(Melody.createMelody(), 140);
  engine.update(faster);
  assert.equal(engine.getStatus().tempo, 140);
  assert.ok(Math.abs(engine.stepDuration() - 60 / 140 / 4) < 1e-12);
  engine.stop();
});

test("startStep: Melodie startet phasengleich zur Beat-Position", () => {
  const ctx = makeContext();
  const { engine } = makeEngine();
  const melody = Melody.createMelody();
  // Offset 4: Schritt 4 der Standard-Phrase ist aktiv (G4) und wird beim
  // sofortigen Schedule-Durchlauf geplant.
  engine.start(ctx, melody, ctx.destination, 4);
  const oscs = kind(ctx, "osc");
  // Schritt 4 ist auf beiden Standard-Spuren belegt (Melodie 1: G4, Melodie 2: C5).
  assert.equal(oscs.length, 2, "Schritt 4 wird auf beiden Spuren geplant");
  assert.ok(Math.abs(oscs[0].frequency.value - Melody.midiToFrequency(67)) < 1e-9, "Melodie 1: G4");
  assert.ok(Math.abs(oscs[1].frequency.value - Melody.midiToFrequency(72)) < 1e-9, "Melodie 2: C5");
  assert.equal(engine.getStatus().currentStep, 5, "naechster Schritt nach dem Offset");
  engine.stop();

  // Offset wird zyklisch gebrochen: 20 mod 16 = 4, gleiches Ergebnis.
  const ctx2 = makeContext();
  const { engine: engine2 } = makeEngine();
  engine2.start(ctx2, melody, ctx2.destination, 20);
  assert.equal(kind(ctx2, "osc").length, 2, "20 mod 16 = 4 wird geplant");
  assert.equal(engine2.getStatus().currentStep, 5);
  engine2.stop();
});

test("modulation: LFO haengt am Stimm-Filter, Trigger oeffnet die Filter-Huelle", () => {
  const ctx = makeContext();
  const { engine } = makeEngine();
  const mod = {
    lfo: { on: true, wave: "triangle", rate: 1, sync: 0, depth: 0.5, target: "cutoff" },
    trigger: { on: true, target: "cutoff", depth: 0.5, decay: 2 },
  };
  engine.start(ctx, Melody.createMelody(), ctx.destination, 0, () => mod);
  const state = engine._state;
  // LFO: Dreieck, 1 Hz, Tiefe 0.5 * 3000 Hz.
  assert.ok(state.lfo, "LFO-Oszillator angelegt");
  assert.equal(state.lfo.type, "triangle");
  assert.ok(Math.abs(state.lfo.frequency.value - 1) < 1e-9, "Rate 1 Hz");
  assert.ok(Math.abs(state.lfoDepth.gain.value - 1500) < 1e-9, "Tiefe 1500 Hz");
  // Schritt 0 ist akzentuiert: Basis 5200 * (1 + 0.5*3) = 13000.
  const filters = kind(ctx, "filter");
  assert.equal(filters.length, 1, "eine Stimme auf Schritt 0");
  const firstSet = filters[0].frequency.events.find((event) => event.method === "set");
  assert.ok(Math.abs(firstSet.value - 13000) < 1e-9, `Trigger-Peak ${firstSet.value}`);
  // Decay 2 s schlaegt die Standard-Huelle (0.7 * 0.135 s): Rampe bei 0.06 + 2.
  const ramp = filters[0].frequency.events.find((event) => event.method === "exp");
  assert.ok(Math.abs(ramp.time - 2.06) < 1e-9, `Decay-Ende ${ramp.time}`);
  // LFO-Tiefe ist mit dem Stimm-Filter verbunden.
  assert.ok(state.lfoDepth.connections.includes(filters[0].frequency), "LFO -> Stimm-Filter");
  engine.stop();
  assert.equal(state.lfo, null, "LFO aufgeraeumt");
});

test("akkorde: mehrere noten pro schritt erzeugen mehrere stimmen", () => {
  const ctx = makeContext();
  const { engine } = makeEngine();
  let melody = Melody.clearTrack(Melody.createMelody(), 0);
  melody = Melody.clearTrack(melody, 1);
  melody = Melody.toggleNote(melody, 0, 0, 0);
  melody = Melody.toggleNote(melody, 0, 0, 4);
  melody = Melody.toggleNote(melody, 0, 0, 7);
  engine.start(ctx, melody, ctx.destination);
  const oscs = kind(ctx, "osc");
  assert.equal(oscs.length, 3, "Drei-Stimm-Akkord auf Schritt 0");
  const freqs = oscs.map((osc) => osc.frequency.value).sort((a, b) => a - b);
  assert.ok(Math.abs(freqs[0] - Melody.midiToFrequency(60)) < 1e-9, "C4");
  assert.ok(Math.abs(freqs[1] - Melody.midiToFrequency(64)) < 1e-9, "E4");
  assert.ok(Math.abs(freqs[2] - Melody.midiToFrequency(67)) < 1e-9, "G4");
  engine.stop();
});

test("velocity skaliert den peak, notenlaenge verlaengert die stimme", () => {
  // Velocity 0.5: Peak = 0,3 (Basis) * 0,8 (Spur-Gain Default) * 0,5
  const ctx = makeContext();
  const { engine } = makeEngine();
  let melody = Melody.clearTrack(Melody.createMelody(), 0);
  melody = Melody.clearTrack(melody, 1);
  melody = Melody.setStepNote(melody, 0, 0, 0);
  melody = Melody.setStepVelocity(melody, 0, 0, 0.5);
  engine.start(ctx, melody, ctx.destination);
  const gain = kind(ctx, "gain")[0];
  const peak = gain.gain.events.find((event) => event.method === "lin");
  assert.ok(Math.abs(peak.value - 0.12) < 1e-9, `Peak ${peak.value}`);
  engine.stop();

  // Laenge 4 vs. Default 1: Stop-Intervall verhaelt sich 4:1
  const spanFor = (length) => {
    const localCtx = makeContext();
    const { engine: localEngine } = makeEngine();
    let local = Melody.clearTrack(Melody.createMelody(), 0);
    local = Melody.clearTrack(local, 1);
    local = Melody.setStepNote(local, 0, 0, 0);
    if (length !== 1) {
      local = Melody.setStepLength(local, 0, 0, length);
    }
    localEngine.start(localCtx, local, localCtx.destination);
    const osc = kind(localCtx, "osc")[0];
    const span = osc.stopped[0] - osc.started[0];
    localEngine.stop();
    return span;
  };
  const single = spanFor(1);
  const quadruple = spanFor(4);
  assert.ok(Math.abs(quadruple / single - 4) < 1e-9, `Verhaeltnis ${quadruple / single}`);
});

test("trigger-modus: scheduler meldet noten an callback statt eigener stimmen", () => {
  const ctx = makeContext();
  const { engine } = makeEngine();
  let melody = Melody.clearTrack(Melody.createMelody(), 0);
  melody = Melody.clearTrack(melody, 1);
  melody = Melody.setStepNote(melody, 0, 0, 0);
  melody = Melody.toggleNote(melody, 0, 0, 4); // Akkord
  melody = Melody.setStepVelocity(melody, 0, 0, 0.5);
  melody = Melody.setStepLength(melody, 0, 0, 2);
  const calls = [];
  engine.start(ctx, melody, ctx.destination, 0, null, (note) => calls.push(note));

  assert.equal(calls.length, 2, "zwei Noten (Akkord)");
  assert.deepEqual(calls.map((call) => call.midi).sort((a, b) => a - b), [60, 64], "midi mit Basis C4");
  // velocity = 0,65 (kein Akzent) * 0,5 (Step) * 0,8 (Spur-Gain) = 0,26
  assert.ok(calls.every((call) => Math.abs(call.velocity - 0.26) < 1e-9), `velocity ${calls[0].velocity}`);
  const expected = Math.max(0.05, engine.stepDuration() * 0.9 * 2);
  assert.ok(Math.abs(calls[0].duration - expected) < 1e-9, "Dauer mit Laenge 2");
  assert.equal(typeof calls[0].time, "number", "geplanter Zeitpunkt mitgereicht");
  assert.equal(kind(ctx, "osc").length, 0, "keine eigenen Stimmen im Trigger-Modus");
  engine.stop();
});
