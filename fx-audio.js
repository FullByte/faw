/*
 * fx-audio.js — Web-Audio-Engine fuer die Störgeist-Effekt-Pads.
 *
 * Synthetisiert fuenf Einmal-Effekte (Riser, Impact, Zap, Sweep,
 * Glitch) aus Oszillatoren, Filtern und — wenn der Kontext es kann —
 * Rausch-Puffern. Alle Aufrufe sind defensiv geguedet, damit auch
 * schlichte Mock-Kontexte ohne createBuffer funktionieren.
 * UMD: window.FxAudio im Browser, module.exports unter Node.
 */
(function (root, factory) {
  if (typeof module === "object" && module !== null && module.exports) {
    module.exports = factory(require("./fx.js"));
  } else {
    root.FxAudio = factory(root.FxGame);
  }
})(typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : this), function (FxGame) {
  "use strict";

  var MAX_VOICES = 64;
  var NOISE_SECONDS = 2;

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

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
    var randomFn = typeof opts.random === "function" ? opts.random : Math.random;
    var voices = [];
    var noiseBuffer = null;

    function track(node) {
      if (!node) return node;
      voices.push(node);
      if (voices.length > MAX_VOICES) {
        var old = voices.shift();
        try { old.disconnect(); } catch (err) { /* egal */ }
      }
      return node;
    }

    function getNoiseBuffer(context) {
      if (noiseBuffer) {
        return noiseBuffer;
      }
      if (typeof context.createBuffer !== "function") {
        return null;
      }
      var length = Math.floor((context.sampleRate || 44100) * NOISE_SECONDS);
      noiseBuffer = context.createBuffer(1, length, context.sampleRate || 44100);
      if (noiseBuffer && typeof noiseBuffer.getChannelData === "function") {
        var data = noiseBuffer.getChannelData(0);
        for (var i = 0; i < data.length; i += 1) {
          data[i] = randomFn() * 2 - 1;
        }
      }
      return noiseBuffer;
    }

    function makeNoise(context, time, duration) {
      var buffer = getNoiseBuffer(context);
      if (!buffer || typeof context.createBufferSource !== "function") {
        return null;
      }
      var source = track(context.createBufferSource());
      source.buffer = buffer;
      if (typeof source.start === "function") {
        source.start(time);
      }
      if (typeof source.stop === "function") {
        source.stop(time + duration);
      }
      return source;
    }

    function makeOsc(context, type, time, duration) {
      if (typeof context.createOscillator !== "function") {
        return null;
      }
      var osc = track(context.createOscillator());
      osc.type = type;
      if (typeof osc.start === "function") {
        osc.start(time);
      }
      if (typeof osc.stop === "function") {
        osc.stop(time + duration);
      }
      return osc;
    }

    function makeGain(context, time, peak, duration) {
      if (typeof context.createGain !== "function") {
        return null;
      }
      var gain = track(context.createGain());
      if (gain.gain) {
        setParam(gain.gain, 0.0001, time);
        rampParam(gain.gain, "linearRampToValueAtTime", peak, time + Math.min(0.02, duration * 0.2));
        rampParam(gain.gain, "exponentialRampToValueAtTime", 0.0001, time + duration);
      }
      return gain;
    }

    function makeFilter(context, type, time) {
      if (typeof context.createBiquadFilter !== "function") {
        return null;
      }
      var filter = track(context.createBiquadFilter());
      filter.type = type;
      return filter;
    }

    function connectChain(nodes, output) {
      var tail = null;
      for (var i = 0; i < nodes.length; i += 1) {
        if (!nodes[i]) continue;
        if (tail) {
          tail.connect(nodes[i]);
        }
        tail = nodes[i];
      }
      if (tail && output) {
        tail.connect(output);
      }
    }

    // Die fuenf Effekt-Rezepte. time = Startzeit, p = { duration, intensity }.
    var recipes = {
      riser: function (context, time, p, output) {
        var duration = p.duration;
        var noise = makeNoise(context, time, duration);
        var filter = makeFilter(context, "bandpass", time);
        var gain = makeGain(context, time, 0.05 + p.intensity * 0.5, duration);
        if (filter && filter.frequency) {
          setParam(filter.frequency, 300, time);
          rampParam(filter.frequency, "exponentialRampToValueAtTime", 300 + 5700 * p.intensity, time + duration);
        }
        if (filter && filter.Q) {
          setParam(filter.Q, 1.5, time);
        }
        connectChain([noise, filter, gain], output);
        // Ohne Rausch-Puffer: Oszillator-Sweep als Fallback.
        if (!noise) {
          var osc = makeOsc(context, "sawtooth", time, duration);
          if (osc && osc.frequency) {
            setParam(osc.frequency, 110, time);
            rampParam(osc.frequency, "exponentialRampToValueAtTime", 110 + 880 * p.intensity, time + duration);
          }
          connectChain([osc, gain], output);
        }
      },
      impact: function (context, time, p, output) {
        var duration = p.duration;
        var osc = makeOsc(context, "sine", time, duration);
        var gain = makeGain(context, time, 0.2 + p.intensity * 0.7, duration);
        if (osc && osc.frequency) {
          setParam(osc.frequency, 150, time);
          rampParam(osc.frequency, "exponentialRampToValueAtTime", 40, time + duration);
        }
        connectChain([osc, gain], output);
        var click = makeNoise(context, time, Math.min(0.08, duration));
        var clickGain = makeGain(context, time, p.intensity * 0.4, Math.min(0.08, duration));
        connectChain([click, clickGain], output);
      },
      zap: function (context, time, p, output) {
        var duration = Math.min(p.duration, 0.4);
        var osc = makeOsc(context, "square", time, duration);
        var gain = makeGain(context, time, 0.1 + p.intensity * 0.4, duration);
        if (osc && osc.frequency) {
          setParam(osc.frequency, 1800, time);
          rampParam(osc.frequency, "exponentialRampToValueAtTime", 120, time + duration);
        }
        connectChain([osc, gain], output);
      },
      sweep: function (context, time, p, output) {
        var duration = p.duration;
        var noise = makeNoise(context, time, duration);
        var filter = makeFilter(context, "lowpass", time);
        var gain = makeGain(context, time, 0.05 + p.intensity * 0.45, duration);
        if (filter && filter.frequency) {
          setParam(filter.frequency, 8000, time);
          rampParam(filter.frequency, "exponentialRampToValueAtTime", 200 + 100 * (1 - p.intensity), time + duration);
        }
        connectChain([noise, filter, gain], output);
        if (!noise) {
          var osc = makeOsc(context, "sawtooth", time, duration);
          if (osc && osc.frequency) {
            setParam(osc.frequency, 880, time);
            rampParam(osc.frequency, "exponentialRampToValueAtTime", 110, time + duration);
          }
          connectChain([osc, filter, gain], output);
        }
      },
      glitch: function (context, time, p, output) {
        var bleeps = 3 + Math.floor(randomFn() * 3);
        var step = p.duration / bleeps;
        for (var i = 0; i < bleeps; i += 1) {
          var at = time + i * step;
          var osc = makeOsc(context, "square", at, step * 0.8);
          var gain = makeGain(context, at, 0.05 + p.intensity * 0.35 * randomFn(), step * 0.8);
          if (osc && osc.frequency) {
            setParam(osc.frequency, 200 + Math.floor(randomFn() * 2400), at);
          }
          connectChain([osc, gain], output);
        }
      }
    };

    // Loest einen Effekt aus. fx = FxGame-Zustand (fuer die Parameter),
    // output = Mixer-Kanal. Rueckgabe: true, wenn etwas gespielt wurde.
    function trigger(context, fx, id, output) {
      var effect = FxGame.findEffect(id);
      if (!effect || !context) {
        return false;
      }
      var state = FxGame.normalizeFx(fx);
      var params = state.params[id];
      var time = typeof context.currentTime === "number" ? context.currentTime : 0;
      recipes[id](context, time, params, output || context.destination || null);
      return true;
    }

    return { trigger: trigger };
  }

  return { createEngine: createEngine };
});
