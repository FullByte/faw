/*
 * bass-audio.js — Web-Audio-Engine fuer die Störgeist-Bassline.
 *
 * Lookahead-Scheduler wie beat-audio.js: pro aktivem Schritt ein
 * Oszillator (Saegezahn/Rechteck) durch ein Lowpass-Filter mit
 * Akzent-Huellkurve und Gain-Envelope in den Mixer-Kanal.
 * Laeuft gegen echte AudioContexts und deterministische Fake-Kontexte;
 * Timer und Zufall sind injizierbar. Alle Parameter-Rampen sind
 * defensiv geguedet, damit schlichte Mock-Kontexte genuegen.
 */
(function (root, factory) {
  if (typeof module === "object" && module !== null && module.exports) {
    module.exports = factory(require("./bass.js"));
  } else {
    root.BassAudio = factory(root.BassGame);
  }
})(typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : this), function (BassGame) {
  "use strict";

  var DEFAULT_LOOKAHEAD = 0.12;
  var DEFAULT_INTERVAL_MS = 25;
  var START_OFFSET = 0.06;
  var MAX_VOICES = 128;
  var CURVE_SAMPLES = 1024;

  var WAVEFORM_MAP = { sine: "sine", triangle: "triangle", saw: "sawtooth", square: "square" };

  function num(value, fallback) {
    return typeof value === "number" && isFinite(value) ? value : fallback;
  }

  function makeDriveCurve(amount) {
    if (!(amount > 0)) return null;
    var k = amount * 100;
    var curve = new Float32Array(CURVE_SAMPLES);
    for (var i = 0; i < CURVE_SAMPLES; i++) {
      var x = (i * 2) / (CURVE_SAMPLES - 1) - 1;
      curve[i] = ((1 + k) * x) / (1 + k * Math.abs(x));
    }
    return curve;
  }

  // Defensive Parameter-Schreibzugriffe: nur rufen, was der Kontext kann.
  function setParam(param, value, time) {
    if (!param) return;
    if (typeof param.setValueAtTime === "function" && typeof time === "number") {
      param.setValueAtTime(value, time);
    } else {
      param.value = value;
    }
  }

  function rampParam(param, method, value, time) {
    if (!param) return;
    if (typeof param[method] === "function" && typeof time === "number") {
      param[method](value, time);
    } else {
      param.value = value;
    }
  }

  function createEngine(options) {
    var opts = options || {};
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
      bass: BassGame.normalizeBass(null),
      output: null,
      running: false,
      timer: null,
      voices: [],
      nextStepIndex: 0,
      nextStepTime: 0,
      lastFrequency: 0,
      modulation: null,
      lfo: null,
      lfoDepth: null,
      lfoTarget: null
    };

    function track(node) {
      state.voices.push(node);
      if (state.voices.length > MAX_VOICES) {
        var old = state.voices.shift();
        try { old.disconnect(); } catch (err) { /* egal */ }
      }
      return node;
    }

    function stepDuration() {
      // 16tel-Noten: 60 / Tempo / 4 Sekunden pro Schritt.
      return 60 / state.bass.tempo / 4;
    }

    // ---------------------------------------------------------- Modulation
    // LFO (Dauerwelle) und Trigger-Huellkurve aus dem Modulations-Rack.
    // Der LFO wird pro neuer Stimme mit deren Parameter verbunden
    // (Filterfrequenz, Detune, Gain); der Trigger feuert pro Note.
    // Formeln/Skalen spiegeln modulation.js (Engine bleibt unabhaengig).
    var MOD_TARGET_SCALES = { cutoff: 3000, volume: 0.3, pan: 1, pitch: 120 };

    function modState() {
      if (typeof state.modulation !== "function") return null;
      var mod = state.modulation();
      return mod && mod.lfo && mod.trigger ? mod : null;
    }

    function modRateHz(lfo, tempo) {
      if (lfo.sync > 0) {
        var safeTempo = Math.min(240, Math.max(40, num(tempo, 100)));
        return safeTempo / (15 * lfo.sync);
      }
      return Math.min(20, Math.max(0.02, num(lfo.rate, 0.5)));
    }

    function stopLfo() {
      if (state.lfo) {
        try { state.lfo.stop(); } catch (err) { /* egal */ }
        try { state.lfo.disconnect(); } catch (err) { /* egal */ }
        state.lfo = null;
      }
      if (state.lfoDepth) {
        try { state.lfoDepth.disconnect(); } catch (err) { /* egal */ }
        state.lfoDepth = null;
      }
      state.lfoTarget = null;
    }

    function applyModulation() {
      var mod = modState();
      var lfo = mod ? mod.lfo : null;
      var wantOn = Boolean(lfo && lfo.on && state.context && state.running);
      if (!wantOn) {
        stopLfo();
        return;
      }
      var ctx = state.context;
      if (!state.lfo) {
        state.lfo = ctx.createOscillator();
        state.lfoDepth = ctx.createGain();
        state.lfo.connect(state.lfoDepth);
        state.lfoTarget = null;
        if (typeof state.lfo.start === "function") {
          state.lfo.start();
        }
      }
      if (state.lfoTarget !== lfo.target) {
        // Zielwechsel: alte Stimm-Verbindungen loesen, neue Stimmen
        // verdrahten sich über connectVoiceMod neu.
        try { state.lfoDepth.disconnect(); } catch (err) { /* egal */ }
        state.lfoTarget = lfo.target;
      }
      state.lfo.type = lfo.wave || "sine";
      if (state.lfo.frequency) {
        state.lfo.frequency.value = modRateHz(lfo, state.bass.tempo);
      }
      if (state.lfoDepth.gain) {
        var scale = MOD_TARGET_SCALES[lfo.target] || MOD_TARGET_SCALES.cutoff;
        state.lfoDepth.gain.value = Math.min(1, Math.max(0, num(lfo.depth, 0))) * scale;
      }
    }

    // Verbindet den LFO-Tiefenregler mit einem Stimm-Parameter, wenn das
    // gewaehlte Ziel zum Parameter passt (cutoff/pitch/volume).
    function connectVoiceMod(target, param) {
      var mod = modState();
      var lfo = mod ? mod.lfo : null;
      if (!lfo || !lfo.on || lfo.target !== target) return;
      if (!state.lfoDepth || !param || typeof state.lfoDepth.connect !== "function") return;
      try { state.lfoDepth.connect(param); } catch (err) { /* egal */ }
    }

    // Trigger-Werte fuer die aktuelle Note (oder null, wenn aus).
    function noteTrigger(target) {
      var mod = modState();
      var trigger = mod ? mod.trigger : null;
      if (!trigger || !trigger.on || trigger.target !== target || !(trigger.depth > 0)) {
        return null;
      }
      return {
        depth: Math.min(1, Math.max(0, num(trigger.depth, 0))),
        decay: Math.min(4, Math.max(0.05, num(trigger.decay, 0.8)))
      };
    }

    function scheduleStep(index, time) {
      var context = state.context;
      var bass = state.bass;
      var length = bass.steps.length;
      var step = bass.steps[((index % length) + length) % length];
      if (!step.on || !context || typeof context.createOscillator !== "function") {
        return;
      }
      // Gate bestimmt die Notenlaenge relativ zum Schritt.
      var duration = Math.max(0.03, stepDuration() * bass.gate);
      var frequency = BassGame.stepFrequency(bass, index);
      var volTrig = noteTrigger("volume");
      var peak = (step.accent ? 0.9 : 0.55) * (volTrig ? 1 + volTrig.depth : 1);

      var osc = track(context.createOscillator());
      osc.type = WAVEFORM_MAP[bass.waveform] || "sawtooth";
      if (osc.frequency) {
        // Glide: von der letzten Frequenz heranrutschen statt hart zu springen.
        if (bass.glide > 0 && state.lastFrequency > 0) {
          setParam(osc.frequency, state.lastFrequency, time);
          rampParam(osc.frequency, "exponentialRampToValueAtTime", frequency, time + bass.glide);
        } else {
          setParam(osc.frequency, frequency, time);
        }
      }
      // Trigger auf Pitch: kurzer Detune-Tauch pro Note.
      var pitchTrig = noteTrigger("pitch");
      if (pitchTrig && osc.detune) {
        setParam(osc.detune, pitchTrig.depth * 100, time);
        rampParam(osc.detune, "linearRampToValueAtTime", 0, time + pitchTrig.decay);
      }
      connectVoiceMod("pitch", osc.detune);
      state.lastFrequency = frequency;

      var tail = osc;
      // Sub-Oktave: zweiter Oszillator eine Oktave tiefer, zumischbar.
      if (bass.sub > 0 && typeof context.createGain === "function") {
        var sub = track(context.createOscillator());
        sub.type = "sine";
        if (sub.frequency) {
          setParam(sub.frequency, frequency / 2, time);
        }
        var subGain = track(context.createGain());
        if (subGain.gain) {
          setParam(subGain.gain, bass.sub * 0.8, time);
        }
        sub.connect(subGain);
        subGain.connect(tail);
        if (typeof sub.start === "function") {
          sub.start(time);
        }
        if (typeof sub.stop === "function") {
          sub.stop(time + duration);
        }
      }

      if (typeof context.createBiquadFilter === "function") {
        var filter = track(context.createBiquadFilter());
        filter.type = "lowpass";
        // Filter-Huelle: Akzent, filterEnv und Trigger oeffnen den Cutoff.
        var cutTrig = noteTrigger("cutoff");
        var base = bass.cutoff * (step.accent ? 2.5 : 1);
        var peakCutoff = base * (1 + bass.filterEnv * 6 + (cutTrig ? cutTrig.depth * 4 : 0));
        var envDecay = cutTrig ? Math.max(duration * 0.8, cutTrig.decay) : duration * 0.8;
        if (filter.frequency) {
          setParam(filter.frequency, Math.min(peakCutoff, 12000), time);
          rampParam(filter.frequency, "exponentialRampToValueAtTime", Math.max(60, base), time + envDecay);
        }
        if (filter.Q) {
          setParam(filter.Q, 0.5 + bass.resonance * 15, time);
        }
        connectVoiceMod("cutoff", filter.frequency);
        tail.connect(filter);
        tail = filter;
      }
      // Drive: Waveshaper hinter dem Filter.
      if (bass.drive > 0 && typeof context.createWaveShaper === "function") {
        var shaper = track(context.createWaveShaper());
        shaper.curve = makeDriveCurve(bass.drive);
        if ("oversample" in shaper) {
          shaper.oversample = "2x";
        }
        tail.connect(shaper);
        tail = shaper;
      }
      var gain = track(context.createGain ? context.createGain() : null);
      if (gain) {
        if (gain.gain) {
          setParam(gain.gain, 0.0001, time);
          rampParam(gain.gain, "linearRampToValueAtTime", peak, time + 0.008);
          rampParam(gain.gain, "exponentialRampToValueAtTime", 0.0001, time + duration * 0.95);
        }
        connectVoiceMod("volume", gain.gain);
        tail.connect(gain);
        tail = gain;
      }
      if (state.output) {
        tail.connect(state.output);
      }
      if (typeof osc.start === "function") {
        osc.start(time);
      }
      if (typeof osc.stop === "function") {
        osc.stop(time + duration);
      }
    }

    function schedule() {
      if (!state.running || !state.context) {
        return;
      }
      applyModulation();
      var horizon = state.context.currentTime + lookahead;
      var length = Math.max(1, state.bass.steps.length);
      while (state.nextStepTime < horizon) {
        scheduleStep(state.nextStepIndex, state.nextStepTime);
        state.nextStepIndex = (state.nextStepIndex + 1) % length;
        state.nextStepTime += stepDuration();
      }
    }

    function start(context, bass, output, startStep, modulationProvider) {
      if (state.running) {
        stop();
      }
      state.context = context;
      state.bass = BassGame.normalizeBass(bass);
      state.output = output || (context && context.destination) || null;
      state.modulation = typeof modulationProvider === "function" ? modulationProvider : null;
      // Optionaler Start-Offset: folgende Spuren starten phasengleich
      // zur Beat-Position statt bei Schritt 0.
      var length = Math.max(1, state.bass.steps.length);
      var offset = Math.round(num(startStep, 0));
      state.nextStepIndex = ((offset % length) + length) % length;
      state.nextStepTime = (context && typeof context.currentTime === "number" ? context.currentTime : 0) + START_OFFSET;
      state.lastFrequency = 0;
      state.running = true;
      state.timer = setIntervalFn(schedule, intervalMs);
      schedule();
    }

    function stop() {
      if (state.timer !== null) {
        clearIntervalFn(state.timer);
        state.timer = null;
      }
      state.running = false;
      stopLfo();
    }

    function update(bass) {
      state.bass = BassGame.normalizeBass(bass);
    }

    function getStatus() {
      return {
        running: state.running,
        currentStep: state.nextStepIndex,
        tempo: state.bass.tempo,
        steps: state.bass.steps.length,
        activeSteps: BassGame.countActiveSteps(state.bass)
      };
    }

    return {
      start: start,
      stop: stop,
      update: update,
      getStatus: getStatus,
      stepDuration: stepDuration,
      // Fuer Tests: direkten Zugriff auf den Scheduler.
      _schedule: schedule,
      _state: state
    };
  }

  return { createEngine: createEngine };
});
