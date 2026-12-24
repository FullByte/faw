const test = require("node:test");
const assert = require("node:assert/strict");
const Fx = require("../fx.js");
const FxAudio = require("../fx-audio.js");

// Kompakter Fake-AudioContext OHNE createBuffer: Rausch-Pfade muessen
// auf Oszillator-Fallbacks zurueckfallen.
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
  };
}

const kind = (ctx, name) => ctx.nodes.filter((node) => node.kind === name);

test("Impact synthetisiert einen Pitch-Absturz in den Ausgang", () => {
  const ctx = makeContext();
  const output = { kind: "output", connections: [] };
  const engine = FxAudio.createEngine({ random: () => 0.5 });
  const played = engine.trigger(ctx, Fx.createFx(), "impact", output);

  assert.equal(played, true);
  const osc = kind(ctx, "osc")[0];
  assert.equal(osc.type, "sine");
  assert.deepEqual(osc.frequency.events[0], { method: "set", value: 150, time: 0 });
  assert.deepEqual(osc.frequency.events[1], { method: "exp", value: 40, time: 0.8 });
  assert.deepEqual(osc.stopped, [0.8], "Dauer aus den Pad-Parametern");
  const gain = kind(ctx, "gain")[0];
  assert.ok(gain.connections.includes(output), "Gain haengt am Mixer-Ausgang");
});

test("unbekannte Effekte und fehlende Kontexte loesen nichts aus", () => {
  const ctx = makeContext();
  const engine = FxAudio.createEngine();
  assert.equal(engine.trigger(ctx, Fx.createFx(), "gibts-nicht", ctx.destination), false);
  assert.equal(engine.trigger(null, Fx.createFx(), "zap", ctx.destination), false);
  assert.equal(ctx.nodes.length, 0);
});

test("Riser faellt ohne Rausch-Puffer auf einen Oszillator-Sweep zurueck", () => {
  const ctx = makeContext();
  const engine = FxAudio.createEngine({ random: () => 0.5 });
  assert.equal(engine.trigger(ctx, Fx.createFx(), "riser", ctx.destination), true);
  const osc = kind(ctx, "osc")[0];
  assert.ok(osc, "Fallback-Oszillator vorhanden");
  assert.equal(osc.type, "sawtooth");
  assert.deepEqual(osc.frequency.events[0], { method: "set", value: 110, time: 0 });
  const ramp = osc.frequency.events.find((event) => event.method === "exp");
  assert.ok(ramp.value > 110, "Frequenz steigt beim Riser");
  assert.deepEqual(osc.stopped, [2], "Standard-Dauer 2 s");
});

test("Glitch erzeugt mehrere kurze Bleeps", () => {
  const ctx = makeContext();
  const engine = FxAudio.createEngine({ random: () => 0.5 });
  engine.trigger(ctx, Fx.createFx(), "glitch", ctx.destination);
  // bleeps = 3 + floor(0,5 * 3) = 4.
  assert.equal(kind(ctx, "osc").length, 4);
  assert.ok(kind(ctx, "osc").every((osc) => osc.type === "square"));
});

test("Pad-Parameter steuern Dauer und Intensitaet", () => {
  const ctx = makeContext();
  const engine = FxAudio.createEngine({ random: () => 0.5 });
  let fx = Fx.createFx();
  fx = Fx.setParam(fx, "zap", "duration", 0.1);
  fx = Fx.setParam(fx, "zap", "intensity", 0.2);
  engine.trigger(ctx, fx, "zap", ctx.destination);

  const osc = kind(ctx, "osc")[0];
  assert.deepEqual(osc.stopped, [0.1], "gekuerzte Dauer wird übernommen");
  const gain = kind(ctx, "gain")[0];
  const peak = gain.gain.events.find((event) => event.method === "lin");
  assert.ok(Math.abs(peak.value - (0.1 + 0.2 * 0.4)) < 1e-9, "Peak skaliert mit Intensitaet");
});

test("Zap begrennt die Dauer auf 0,4 Sekunden", () => {
  const ctx = makeContext();
  const engine = FxAudio.createEngine({ random: () => 0.5 });
  const fx = Fx.setParam(Fx.createFx(), "zap", "duration", 5);
  engine.trigger(ctx, fx, "zap", ctx.destination);
  assert.deepEqual(kind(ctx, "osc")[0].stopped, [0.4]);
});
