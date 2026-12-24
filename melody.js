/*
 * melody.js — Modell fuer die Störgeist-Melodie-Spuren.
 *
 * Zwei unabhaengige Sequenzer-Spuren (Melodie 1/2) mit Note pro Schritt,
 * Akzent, Wellenform, Oktave und Gain. Die Spurlaenge folgt der Beat-Chain
 * (16..64 Schritte). Reine Logik ohne Audio, UMD wie bass.js.
 * UMD: window.MelodyGame im Browser, module.exports unter Node.
 */
(function attachMelodyGame(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.MelodyGame = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createMelodyGameModule() {
  "use strict";

  const MIN_STEPS = 16;
  const MAX_STEPS = 64;
  const DEFAULT_STEPS = 16;
  const TRACK_COUNT = 2;
  const MIN_TEMPO = 40;
  const MAX_TEMPO = 240;
  const BASE_MIDI = 60; // C4 — Melodie liegt ueber dem Bass
  const MAX_NOTE = 24; // zwei Oktaven Halbtone ab Basis

  // Velocity und Notenlaenge pro Schritt (gelten fuer alle Noten des
  // Schritts, also auch fuer Akkorde). Defaults sind neutral: velocity 1
  // und length 1 reproduzieren das bisherige Klangverhalten exakt.
  const VELOCITY_MIN = 0;
  const VELOCITY_MAX = 1;
  const VELOCITY_DEFAULT = 1;
  const LENGTH_MIN = 1;
  const LENGTH_MAX = 16;
  const LENGTH_DEFAULT = 1;
  const NOTE_NAMES = Object.freeze(["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]);
  const WAVEFORMS = Object.freeze(["sine", "triangle", "sawtooth", "square"]);
  // a-moll-pentatonisch fuer Randomize.
  const SCALE_STEPS = Object.freeze([0, 0, 3, 5, 7, 10, 12, 15]);

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function num(value, fallback) {
    return typeof value === "number" && Number.isFinite(value) ? value : fallback;
  }

  // Schritt-Modell: akkordfaehig ueber das notes-Array (Halbtoene ab C4).
  // Legacy-Schritte {on, note} werden auf notes gemappt; note bleibt als
  // tiefste Note fuer alte Helfer (Labels, Frequenzen) erhalten.
  function normalizeStep(step) {
    const raw = step && typeof step === "object" ? step : {};
    let notes;
    if (Array.isArray(raw.notes)) {
      const seen = new Set();
      notes = [];
      for (const value of raw.notes) {
        const note = Math.round(clamp(num(value, 0), 0, MAX_NOTE));
        if (!seen.has(note)) {
          seen.add(note);
          notes.push(note);
        }
      }
      notes.sort((a, b) => a - b);
    } else {
      notes = raw.on ? [Math.round(clamp(num(raw.note, 0), 0, MAX_NOTE))] : [];
    }
    const on = Array.isArray(raw.notes) ? notes.length > 0 : Boolean(raw.on);
    const active = on && notes.length === 0
      ? [Math.round(clamp(num(raw.note, 0), 0, MAX_NOTE))]
      : (on ? notes : []);
    const note = Math.round(clamp(num(raw.note, active.length > 0 ? active[0] : 0), 0, MAX_NOTE));
    return {
      on,
      notes: active,
      note,
      accent: Boolean(raw.accent),
      velocity: clamp(num(raw.velocity, VELOCITY_DEFAULT), VELOCITY_MIN, VELOCITY_MAX),
      length: Math.round(clamp(num(raw.length, LENGTH_DEFAULT), LENGTH_MIN, LENGTH_MAX)),
    };
  }

  function normalizeTrack(raw, index, length) {
    const source = raw && typeof raw === "object" ? raw : {};
    const rawSteps = Array.isArray(source.steps) ? source.steps : [];
    const steps = [];
    for (let stepIndex = 0; stepIndex < length; stepIndex += 1) {
      steps.push(normalizeStep(rawSteps[stepIndex]));
    }
    return {
      id: typeof source.id === "string" && source.id ? source.id : `melody-${index + 1}`,
      label: typeof source.label === "string" && source.label ? source.label : `Melodie ${index + 1}`,
      waveform: WAVEFORMS.includes(source.waveform) ? source.waveform : (index === 0 ? "triangle" : "sawtooth"),
      octave: Math.round(clamp(num(source.octave, 0), -2, 2)),
      gain: clamp(num(source.gain, 0.8), 0, 1.5),
      muted: Boolean(source.muted),
      steps,
    };
  }

  function normalizeMelody(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    const rawTracks = Array.isArray(source.tracks) ? source.tracks : [];
    const firstLength = rawTracks.length > 0 && Array.isArray(rawTracks[0].steps)
      ? rawTracks[0].steps.length
      : DEFAULT_STEPS;
    const length = Math.round(clamp(num(source.length, firstLength), MIN_STEPS, MAX_STEPS));
    const tracks = [];
    for (let index = 0; index < TRACK_COUNT; index += 1) {
      tracks.push(normalizeTrack(rawTracks[index], index, length));
    }
    return {
      tempo: clamp(num(source.tempo, 100), MIN_TEMPO, MAX_TEMPO),
      length,
      tracks,
    };
  }

  // Standard: zwei Spuren, die erste mit einer kleinen a-moll-Phrase.
  function createMelody() {
    const melody = normalizeMelody(null);
    const phrase = { 0: 0, 2: 3, 4: 7, 6: 5, 8: 3, 10: 0, 12: 10, 14: 7 };
    for (const [index, note] of Object.entries(phrase)) {
      melody.tracks[0].steps[Number(index)] = { on: true, note, accent: Number(index) % 8 === 0 };
    }
    melody.tracks[1].steps[4] = { on: true, note: 12, accent: false };
    melody.tracks[1].steps[12] = { on: true, note: 15, accent: true };
    return normalizeMelody(melody);
  }

  // Laenge anpassen (folgt der Beat-Chain). Bestehende Schritte bleiben.
  function resizeMelody(melody, length) {
    const current = normalizeMelody(melody);
    const target = Math.round(clamp(num(length, current.length), MIN_STEPS, MAX_STEPS));
    if (target === current.length) {
      return current;
    }
    return normalizeMelody({ ...current, length: target });
  }

  function trackAt(melody, trackIndex) {
    const current = normalizeMelody(melody);
    if (!Number.isInteger(trackIndex) || trackIndex < 0 || trackIndex >= current.tracks.length) {
      return null;
    }
    return current;
  }

  function mapStep(melody, trackIndex, stepIndex, fn) {
    const current = trackAt(melody, trackIndex);
    if (!current) {
      return normalizeMelody(melody);
    }
    const track = current.tracks[trackIndex];
    if (stepIndex < 0 || stepIndex >= track.steps.length) {
      return current;
    }
    const tracks = current.tracks.map((candidate, index) => (index === trackIndex
      ? { ...candidate, steps: candidate.steps.map((step, i) => (i === stepIndex ? normalizeStep(fn(step)) : step)) }
      : candidate));
    return { ...current, tracks };
  }

  function toggleStep(melody, trackIndex, stepIndex) {
    return mapStep(melody, trackIndex, stepIndex, (step) => (step.on
      ? { ...step, on: false, notes: [] }
      : { ...step, on: true, notes: step.notes.length > 0 ? step.notes : [step.note] }));
  }

  // Piano-Roll-Input: Note an/aus im Schritt (Akkorde ueber mehrere Noten).
  function toggleNote(melody, trackIndex, stepIndex, note) {
    const target = Math.round(clamp(num(note, 0), 0, MAX_NOTE));
    return mapStep(melody, trackIndex, stepIndex, (step) => {
      const notes = step.notes.slice();
      const existing = notes.indexOf(target);
      if (existing >= 0) {
        notes.splice(existing, 1);
      } else {
        notes.push(target);
        notes.sort((a, b) => a - b);
      }
      return {
        ...step,
        on: notes.length > 0,
        notes,
        note: notes.length > 0 ? notes[0] : step.note,
      };
    });
  }

  // Note setzen aktiviert den Schritt automatisch (Einzelnotiz, ersetzt Akkord).
  function setStepNote(melody, trackIndex, stepIndex, note) {
    return mapStep(melody, trackIndex, stepIndex, (step) => ({
      ...step,
      on: true,
      note: Math.round(clamp(num(note, step.note), 0, MAX_NOTE)),
      notes: [Math.round(clamp(num(note, step.note), 0, MAX_NOTE))],
    }));
  }

  function cycleStepNote(melody, trackIndex, stepIndex, direction) {
    const current = trackAt(melody, trackIndex);
    if (!current) {
      return normalizeMelody(melody);
    }
    const step = current.tracks[trackIndex].steps[stepIndex];
    if (!step) {
      return current;
    }
    const next = clamp(step.note + (direction < 0 ? -1 : 1), 0, MAX_NOTE);
    return setStepNote(current, trackIndex, stepIndex, next);
  }

  function toggleAccent(melody, trackIndex, stepIndex) {
    return mapStep(melody, trackIndex, stepIndex, (step) => ({ ...step, accent: !step.accent }));
  }

  // Velocity (0..1) und Notenlaenge (1..16 Schritte) pro Schritt setzen.
  // Beide Werte gelten fuer alle Noten des Schritts (auch Akkorde).
  function setStepVelocity(melody, trackIndex, stepIndex, value) {
    return mapStep(melody, trackIndex, stepIndex, (step) => ({
      ...step,
      velocity: clamp(num(value, num(step.velocity, VELOCITY_DEFAULT)), VELOCITY_MIN, VELOCITY_MAX),
    }));
  }

  function setStepLength(melody, trackIndex, stepIndex, value) {
    return mapStep(melody, trackIndex, stepIndex, (step) => ({
      ...step,
      length: Math.round(clamp(num(value, num(step.length, LENGTH_DEFAULT)), LENGTH_MIN, LENGTH_MAX)),
    }));
  }

  // Relative Verstellung fuer Mausrad-Bedienung (delta z. B. ±0.05 bzw. ±1).
  function adjustStepVelocity(melody, trackIndex, stepIndex, delta) {
    return mapStep(melody, trackIndex, stepIndex, (step) => ({
      ...step,
      velocity: clamp(
        Math.round((num(step.velocity, VELOCITY_DEFAULT) + num(delta, 0)) * 100) / 100,
        VELOCITY_MIN,
        VELOCITY_MAX,
      ),
    }));
  }

  function adjustStepLength(melody, trackIndex, stepIndex, delta) {
    return mapStep(melody, trackIndex, stepIndex, (step) => ({
      ...step,
      length: Math.round(clamp(num(step.length, LENGTH_DEFAULT) + num(delta, 0), LENGTH_MIN, LENGTH_MAX)),
    }));
  }

  function setTrackParam(melody, trackIndex, key, value) {
    const current = trackAt(melody, trackIndex);
    if (!current) {
      return normalizeMelody(melody);
    }
    const tracks = current.tracks.map((track, index) => {
      if (index !== trackIndex) {
        return track;
      }
      if (key === "waveform") {
        return { ...track, waveform: WAVEFORMS.includes(value) ? value : track.waveform };
      }
      if (key === "octave") {
        return { ...track, octave: Math.round(clamp(num(value, track.octave), -2, 2)) };
      }
      if (key === "gain") {
        return { ...track, gain: clamp(num(value, track.gain), 0, 1.5) };
      }
      if (key === "muted") {
        return { ...track, muted: Boolean(value) };
      }
      if (key === "label") {
        return { ...track, label: typeof value === "string" && value ? value : track.label };
      }
      return track;
    });
    return { ...current, tracks };
  }

  function setTempo(melody, tempo) {
    const current = normalizeMelody(melody);
    return { ...current, tempo: clamp(num(tempo, current.tempo), MIN_TEMPO, MAX_TEMPO) };
  }

  function clearTrack(melody, trackIndex) {
    const current = trackAt(melody, trackIndex);
    if (!current) {
      return normalizeMelody(melody);
    }
    const tracks = current.tracks.map((track, index) => (index === trackIndex
      ? { ...track, steps: track.steps.map(() => normalizeStep({ on: false, note: 0, accent: false })) }
      : track));
    return { ...current, tracks };
  }

  function midiToFrequency(midi) {
    return 440 * Math.pow(2, (midi - 69) / 12);
  }

  // Frequenz einer einzelnen Note (Halbton-Offset ab C4 plus Oktave der Spur).
  function frequencyForNote(track, note) {
    return midiToFrequency(BASE_MIDI + track.octave * 12 + Math.round(clamp(num(note, 0), 0, MAX_NOTE)));
  }

  // Noten eines Schritts (Akkord) als Halbton-Offsets; leer bei aus.
  function stepNotes(track, index) {
    const length = track.steps.length;
    const step = normalizeStep(track.steps[((index % length) + length) % length]);
    return step.on ? step.notes.slice() : [];
  }

  // Frequenzen eines Schritts (eine pro Akkordton).
  function stepFrequencies(track, index) {
    return stepNotes(track, index).map((note) => frequencyForNote(track, note));
  }

  // Frequenz eines Schritts: Basis C4 plus Oktave plus tiefste Note.
  function stepFrequency(track, index) {
    const length = track.steps.length;
    const step = normalizeStep(track.steps[((index % length) + length) % length]);
    return frequencyForNote(track, step.note);
  }

  function noteLabel(track, index) {
    const length = track.steps.length;
    const step = track.steps[((index % length) + length) % length];
    const midi = BASE_MIDI + track.octave * 12 + step.note;
    return `${NOTE_NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
  }

  function countActiveSteps(melody) {
    const current = normalizeMelody(melody);
    return current.tracks.reduce(
      (sum, track) => sum + track.steps.filter((step) => step.on).length,
      0,
    );
  }

  // Deterministischer Randomize fuer eine Spur.
  function randomizeTrack(melody, trackIndex, random, options = {}) {
    const rng = typeof random === "function" ? random : Math.random;
    const density = clamp(num(options.density, 0.3), 0.05, 0.9);
    const current = trackAt(melody, trackIndex);
    if (!current) {
      return normalizeMelody(melody);
    }
    const tracks = current.tracks.map((track, index) => {
      if (index !== trackIndex) {
        return track;
      }
      const steps = track.steps.map((step, stepIndex) => {
        const accentChance = stepIndex % 4 === 0 ? 1.5 : 1;
        if (rng() > density * accentChance) {
          return normalizeStep({ on: false, note: 0, accent: false });
        }
        return normalizeStep({
          on: true,
          note: SCALE_STEPS[Math.floor(rng() * SCALE_STEPS.length)],
          accent: stepIndex % 8 === 0 && rng() < 0.5,
        });
      });
      return { ...track, steps };
    });
    return { ...current, tracks };
  }

  return {
    MIN_STEPS,
    MAX_STEPS,
    DEFAULT_STEPS,
    TRACK_COUNT,
    MIN_TEMPO,
    MAX_TEMPO,
    BASE_MIDI,
    MAX_NOTE,
    VELOCITY_MIN,
    VELOCITY_MAX,
    VELOCITY_DEFAULT,
    LENGTH_MIN,
    LENGTH_MAX,
    LENGTH_DEFAULT,
    NOTE_NAMES,
    WAVEFORMS,
    SCALE_STEPS,
    normalizeStep,
    normalizeTrack,
    normalizeMelody,
    createMelody,
    resizeMelody,
    toggleStep,
    toggleNote,
    setStepNote,
    cycleStepNote,
    toggleAccent,
    setStepVelocity,
    setStepLength,
    adjustStepVelocity,
    adjustStepLength,
    setTrackParam,
    setTempo,
    clearTrack,
    midiToFrequency,
    frequencyForNote,
    stepNotes,
    stepFrequencies,
    stepFrequency,
    noteLabel,
    countActiveSteps,
    randomizeTrack,
  };
});
