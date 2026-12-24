/*
 * bass.js — Modell fuer die Störgeist-Bassline (16-Schritt-Sequenzer).
 *
 * Reine Logik ohne Audio: Schritte mit Note und Akzent, Parameter
 * (Tempo, Oktave, Wellenform, Cutoff, Resonanz), deterministischer
 * Randomize im Stil des Beat-Sequenzers.
 * UMD: window.BassGame im Browser, module.exports unter Node.
 */
(function attachBassGame(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.BassGame = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createBassGameModule() {
  "use strict";

  const STEP_COUNT = 16;
  const MIN_STEPS = 16;
  const MAX_STEPS = 64; // folgt der Beat-Chain (bis zu 4 Patterns a 16 Schritte)
  const MIN_TEMPO = 40;
  const MAX_TEMPO = 240;
  const MIN_CUTOFF = 80;
  const MAX_CUTOFF = 4000;
  const ROOT_MIDI = 33; // A1 — tiefes, druckvolles Bass-Fundament
  const NOTE_NAMES = Object.freeze(["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]);
  const WAVEFORMS = Object.freeze(["sine", "triangle", "saw", "square"]);
  // Tonleiter fuer Randomize und Klavier-Vorschlag (a-moll-pentatonisch).
  const SCALE_STEPS = Object.freeze([0, 0, 3, 5, 7, 10, 12]);

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function num(value, fallback) {
    return typeof value === "number" && Number.isFinite(value) ? value : fallback;
  }

  function normalizeStep(step) {
    const raw = step && typeof step === "object" ? step : {};
    return {
      on: Boolean(raw.on),
      note: Math.round(clamp(num(raw.note, 0), 0, 12)),
      accent: Boolean(raw.accent),
    };
  }

  function normalizeBass(bass) {
    const raw = bass && typeof bass === "object" ? bass : {};
    const rawSteps = Array.isArray(raw.steps) ? raw.steps : [];
    const length = Math.round(clamp(rawSteps.length > 0 ? rawSteps.length : STEP_COUNT, MIN_STEPS, MAX_STEPS));
    const steps = [];
    for (let index = 0; index < length; index += 1) {
      steps.push(normalizeStep(rawSteps[index]));
    }
    return {
      tempo: clamp(num(raw.tempo, 100), MIN_TEMPO, MAX_TEMPO),
      octave: Math.round(clamp(num(raw.octave, 0), 0, 2)),
      waveform: WAVEFORMS.includes(raw.waveform) ? raw.waveform : "saw",
      cutoff: clamp(num(raw.cutoff, 500), MIN_CUTOFF, MAX_CUTOFF),
      resonance: clamp(num(raw.resonance, 0.3), 0, 1),
      // Klangdesign: Sub-Oktave, Glide, Drive, Gate (Notenlaenge) und Filter-Huelle.
      sub: clamp(num(raw.sub, 0), 0, 1),
      glide: clamp(num(raw.glide, 0), 0, 0.5),
      drive: clamp(num(raw.drive, 0), 0, 1),
      gate: clamp(num(raw.gate, 0.9), 0.1, 1),
      filterEnv: clamp(num(raw.filterEnv, 0.3), 0, 1),
      steps,
    };
  }

  // Standard-Bassline: a-moll-Groove mit Akzenten auf 1 und 3.
  function createBass() {
    const bass = normalizeBass(null);
    const line = { 0: 0, 3: 0, 6: 3, 8: 0, 11: 7, 14: 10 };
    for (const [index, note] of Object.entries(line)) {
      bass.steps[Number(index)] = { on: true, note, accent: Number(index) % 8 === 0 };
    }
    return bass;
  }

  function clearBass(bass) {
    const current = normalizeBass(bass);
    return { ...current, steps: current.steps.map(() => ({ on: false, note: 0, accent: false })) };
  }

  function toggleStep(bass, index) {
    const current = normalizeBass(bass);
    if (index < 0 || index >= current.steps.length) {
      return current;
    }
    const steps = current.steps.map((step, i) => (i === index ? { ...step, on: !step.on } : step));
    return { ...current, steps };
  }

  // Note setzen aktiviert den Schritt automatisch.
  function setStepNote(bass, index, note) {
    const current = normalizeBass(bass);
    if (index < 0 || index >= current.steps.length) {
      return current;
    }
    const steps = current.steps.map((step, i) => (i === index
      ? { ...step, on: true, note: Math.round(clamp(num(note, step.note), 0, 12)) }
      : step));
    return { ...current, steps };
  }

  function cycleStepNote(bass, index, direction) {
    const current = normalizeBass(bass);
    if (index < 0 || index >= current.steps.length) {
      return current;
    }
    const step = current.steps[index];
    const next = clamp(step.note + (direction < 0 ? -1 : 1), 0, 12);
    return setStepNote(current, index, next);
  }

  function toggleAccent(bass, index) {
    const current = normalizeBass(bass);
    if (index < 0 || index >= current.steps.length) {
      return current;
    }
    const steps = current.steps.map((step, i) => (i === index ? { ...step, accent: !step.accent } : step));
    return { ...current, steps };
  }

  // Laenge der Bass-Spur anpassen (folgt der Beat-Chain). Bestehende
  // Schritte bleiben erhalten, neue werden aus angefuellt.
  function resizeBass(bass, length) {
    const current = normalizeBass(bass);
    const target = Math.round(clamp(num(length, current.steps.length), MIN_STEPS, MAX_STEPS));
    if (target === current.steps.length) {
      return current;
    }
    const steps = current.steps.slice(0, target);
    while (steps.length < target) {
      steps.push({ on: false, note: 0, accent: false });
    }
    return { ...current, steps };
  }

  function setParam(bass, key, value) {
    const current = normalizeBass(bass);
    if (key === "tempo") {
      return { ...current, tempo: clamp(num(value, current.tempo), MIN_TEMPO, MAX_TEMPO) };
    }
    if (key === "octave") {
      return { ...current, octave: Math.round(clamp(num(value, current.octave), 0, 2)) };
    }
    if (key === "waveform") {
      return { ...current, waveform: WAVEFORMS.includes(value) ? value : current.waveform };
    }
    if (key === "cutoff") {
      return { ...current, cutoff: clamp(num(value, current.cutoff), MIN_CUTOFF, MAX_CUTOFF) };
    }
    if (key === "resonance") {
      return { ...current, resonance: clamp(num(value, current.resonance), 0, 1) };
    }
    if (key === "sub") {
      return { ...current, sub: clamp(num(value, current.sub), 0, 1) };
    }
    if (key === "glide") {
      return { ...current, glide: clamp(num(value, current.glide), 0, 0.5) };
    }
    if (key === "drive") {
      return { ...current, drive: clamp(num(value, current.drive), 0, 1) };
    }
    if (key === "gate") {
      return { ...current, gate: clamp(num(value, current.gate), 0.1, 1) };
    }
    if (key === "filterEnv") {
      return { ...current, filterEnv: clamp(num(value, current.filterEnv), 0, 1) };
    }
    return current;
  }

  function midiToFrequency(midi) {
    return 440 * Math.pow(2, (midi - 69) / 12);
  }

  // Frequenz eines Schritts: Grundton A1 plus Oktave plus Noten-Offset.
  function stepFrequency(bass, index) {
    const current = normalizeBass(bass);
    const length = current.steps.length;
    const step = current.steps[((index % length) + length) % length];
    return midiToFrequency(ROOT_MIDI + current.octave * 12 + step.note);
  }

  function noteLabel(bass, index) {
    const current = normalizeBass(bass);
    const length = current.steps.length;
    const step = current.steps[((index % length) + length) % length];
    const midi = ROOT_MIDI + current.octave * 12 + step.note;
    return `${NOTE_NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`;
  }

  function countActiveSteps(bass) {
    return normalizeBass(bass).steps.filter((step) => step.on).length;
  }

  // Deterministischer Randomize: Dichte steuert, wie voll die Line wird,
  // Akzente liegen bevorzugt auf den Vierteln.
  function randomizeBass(bass, random, options = {}) {
    const rng = typeof random === "function" ? random : Math.random;
    const density = clamp(num(options.density, 0.4), 0.1, 0.9);
    const current = normalizeBass(bass);
    const steps = current.steps.map((step, index) => {
      const accentChance = index % 4 === 0 ? 1.5 : 1;
      if (rng() > density * accentChance) {
        return { on: false, note: 0, accent: false };
      }
      return {
        on: true,
        note: SCALE_STEPS[Math.floor(rng() * SCALE_STEPS.length)],
        accent: index % 4 === 0 && rng() < 0.6,
      };
    });
    // Der erste Schritt bleibt als Anker meist gesetzt.
    if (!steps[0].on && rng() < 0.8) {
      steps[0] = { on: true, note: 0, accent: true };
    }
    return { ...current, steps };
  }

  return {
    STEP_COUNT,
    MIN_STEPS,
    MAX_STEPS,
    MIN_TEMPO,
    MAX_TEMPO,
    MIN_CUTOFF,
    MAX_CUTOFF,
    ROOT_MIDI,
    NOTE_NAMES,
    WAVEFORMS,
    SCALE_STEPS,
    normalizeStep,
    normalizeBass,
    createBass,
    clearBass,
    toggleStep,
    setStepNote,
    cycleStepNote,
    toggleAccent,
    resizeBass,
    setParam,
    midiToFrequency,
    stepFrequency,
    noteLabel,
    countActiveSteps,
    randomizeBass,
  };
});
