/*
 * melody-audio.js — Web-Audio-Engine fuer die Störgeist-Melodie-Spuren.
 *
 * Lookahead-Scheduler wie bass-audio.js: pro aktivem Schritt und Spur ein
 * Oszillator (Wellenform der Spur) durch ein Lowpass-Filter mit
 * Akzent-Huellkurve und Gain-Envelope in den Melodie-Mixer-Kanal.
 * Laeuft gegen echte AudioContexts und deterministische Fake-Kontexte;
 * Timer sind injizierbar. Alle Parameter-Rampen sind defensiv geguedet.
 * Mit uebergebenem Trigger-Callback (6. start-Parameter) spielt die Engine
 * keine eigenen Stimmen, sondern meldet Noten an den Callback (Rack-Modus).
 */
(function (root, factory) {
  if (typeof module === "object" && module !== null && module.exports) {
    module.exports = factory(require("./melody.js"));
  } else {
    root.MelodyAudio = factory(root.MelodyGame);
  }
})(typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : this), function (MelodyGame) {
  "use strict";

  var DEFAULT_LOOKAHEAD = 0.12;
  var DEFAULT_INTERVAL_MS = 25;
  var START_OFFSET = 0.06;
  var MAX_VOICES = 128;

  function num(value, fallback) {
    return typeof value === "number" && isFinite(value) ? value : fallback;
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
      melody: MelodyGame.normalizeMelody(null),
      output: null,
      running: false,
      timer: null,
      voices: [],
      nextStepIndex: 0,
      nextStepTime: 0,
      modulation: null,
      trigger: null,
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
      return 60 / state.melody.tempo / 4;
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
        try { state.lfoDepth.disconnect(); } catch (err) { /* egal */ }
        state.lfoTarget = lfo.target;
      }
      state.lfo.type = lfo.wave || "sine";
      if (state.lfo.frequency) {
        state.lfo.frequency.value = modRateHz(lfo, state.melody.tempo);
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

    function playNote(trackDef, step, index, time) {
      var context = state.context;
      if (!context || typeof context.createOscillator !== "function") {
        return;
      }
      // Akkordfaehig: eine Stimme pro Note des Schritts.
      var notes = MelodyGame.stepNotes(trackDef, index);
      for (var n = 0; n < notes.length; n++) {
        playVoice(trackDef, step, notes[n], time);
      }
    }

    function playVoice(trackDef, step, note, time) {
      var context = state.context;
      // Notenlaenge in Schritten (Default 1 = bisheriges Verhalten).
      var noteLength = Math.max(1, Math.round(num(step && step.length, 1)));
      var duration = Math.max(0.05, stepDuration() * 0.9 * noteLength);
      var osc = track(context.createOscillator());
      osc.type = trackDef.waveform;
      var frequency = MelodyGame.frequencyForNote(trackDef, note);
      if (osc.frequency) {
        setParam(osc.frequency, frequency, time);
      }
      // Trigger auf Pitch: kurzer Detune-Tauch pro Note.
      var pitchTrig = noteTrigger("pitch");
      if (pitchTrig && osc.detune) {
        setParam(osc.detune, pitchTrig.depth * 100, time);
        rampParam(osc.detune, "linearRampToValueAtTime", 0, time + pitchTrig.decay);
      }
      connectVoiceMod("pitch", osc.detune);
      var tail = osc;
      if (typeof context.createBiquadFilter === "function") {
        var filter = track(context.createBiquadFilter());
        filter.type = "lowpass";
        var cutTrig = noteTrigger("cutoff");
        var base = (step.accent ? 5200 : 2600) * (cutTrig ? 1 + cutTrig.depth * 3 : 1);
        var envDecay = cutTrig ? Math.max(duration * 0.7, cutTrig.decay) : duration * 0.7;
        if (filter.frequency) {
          setParam(filter.frequency, base, time);
          rampParam(filter.frequency, "exponentialRampToValueAtTime", Math.max(200, base * 0.4), time + envDecay);
        }
        if (filter.Q) {
          setParam(filter.Q, step.accent ? 6 : 1, time);
        }
        connectVoiceMod("cutoff", filter.frequency);
        tail.connect(filter);
        tail = filter;
      }
      var gain = track(context.createGain ? context.createGain() : null);
      if (gain) {
        var volTrig = noteTrigger("volume");
        // Velocity des Schritts (0..1, Default 1 = unveraendert) skaliert den Peak.
        var velocity = Math.min(1, Math.max(0, num(step && step.velocity, 1)));
        var peak = (step.accent ? 0.5 : 0.3) * trackDef.gain * (volTrig ? 1 + volTrig.depth : 1) * velocity;
        if (gain.gain) {
          setParam(gain.gain, 0.0001, time);
          rampParam(gain.gain, "linearRampToValueAtTime", peak, time + 0.01);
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

    // Trigger-Modus: statt eigener Stimmen meldet der Scheduler jede Note
    // an einen Callback (fuer das DAW-Rack). midi enthält Oktave der Spur,
    // velocity ist normiert (0..1, Akzent hebt an), duration in Sekunden,
    // time der geplante AudioContext-Zeitpunkt (Lookahead!).
    function triggerNote(trackDef, step, index, time, trackIndex) {
      var trigger = state.trigger;
      if (typeof trigger !== "function") {
        return;
      }
      var notes = MelodyGame.stepNotes(trackDef, index);
      var noteLength = Math.max(1, Math.round(num(step && step.length, 1)));
      var duration = Math.max(0.05, stepDuration() * 0.9 * noteLength);
      var stepVelocity = Math.min(1, Math.max(0, num(step && step.velocity, 1)));
      var velocity = Math.min(1, Math.max(0,
        (step.accent ? 1 : 0.65) * stepVelocity * num(trackDef.gain, 0.8)));
      var octave = Math.round(num(trackDef.octave, 0));
      for (var n = 0; n < notes.length; n++) {
        trigger({
          midi: MelodyGame.BASE_MIDI + octave * 12 + notes[n],
          velocity: velocity,
          duration: duration,
          time: time,
          trackIndex: trackIndex,
          stepIndex: index,
          accent: Boolean(step.accent)
        });
      }
    }

    function scheduleStep(index, time) {
      var melody = state.melody;
      var length = Math.max(1, melody.length);
      var stepIndex = ((index % length) + length) % length;
      for (var t = 0; t < melody.tracks.length; t++) {
        var trackDef = melody.tracks[t];
        if (trackDef.muted) continue;
        var step = trackDef.steps[stepIndex];
        if (!step || !step.on) continue;
        if (typeof state.trigger === "function") {
          triggerNote(trackDef, step, stepIndex, time, t);
        } else {
          playNote(trackDef, step, stepIndex, time);
        }
      }
    }

    function schedule() {
      if (!state.running || !state.context) {
        return;
      }
      applyModulation();
      var horizon = state.context.currentTime + lookahead;
      var length = Math.max(1, state.melody.length);
      var guard = 0;
      while (state.nextStepTime < horizon && guard < 512) {
        scheduleStep(state.nextStepIndex, state.nextStepTime);
        state.nextStepIndex = (state.nextStepIndex + 1) % length;
        state.nextStepTime += stepDuration();
        guard++;
      }
    }

    function start(context, melody, output, startStep, modulationProvider, trigger) {
      if (state.running) {
        stop();
      }
      state.context = context;
      state.melody = MelodyGame.normalizeMelody(melody);
      state.output = output || (context && context.destination) || null;
      state.modulation = typeof modulationProvider === "function" ? modulationProvider : null;
      state.trigger = typeof trigger === "function" ? trigger : null;
      // Optionaler Start-Offset: folgende Spuren starten phasengleich
      // zur Beat-Position statt bei Schritt 0.
      var length = Math.max(1, state.melody.length);
      var offset = Math.round(num(startStep, 0));
      state.nextStepIndex = ((offset % length) + length) % length;
      state.nextStepTime = (context && typeof context.currentTime === "number" ? context.currentTime : 0) + START_OFFSET;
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
      for (var i = 0; i < state.voices.length; i++) {
        try { state.voices[i].disconnect(); } catch (err) { /* egal */ }
      }
      state.voices = [];
    }

    function update(melody) {
      if (!melody) return;
      state.melody = MelodyGame.normalizeMelody(melody);
    }

    function getStatus() {
      return {
        running: state.running,
        currentStep: state.nextStepIndex,
        tempo: state.melody.tempo,
        steps: state.melody.length,
        tracks: state.melody.tracks.length,
        activeSteps: MelodyGame.countActiveSteps(state.melody)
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
