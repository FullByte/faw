const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const MachineAudio = require("../machine-audio.js");

const ENGINE_PATH = path.join(__dirname, "..", "machine-audio.js");

// ---------------------------------------------------------------------------
// Fake Web Audio API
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
    this.closed = false;
    this.nodes = [];
    this.buffers = [];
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
    node.detune = new FakeParam(0);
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
    node.maxDelay = maxDelay;
    return node;
  }
  createDynamicsCompressor() {
    const node = this._register(new FakeNode(this, "compressor"));
    node.threshold = new FakeParam(-24);
    node.knee = new FakeParam(30);
    node.ratio = new FakeParam(12);
    node.attack = new FakeParam(0.003);
    node.release = new FakeParam(0.25);
    return node;
  }
  createAnalyser() {
    const node = this._register(new FakeNode(this, "analyser"));
    node.fftSize = 1024; // engine is expected to override this with 2048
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
    const buffer = new FakeBuffer(numberOfChannels, length, sampleRate);
    this.buffers.push(buffer);
    return buffer;
  }
  close() {
    this.closed = true;
    this.state = "closed";
    return Promise.resolve();
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeTimers() {
  const timers = new Map();
  let nextId = 1;
  return {
    setInterval: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearInterval: (id) => {
      timers.delete(id);
    },
    tickAll: () => {
      for (const timer of Array.from(timers.values())) timer.fn();
    },
    count: () => timers.size,
    intervals: () => Array.from(timers.values()).map((t) => t.ms),
  };
}

function makeRandom(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function defaultWorkflow(overrides) {
  const steps = new Array(16).fill(0);
  steps[0] = 1;
  steps[4] = 0.5;
  steps[8] = 1;
  steps[12] = 0.5;
  return Object.assign(
    {
      tempo: 120,
      loopLength: 16,
      steps,
      lfoRate: 2,
      lfoDepth: 0.5,
      filterFrequency: 800,
      delayTime: 0.3,
      feedback: 0.4,
      distortion: 0.6,
      pan: 0.25,
    },
    overrides
  );
}

function createHarness(options, workflow) {
  const ctx = new FakeAudioContext();
  const timers = makeTimers();
  const engine = MachineAudio.createEngine(
    Object.assign(
      {
        random: makeRandom(42),
        setInterval: timers.setInterval,
        clearInterval: timers.clearInterval,
      },
      options
    )
  );
  engine.start(ctx, workflow || defaultWorkflow());
  return { engine, ctx, timers };
}

function nodesOfKind(ctx, kind) {
  return ctx.nodes.filter((n) => n.kind === kind);
}

function firstSource(ctx) {
  return nodesOfKind(ctx, "bufferSource")[0];
}

function graphOf(ctx) {
  const source = firstSource(ctx);
  const sourceGain = source.connections[0];
  const filter = sourceGain.connections[0];
  const shaper = filter.connections[0];
  const panner = shaper.connections[0];
  const dry = panner.connections[0];
  const master = dry.connections[0];
  const delay = filter.connections[1];
  const wet = delay.connections[0];
  const feedbackGain = delay.connections[1];
  const compressor = master.connections[0];
  const analyser = compressor.connections[0];
  const lfo = nodesOfKind(ctx, "oscillator")[0];
  const lfoFilterDepth = lfo.connections[0];
  const lfoPanDepth = lfo.connections[1];
  return {
    source, sourceGain, filter, shaper, panner, dry, master,
    delay, wet, feedbackGain, compressor, analyser,
    lfo, lfoFilterDepth, lfoPanDepth,
  };
}

function approx(actual, expected, message, tolerance = 1e-9) {
  assert.ok(
    Math.abs(actual - expected) < tolerance,
    `${message || "value"}: expected ~${expected}, got ${actual}`
  );
}

function findEvent(events, type, time) {
  return events.find((e) => e.type === type && Math.abs(e.time - time) < 1e-9);
}

function loadInSandbox(sandbox) {
  const code = fs.readFileSync(ENGINE_PATH, "utf8");
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  return sandbox.window.MachineAudio;
}

// ---------------------------------------------------------------------------
// Module format
// ---------------------------------------------------------------------------

test("UMD module exposes createEngine via module.exports", () => {
  assert.equal(typeof MachineAudio.createEngine, "function");
  const engine = MachineAudio.createEngine({
    random: () => 0.5,
    setInterval: () => 1,
    clearInterval: () => {},
  });
  for (const method of ["start", "stop", "update", "setInput", "getWaveform", "getStatus"]) {
    assert.equal(typeof engine[method], "function", `engine.${method}`);
  }
});

test("UMD build exposes window.MachineAudio when module is unavailable", () => {
  const global = loadInSandbox({ window: {}, Math });
  assert.equal(typeof global, "object");
  assert.equal(typeof global.createEngine, "function");
});

// ---------------------------------------------------------------------------
// Graph construction
// ---------------------------------------------------------------------------

test("start builds the full audio graph", () => {
  const { engine, ctx } = createHarness();
  const g = graphOf(ctx);

  // Looping noise source
  assert.equal(g.source.kind, "bufferSource");
  assert.equal(g.source.loop, true);
  assert.ok(g.source.buffer, "noise buffer assigned");
  assert.equal(g.source.startCalls.length, 1);

  // Node kinds along the chains
  assert.equal(g.sourceGain.kind, "gain");
  assert.equal(g.filter.kind, "biquadFilter");
  assert.equal(g.filter.type, "bandpass");
  assert.equal(g.shaper.kind, "waveShaper");
  assert.equal(g.panner.kind, "stereoPanner");
  assert.equal(g.dry.kind, "gain");
  assert.equal(g.master.kind, "gain");
  assert.equal(g.delay.kind, "delay");
  assert.equal(g.wet.kind, "gain");
  assert.equal(g.feedbackGain.kind, "gain");
  assert.equal(g.compressor.kind, "compressor");
  assert.equal(g.analyser.kind, "analyser");

  // Main chain reaches the destination through compressor and analyser
  assert.equal(g.analyser.connections[0], ctx.destination);

  // Parallel wet path and feedback loop
  assert.equal(g.wet.connections[0], g.master);
  assert.equal(g.feedbackGain.connections[0], g.delay);

  // LFO modulates filter frequency and stereo pan
  assert.equal(g.lfo.kind, "oscillator");
  assert.equal(g.lfo.startCalls.length, 1);
  assert.equal(g.lfoFilterDepth.connections[0], g.filter.frequency);
  assert.equal(g.lfoPanDepth.connections[0], g.panner.pan);

  // Initial parameter values come from the workflow
  assert.equal(g.filter.frequency.value, 800);
  assert.equal(g.delay.delayTime.value, 0.3);
  assert.equal(g.feedbackGain.gain.value, 0.4);
  assert.equal(g.panner.pan.value, 0.25);
  assert.equal(g.lfo.frequency.value, 2);
  assert.equal(g.lfoFilterDepth.gain.value, 400); // lfoDepth * filterFrequency
  assert.equal(g.lfoPanDepth.gain.value, 0.25);   // lfoDepth * 0.5
  assert.equal(g.dry.gain.value, 0.8);
  assert.equal(g.wet.gain.value, 0.5);
  assert.ok(g.shaper.curve instanceof Float32Array); // distortion 0.6

  assert.equal(engine.getStatus().running, true);
});

test("noise buffer is two seconds of random values from the injected random source", () => {
  const ctx = new FakeAudioContext();
  const timers = makeTimers();
  const engine = MachineAudio.createEngine({
    random: makeRandom(42),
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
  });
  engine.start(ctx, defaultWorkflow());

  assert.equal(ctx.buffers.length, 1);
  const buffer = ctx.buffers[0];
  assert.equal(buffer.numberOfChannels, 1);
  assert.equal(buffer.length, ctx.sampleRate * 2);
  assert.equal(buffer.sampleRate, ctx.sampleRate);

  const data = buffer.getChannelData(0);
  const expected = makeRandom(42);
  for (let i = 0; i < 16; i++) {
    assert.equal(data[i], Math.fround(expected() * 2 - 1), `sample ${i}`);
  }
  assert.ok(data.some((v) => v !== 0), "buffer is not silent");
});

test("default random produces a varied noise buffer in Node", () => {
  const ctx = new FakeAudioContext();
  const timers = makeTimers();
  const engine = MachineAudio.createEngine({
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
  });
  engine.start(ctx, { steps: [1, 0, 0, 0] });
  const data = ctx.buffers[0].getChannelData(0);
  assert.ok(data.some((v) => v !== 0));
  assert.ok(data.every((v) => v >= -1 && v < 1));
});

test("default random uses crypto.getRandomValues when available", () => {
  let cryptoCalls = 0;
  const global = loadInSandbox({
    window: {},
    Math,
    crypto: {
      getRandomValues: (arr) => {
        cryptoCalls++;
        for (let i = 0; i < arr.length; i++) arr[i] = i + 1;
        return arr;
      },
    },
  });
  const ctx = new FakeAudioContext();
  const engine = global.createEngine({ setInterval: () => 1, clearInterval: () => {} });
  engine.start(ctx, { steps: [1, 0, 0, 0] });
  assert.ok(cryptoCalls > 0, "crypto.getRandomValues was used");
  const data = ctx.buffers[0].getChannelData(0);
  approx(data[0], (1 / 4294967296) * 2 - 1, "first noise sample", 1e-6);
});

test("default random falls back to Math.random when crypto is unavailable", () => {
  let mathRandomCalls = 0;
  const fakeMath = Object.create(Math);
  fakeMath.random = () => {
    mathRandomCalls++;
    return 0.25;
  };
  const global = loadInSandbox({ window: {}, Math: fakeMath });
  const ctx = new FakeAudioContext();
  const engine = global.createEngine({ setInterval: () => 1, clearInterval: () => {} });
  engine.start(ctx, { steps: [1, 0, 0, 0] });
  assert.ok(mathRandomCalls > 0, "Math.random fallback was used");
  const data = ctx.buffers[0].getChannelData(0);
  assert.equal(data[0], Math.fround(0.25 * 2 - 1));
});

test("falls back gracefully when StereoPannerNode is unavailable", () => {
  const ctx = new FakeAudioContext();
  ctx.createStereoPanner = undefined;
  const timers = makeTimers();
  const engine = MachineAudio.createEngine({
    random: () => 0.5,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
  });
  engine.start(ctx, defaultWorkflow());

  const source = firstSource(ctx);
  const shaper = source.connections[0].connections[0].connections[0];
  const panner = shaper.connections[0];
  assert.equal(panner.kind, "gain", "gain node used as panner fallback");

  const filter = source.connections[0].connections[0];
  const lfo = nodesOfKind(ctx, "oscillator")[0];
  assert.equal(lfo.connections.length, 1, "only filter modulation is connected");
  assert.equal(lfo.connections[0].kind, "gain");
  assert.equal(lfo.connections[0].connections[0], filter.frequency);
  assert.equal(engine.getStatus().running, true);
});

test("start throws without an AudioContext", () => {
  const engine = MachineAudio.createEngine({
    random: () => 0.5,
    setInterval: () => 1,
    clearInterval: () => {},
  });
  assert.throws(() => engine.start(null, {}), /AudioContext/);
  assert.throws(() => engine.start(undefined, {}), /AudioContext/);
});

// ---------------------------------------------------------------------------
// Scheduler
// ---------------------------------------------------------------------------

test("scheduler runs on a 25 ms interval and schedules 16th-note bursts with envelopes", () => {
  const ctx = new FakeAudioContext();
  const timers = makeTimers();
  const engine = MachineAudio.createEngine({
    random: () => 0.5,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
  });
  const steps = new Array(16).fill(0);
  steps[0] = 1;
  steps[1] = 0.5;
  engine.start(ctx, { tempo: 120, loopLength: 16, steps });

  assert.deepEqual(timers.intervals(), [25]);

  const sourceGain = firstSource(ctx).connections[0];
  const events = sourceGain.gain.events;
  const attackOffset = 0.125 / 16;   // stepDur / 16 at 120 bpm
  const releaseOffset = 0.125 * 0.75; // stepDur * 0.75

  // At currentTime 0 only step 0 (t = 0.0625) is inside the 0.12 s lookahead.
  const start0 = findEvent(events, "setValueAtTime", 0.0625);
  assert.ok(start0, "step 0 scheduled at 0.0625");
  assert.equal(start0.value, 0);
  const peak0 = findEvent(events, "linearRampToValueAtTime", 0.0625 + attackOffset);
  assert.ok(peak0, "attack ramp scheduled");
  approx(peak0.value, 1, "step 0 peak equals velocity");
  const release0 = findEvent(events, "linearRampToValueAtTime", 0.0625 + releaseOffset);
  assert.ok(release0, "release ramp scheduled");
  assert.equal(release0.value, 0);
  assert.ok(!findEvent(events, "setValueAtTime", 0.1875), "nothing beyond the lookahead yet");

  // Advancing time brings step 1 (velocity 0.5) into the horizon.
  ctx.currentTime = 0.25;
  timers.tickAll();
  const start1 = findEvent(events, "setValueAtTime", 0.1875);
  assert.ok(start1, "step 1 scheduled at 0.1875");
  const peak1 = findEvent(events, "linearRampToValueAtTime", 0.1875 + attackOffset);
  approx(peak1.value, 0.5, "step 1 peak scales with velocity");

  // Zero-velocity steps never produce envelopes.
  ctx.currentTime = 0.5;
  timers.tickAll();
  assert.ok(!findEvent(events, "setValueAtTime", 0.3125));
  assert.ok(!findEvent(events, "setValueAtTime", 0.4375));
  assert.ok(!findEvent(events, "setValueAtTime", 0.5625));
});

test("scheduler interval and lookahead are configurable via options", () => {
  const ctx = new FakeAudioContext();
  const timers = makeTimers();
  const engine = MachineAudio.createEngine({
    random: () => 0.5,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    intervalMs: 40,
    lookahead: 0.5,
  });
  const steps = new Array(16).fill(1);
  engine.start(ctx, { tempo: 120, loopLength: 16, steps });

  assert.deepEqual(timers.intervals(), [40]);
  const events = firstSource(ctx).connections[0].gain.events;
  // With a 0.5 s lookahead at currentTime 0, steps up to 0.4375 are scheduled.
  assert.ok(findEvent(events, "setValueAtTime", 0.4375));
  assert.ok(!findEvent(events, "setValueAtTime", 0.5625));
});

test("tempo controls the spacing of scheduled bursts", () => {
  function burstTimes(tempo) {
    const ctx = new FakeAudioContext();
    const timers = makeTimers();
    const engine = MachineAudio.createEngine({
      random: () => 0.5,
      setInterval: timers.setInterval,
      clearInterval: timers.clearInterval,
    });
    const steps = new Array(16).fill(1);
    engine.start(ctx, { tempo, loopLength: 16, steps });
    ctx.currentTime = 0.25;
    timers.tickAll();
    return firstSource(ctx).connections[0].gain.events
      .filter((e) => e.type === "setValueAtTime")
      .map((e) => e.time);
  }

  const fast = burstTimes(120); // 16th note = 0.125 s
  assert.ok(fast.length >= 2);
  approx(fast[1] - fast[0], 0.125, "120 bpm spacing");

  const slow = burstTimes(60); // 16th note = 0.25 s
  assert.ok(slow.length >= 2);
  approx(slow[1] - slow[0], 0.25, "60 bpm spacing");
});

test("loopLength wraps the step sequence", () => {
  const ctx = new FakeAudioContext();
  const timers = makeTimers();
  const engine = MachineAudio.createEngine({
    random: () => 0.5,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
  });
  const steps = new Array(16).fill(0);
  steps[0] = 1;
  engine.start(ctx, { tempo: 60, loopLength: 4, steps });

  ctx.currentTime = 1.0;
  timers.tickAll();

  const times = firstSource(ctx).connections[0].gain.events
    .filter((e) => e.type === "setValueAtTime")
    .map((e) => e.time);
  // 4 steps at 0.25 s: step 0 sounds again at 0.0625 + 4 * 0.25 = 1.0625
  assert.deepEqual(times, [0.0625, 1.0625]);
});

test("step velocities above 1 are treated as MIDI-style 0-127 values", () => {
  const ctx = new FakeAudioContext();
  const timers = makeTimers();
  const engine = MachineAudio.createEngine({
    random: () => 0.5,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
  });
  const steps = new Array(16).fill(0);
  steps[0] = 127;
  steps[1] = 63.5;
  engine.start(ctx, { tempo: 120, loopLength: 16, steps });

  ctx.currentTime = 0.25;
  timers.tickAll();

  const events = firstSource(ctx).connections[0].gain.events;
  const attackOffset = 0.125 / 16;
  approx(findEvent(events, "linearRampToValueAtTime", 0.0625 + attackOffset).value, 1, "127 -> 1.0");
  approx(findEvent(events, "linearRampToValueAtTime", 0.1875 + attackOffset).value, 0.5, "63.5 -> 0.5");
});

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

test("getStatus reports running, contextState, currentStep, loopLength and tempo", () => {
  const ctx = new FakeAudioContext();
  const timers = makeTimers();
  const engine = MachineAudio.createEngine({
    random: () => 0.5,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
  });

  assert.deepEqual(engine.getStatus(), {
    running: false,
    contextState: "none",
    currentStep: 0,
    loopLength: 16,
    tempo: 120,
  });

  engine.start(ctx, { tempo: 120, loopLength: 4, steps: [1, 0, 0, 0] });
  let status = engine.getStatus();
  assert.equal(status.running, true);
  assert.equal(status.contextState, "running");
  assert.equal(status.tempo, 120);
  assert.equal(status.loopLength, 4);
  assert.equal(status.currentStep, 0);

  ctx.currentTime = 0.25; // stepDur 0.125 -> step 2
  assert.equal(engine.getStatus().currentStep, 2);
  ctx.currentTime = 0.375; // -> step 3
  assert.equal(engine.getStatus().currentStep, 3);
  ctx.currentTime = 0.5; // step 4 wraps to 0
  assert.equal(engine.getStatus().currentStep, 0);
});

// ---------------------------------------------------------------------------
// Parameter updates
// ---------------------------------------------------------------------------

test("update applies all effect and LFO parameters while running", () => {
  const { engine, ctx, timers } = createHarness();
  const g = graphOf(ctx);

  engine.update({
    tempo: 90,
    loopLength: 8,
    filterFrequency: 2000,
    delayTime: 0.5,
    feedback: 0.5,
    distortion: 0.7,
    pan: -0.5,
    lfoRate: 5,
    lfoDepth: 0.8,
  });

  assert.equal(g.filter.frequency.value, 2000);
  assert.equal(g.delay.delayTime.value, 0.5);
  assert.equal(g.feedbackGain.gain.value, 0.5);
  assert.ok(g.shaper.curve instanceof Float32Array);
  assert.equal(g.panner.pan.value, -0.5);
  assert.equal(g.lfo.frequency.value, 5);
  assert.equal(g.lfoFilterDepth.gain.value, 1600); // 0.8 * 2000
  assert.equal(g.lfoPanDepth.gain.value, 0.4);     // 0.8 * 0.5

  const status = engine.getStatus();
  assert.equal(status.tempo, 90);
  assert.equal(status.loopLength, 8);
  assert.equal(status.running, true);
  assert.equal(timers.count(), 1, "scheduler keeps running after update");
});

test("feedback is clamped to a safe range", () => {
  const { engine, ctx } = createHarness();
  const g = graphOf(ctx);

  engine.update({ feedback: 0.99 });
  assert.equal(g.feedbackGain.gain.value, 0.85);
  engine.update({ feedback: -1 });
  assert.equal(g.feedbackGain.gain.value, 0);
  engine.update({ feedback: 2 });
  assert.equal(g.feedbackGain.gain.value, 0.85);

  // Clamping also applies to workflows passed to start()
  const harness2 = createHarness({}, defaultWorkflow({ feedback: 5 }));
  assert.equal(graphOf(harness2.ctx).feedbackGain.gain.value, 0.85);
});

test("zero distortion bypasses the waveshaper and positive amounts shape the curve", () => {
  const { engine, ctx } = createHarness({}, defaultWorkflow({ distortion: 0 }));
  const g = graphOf(ctx);

  assert.equal(g.shaper.curve, null, "zero distortion leaves the curve null (bypass)");

  engine.update({ distortion: 0.8 });
  const loud = g.shaper.curve;
  assert.ok(loud instanceof Float32Array);
  assert.equal(loud.length, 1024);
  assert.ok(Math.abs(loud[256]) > 0.9, "strongly shaped, not the linear -0.5");

  engine.update({ distortion: 0.2 });
  const soft = g.shaper.curve;
  assert.ok(soft instanceof Float32Array);
  assert.notEqual(soft[256], loud[256], "different amounts produce different curves");
  assert.ok(Math.abs(soft[256]) < Math.abs(loud[256]));

  engine.update({ distortion: 0 });
  assert.equal(g.shaper.curve, null, "back to zero distortion bypasses again");
});

test("pan and other parameters are clamped to their valid ranges", () => {
  const { engine, ctx } = createHarness();
  const g = graphOf(ctx);

  engine.update({ pan: -2 });
  assert.equal(g.panner.pan.value, -1);
  engine.update({ pan: 2 });
  assert.equal(g.panner.pan.value, 1);
  engine.update({ filterFrequency: 10 });
  assert.equal(g.filter.frequency.value, 40);
  engine.update({ tempo: 1000 });
  assert.equal(engine.getStatus().tempo, 300);
});

test("update works while stopped and is applied on the next start", () => {
  const ctx = new FakeAudioContext();
  const timers = makeTimers();
  const engine = MachineAudio.createEngine({
    random: () => 0.5,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
  });

  // Before the first start there is no graph yet; update must not throw.
  engine.update({ tempo: 90, filterFrequency: 5000, pan: -1 });
  assert.equal(engine.getStatus().tempo, 90);
  assert.equal(engine.getStatus().running, false);
  assert.equal(engine.getStatus().contextState, "none");

  engine.start(ctx, { steps: [1, 0, 0, 0] });
  let g = graphOf(ctx);
  assert.equal(g.filter.frequency.value, 5000);
  assert.equal(g.panner.pan.value, -1);
  assert.equal(engine.getStatus().tempo, 90);

  // Update while stopped after a stop, then restart.
  engine.stop();
  engine.update({ delayTime: 1.5, feedback: 0.7 });
  engine.start(ctx);
  const sources = nodesOfKind(ctx, "bufferSource");
  const newSource = sources[sources.length - 1];
  const newFilter = newSource.connections[0].connections[0];
  const newDelay = newFilter.connections[1];
  const newFeedback = newDelay.connections[1];
  assert.equal(newDelay.delayTime.value, 1.5);
  assert.equal(newFeedback.gain.value, 0.7);
});

// ---------------------------------------------------------------------------
// Input modulation
// ---------------------------------------------------------------------------

test("setInput modulates burst playbackRate and gain from primeValue, astroSeed and entropyRate", () => {
  const ctx = new FakeAudioContext();
  const timers = makeTimers();
  let randomCalls = 0;
  const engine = MachineAudio.createEngine({
    random: () => {
      randomCalls++;
      return 0.75;
    },
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
  });
  const steps = new Array(16).fill(1);
  engine.start(ctx, { tempo: 120, loopLength: 16, steps });

  const source = firstSource(ctx);
  const sourceGain = source.connections[0];
  const attackOffset = 0.125 / 16;

  // Neutral input: unity playback rate, burst peak equals velocity.
  assert.equal(source.playbackRate.value, 1);
  let peak = findEvent(sourceGain.gain.events, "linearRampToValueAtTime", 0.0625 + attackOffset);
  approx(peak.value, 1, "neutral peak");

  // Fractional MachineGame hashes raise the playback rate and the burst gain.
  engine.setInput({ primeValue: 0.5, astroSeed: 0.5, entropyRate: 0 });
  assert.equal(source.playbackRate.value, 1.625); // 1 + 0.5 * 0.75 + 0.5 * 0.5

  ctx.currentTime = 0.25;
  const callsBefore = randomCalls;
  timers.tickAll();
  assert.equal(randomCalls, callsBefore, "entropyRate 0 consumes no jitter randomness");
  peak = findEvent(sourceGain.gain.events, "linearRampToValueAtTime", 0.1875 + attackOffset);
  approx(peak.value, 1.25, "gain factor from primeValue"); // 1 + 0.5 * 0.5

  // entropyRate adds deterministic jitter from the injected random source.
  engine.setInput({ primeValue: 0, astroSeed: 0, entropyRate: 0.5 });
  assert.equal(source.playbackRate.value, 1);

  ctx.currentTime = 0.5;
  const callsBeforeJitter = randomCalls;
  timers.tickAll();
  assert.ok(randomCalls > callsBeforeJitter, "entropy jitter uses the random source");
  // peak = 1 * (1 + 0.5 * 0.5) * (1 + (0.75 * 2 - 1) * 0.5 * 0.5) = 1.25 * 1.125
  peak = findEvent(sourceGain.gain.events, "linearRampToValueAtTime", 0.4375 + attackOffset);
  approx(peak.value, 1.25 * 1.125, "entropy jitter peak");
});

test("setInput before start is applied when the engine starts", () => {
  const ctx = new FakeAudioContext();
  const timers = makeTimers();
  const engine = MachineAudio.createEngine({
    random: () => 0.5,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
  });
  engine.setInput({ primeValue: 0.5, astroSeed: 0.25, entropyRate: 0 });
  engine.start(ctx, { steps: [1, 0, 0, 0] });

  const source = firstSource(ctx);
  // 1 + 0.5 * 0.75 + 0.25 * 0.5 = 1.5
  assert.equal(source.playbackRate.value, 1.5);
});

// ---------------------------------------------------------------------------
// Waveform
// ---------------------------------------------------------------------------

test("getWaveform returns analyser byte time-domain data or null", () => {
  const { engine, ctx } = createHarness();
  const analyser = nodesOfKind(ctx, "analyser")[0];
  assert.equal(analyser.fftSize, 2048, "engine sets the analyser fftSize");

  const wave = engine.getWaveform();
  assert.ok(wave instanceof Uint8Array);
  assert.equal(wave.length, 2048);
  assert.equal(wave[0], 13); // fake analyser fills (i * 7 + 13) % 256
  assert.equal(wave[1], 20);

  engine.stop();
  assert.equal(engine.getWaveform(), null);

  const idle = MachineAudio.createEngine({
    random: () => 0.5,
    setInterval: () => 1,
    clearInterval: () => {},
  });
  assert.equal(idle.getWaveform(), null, "null before any start");
});

// ---------------------------------------------------------------------------
// Stop, cleanup and restart
// ---------------------------------------------------------------------------

test("stop is idempotent, clears the scheduler, stops sources and disconnects the graph without closing the context", () => {
  const { engine, ctx, timers } = createHarness();
  const source = firstSource(ctx);
  const lfo = nodesOfKind(ctx, "oscillator")[0];
  const allNodes = ctx.nodes.slice();

  engine.stop();

  assert.equal(timers.count(), 0, "scheduler interval cleared");
  assert.equal(source.stopCalls.length, 1, "noise source stopped");
  assert.equal(lfo.stopCalls.length, 1, "LFO stopped");
  for (const node of allNodes) {
    if (node.kind === "destination") continue;
    assert.equal(node.disconnected, true, `${node.kind} disconnected`);
  }
  assert.equal(ctx.closed, false, "shared context is not closed");
  assert.equal(ctx.state, "running", "shared context state is untouched");
  assert.equal(engine.getStatus().running, false);
  assert.equal(engine.getStatus().contextState, "running");
  assert.equal(engine.getWaveform(), null);

  // Second stop is a safe no-op.
  engine.stop();
  assert.equal(source.stopCalls.length, 1);
  assert.equal(lfo.stopCalls.length, 1);
  assert.equal(timers.count(), 0);
});

test("restart after stop rebuilds the graph and the scheduler", () => {
  const { engine, ctx, timers } = createHarness();
  const nodeCountAfterFirstStart = ctx.nodes.length;

  engine.stop();
  engine.start(ctx, defaultWorkflow());

  assert.ok(ctx.nodes.length > nodeCountAfterFirstStart, "new nodes created");
  assert.equal(timers.count(), 1, "scheduler running again");
  assert.equal(engine.getStatus().running, true);

  const sources = nodesOfKind(ctx, "bufferSource");
  assert.equal(sources.length, 2);
  assert.equal(sources[1].startCalls.length, 1);
  const newSourceGain = sources[1].connections[0];
  assert.ok(
    findEvent(newSourceGain.gain.events, "setValueAtTime", 0.0625),
    "bursts are scheduled on the new graph"
  );

  // Starting while already running also restarts cleanly.
  engine.start(ctx, defaultWorkflow());
  assert.equal(timers.count(), 1, "only one scheduler interval remains");
  assert.equal(nodesOfKind(ctx, "bufferSource").length, 3);
  assert.equal(sources[1].disconnected, true, "previous graph disconnected");
  assert.equal(sources[1].stopCalls.length, 1, "previous source stopped");
});
