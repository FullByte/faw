/*
 * beat.js — Pattern-Modell fuer den Störgeist-Beat-Sequenzer.
 *
 * Reine Logik ohne Audio: Pattern-Normalisierung, Swing-Timing,
 * Wahrscheinlichkeits-Trigger und deterministischer Randomize.
 * UMD: window.BeatGame im Browser, module.exports unter Node.
 */
(function attachBeatGame(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.BeatGame = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createBeatGameModule() {
  "use strict";

  const STEP_COUNT = 16;
  const MIN_TEMPO = 40;
  const MAX_TEMPO = 240;
  const MAX_SWING = 0.6;

  // Instrumente des Beat-Sequenzers. pitch=true bedeutet: die Spur hat
  // pro Schritt eine Tonhoehe (Halbtone ab Basisnote). fx=true bedeutet:
  // die Spur triggered Einmal-Effekte (Schritt.fx waehlt den Effekt,
  // velocity ist die Intensitaet).
  const INSTRUMENTS = Object.freeze([
    Object.freeze({ id: "kick", label: "Kick", pitch: false }),
    Object.freeze({ id: "snare", label: "Snare", pitch: false }),
    Object.freeze({ id: "hat", label: "HiHat", pitch: false }),
    Object.freeze({ id: "clap", label: "Clap", pitch: false }),
    Object.freeze({ id: "bass", label: "Bass", pitch: true, baseMidi: 36 }),
    Object.freeze({ id: "noise", label: "Rauschen", pitch: false }),
    Object.freeze({ id: "fx", label: "FX", pitch: false, fx: true }),
  ]);

  // Effekt-IDs der FX-Spur (spiegelt fx.js EFFECTS, damit beat.js unabhaengig bleibt).
  const FX_IDS = Object.freeze(["riser", "impact", "zap", "sweep", "glitch"]);

  // Pattern-Speicher: vier Slots (A-D) und eine Chain (Reihenfolge der
  // Slots beim Abspielen). Die Chain laengt den Beat auf bis zu
  // MAX_CHAIN * STEP_COUNT Schritte; Melodie- und Bass-Spuren folgen
  // dieser Laenge.
  const SLOT_COUNT = 4;
  const MAX_CHAIN = 4;
  const SLOT_LABELS = Object.freeze(["A", "B", "C", "D"]);

  const PROBABILITY_STEPS = Object.freeze([1, 0.75, 0.5, 0.25]);
  const VELOCITY_STEPS = Object.freeze([0.35, 0.6, 0.85, 1]);

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function num(value, fallback) {
    return typeof value === "number" && Number.isFinite(value) ? value : fallback;
  }

  function findInstrument(id) {
    return INSTRUMENTS.find((instrument) => instrument.id === id) || null;
  }

  function normalizeVelocity(value) {
    const v = num(value, 0);
    return clamp(v > 1 ? v / 127 : v, 0, 1);
  }

  function normalizeFxId(value) {
    return typeof value === "string" && FX_IDS.includes(value) ? value : null;
  }

  // Ein Step: velocity 0 = aus, probability = Trigger-Chance beim Schedule.
  // fx (nur FX-Spuren) waehlt den Einmal-Effekt, velocity ist dann die Intensitaet.
  function normalizeStep(step) {
    if (typeof step === "number") {
      return { velocity: normalizeVelocity(step), probability: 1, pitch: 0, fx: null };
    }
    const raw = step && typeof step === "object" ? step : {};
    return {
      velocity: normalizeVelocity(raw.velocity),
      probability: clamp(num(raw.probability, 1), 0, 1),
      pitch: Math.round(clamp(num(raw.pitch, 0), -24, 24)),
      fx: normalizeFxId(raw.fx),
    };
  }

  // Klang-Parameter pro Spur (Sound-Editor). Defaults erzeugen exakt den
  // bisherigen Klang: tune 0 und tone 0.5 sind Faktor 1, decay 1 und
  // fxGain 1 skalieren mit 1.
  //   tune   Halbtone (-24..24) — Tonhoehe der Spur
  //   decay  Faktor (0.1..4) — Laenge von Huellkurven und Effekt-Dauern
  //   tone   0..1 — Filterhelligkeit (0.5 = neutral, Faktor 0.25..4)
  //   fxGain 0..2 — zusaetzliche Intensitaet der FX-Spur (nur fx)
  function normalizeSound(raw) {
    const s = raw && typeof raw === "object" ? raw : {};
    return {
      tune: Math.round(clamp(num(s.tune, 0), -24, 24)),
      decay: clamp(num(s.decay, 1), 0.1, 4),
      tone: clamp(num(s.tone, 0.5), 0, 1),
      fxGain: clamp(num(s.fxGain, 1), 0, 2),
    };
  }

  // Regler-Spezifikation fuer den Sound-Editor der View. Die FX-Spur
  // bekommt statt Lautstaerke eine Intensitaet (fxGain) und eine Dauer.
  function soundControlsFor(instrumentId) {
    const percent = (value) => `${Math.round(value * 100)} %`;
    const tune = { key: "tune", label: "Tune", min: -24, max: 24, step: 1, format: (v) => `${v > 0 ? "+" : ""}${Math.round(v)} st` };
    const decay = { key: "decay", label: "Decay", min: 0.1, max: 4, step: 0.05, format: (v) => `${Number(v).toFixed(2)}x` };
    const tone = { key: "tone", label: "Ton", min: 0, max: 1, step: 0.01, format: percent };
    if (instrumentId === "fx") {
      return [
        { key: "fxGain", label: "Intensitaet", min: 0, max: 2, step: 0.05, format: percent },
        { ...decay, label: "Dauer" },
        tone,
        tune,
      ];
    }
    return [
      { key: "gain", label: "Lautstaerke", min: 0, max: 1.5, step: 0.05, format: percent },
      tune,
      decay,
      tone,
    ];
  }

  function normalizeTrack(track, index) {
    const raw = track && typeof track === "object" ? track : {};
    const instrument = findInstrument(raw.instrument) || INSTRUMENTS[index % INSTRUMENTS.length];
    const steps = [];
    for (let i = 0; i < STEP_COUNT; i++) {
      steps.push(normalizeStep(Array.isArray(raw.steps) ? raw.steps[i] : 0));
    }
    return {
      id: typeof raw.id === "string" && raw.id ? raw.id : `track-${index + 1}`,
      instrument: instrument.id,
      label: typeof raw.label === "string" && raw.label ? raw.label : instrument.label,
      muted: Boolean(raw.muted),
      gain: clamp(num(raw.gain, 0.9), 0, 1.5),
      sound: normalizeSound(raw.sound),
      steps,
    };
  }

  function defaultTrack(instrumentId, index) {
    const instrument = findInstrument(instrumentId) || INSTRUMENTS[0];
    return normalizeTrack({ instrument: instrument.id, label: instrument.label }, index);
  }

  // Standard-Pattern: ein brauchbarer Grundbeat, kein leeres Raster.
  function createDefaultPattern() {
    const kick = defaultTrack("kick", 0);
    const snare = defaultTrack("snare", 1);
    const hat = defaultTrack("hat", 2);
    const bass = defaultTrack("bass", 3);
    // Kick auf 1 und 3 (plus synkopierter 11), Snare auf 2 und 4.
    [0, 6, 8, 10].forEach((i) => { kick.steps[i].velocity = 1; });
    [4, 12].forEach((i) => { snare.steps[i].velocity = 0.9; });
    // HiHat auf allen Achteln, offene Betonung auf der 1.
    for (let i = 0; i < STEP_COUNT; i += 2) {
      hat.steps[i].velocity = i % 4 === 0 ? 0.8 : 0.5;
    }
    hat.steps[14].velocity = 0.7;
    // Basslauf in a-moll: A, A, C, E mit Oktave.
    const bassLine = { 0: 0, 3: 0, 6: 3, 8: 0, 11: 7, 14: 12 };
    for (const [index, pitch] of Object.entries(bassLine)) {
      bass.steps[Number(index)].velocity = 0.85;
      bass.steps[Number(index)].pitch = pitch;
    }
    return normalizePattern({
      tempo: 100,
      swing: 0.12,
      tracks: [kick, snare, hat, bass],
    });
  }

  function normalizePattern(pattern) {
    const raw = pattern && typeof pattern === "object" ? pattern : {};
    const tracks = Array.isArray(raw.tracks) && raw.tracks.length > 0
      ? raw.tracks.map(normalizeTrack)
      : [defaultTrack("kick", 0)];
    return {
      tempo: clamp(num(raw.tempo, 100), MIN_TEMPO, MAX_TEMPO),
      swing: clamp(num(raw.swing, 0), 0, MAX_SWING),
      tracks,
    };
  }

  // Swing verschiebt jeden ungeraden 16tel-Schritt um bis zu swing/2
  // eines Schritts nach hinten. Rueckgabe: zusaetzlicher Offset in Sekunden.
  function swingOffset(stepIndex, stepDur, swing) {
    if (stepIndex % 2 === 0) {
      return 0;
    }
    return stepDur * clamp(num(swing, 0), 0, MAX_SWING) * 0.5;
  }

  // Entscheidet, ob ein Step beim Scheduled-Durchlauf ausloest.
  // random() liefert [0, 1); injizierbar fuer deterministische Tests.
  function triggersStep(step, random) {
    const s = normalizeStep(step);
    if (!(s.velocity > 0)) {
      return false;
    }
    if (s.probability >= 1) {
      return true;
    }
    const roll = typeof random === "function" ? random() : Math.random();
    return roll < s.probability;
  }

  function midiToFrequency(midi) {
    return 440 * Math.pow(2, (midi - 69) / 12);
  }

  function trackFrequency(track, stepIndex) {
    const instrument = findInstrument(track.instrument);
    const step = normalizeStep(track.steps[stepIndex % STEP_COUNT]);
    const base = instrument && Number.isFinite(instrument.baseMidi) ? instrument.baseMidi : 36;
    return midiToFrequency(base + step.pitch);
  }

  // Zyklische Helfer fuer die UI (Mausrad): naechster Wert in einer Liste.
  function cycleValue(list, current, direction) {
    const index = list.findIndex((value) => Math.abs(value - current) < 1e-9);
    const start = index === -1 ? 0 : index;
    const next = (start + (direction < 0 ? -1 : 1) + list.length) % list.length;
    return list[next];
  }

  function cycleStepField(step, field, direction) {
    const s = normalizeStep(step);
    if (field === "velocity") {
      // 0 (aus) ist Teil des Zyklus: aus -> leise -> ... -> laut -> aus.
      const cycle = [0, ...VELOCITY_STEPS];
      return { ...s, velocity: cycleValue(cycle, s.velocity, direction) };
    }
    if (field === "probability") {
      return { ...s, probability: cycleValue(PROBABILITY_STEPS, s.probability, direction) };
    }
    if (field === "pitch") {
      return { ...s, pitch: clamp(s.pitch + (direction < 0 ? -1 : 1), -24, 24) };
    }
    if (field === "fx") {
      // Zyklus: aus -> riser -> impact -> zap -> sweep -> glitch -> aus.
      // Einschalten setzt eine sensible Intensitaet, Ausschalten schaltet stumm.
      const cycle = [null, ...FX_IDS];
      const index = cycle.findIndex((id) => id === s.fx);
      const start = index === -1 ? 0 : index;
      const next = cycle[(start + (direction < 0 ? -1 : 1) + cycle.length) % cycle.length];
      const velocity = next === null ? 0 : (s.velocity > 0 ? s.velocity : 0.8);
      return { ...s, fx: next, velocity };
    }
    return s;
  }

  // Deterministischer Randomize: würfelt Patterns aus dem RNG.
  // density steuert, wie voll die Spuren werden (0..1).
  function randomizePattern(pattern, random, options = {}) {
    const rng = typeof random === "function" ? random : Math.random;
    const density = clamp(num(options.density, 0.35), 0.05, 0.9);
    const current = normalizePattern(pattern);
    const tracks = current.tracks.map((track, trackIndex) => {
      const instrument = findInstrument(track.instrument);
      const steps = track.steps.map((step, stepIndex) => {
        // FX-Auswahl bleibt bei Randomize erhalten (nur Velocity wuerfelt neu).
        const previousFx = normalizeStep(step).fx;
        // Betonungen bleiben wahrscheinlicher: Schritt 0 und 4/8/12 dichter.
        const accent = stepIndex % 4 === 0 ? 1.6 : 1;
        const chance = density * accent * (trackIndex === 0 ? 1.3 : 1);
        if (rng() > chance) {
          return { velocity: 0, probability: 1, pitch: 0, fx: previousFx };
        }
        const velocity = VELOCITY_STEPS[Math.floor(rng() * VELOCITY_STEPS.length)];
        const probability = rng() < 0.25
          ? PROBABILITY_STEPS[1 + Math.floor(rng() * (PROBABILITY_STEPS.length - 1))]
          : 1;
        const pitch = instrument && instrument.pitch
          ? [0, 0, 3, 5, 7, 10, 12][Math.floor(rng() * 7)]
          : 0;
        return { velocity, probability, pitch, fx: previousFx };
      });
      // Kick und Snare bekommen eine stabile Grundstruktur.
      if (track.instrument === "kick") {
        steps[0] = { velocity: 1, probability: 1, pitch: 0, fx: null };
        if (rng() < 0.7) steps[8] = { velocity: 0.9, probability: 1, pitch: 0, fx: null };
      }
      if (track.instrument === "snare" && rng() < 0.8) {
        steps[4] = { velocity: 0.9, probability: 1, pitch: 0, fx: null };
        steps[12] = { velocity: 0.9, probability: 1, pitch: 0, fx: null };
      }
      return { ...track, steps };
    });
    return normalizePattern({
      tempo: current.tempo,
      swing: current.swing,
      tracks,
    });
  }

  // Weitere Tonspuren: Spur hinzufuegen (Instrument optional doppelt mit
  // eigenem Label) und entfernen. Mindestens eine Spur bleibt immer.
  function addTrack(pattern, instrumentId) {
    const current = normalizePattern(pattern);
    const instrument = findInstrument(instrumentId) || INSTRUMENTS[current.tracks.length % INSTRUMENTS.length];
    const sameCount = current.tracks.filter((track) => track.instrument === instrument.id).length;
    const label = sameCount > 0 ? `${instrument.label} ${sameCount + 1}` : instrument.label;
    const track = normalizeTrack({ instrument: instrument.id, label, id: `track-${instrument.id}-${sameCount + 1}` }, current.tracks.length);
    return normalizePattern({ ...current, tracks: [...current.tracks, track] });
  }

  function removeTrack(pattern, trackId) {
    const current = normalizePattern(pattern);
    if (current.tracks.length <= 1) {
      return { pattern: current, ok: false, reason: "Mindestens eine Spur bleibt." };
    }
    const tracks = current.tracks.filter((track) => track.id !== trackId);
    if (tracks.length === current.tracks.length) {
      return { pattern: current, ok: false, reason: "Unbekannte Spur." };
    }
    return { pattern: normalizePattern({ ...current, tracks }), ok: true };
  }

  function countActiveSteps(pattern) {
    const p = normalizePattern(pattern);
    let count = 0;
    for (const track of p.tracks) {
      for (const step of track.steps) {
        if (normalizeStep(step).velocity > 0) {
          count += 1;
        }
      }
    }
    return count;
  }

  // ---------------------------------------------------------------- Song
  // Der Song macht den Beat verlaengerbar: das Edit-Pattern wird in
  // Slots gespeichert, die Chain legt die Abspiel-Reihenfolge fest.
  // Tempo und Swing gelten global fuer den ganzen Song.

  function normalizeSong(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    const tempo = clamp(num(source.tempo, 100), MIN_TEMPO, MAX_TEMPO);
    const swing = clamp(num(source.swing, 0), 0, MAX_SWING);
    const editRaw = source.edit && typeof source.edit === "object" ? source.edit : {};
    const edit = normalizePattern({ ...editRaw, tempo, swing });
    const slots = [];
    for (let index = 0; index < SLOT_COUNT; index += 1) {
      const slot = Array.isArray(source.slots) ? source.slots[index] : null;
      slots.push(slot && typeof slot === "object"
        ? normalizePattern({ ...slot, tempo, swing })
        : null);
    }
    let chain = Array.isArray(source.chain)
      ? source.chain.filter((entry) => Number.isInteger(entry) && entry >= 0 && entry < SLOT_COUNT)
      : [];
    if (chain.length === 0) {
      chain = [0];
    }
    return { tempo, swing, edit, slots, chain: chain.slice(0, MAX_CHAIN) };
  }

  // Neuer Song: das uebergebene Pattern liegt in Slot A und in der Chain.
  function createSong(pattern) {
    const base = normalizePattern(pattern || createDefaultPattern());
    return normalizeSong({
      tempo: base.tempo,
      swing: base.swing,
      edit: base,
      slots: [base, null, null, null],
      chain: [0],
    });
  }

  // Edit-Pattern in einen Slot speichern (ueberschreibt den Slot).
  function saveSlot(song, index) {
    const current = normalizeSong(song);
    if (!Number.isInteger(index) || index < 0 || index >= SLOT_COUNT) {
      return current;
    }
    const slots = current.slots.slice();
    slots[index] = normalizePattern({ ...current.edit, tempo: current.tempo, swing: current.swing });
    return { ...current, slots };
  }

  // Slot zurueck ins Edit-Pattern laden. Leere Slots aendern nichts.
  function loadSlot(song, index) {
    const current = normalizeSong(song);
    if (!Number.isInteger(index) || index < 0 || index >= SLOT_COUNT || !current.slots[index]) {
      return current;
    }
    const edit = normalizePattern({ ...current.slots[index], tempo: current.tempo, swing: current.swing });
    return { ...current, edit };
  }

  function clearSlot(song, index) {
    const current = normalizeSong(song);
    if (!Number.isInteger(index) || index < 0 || index >= SLOT_COUNT) {
      return current;
    }
    const slots = current.slots.slice();
    slots[index] = null;
    return { ...current, slots };
  }

  // Chain neu setzen (Reihenfolge der Slot-Indizes, 1..MAX_CHAIN Eintraege,
  // Wiederholungen erlaubt). Ungueltige Eintraege werden verworfen.
  function setChain(song, chain) {
    const current = normalizeSong(song);
    return normalizeSong({ ...current, chain: Array.isArray(chain) ? chain : current.chain });
  }

  // Patterns in Abspiel-Reihenfolge; leere Slots liefern null (Stille).
  function chainPatterns(song) {
    const current = normalizeSong(song);
    return current.chain.map((index) => current.slots[index] || null);
  }

  // Gesamtlaenge des Songs in 16tel-Schritten — die Melodie- und
  // Bass-Spuren richten ihre Laenge danach aus.
  function songStepCount(song) {
    return normalizeSong(song).chain.length * STEP_COUNT;
  }

  return {
    STEP_COUNT,
    MIN_TEMPO,
    MAX_TEMPO,
    MAX_SWING,
    INSTRUMENTS,
    FX_IDS,
    SLOT_COUNT,
    MAX_CHAIN,
    SLOT_LABELS,
    PROBABILITY_STEPS,
    VELOCITY_STEPS,
    findInstrument,
    normalizeStep,
    normalizeTrack,
    normalizePattern,
    normalizeSound,
    soundControlsFor,
    createDefaultPattern,
    defaultTrack,
    swingOffset,
    triggersStep,
    midiToFrequency,
    trackFrequency,
    cycleValue,
    cycleStepField,
    randomizePattern,
    addTrack,
    removeTrack,
    countActiveSteps,
    normalizeSong,
    createSong,
    saveSlot,
    loadSlot,
    clearSlot,
    setChain,
    chainPatterns,
    songStepCount,
  };
});
