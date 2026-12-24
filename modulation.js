/*
 * modulation.js — Modell fuer die Störgeist-Modulations-Racks.
 *
 * Pro Kanal (Beat, Bass, Melodie) ein LFO (Dauerwelle auf ein Ziel) und
 * eine Trigger-Huellkurve (feuer pro Note bzw. Loop-Durchlauf). Reine
 * Logik ohne Audio: Normalisierung, Sync-Raten und Ziel-Skalierung.
 * UMD: window.ModulationGame im Browser, module.exports unter Node.
 */
(function attachModulationGame(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.ModulationGame = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createModulationGameModule() {
  "use strict";

  const LFO_WAVES = Object.freeze(["sine", "triangle", "sawtooth", "square"]);
  const WAVE_LABELS = Object.freeze({
    sine: "Sinus",
    triangle: "Dreieck",
    sawtooth: "Sägezahn",
    square: "Rechteck",
  });
  // Ziele: cutoff = Filterfrequenz, volume = Lautstaerke (Tremolo),
  // pan = Panorama, pitch = Tonhoehe (Vibrato, in Cent).
  const TARGETS = Object.freeze(["cutoff", "volume", "pan", "pitch"]);
  const TARGET_LABELS = Object.freeze({
    cutoff: "Filter",
    volume: "Lautstärke",
    pan: "Pan",
    pitch: "Pitch",
  });
  // Sync in 16tel-Schritten pro LFO-Zyklus; 0 = freie Rate in Hz.
  const SYNC_STEPS = Object.freeze([0, 4, 8, 16, 32, 64]);
  const SYNC_LABELS = Object.freeze({
    0: "frei",
    4: "1/4",
    8: "1/2",
    16: "1 Takt",
    32: "2 Takte",
    64: "4 Takte",
  });

  const MIN_RATE = 0.02;
  const MAX_RATE = 20;
  const MIN_DECAY = 0.05;
  const MAX_DECAY = 4;

  // Skalierung der Tiefe je Ziel (Engine multipliziert depth damit):
  // cutoff in Hz, volume als Gain-Anteil, pan als Panorama-Anteil,
  // pitch in Cent.
  const TARGET_SCALES = Object.freeze({
    cutoff: 6000,
    volume: 0.4,
    pan: 1,
    pitch: 120,
  });

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function num(value, fallback) {
    return typeof value === "number" && Number.isFinite(value) ? value : fallback;
  }

  function normalizeTarget(value, fallback) {
    return TARGETS.includes(value) ? value : fallback;
  }

  function normalizeLfo(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    const sync = SYNC_STEPS.includes(Number(source.sync)) ? Number(source.sync) : 0;
    return {
      on: Boolean(source.on),
      wave: LFO_WAVES.includes(source.wave) ? source.wave : "sine",
      rate: clamp(num(source.rate, 0.5), MIN_RATE, MAX_RATE),
      sync,
      depth: clamp(num(source.depth, 0.3), 0, 1),
      target: normalizeTarget(source.target, "cutoff"),
    };
  }

  function normalizeTrigger(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    return {
      on: Boolean(source.on),
      target: normalizeTarget(source.target, "cutoff"),
      depth: clamp(num(source.depth, 0.4), 0, 1),
      decay: clamp(num(source.decay, 0.8), MIN_DECAY, MAX_DECAY),
    };
  }

  function normalizeModulation(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    return {
      lfo: normalizeLfo(source.lfo),
      trigger: normalizeTrigger(source.trigger),
    };
  }

  function createModulation() {
    return normalizeModulation(null);
  }

  function setLfo(modulation, key, value) {
    const current = normalizeModulation(modulation);
    const lfo = { ...current.lfo };
    if (key === "on") {
      lfo.on = Boolean(value);
    } else if (key === "wave") {
      lfo.wave = LFO_WAVES.includes(value) ? value : lfo.wave;
    } else if (key === "rate") {
      lfo.rate = clamp(num(value, lfo.rate), MIN_RATE, MAX_RATE);
    } else if (key === "sync") {
      lfo.sync = SYNC_STEPS.includes(Number(value)) ? Number(value) : lfo.sync;
    } else if (key === "depth") {
      lfo.depth = clamp(num(value, lfo.depth), 0, 1);
    } else if (key === "target") {
      lfo.target = normalizeTarget(value, lfo.target);
    }
    return { ...current, lfo };
  }

  function setTrigger(modulation, key, value) {
    const current = normalizeModulation(modulation);
    const trigger = { ...current.trigger };
    if (key === "on") {
      trigger.on = Boolean(value);
    } else if (key === "target") {
      trigger.target = normalizeTarget(value, trigger.target);
    } else if (key === "depth") {
      trigger.depth = clamp(num(value, trigger.depth), 0, 1);
    } else if (key === "decay") {
      trigger.decay = clamp(num(value, trigger.decay), MIN_DECAY, MAX_DECAY);
    }
    return { ...current, trigger };
  }

  // Effektive LFO-Frequenz in Hz: bei Sync haengt die Rate am Tempo.
  // Ein 16tel dauert 60 / Tempo / 4 Sekunden, ein Zyklus aus sync
  // Schritten also sync * 60 / (Tempo * 4) -> Rate = Tempo / (15 * sync).
  function lfoRateHz(lfo, tempo) {
    const current = normalizeLfo(lfo);
    if (current.sync > 0) {
      const safeTempo = clamp(num(tempo, 100), 40, 240);
      return safeTempo / (15 * current.sync);
    }
    return current.rate;
  }

  // Skalierungsfaktor fuer die LFO-Tiefe am jeweiligen Ziel.
  function targetScale(target) {
    return TARGET_SCALES[normalizeTarget(target, "cutoff")];
  }

  return {
    LFO_WAVES,
    WAVE_LABELS,
    TARGETS,
    TARGET_LABELS,
    SYNC_STEPS,
    SYNC_LABELS,
    TARGET_SCALES,
    MIN_RATE,
    MAX_RATE,
    MIN_DECAY,
    MAX_DECAY,
    normalizeLfo,
    normalizeTrigger,
    normalizeModulation,
    createModulation,
    setLfo,
    setTrigger,
    lfoRateHz,
    targetScale,
  };
});
