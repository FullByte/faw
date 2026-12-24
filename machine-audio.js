/*
 * machine-audio.js — Web Audio workflow engine.
 *
 * UMD module: exposes window.MachineAudio in browsers and module.exports
 * under Node/CommonJS. The engine builds a real Web Audio graph around a
 * looping crypto-random noise buffer, runs a lookahead scheduler that turns
 * workflow.steps into 16th-note noise bursts, and modulates the sound from
 * an input sample (primeValue, astroSeed, entropyRate).
 *
 * It works against a real browser AudioContext as well as deterministic
 * fake contexts: options may inject `random`, `setInterval` and
 * `clearInterval`.
 */
(function (root, factory) {
  if (typeof module === "object" && module !== null && module.exports) {
    module.exports = factory();
  } else {
    root.MachineAudio = factory();
  }
})(typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : this), function () {
  "use strict";

  var STEP_COUNT = 16;
  var MAX_FEEDBACK = 0.85;        // keep the delay feedback loop safe
  var DEFAULT_LOOKAHEAD = 0.12;   // seconds scheduled ahead of currentTime
  var DEFAULT_INTERVAL_MS = 25;   // scheduler timer interval
  var START_OFFSET = 0.0625;      // first step offset after start
  var NOISE_SECONDS = 2;          // length of the looping noise buffer
  var CURVE_SAMPLES = 1024;       // waveshaper curve resolution
  var MAX_PEAK = 2;               // safety clamp for burst envelopes

  function clamp(value, min, max) {
    if (value < min) return min;
    if (value > max) return max;
    return value;
  }

  function num(value, fallback) {
    return typeof value === "number" && isFinite(value) ? value : fallback;
  }

  function normalizeVelocity(value) {
    var v = num(value, 0);
    if (v > 1) v = v / 127; // MIDI-style velocities
    return clamp(v, 0, 1);
  }

  function normalizeSteps(steps) {
    var out = [];
    for (var i = 0; i < STEP_COUNT; i++) {
      out.push(Array.isArray(steps) ? normalizeVelocity(steps[i]) : 0);
    }
    return out;
  }

  function normalizeWorkflow(workflow) {
    var w = workflow || {};
    return {
      tempo: clamp(num(w.tempo, 120), 20, 300),
      loopLength: clamp(Math.round(num(w.loopLength, STEP_COUNT)), 1, 64),
      steps: normalizeSteps(w.steps),
      lfoRate: clamp(num(w.lfoRate, 1), 0, 20),
      lfoDepth: clamp(num(w.lfoDepth, 0), 0, 1),
      filterFrequency: clamp(num(w.filterFrequency, 1000), 40, 18000),
      delayTime: clamp(num(w.delayTime, 0.25), 0, 2),
      feedback: clamp(num(w.feedback, 0.3), 0, MAX_FEEDBACK),
      distortion: clamp(num(w.distortion, 0), 0, 1),
      pan: clamp(num(w.pan, 0), -1, 1)
    };
  }

  function mergeWorkflow(base, extra) {
    var merged = {};
    var key;
    for (key in base) merged[key] = base[key];
    if (extra) {
      for (key in extra) {
        if (extra[key] !== undefined) merged[key] = extra[key];
      }
    }
    return normalizeWorkflow(merged);
  }

  function normalizeInput(sample) {
    var s = sample || {};
    return {
      primeValue: clamp(num(s.primeValue, 0), 0, 1),
      astroSeed: clamp(num(s.astroSeed, 0), 0, 1),
      entropyRate: clamp(num(s.entropyRate, 0), 0, 1)
    };
  }

  // MachineGame supplies normalized hashes in [0, 1]. Keep those fractional
  // values intact so both inputs audibly detune the noise and shape bursts.
  function inputPlaybackRate(input) {
    return clamp(1 + input.primeValue * 0.75 + input.astroSeed * 0.5, 0.25, 4);
  }

  function inputGainFactor(input) {
    return clamp(1 + input.primeValue * 0.5 + input.entropyRate * 0.5, 0.1, 2);
  }

  // Zero distortion returns null so the WaveShaperNode stays a bypass;
  // any positive amount produces a real soft-clipping curve.
  function makeDistortionCurve(amount) {
    if (!(amount > 0)) return null;
    var k = amount * 100;
    var curve = new Float32Array(CURVE_SAMPLES);
    for (var i = 0; i < CURVE_SAMPLES; i++) {
      var x = (i * 2) / (CURVE_SAMPLES - 1) - 1;
      curve[i] = ((1 + k) * x) / (1 + k * Math.abs(x));
    }
    return curve;
  }

  // Default random source: crypto.getRandomValues with a Math.random fallback.
  function createDefaultRandom() {
    var cryptoObj = null;
    try {
      if (typeof globalThis !== "undefined" && globalThis.crypto && typeof globalThis.crypto.getRandomValues === "function") {
        cryptoObj = globalThis.crypto;
      } else if (typeof crypto !== "undefined" && crypto && typeof crypto.getRandomValues === "function") {
        cryptoObj = crypto;
      }
    } catch (err) {
      cryptoObj = null;
    }
    if (cryptoObj) {
      var chunk = new Uint32Array(1024);
      var index = chunk.length;
      return function () {
        if (index >= chunk.length) {
          cryptoObj.getRandomValues(chunk);
          index = 0;
        }
        return chunk[index++] / 4294967296;
      };
    }
    return function () {
      return Math.random();
    };
  }

  function fillNoiseBuffer(buffer, randomFn) {
    for (var channel = 0; channel < buffer.numberOfChannels; channel++) {
      var data = buffer.getChannelData(channel);
      for (var i = 0; i < data.length; i++) {
        data[i] = randomFn() * 2 - 1;
      }
    }
  }

  function createEngine(options) {
    var opts = options || {};
    var randomFn = typeof opts.random === "function" ? opts.random : createDefaultRandom();
    var setIntervalFn = typeof opts.setInterval === "function"
      ? opts.setInterval
      : function (fn, ms) { return setInterval(fn, ms); };
    var clearIntervalFn = typeof opts.clearInterval === "function"
      ? opts.clearInterval
      : function (id) { clearInterval(id); };
    var lookahead = Math.max(0.01, num(opts.lookahead, DEFAULT_LOOKAHEAD));
    var intervalMs = Math.max(1, num(opts.intervalMs, DEFAULT_INTERVAL_MS));

    var state = {
      context: null,
      workflow: normalizeWorkflow(null),
      input: normalizeInput(null),
      running: false,
      timer: null,
      nodes: [],
      source: null,
      sourceGain: null,
      filter: null,
      shaper: null,
      panner: null,
      dry: null,
      delay: null,
      wet: null,
      feedbackGain: null,
      master: null,
      compressor: null,
      analyser: null,
      lfo: null,
      lfoFilterDepth: null,
      lfoPanDepth: null,
      noiseBuffer: null,
      nextStepIndex: 0,
      nextStepTime: 0,
      anchorTime: 0,
      anchorStep: 0
    };

    function buildGraph(ctx, output) {
      var nodes = [];
      function track(node) {
        nodes.push(node);
        return node;
      }

      var sampleRate = num(ctx.sampleRate, 44100);
      var buffer = ctx.createBuffer(1, Math.max(1, Math.floor(sampleRate * NOISE_SECONDS)), sampleRate);
      fillNoiseBuffer(buffer, randomFn);

      var source = track(ctx.createBufferSource());
      source.buffer = buffer;
      source.loop = true;

      var sourceGain = track(ctx.createGain());
      sourceGain.gain.value = 0;

      var filter = track(ctx.createBiquadFilter());
      filter.type = "bandpass";

      var shaper = track(ctx.createWaveShaper());

      var panner = typeof ctx.createStereoPanner === "function"
        ? track(ctx.createStereoPanner())
        : track(ctx.createGain()); // fallback when stereo panning is unavailable

      var dry = track(ctx.createGain());
      var delay = track(ctx.createDelay(2));
      var wet = track(ctx.createGain());
      var feedbackGain = track(ctx.createGain());
      var master = track(ctx.createGain());
      var compressor = track(ctx.createDynamicsCompressor());
      var analyser = track(ctx.createAnalyser());
      analyser.fftSize = 2048;

      // Main chain: noise -> source gain -> bandpass -> shaper -> panner -> dry -> master
      source.connect(sourceGain);
      sourceGain.connect(filter);
      filter.connect(shaper);
      shaper.connect(panner);
      panner.connect(dry);
      dry.connect(master);

      // Parallel wet path: filter -> delay -> wet -> master, with feedback
      filter.connect(delay);
      delay.connect(wet);
      wet.connect(master);
      delay.connect(feedbackGain);
      feedbackGain.connect(delay);

      // Output chain: master -> compressor -> analyser -> destination
      master.connect(compressor);
      compressor.connect(analyser);
      // Optionaler Mixer-Ausgang (Default: destination).
      analyser.connect(output || ctx.destination);

      // Continuous LFO modulates the filter frequency and, when available,
      // the stereo pan.
      var lfo = track(ctx.createOscillator());
      lfo.type = "sine";
      var lfoFilterDepth = track(ctx.createGain());
      var lfoPanDepth = track(ctx.createGain());
      lfo.connect(lfoFilterDepth);
      lfoFilterDepth.connect(filter.frequency);
      if (panner.pan !== undefined && panner.pan !== null) {
        lfo.connect(lfoPanDepth);
        lfoPanDepth.connect(panner.pan);
      }

      dry.gain.value = 0.8;
      wet.gain.value = 0.5;
      master.gain.value = 0.8;

      state.nodes = nodes;
      state.source = source;
      state.sourceGain = sourceGain;
      state.filter = filter;
      state.shaper = shaper;
      state.panner = panner;
      state.dry = dry;
      state.delay = delay;
      state.wet = wet;
      state.feedbackGain = feedbackGain;
      state.master = master;
      state.compressor = compressor;
      state.analyser = analyser;
      state.lfo = lfo;
      state.lfoFilterDepth = lfoFilterDepth;
      state.lfoPanDepth = lfoPanDepth;
      state.noiseBuffer = buffer;
    }

    function applyWorkflow() {
      var w = state.workflow;
      if (state.filter) state.filter.frequency.value = w.filterFrequency;
      if (state.shaper) {
        state.shaper.curve = makeDistortionCurve(w.distortion);
        if ("oversample" in state.shaper) {
          state.shaper.oversample = w.distortion > 0 ? "2x" : "none";
        }
      }
      if (state.panner && state.panner.pan !== undefined && state.panner.pan !== null) {
        state.panner.pan.value = w.pan;
      }
      if (state.delay) state.delay.delayTime.value = w.delayTime;
      if (state.feedbackGain) state.feedbackGain.gain.value = w.feedback;
      if (state.lfo) state.lfo.frequency.value = w.lfoRate;
      if (state.lfoFilterDepth) state.lfoFilterDepth.gain.value = w.lfoDepth * w.filterFrequency;
      if (state.lfoPanDepth) state.lfoPanDepth.gain.value = w.lfoDepth * 0.5;
    }

    function applyInput() {
      if (state.source && state.source.playbackRate) {
        state.source.playbackRate.value = inputPlaybackRate(state.input);
      }
    }

    function scheduleStep(index, time, stepDur) {
      if (!state.sourceGain) return;
      var steps = state.workflow.steps;
      var velocity = steps.length > 0 ? steps[index % steps.length] : 0;
      if (!(velocity > 0)) return;

      var input = state.input;
      var peak = velocity * inputGainFactor(input);
      if (input.entropyRate > 0) {
        peak *= 1 + (randomFn() * 2 - 1) * input.entropyRate * 0.5;
      }
      peak = clamp(peak, 0, MAX_PEAK);
      if (!(peak > 0)) return;

      var attack = Math.min(0.01, stepDur / 16);
      var release = Math.max(attack * 2, stepDur * 0.75);
      var gain = state.sourceGain.gain;
      if (typeof gain.cancelScheduledValues === "function") gain.cancelScheduledValues(time);
      gain.setValueAtTime(0, time);
      gain.linearRampToValueAtTime(peak, time + attack);
      gain.linearRampToValueAtTime(0, time + release);
    }

    function schedule() {
      if (!state.running || !state.context) return;
      var stepDur = (60 / state.workflow.tempo) / 4; // 16th note
      var horizon = num(state.context.currentTime, 0) + lookahead;
      var guard = 0;
      while (state.nextStepTime < horizon && guard < 512) {
        scheduleStep(state.nextStepIndex, state.nextStepTime, stepDur);
        state.nextStepIndex = (state.nextStepIndex + 1) % state.workflow.loopLength;
        state.nextStepTime += stepDur;
        guard++;
      }
    }

    function computeCurrentStep(workflow) {
      var loopLength = Math.max(1, workflow.loopLength);
      if (!state.running || !state.context) {
        return ((state.anchorStep % loopLength) + loopLength) % loopLength;
      }
      var stepDur = (60 / workflow.tempo) / 4;
      var elapsed = Math.max(0, num(state.context.currentTime, 0) - state.anchorTime);
      var advanced = Math.floor(elapsed / stepDur);
      return (((state.anchorStep + advanced) % loopLength) + loopLength) % loopLength;
    }

    function start(context, workflow, output) {
      if (!context) {
        throw new Error("MachineAudio.start(context, workflow) requires an AudioContext");
      }
      if (state.running) stop();
      state.context = context;
      state.workflow = mergeWorkflow(state.workflow, workflow);
      buildGraph(context, output);
      applyWorkflow();
      applyInput();
      state.running = true;
      state.anchorTime = num(context.currentTime, 0);
      state.anchorStep = 0;
      state.nextStepIndex = 0;
      state.nextStepTime = state.anchorTime + START_OFFSET;
      state.source.start();
      state.lfo.start();
      schedule();
      state.timer = setIntervalFn(schedule, intervalMs);
    }

    function stop() {
      if (state.timer !== null) {
        clearIntervalFn(state.timer);
        state.timer = null;
      }
      state.running = false;
      if (state.source) {
        try { state.source.stop(); } catch (err) { /* already stopped */ }
      }
      if (state.lfo) {
        try { state.lfo.stop(); } catch (err) { /* already stopped */ }
      }
      for (var i = 0; i < state.nodes.length; i++) {
        try { state.nodes[i].disconnect(); } catch (err) { /* already disconnected */ }
      }
      state.nodes = [];
      state.source = null;
      state.sourceGain = null;
      state.filter = null;
      state.shaper = null;
      state.panner = null;
      state.dry = null;
      state.delay = null;
      state.wet = null;
      state.feedbackGain = null;
      state.master = null;
      state.compressor = null;
      state.analyser = null;
      state.lfo = null;
      state.lfoFilterDepth = null;
      state.lfoPanDepth = null;
      state.noiseBuffer = null;
      // The shared context is intentionally left open.
    }

    function update(workflow) {
      if (!workflow) return;
      var previous = state.workflow;
      var next = mergeWorkflow(previous, workflow);
      if (state.running && state.context &&
          (next.tempo !== previous.tempo || next.loopLength !== previous.loopLength)) {
        // Re-anchor the step display so tempo/loop changes stay consistent.
        state.anchorStep = computeCurrentStep(previous);
        state.anchorTime = num(state.context.currentTime, 0);
      }
      state.workflow = next;
      applyWorkflow();
    }

    function setInput(sample) {
      state.input = normalizeInput(sample);
      applyInput();
    }

    function getWaveform() {
      var analyser = state.analyser;
      if (!analyser || typeof analyser.getByteTimeDomainData !== "function") return null;
      var data = new Uint8Array(analyser.fftSize || 2048);
      analyser.getByteTimeDomainData(data);
      return data;
    }

    function getStatus() {
      return {
        running: state.running,
        contextState: state.context ? state.context.state : "none",
        currentStep: computeCurrentStep(state.workflow),
        loopLength: state.workflow.loopLength,
        tempo: state.workflow.tempo
      };
    }

    return {
      start: start,
      stop: stop,
      update: update,
      setInput: setInput,
      getWaveform: getWaveform,
      getStatus: getStatus
    };
  }

  return { createEngine: createEngine };
});
