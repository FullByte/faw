/*
 * machine-daw-audio.js — Web Audio engine fuer das Störgeist-DAW.
 *
 * UMD Modul: window.MachineDawAudio im Browser, module.exports unter Node.
 * Baut aus einem MachineDaw-Snapshot einen echten Web-Audio-Graphen:
 * steckbare Module (Oszillator-Stimmen, Filter, Drive, Delay, LFO-Modulation,
 * Output), Mischpult-Kanaele mit Mute/Solo und ein Master-Analyser fuer die
 * Visualisierung. Wie machine-audio.js gegen echte und Fake-Kontexte.
 */
(function (root, factory) {
  if (typeof module === "object" && module !== null && module.exports) {
    module.exports = factory();
  } else {
    root.MachineDawAudio = factory();
  }
})(typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : this), function () {
  "use strict";

  var CURVE_SAMPLES = 1024;
  var ANALYSER_FFT = 2048;

  function clamp(value, min, max) {
    if (value < min) return min;
    if (value > max) return max;
    return value;
  }

  function num(value, fallback) {
    return typeof value === "number" && isFinite(value) ? value : fallback;
  }

  function noteToFrequency(midi) {
    return 440 * Math.pow(2, (midi - 69) / 12);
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

  function setValue(param, value) {
    if (param && typeof param === "object" && "value" in param) {
      param.value = value;
    }
  }

  function rampTo(param, value, time) {
    if (param && typeof param.linearRampToValueAtTime === "function") {
      param.linearRampToValueAtTime(value, time);
    } else {
      setValue(param, value);
    }
  }

  function cancelAndHold(param, time) {
    if (param && typeof param.cancelScheduledValues === "function") {
      param.cancelScheduledValues(time);
    }
    if (param && typeof param.setValueAtTime === "function") {
      param.setValueAtTime(num(param.value, 0), time);
    }
  }

  function createEngine() {
    var state = {
      context: null,
      snapshot: null,
      running: false,
      nodes: [],
      moduleNodes: {}, // id -> { input, output, channelGain, panner, type nodes... }
      lfos: [], // { oscillator, depthGain, moduleId }
      voices: [], // { moduleId, midi, oscillator, gain, release }
      heldNotes: {}, // midi -> true (fuer Rebuilds)
      masterGain: null,
      compressor: null,
      analyser: null,
      signature: ""
    };

    function track(node) {
      state.nodes.push(node);
      return node;
    }

    function teardownGraph() {
      for (var i = 0; i < state.voices.length; i++) {
        try { state.voices[i].oscillator.stop(); } catch (err) { /* schon gestoppt */ }
      }
      state.voices = [];
      for (var j = 0; j < state.lfos.length; j++) {
        try { state.lfos[j].oscillator.stop(); } catch (err) { /* schon gestoppt */ }
      }
      state.lfos = [];
      for (var k = 0; k < state.nodes.length; k++) {
        try { state.nodes[k].disconnect(); } catch (err) { /* schon getrennt */ }
      }
      state.nodes = [];
      state.moduleNodes = {};
      state.masterGain = null;
      state.compressor = null;
      state.analyser = null;
    }

    function buildGraph(snapshot) {
      var ctx = state.context;
      var masterGain = track(ctx.createGain());
      var compressor = track(ctx.createDynamicsCompressor());
      var analyser = track(ctx.createAnalyser());
      analyser.fftSize = ANALYSER_FFT;
      masterGain.connect(compressor);
      compressor.connect(analyser);
      // Optionaler Mixer-Ausgang (Default: destination).
      analyser.connect(state.output || ctx.destination);
      state.masterGain = masterGain;
      state.compressor = compressor;
      state.analyser = analyser;

      // Nur Kettenenden speisen den Master direkt: Module mit ausgehendem
      // Audio-Kabel klingeln nicht mehr zusaetzlich trocken am Master vorbei
      // (das maskierte zuvor Filter/Drive/Delay in Serienketten). LFOs sind
      // Modulatoren und speisen nie. Kabel werden hinter dem Kanalzug
      // abgegriffen (post-Panner), damit Gain/Pan/Mute/Solo eines Moduls
      // sein Signal auch auf dem Kabelweg formt.
      var hasOutgoingAudio = {};
      for (var c0 = 0; c0 < snapshot.connections.length; c0++) {
        var conn0 = snapshot.connections[c0];
        var src0 = findModuleSnapshot(snapshot, conn0.from);
        var tgt0 = findModuleSnapshot(snapshot, conn0.to);
        if (src0 && tgt0 && src0.type !== "lfo" && tgt0.inputs > 0) {
          hasOutgoingAudio[conn0.from] = true;
        }
      }

      // Pro Modul: Output-Bus -> Kanal-Gain -> Pan -> (nur Kettenenden:) Master.
      for (var i = 0; i < snapshot.modules.length; i++) {
        var module = snapshot.modules[i];
        var outputBus = track(ctx.createGain());
        var channelGain = track(ctx.createGain());
        var panner = typeof ctx.createStereoPanner === "function"
          ? track(ctx.createStereoPanner())
          : track(ctx.createGain());
        outputBus.connect(channelGain);
        channelGain.connect(panner);
        if (module.type !== "lfo" && !hasOutgoingAudio[module.id]) {
          panner.connect(masterGain);
        }

        var nodes = {
          output: outputBus,
          channelGain: channelGain,
          panner: panner,
          input: null,
          filter: null,
          shaper: null,
          delay: null,
          dry: null,
          wet: null,
          feedback: null
        };

        if (module.inputs > 0) {
          nodes.input = track(ctx.createGain());
        }

        if (module.type === "filter") {
          var filter = track(ctx.createBiquadFilter());
          nodes.input.connect(filter);
          filter.connect(outputBus);
          nodes.filter = filter;
        } else if (module.type === "drive") {
          var shaper = track(ctx.createWaveShaper());
          nodes.input.connect(shaper);
          shaper.connect(outputBus);
          nodes.shaper = shaper;
        } else if (module.type === "delay") {
          var delay = track(ctx.createDelay(2));
          var dry = track(ctx.createGain());
          var wet = track(ctx.createGain());
          var feedback = track(ctx.createGain());
          nodes.input.connect(dry);
          dry.connect(outputBus);
          nodes.input.connect(delay);
          delay.connect(wet);
          wet.connect(outputBus);
          delay.connect(feedback);
          feedback.connect(delay);
          nodes.delay = delay;
          nodes.dry = dry;
          nodes.wet = wet;
          nodes.feedback = feedback;
        } else if (module.type === "output" && nodes.input) {
          nodes.input.connect(outputBus);
        }

        state.moduleNodes[module.id] = nodes;
      }

      // Patch-Kabel: Output-Bus -> Input-Bus; LFO moduliert Ziel-Parameter.
      for (var c = 0; c < snapshot.connections.length; c++) {
        var connection = snapshot.connections[c];
        var source = state.moduleNodes[connection.from];
        var target = state.moduleNodes[connection.to];
        var sourceModule = findModuleSnapshot(snapshot, connection.from);
        var targetModule = findModuleSnapshot(snapshot, connection.to);
        if (!source || !target || !sourceModule || !targetModule) continue;

        if (sourceModule.type === "lfo") {
          var lfoOsc = track(ctx.createOscillator());
          lfoOsc.type = "sine";
          var depthGain = track(ctx.createGain());
          lfoOsc.connect(depthGain);
          connectLfoTarget(depthGain, target, targetModule);
          lfoOsc.start();
          state.lfos.push({ oscillator: lfoOsc, depthGain: depthGain, moduleId: connection.from, targetId: connection.to });
        } else if (source.panner && target.input) {
          // Kabel hinter dem Kanalzug: Gain/Pan/Mute/Solo der Quelle wirken
          // auch auf das weitergeleitete Signal.
          source.panner.connect(target.input);
        }
      }
    }

    function findModuleSnapshot(snapshot, id) {
      for (var i = 0; i < snapshot.modules.length; i++) {
        if (snapshot.modules[i].id === id) return snapshot.modules[i];
      }
      return null;
    }

    function connectLfoTarget(depthGain, targetNodes, targetModule) {
      if (targetModule.type === "filter" && targetNodes.filter && targetNodes.filter.frequency) {
        depthGain.connect(targetNodes.filter.frequency);
      } else if (targetModule.type === "delay" && targetNodes.delay && targetNodes.delay.delayTime) {
        depthGain.connect(targetNodes.delay.delayTime);
      } else if (targetNodes.channelGain && targetNodes.channelGain.gain) {
        // Tremolo auf den Kanal des Ziels (Drive, Osc, Output).
        depthGain.connect(targetNodes.channelGain.gain);
      }
    }

    function applyParams(snapshot) {
      var ctx = state.context;
      if (!ctx) return;
      setValue(state.masterGain && state.masterGain.gain, num(snapshot.master.gain, 0.8));

      for (var i = 0; i < snapshot.modules.length; i++) {
        var module = snapshot.modules[i];
        var nodes = state.moduleNodes[module.id];
        if (!nodes) continue;
        var params = module.params || {};

        setValue(nodes.channelGain && nodes.channelGain.gain, num(module.effectiveGain, 0));
        if (nodes.panner && nodes.panner.pan) {
          setValue(nodes.panner.pan, num(module.channel.pan, 0));
        }

        if (module.type === "filter" && nodes.filter) {
          nodes.filter.type = params.type || "lowpass";
          setValue(nodes.filter.frequency, num(params.frequency, 1200));
          setValue(nodes.filter.Q, num(params.q, 1));
        } else if (module.type === "drive" && nodes.shaper) {
          nodes.shaper.curve = makeDriveCurve(num(params.amount, 0));
          if ("oversample" in nodes.shaper) {
            nodes.shaper.oversample = params.amount > 0 ? "2x" : "none";
          }
        } else if (module.type === "delay" && nodes.delay) {
          setValue(nodes.delay.delayTime, num(params.time, 0.25));
          setValue(nodes.feedback && nodes.feedback.gain, num(params.feedback, 0.35));
          setValue(nodes.wet && nodes.wet.gain, num(params.mix, 0.4));
          setValue(nodes.dry && nodes.dry.gain, 1 - num(params.mix, 0.4) * 0.5);
        }
      }

      // LFO-Raten und Tiefen je nach Zieltyp skalieren.
      for (var l = 0; l < state.lfos.length; l++) {
        var lfo = state.lfos[l];
        var lfoModule = findModuleSnapshot(snapshot, lfo.moduleId);
        var targetModule = findModuleSnapshot(snapshot, lfo.targetId);
        if (!lfoModule || !targetModule) continue;
        var rate = num(lfoModule.params.rate, 2);
        var depth = num(lfoModule.params.depth, 0.5);
        setValue(lfo.oscillator.frequency, rate);
        var depthValue = depth * 0.3;
        if (targetModule.type === "filter") {
          depthValue = depth * num(targetModule.params.frequency, 1200);
        } else if (targetModule.type === "delay") {
          depthValue = depth * num(targetModule.params.time, 0.25) * 0.5;
        }
        setValue(lfo.depthGain.gain, depthValue);
      }
    }

    function start(context, snapshot, output) {
      if (!context) {
        throw new Error("MachineDawAudio.start(context, snapshot) braucht einen AudioContext");
      }
      if (state.running) stop();
      state.context = context;
      state.output = output || null;
      state.snapshot = snapshot;
      state.signature = snapshot.structureSignature || "";
      buildGraph(snapshot);
      applyParams(snapshot);
      state.running = true;
      // Gehaltene Noten nach Rebuild/Start erneut anschlagen.
      var held = Object.keys(state.heldNotes);
      for (var i = 0; i < held.length; i++) {
        noteOn(Number(held[i]), 0.8);
      }
    }

    function stop() {
      state.running = false;
      teardownGraph();
      // Der geteilte Kontext bleibt bewusst offen.
    }

    function sync(snapshot) {
      if (!snapshot) return;
      var previousSignature = state.signature;
      state.snapshot = snapshot;
      state.signature = snapshot.structureSignature || "";
      if (!state.running || !state.context) return;
      if (state.signature !== previousSignature) {
        // Struktur geaendert: Graph neu aufbauen, gehaltene Noten bleiben.
        var held = Object.keys(state.heldNotes);
        teardownGraph();
        buildGraph(snapshot);
        applyParams(snapshot);
        for (var i = 0; i < held.length; i++) {
          noteOn(Number(held[i]), 0.8);
        }
        return;
      }
      applyParams(snapshot);
    }

    function noteOn(midi, velocity) {
      var note = Math.round(num(midi, 60));
      var vel = clamp(num(velocity, 0.8), 0, 1);
      state.heldNotes[note] = true;
      if (!state.running || !state.context || !state.snapshot) return;
      var now = num(state.context.currentTime, 0);

      for (var i = 0; i < state.snapshot.modules.length; i++) {
        var module = state.snapshot.modules[i];
        if (module.type !== "osc") continue;
        var nodes = state.moduleNodes[module.id];
        if (!nodes) continue;
        var params = module.params || {};

        // Alten Voice derselben Note abloesen.
        noteOffVoice(module.id, note, true);

        var oscillator = track(state.context.createOscillator());
        oscillator.type = params.waveform || "sawtooth";
        setValue(oscillator.frequency, noteToFrequency(note + 12 * num(params.octave, 0)));
        if (oscillator.detune) {
          setValue(oscillator.detune, num(params.detune, 0));
        }
        var gain = track(state.context.createGain());
        setValue(gain.gain, 0);
        oscillator.connect(gain);
        gain.connect(nodes.output);

        var attack = Math.max(0.005, num(params.attack, 0.01));
        var peak = vel * num(params.gain, 0.5);
        if (gain.gain && typeof gain.gain.setValueAtTime === "function") {
          gain.gain.setValueAtTime(0, now);
        }
        rampTo(gain.gain, peak, now + attack);
        oscillator.start();
        state.voices.push({
          moduleId: module.id,
          midi: note,
          oscillator: oscillator,
          gain: gain,
          release: Math.max(0.05, num(params.release, 0.3))
        });
      }
    }

    function noteOffVoice(moduleId, midi, immediate) {
      var now = num(state.context ? state.context.currentTime : 0, 0);
      var remaining = [];
      for (var i = 0; i < state.voices.length; i++) {
        var voice = state.voices[i];
        if (voice.moduleId !== moduleId || voice.midi !== midi) {
          remaining.push(voice);
          continue;
        }
        var release = immediate ? 0.02 : voice.release;
        cancelAndHold(voice.gain.gain, now);
        rampTo(voice.gain.gain, 0, now + release);
        try {
          voice.oscillator.stop(now + release + 0.05);
        } catch (err) { /* schon gestoppt */ }
      }
      state.voices = remaining;
    }

    function noteOff(midi) {
      var note = Math.round(num(midi, 60));
      delete state.heldNotes[note];
      if (!state.running || !state.context) return;
      var moduleIds = Object.keys(state.moduleNodes);
      for (var i = 0; i < moduleIds.length; i++) {
        noteOffVoice(moduleIds[i], note, false);
      }
    }

    function allNotesOff() {
      state.heldNotes = {};
      var moduleIds = Object.keys(state.moduleNodes);
      var midis = {};
      for (var i = 0; i < state.voices.length; i++) {
        midis[state.voices[i].midi] = true;
      }
      for (var m = 0; m < moduleIds.length; m++) {
        for (var note in midis) {
          noteOffVoice(moduleIds[m], Number(note), false);
        }
      }
    }

    function getWaveform() {
      var analyser = state.analyser;
      if (!analyser || typeof analyser.getByteTimeDomainData !== "function") return null;
      var data = new Uint8Array(analyser.fftSize || ANALYSER_FFT);
      analyser.getByteTimeDomainData(data);
      return data;
    }

    function getFrequencyData() {
      var analyser = state.analyser;
      if (!analyser || typeof analyser.getByteFrequencyData !== "function") return null;
      var bins = analyser.frequencyBinCount || (analyser.fftSize ? analyser.fftSize / 2 : ANALYSER_FFT / 2);
      var data = new Uint8Array(bins);
      analyser.getByteFrequencyData(data);
      return data;
    }

    function getLevel() {
      var waveform = getWaveform();
      if (!waveform || waveform.length === 0) return 0;
      var sum = 0;
      for (var i = 0; i < waveform.length; i++) {
        var sample = (waveform[i] - 128) / 128;
        sum += sample * sample;
      }
      return Math.sqrt(sum / waveform.length);
    }

    function getStatus() {
      return {
        running: state.running,
        contextState: state.context ? state.context.state : "none",
        voices: state.voices.length,
        heldNotes: Object.keys(state.heldNotes).length
      };
    }

    return {
      start: start,
      stop: stop,
      sync: sync,
      noteOn: noteOn,
      noteOff: noteOff,
      allNotesOff: allNotesOff,
      getWaveform: getWaveform,
      getFrequencyData: getFrequencyData,
      getLevel: getLevel,
      getStatus: getStatus
    };
  }

  return { createEngine: createEngine, noteToFrequency: noteToFrequency, makeDriveCurve: makeDriveCurve };
});
