/*
 * beat-audio.js — Web-Audio-Engine fuer den Störgeist-Beat-Sequenzer.
 *
 * Multi-Track-Scheduler mit echter Drum-Synthese (Kick, Snare, HiHat,
 * Clap, Bass, Rauschen), Swing und Wahrscheinlichkeits-Triggern.
 * Pattern kommt von BeatGame (beat.js), Effekte sind eine eigene
 * Master-Kette (Filter, Delay, Drive, Pan).
 *
 * Wie machine-audio.js laeuft die Engine gegen echte AudioContexts und
 * deterministische Fake-Kontexte; random/setInterval sind injizierbar.
 */
(function (root, factory) {
  if (typeof module === "object" && module !== null && module.exports) {
    module.exports = factory(require("./beat.js"));
  } else {
    root.BeatAudio = factory(root.BeatGame);
  }
})(typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : this), function (BeatGame) {
  "use strict";

  var STEP_COUNT = 16;
  var DEFAULT_LOOKAHEAD = 0.12;
  var DEFAULT_INTERVAL_MS = 25;
  var START_OFFSET = 0.0625;
  var NOISE_SECONDS = 1;
  var CURVE_SAMPLES = 1024;
  var MAX_VOICES = 256;

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function num(value, fallback) {
    return typeof value === "number" && isFinite(value) ? value : fallback;
  }

  function normalizeEffects(effects) {
    var e = effects || {};
    return {
      filterFrequency: clamp(num(e.filterFrequency, 16000), 80, 18000),
      delayTime: clamp(num(e.delayTime, 0.25), 0, 1.5),
      feedback: clamp(num(e.feedback, 0.2), 0, 0.75),
      delayMix: clamp(num(e.delayMix, 0.18), 0, 1),
      distortion: clamp(num(e.distortion, 0), 0, 1),
      pan: clamp(num(e.pan, 0), -1, 1)
    };
  }

  // Eingabe ist ein Song (Slots + Chain) oder ein einzelnes Pattern —
  // letztere werden in einen Ein-Pattern-Song verpackt (Abwaertskompatibilitaet).
  function normalizeSongInput(input) {
    if (input && typeof input === "object" && Array.isArray(input.chain) && Array.isArray(input.slots)) {
      return BeatGame.normalizeSong(input);
    }
    return BeatGame.createSong(input || null);
  }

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

  function createDefaultRandom() {
    try {
      if (typeof globalThis !== "undefined" && globalThis.crypto && typeof globalThis.crypto.getRandomValues === "function") {
        var chunk = new Uint32Array(1024);
        var index = chunk.length;
        return function () {
          if (index >= chunk.length) {
            globalThis.crypto.getRandomValues(chunk);
            index = 0;
          }
          return chunk[index++] / 4294967296;
        };
      }
    } catch (err) { /* fallback unten */ }
    return function () { return Math.random(); };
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
      song: BeatGame.createSong(null),
      effects: normalizeEffects(null),
      running: false,
      timer: null,
      bus: null,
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
      noiseBuffer: null,
      fxParams: null,
      modulation: null,
      lfo: null,
      lfoDepth: null,
      lfoTarget: null,
      voices: [],
      nextStepIndex: 0,
      nextStepTime: 0,
      anchorTime: 0,
      anchorStep: 0
    };

    function track(node) {
      state.voices.push(node);
      if (state.voices.length > MAX_VOICES) {
        var old = state.voices.shift();
        try { old.disconnect(); } catch (err) { /* egal */ }
      }
      return node;
    }

    function buildGraph(ctx, output) {
      var sampleRate = num(ctx.sampleRate, 44100);
      var buffer = ctx.createBuffer(1, Math.max(1, Math.floor(sampleRate * NOISE_SECONDS)), sampleRate);
      var data = buffer.getChannelData(0);
      for (var i = 0; i < data.length; i++) {
        data[i] = randomFn() * 2 - 1;
      }
      state.noiseBuffer = buffer;

      state.bus = ctx.createGain();
      state.filter = ctx.createBiquadFilter();
      state.filter.type = "lowpass";
      state.shaper = ctx.createWaveShaper();
      state.panner = typeof ctx.createStereoPanner === "function"
        ? ctx.createStereoPanner()
        : ctx.createGain();
      state.dry = ctx.createGain();
      state.delay = ctx.createDelay(1.5);
      state.wet = ctx.createGain();
      state.feedbackGain = ctx.createGain();
      state.master = ctx.createGain();
      state.compressor = ctx.createDynamicsCompressor();
      state.analyser = ctx.createAnalyser();
      state.analyser.fftSize = 2048;

      // Stimmen -> Bus -> Filter -> Shaper -> Pan -> Dry -> Master
      state.bus.connect(state.filter);
      state.filter.connect(state.shaper);
      state.shaper.connect(state.panner);
      state.panner.connect(state.dry);
      state.dry.connect(state.master);
      // Paraleller Delay-Pfad.
      state.panner.connect(state.delay);
      state.delay.connect(state.wet);
      state.wet.connect(state.master);
      state.delay.connect(state.feedbackGain);
      state.feedbackGain.connect(state.delay);
      // Master -> Compressor -> Analyser -> Ausgang.
      state.master.connect(state.compressor);
      state.compressor.connect(state.analyser);
      // Optionaler Mixer-Ausgang: statt direkt auf destination auf einen
      // Kanal-Knoten des Mischpults (Default bleibt destination).
      state.analyser.connect(output || ctx.destination);

      state.dry.gain.value = 1;
      state.master.gain.value = 0.9;
      applyEffects();
    }

    function applyEffects() {
      var e = state.effects;
      if (state.filter) state.filter.frequency.value = e.filterFrequency;
      if (state.shaper) {
        state.shaper.curve = makeDistortionCurve(e.distortion);
        if ("oversample" in state.shaper) {
          state.shaper.oversample = e.distortion > 0 ? "2x" : "none";
        }
      }
      if (state.panner && state.panner.pan !== undefined && state.panner.pan !== null) {
        state.panner.pan.value = e.pan;
      }
      if (state.delay) state.delay.delayTime.value = e.delayTime;
      if (state.feedbackGain) state.feedbackGain.gain.value = e.feedback;
      if (state.wet) state.wet.gain.value = e.delayMix;
    }

    // ---------------------------------------------------------- Stimmen

    function noiseSource(time, duration) {
      var source = track(state.context.createBufferSource());
      source.buffer = state.noiseBuffer;
      source.loop = true;
      source.start(time);
      source.stop(time + duration + 0.05);
      return source;
    }

    function envelope(gainParam, time, peak, attack, release) {
      if (typeof gainParam.cancelScheduledValues === "function") {
        gainParam.cancelScheduledValues(time);
      }
      gainParam.setValueAtTime(0, time);
      gainParam.linearRampToValueAtTime(peak, time + attack);
      gainParam.linearRampToValueAtTime(0, time + attack + release);
    }

    // Klang-Faktoren aus den Sound-Parametern der Spur (beat.js
    // normalizeSound). Defaults (tune 0, tone 0.5, decay 1, fxGain 1)
    // ergeben exakt Faktor 1 — der bisherige Klang bleibt unveraendert.
    function soundFactors(sound) {
      var s = sound && typeof sound === "object" ? sound : {};
      var tune = Number.isFinite(s.tune) ? s.tune : 0;
      var tone = Number.isFinite(s.tone) ? s.tone : 0.5;
      var decay = Number.isFinite(s.decay) && s.decay > 0 ? s.decay : 1;
      return {
        tune: Math.pow(2, tune / 12),
        tone: Math.pow(2, (tone - 0.5) * 4),
        decay: decay,
        fxGain: Number.isFinite(s.fxGain) ? s.fxGain : 1,
      };
    }

    function playKick(step, time, gain, snd) {
      var ctx = state.context;
      var osc = track(ctx.createOscillator());
      var amp = track(ctx.createGain());
      osc.type = "sine";
      var peak = step.velocity * gain;
      osc.frequency.setValueAtTime(160 * snd.tune, time);
      osc.frequency.exponentialRampToValueAtTime(45 * snd.tune, time + 0.09);
      envelope(amp.gain, time, peak, 0.004, 0.3 * snd.decay);
      osc.connect(amp);
      amp.connect(state.bus);
      osc.start(time);
      osc.stop(time + 0.4 * snd.decay);
    }

    function playSnare(step, time, gain, snd) {
      var ctx = state.context;
      var source = noiseSource(time, 0.2 * snd.decay);
      var band = track(ctx.createBiquadFilter());
      band.type = "bandpass";
      band.frequency.value = 1900 * snd.tone;
      band.Q.value = 0.7;
      var amp = track(ctx.createGain());
      envelope(amp.gain, time, step.velocity * gain * 0.8, 0.002, 0.16 * snd.decay);
      source.connect(band);
      band.connect(amp);
      amp.connect(state.bus);
      // Kurzer Korpus-Ton fuer den Snare-Charakter.
      var osc = track(ctx.createOscillator());
      var bodyAmp = track(ctx.createGain());
      osc.type = "triangle";
      osc.frequency.value = 190 * snd.tune;
      envelope(bodyAmp.gain, time, step.velocity * gain * 0.35, 0.002, 0.07 * snd.decay);
      osc.connect(bodyAmp);
      bodyAmp.connect(state.bus);
      osc.start(time);
      osc.stop(time + 0.12 * snd.decay);
    }

    function playHat(step, time, gain, snd) {
      var ctx = state.context;
      var open = step.velocity > 0.75;
      var duration = (open ? 0.18 : 0.045) * snd.decay;
      var source = noiseSource(time, duration);
      var high = track(ctx.createBiquadFilter());
      high.type = "highpass";
      high.frequency.value = 7200 * snd.tone;
      var amp = track(ctx.createGain());
      envelope(amp.gain, time, step.velocity * gain * 0.5, 0.001, duration);
      source.connect(high);
      high.connect(amp);
      amp.connect(state.bus);
    }

    function playClap(step, time, gain, snd) {
      var ctx = state.context;
      var source = noiseSource(time, 0.25 * snd.decay);
      var band = track(ctx.createBiquadFilter());
      band.type = "bandpass";
      band.frequency.value = 1100 * snd.tone;
      band.Q.value = 1.1;
      var amp = track(ctx.createGain());
      var peak = step.velocity * gain * 0.7;
      // Drei kurze Bursts wie ein Klatschen.
      amp.gain.setValueAtTime(0, time);
      [0, 0.022, 0.045].forEach(function (offset, index) {
        var at = time + offset * snd.decay;
        amp.gain.linearRampToValueAtTime(peak * (1 - index * 0.25), at + 0.002);
        amp.gain.linearRampToValueAtTime(0, at + 0.018 * snd.decay);
      });
      amp.gain.linearRampToValueAtTime(peak * 0.5, time + 0.07 * snd.decay);
      amp.gain.linearRampToValueAtTime(0, time + 0.22 * snd.decay);
      source.connect(band);
      band.connect(amp);
      amp.connect(state.bus);
    }

    function playBass(step, time, stepDur, stepIndex, trackDef, gain, snd) {
      var ctx = state.context;
      var osc = track(ctx.createOscillator());
      var low = track(ctx.createBiquadFilter());
      var amp = track(ctx.createGain());
      osc.type = "sawtooth";
      osc.frequency.value = BeatGame.trackFrequency(trackDef, stepIndex) * snd.tune;
      low.type = "lowpass";
      low.frequency.value = 520 * snd.tone;
      low.Q.value = 4;
      var peak = step.velocity * gain * 0.5;
      envelope(amp.gain, time, peak, 0.008, Math.max(0.08, stepDur * 0.85 * snd.decay));
      osc.connect(low);
      low.connect(amp);
      amp.connect(state.bus);
      osc.start(time);
      osc.stop(time + stepDur + 0.05);
    }

    function playNoise(step, time, stepDur, gain, snd) {
      var ctx = state.context;
      var source = noiseSource(time, stepDur * snd.decay);
      var band = track(ctx.createBiquadFilter());
      band.type = "bandpass";
      band.frequency.value = 1400 * snd.tone;
      band.Q.value = 0.9;
      var amp = track(ctx.createGain());
      envelope(amp.gain, time, step.velocity * gain * 0.6, 0.008, Math.max(0.03, stepDur * 0.7 * snd.decay));
      source.connect(band);
      band.connect(amp);
      amp.connect(state.bus);
    }

    // Einmal-Effekte der FX-Spur: step.fx waehlt den Effekt,
    // step.velocity ist die Intensitaet. Alles landet im Beat-Bus.
    // Gebaute Pad-Parameter (Dauer/Intensitaet aus fx.js) ueberschreiben
    // die Standard-Werte, sofern ein Provider gesetzt ist.
    function playFx(step, time, trackDef) {
      var ctx = state.context;
      var snd = soundFactors(trackDef && trackDef.sound);
      var intensity = step.velocity * snd.fxGain;
      if (!(intensity > 0) || !step.fx) return;
      var built = null;
      if (typeof state.fxParams === "function") {
        var fxState = state.fxParams();
        if (fxState && fxState.params) {
          built = fxState.params[step.fx] || null;
        }
      }
      var padDuration = built && built.duration > 0 ? built.duration : 0;
      var padIntensity = built && built.intensity > 0 ? built.intensity : 1;
      var osc = null;
      var amp = null;
      var source = null;
      var filter = null;
      var duration = 0;
      var index = 0;
      switch (step.fx) {
        case "riser":
          duration = (padDuration || 1.2) * snd.decay;
          source = noiseSource(time, duration);
          filter = track(ctx.createBiquadFilter());
          filter.type = "bandpass";
          filter.Q.value = 2;
          filter.frequency.setValueAtTime(300 * snd.tone, time);
          filter.frequency.exponentialRampToValueAtTime(9000 * snd.tone, time + duration);
          amp = track(ctx.createGain());
          envelope(amp.gain, time, intensity * 0.5 * padIntensity, duration * 0.9, duration * 0.1);
          source.connect(filter);
          filter.connect(amp);
          amp.connect(state.bus);
          break;
        case "impact":
          duration = (padDuration || 0.8) * snd.decay;
          osc = track(ctx.createOscillator());
          amp = track(ctx.createGain());
          osc.type = "sine";
          osc.frequency.setValueAtTime(160 * snd.tune, time);
          osc.frequency.exponentialRampToValueAtTime(40 * snd.tune, time + duration * 0.6);
          envelope(amp.gain, time, intensity * 0.9 * padIntensity, 0.005, duration);
          osc.connect(amp);
          amp.connect(state.bus);
          osc.start(time);
          osc.stop(time + duration + 0.05);
          source = noiseSource(time, 0.05 * snd.decay);
          amp = track(ctx.createGain());
          envelope(amp.gain, time, intensity * 0.4 * padIntensity, 0.001, 0.04 * snd.decay);
          source.connect(amp);
          amp.connect(state.bus);
          break;
        case "zap":
          duration = (padDuration || 0.25) * snd.decay;
          osc = track(ctx.createOscillator());
          amp = track(ctx.createGain());
          osc.type = "square";
          osc.frequency.setValueAtTime(2400 * snd.tune, time);
          osc.frequency.exponentialRampToValueAtTime(120 * snd.tune, time + duration * 0.8);
          envelope(amp.gain, time, intensity * 0.35 * padIntensity, 0.002, duration);
          osc.connect(amp);
          amp.connect(state.bus);
          osc.start(time);
          osc.stop(time + duration + 0.05);
          break;
        case "sweep":
          duration = (padDuration || 1.0) * snd.decay;
          source = noiseSource(time, duration);
          filter = track(ctx.createBiquadFilter());
          filter.type = "lowpass";
          filter.frequency.setValueAtTime(8000 * snd.tone, time);
          filter.frequency.exponentialRampToValueAtTime(250 * snd.tone, time + duration);
          amp = track(ctx.createGain());
          envelope(amp.gain, time, intensity * 0.5 * padIntensity, 0.01, duration);
          source.connect(filter);
          filter.connect(amp);
          amp.connect(state.bus);
          break;
        case "glitch":
          duration = (padDuration || 0.36) * snd.decay;
          for (index = 0; index < 4; index++) {
            var at = time + index * (duration / 4);
            osc = track(ctx.createOscillator());
            amp = track(ctx.createGain());
            osc.type = "square";
            osc.frequency.value = (200 + Math.floor(randomFn() * 8) * 180) * snd.tune;
            envelope(amp.gain, at, intensity * 0.25 * padIntensity, 0.002, 0.03 * snd.decay);
            osc.connect(amp);
            amp.connect(state.bus);
            osc.start(at);
            osc.stop(at + 0.05);
          }
          break;
        default:
          break;
      }
    }

    function playTrack(trackDef, stepIndex, time, stepDur) {
      var step = BeatGame.normalizeStep(trackDef.steps[stepIndex % STEP_COUNT]);
      if (!(step.velocity > 0)) return;
      if (!BeatGame.triggersStep(step, randomFn)) return;
      var instrument = BeatGame.findInstrument(trackDef.instrument);
      if (instrument && instrument.fx && !step.fx) return;
      var gain = trackDef.gain;
      var snd = soundFactors(trackDef.sound);
      switch (trackDef.instrument) {
        case "kick": playKick(step, time, gain, snd); break;
        case "snare": playSnare(step, time, gain, snd); break;
        case "hat": playHat(step, time, gain, snd); break;
        case "clap": playClap(step, time, gain, snd); break;
        case "bass": playBass(step, time, stepDur, stepIndex, trackDef, gain, snd); break;
        case "fx": playFx(step, time, trackDef); break;
        default: playNoise(step, time, stepDur, gain, snd); break;
      }
    }

    // ---------------------------------------------------------- Modulation
    // LFO (Dauerwelle auf Filter/Lautstaerke/Pan) und Loop-Trigger
    // (Filter- oder Lautstaerke-Sweep bei jedem Chain-Durchlauf).
    // Formeln und Skalen spiegeln modulation.js, damit die Engine
    // unabhaengig bleibt. Der Provider liefert den Rack-State.
    var MOD_TARGET_SCALES = { cutoff: 6000, volume: 0.4, pan: 1, pitch: 120 };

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

    function modTargetParam(target) {
      if (target === "volume") return state.master ? state.master.gain : null;
      if (target === "pan") return state.panner ? state.panner.pan : null;
      return state.filter ? state.filter.frequency : null;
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

    // Liest den Rack-State und haelt Oszillator, Rate, Tiefe und Ziel
    // live nach (wird bei jedem Scheduler-Durchlauf aufgerufen).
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
        var param = modTargetParam(lfo.target);
        if (param && typeof state.lfoDepth.connect === "function") {
          state.lfoDepth.connect(param);
        }
        state.lfoTarget = lfo.target;
      }
      state.lfo.type = lfo.wave || "sine";
      if (state.lfo.frequency) {
        state.lfo.frequency.value = modRateHz(lfo, state.song.tempo);
      }
      if (state.lfoDepth.gain) {
        var scale = MOD_TARGET_SCALES[lfo.target] || MOD_TARGET_SCALES.cutoff;
        state.lfoDepth.gain.value = Math.min(1, Math.max(0, num(lfo.depth, 0))) * scale;
      }
    }

    // Trigger feuert bei jedem Chain-Durchlauf (Schritt 0): Sweep auf dem
    // gewaehlten Ziel, der ueber die Decay-Zeit zurueckfaellt.
    function fireLoopTrigger(time) {
      var mod = modState();
      var trigger = mod ? mod.trigger : null;
      if (!trigger || !trigger.on || !(trigger.depth > 0)) return;
      var scale = MOD_TARGET_SCALES[trigger.target] || MOD_TARGET_SCALES.cutoff;
      var depth = Math.min(1, Math.max(0, num(trigger.depth, 0)));
      var decay = Math.min(4, Math.max(0.05, num(trigger.decay, 0.8)));
      if (trigger.target === "volume" && state.master && state.master.gain) {
        var gain = state.master.gain;
        var baseGain = 0.9;
        if (typeof gain.cancelScheduledValues === "function") gain.cancelScheduledValues(time);
        if (typeof gain.setValueAtTime === "function") {
          gain.setValueAtTime(Math.min(1.5, baseGain + depth * scale), time);
          if (typeof gain.linearRampToValueAtTime === "function") {
            gain.linearRampToValueAtTime(baseGain, time + decay);
          }
        }
        return;
      }
      if (state.filter && state.filter.frequency) {
        var freq = state.filter.frequency;
        var base = Math.min(18000, Math.max(80, num(state.effects.filterFrequency, 16000)));
        if (typeof freq.cancelScheduledValues === "function") freq.cancelScheduledValues(time);
        if (typeof freq.setValueAtTime === "function") {
          freq.setValueAtTime(Math.min(18000, base + depth * scale), time);
          if (typeof freq.exponentialRampToValueAtTime === "function") {
            freq.exponentialRampToValueAtTime(Math.max(40, base), time + decay);
          }
        }
      }
    }

    // ---------------------------------------------------------- Scheduler

    function schedule() {
      if (!state.running || !state.context) return;
      applyModulation();
      var song = state.song;
      var tempo = song.tempo;
      var stepDur = (60 / tempo) / 4;
      var chain = BeatGame.chainPatterns(song);
      var totalSteps = Math.max(1, chain.length * STEP_COUNT);
      var horizon = num(state.context.currentTime, 0) + lookahead;
      var guard = 0;
      while (state.nextStepTime < horizon && guard < 512) {
        var index = state.nextStepIndex % totalSteps;
        var chainPos = Math.floor(index / STEP_COUNT);
        var localStep = index % STEP_COUNT;
        var pattern = chain[chainPos];
        if (pattern) {
          var time = state.nextStepTime + BeatGame.swingOffset(localStep, stepDur, song.swing);
          for (var t = 0; t < pattern.tracks.length; t++) {
            var trackDef = pattern.tracks[t];
            if (trackDef.muted) continue;
            playTrack(trackDef, localStep, time, stepDur);
          }
        }
        state.nextStepIndex = (index + 1) % totalSteps;
        state.nextStepTime += stepDur;
        if (state.nextStepIndex === 0) {
          fireLoopTrigger(state.nextStepTime);
        }
        guard++;
      }
    }

    function computeCurrentStep() {
      var song = state.song;
      var chain = BeatGame.chainPatterns(song);
      var totalSteps = Math.max(1, chain.length * STEP_COUNT);
      if (!state.running || !state.context) {
        return ((state.anchorStep % totalSteps) + totalSteps) % totalSteps;
      }
      var stepDur = (60 / song.tempo) / 4;
      var elapsed = Math.max(0, num(state.context.currentTime, 0) - state.anchorTime);
      var advanced = Math.floor(elapsed / stepDur);
      return (((state.anchorStep + advanced) % totalSteps) + totalSteps) % totalSteps;
    }

    function start(context, pattern, effects, output, fxParamsProvider, modulationProvider) {
      if (!context) {
        throw new Error("BeatAudio.start(context, pattern) braucht einen AudioContext");
      }
      if (state.running) stop();
      state.context = context;
      state.song = normalizeSongInput(pattern);
      state.effects = normalizeEffects(effects);
      // Optionaler Provider fuer gebaute Effekt-Parameter (fx.js-Pads):
      // liefert den fx-State mit .params[(id)] = { duration, intensity }.
      state.fxParams = typeof fxParamsProvider === "function" ? fxParamsProvider : null;
      // Optionaler Provider fuer das Modulations-Rack (modulation.js):
      // liefert den State mit .lfo/.trigger.
      state.modulation = typeof modulationProvider === "function" ? modulationProvider : null;
      state.voices = [];
      buildGraph(context, output);
      state.running = true;
      state.anchorTime = num(context.currentTime, 0);
      state.anchorStep = 0;
      state.nextStepIndex = 0;
      state.nextStepTime = state.anchorTime + START_OFFSET;
      schedule();
      state.timer = setIntervalFn(schedule, intervalMs);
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
      state.bus = null;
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
      state.noiseBuffer = null;
    }

    function update(pattern) {
      if (!pattern) return;
      var previous = state.song;
      var next = normalizeSongInput(pattern);
      if (state.running && state.context && next.tempo !== previous.tempo) {
        state.anchorStep = computeCurrentStep();
        state.anchorTime = num(state.context.currentTime, 0);
      }
      state.song = next;
    }

    function updateEffects(effects) {
      state.effects = normalizeEffects(Object.assign({}, state.effects, effects || {}));
      applyEffects();
    }

    function getWaveform() {
      var analyser = state.analyser;
      if (!analyser || typeof analyser.getByteTimeDomainData !== "function") return null;
      var data = new Uint8Array(analyser.fftSize || 2048);
      analyser.getByteTimeDomainData(data);
      return data;
    }

    function getStatus() {
      var chain = BeatGame.chainPatterns(state.song);
      var totalSteps = Math.max(1, chain.length * STEP_COUNT);
      var currentStep = computeCurrentStep();
      return {
        running: state.running,
        contextState: state.context ? state.context.state : "none",
        currentStep: currentStep,
        chainPos: Math.floor(currentStep / STEP_COUNT),
        localStep: currentStep % STEP_COUNT,
        stepCount: totalSteps,
        tempo: state.song.tempo,
        swing: state.song.swing,
        tracks: state.song.edit.tracks.length
      };
    }

    return {
      start: start,
      stop: stop,
      update: update,
      updateEffects: updateEffects,
      getWaveform: getWaveform,
      getStatus: getStatus,
      // Fuer Tests: direkten Zugriff auf den Scheduler und State.
      _schedule: schedule,
      _state: state
    };
  }

  return { createEngine: createEngine };
});
