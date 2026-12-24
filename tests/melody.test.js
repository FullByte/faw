const test = require("node:test");
const assert = require("node:assert/strict");
const Melody = require("../melody.js");

test("standard: zwei Spuren mit Phrase, unterschiedliche Wellenformen", () => {
  const melody = Melody.createMelody();
  assert.equal(melody.tracks.length, 2);
  assert.equal(melody.length, 16);
  assert.equal(melody.tracks[0].label, "Melodie 1");
  assert.equal(melody.tracks[1].label, "Melodie 2");
  assert.notEqual(melody.tracks[0].waveform, melody.tracks[1].waveform);
  assert.ok(Melody.countActiveSteps(melody) >= 8, "Standard-Phrase ist spielbar");
  assert.equal(melody.tempo, 100);
});

test("normalize fuellt auf und clampt", () => {
  const melody = Melody.normalizeMelody({ tempo: 999, tracks: [{ waveform: "kaputt", octave: 9, steps: "x" }] });
  assert.equal(melody.tempo, Melody.MAX_TEMPO);
  assert.equal(melody.tracks.length, 2);
  assert.equal(melody.tracks[0].waveform, "triangle", "Default-Welle Spur 1");
  assert.equal(melody.tracks[0].octave, 2, "Oktave geclampt");
  assert.equal(melody.tracks[0].steps.length, 16);
  assert.ok(melody.tracks[0].steps.every((step) => step.on === false));
  const long = Melody.normalizeMelody({ length: 999 });
  assert.equal(long.length, Melody.MAX_STEPS);
  assert.equal(long.tracks[1].steps.length, Melody.MAX_STEPS);
});

test("schritte: toggle, note, accent mit gueltigen indices", () => {
  let melody = Melody.createMelody();
  melody = Melody.clearTrack(melody, 0);
  assert.equal(Melody.countActiveSteps(melody), 2, "nur Spur 2 bleibt");

  melody = Melody.toggleStep(melody, 0, 3);
  assert.equal(melody.tracks[0].steps[3].on, true);
  melody = Melody.toggleStep(melody, 0, 3);
  assert.equal(melody.tracks[0].steps[3].on, false);

  melody = Melody.setStepNote(melody, 0, 5, 7);
  assert.equal(melody.tracks[0].steps[5].on, true, "Note setzen aktiviert");
  assert.equal(melody.tracks[0].steps[5].note, 7);
  melody = Melody.setStepNote(melody, 0, 5, 99);
  assert.equal(melody.tracks[0].steps[5].note, Melody.MAX_NOTE, "Note geclampt");

  melody = Melody.cycleStepNote(melody, 0, 5, -1);
  assert.equal(melody.tracks[0].steps[5].note, Melody.MAX_NOTE - 1);

  melody = Melody.toggleAccent(melody, 0, 5);
  assert.equal(melody.tracks[0].steps[5].accent, true);

  // Ungueltige Indizes aendern nichts.
  assert.deepEqual(Melody.toggleStep(melody, 0, 99), melody);
  assert.deepEqual(Melody.toggleStep(melody, 5, 0), melody);
  assert.deepEqual(Melody.setStepNote(melody, -1, 0, 3), melody);
});

test("spur-parameter: wellenform, oktave, gain, mute, label, tempo", () => {
  let melody = Melody.createMelody();
  melody = Melody.setTrackParam(melody, 1, "waveform", "square");
  assert.equal(melody.tracks[1].waveform, "square");
  melody = Melody.setTrackParam(melody, 1, "waveform", "kaputt");
  assert.equal(melody.tracks[1].waveform, "square");
  melody = Melody.setTrackParam(melody, 1, "octave", 1);
  assert.equal(melody.tracks[1].octave, 1);
  melody = Melody.setTrackParam(melody, 1, "octave", -9);
  assert.equal(melody.tracks[1].octave, -2);
  melody = Melody.setTrackParam(melody, 1, "gain", 0.4);
  assert.equal(melody.tracks[1].gain, 0.4);
  melody = Melody.setTrackParam(melody, 1, "muted", true);
  assert.equal(melody.tracks[1].muted, true);
  melody = Melody.setTrackParam(melody, 1, "label", "Pad");
  assert.equal(melody.tracks[1].label, "Pad");
  melody = Melody.setTempo(melody, 140);
  assert.equal(melody.tempo, 140);
  melody = Melody.setTempo(melody, 999);
  assert.equal(melody.tempo, Melody.MAX_TEMPO);
  // Andere Spur bleibt unberuehrt.
  assert.equal(melody.tracks[0].label, "Melodie 1");
});

test("resize folgt der beat-laenge und erhaelt schritte", () => {
  const melody = Melody.createMelody();
  const long = Melody.resizeMelody(melody, 48);
  assert.equal(long.length, 48);
  assert.equal(long.tracks[0].steps.length, 48);
  assert.equal(long.tracks[1].steps.length, 48);
  assert.equal(long.tracks[0].steps[0].on, true, "Phrase bleibt erhalten");
  assert.equal(long.tracks[0].steps[47].on, false, "neue Schritte aus");
  const short = Melody.resizeMelody(long, 16);
  assert.equal(short.length, 16);
  assert.equal(short.tracks[0].steps[0].on, true);
  assert.equal(Melody.resizeMelody(melody, 4).length, Melody.MIN_STEPS);
  assert.equal(Melody.resizeMelody(melody, 999).length, Melody.MAX_STEPS);
});

test("frequenzen und labels rechnen von C4 aus", () => {
  const melody = Melody.createMelody();
  const track = melody.tracks[0];
  assert.ok(Math.abs(Melody.stepFrequency(track, 0) - Melody.midiToFrequency(60)) < 1e-9, "C4 = 261,6 Hz");
  const up = Melody.setTrackParam(melody, 0, "octave", 1).tracks[0];
  assert.ok(Math.abs(Melody.stepFrequency(up, 0) - Melody.midiToFrequency(72)) < 1e-9, "Oktave höher");
  assert.equal(Melody.noteLabel(track, 0), "C4");
  const noted = Melody.setStepNote(melody, 0, 1, 7).tracks[0];
  assert.equal(Melody.noteLabel(noted, 1), "G4");
  // Zyklisch ueber die Spurlaenge.
  assert.ok(Melody.stepFrequency(track, 16) > 0);
});

test("randomize ist deterministisch und betrifft nur die zielspur", () => {
  const melody = Melody.createMelody();
  const sequence = (seed) => {
    let state = seed;
    return () => {
      state = (state * 1664525 + 1013904223) % 4294967296;
      return state / 4294967296;
    };
  };
  const a = Melody.randomizeTrack(melody, 0, sequence(42));
  const b = Melody.randomizeTrack(melody, 0, sequence(42));
  assert.deepEqual(a, b, "gleicher Seed -> gleiches Ergebnis");
  assert.deepEqual(a.tracks[1], melody.tracks[1], "Spur 2 unveraendert");
  const full = Melody.randomizeTrack(melody, 0, () => 0);
  assert.ok(full.tracks[0].steps.every((step) => step.on), "Zufall 0 fuellt die Spur");
});

test("akkorde: toggleNote fuellt notes-Array, Legacy-Schritte bleiben kompatibel", () => {
  // Legacy-Schritt {on, note} wird auf notes gemappt.
  const legacy = Melody.normalizeMelody({ tracks: [{ steps: [{ on: true, note: 5 }] }] });
  assert.deepEqual(legacy.tracks[0].steps[0].notes, [5]);
  assert.equal(legacy.tracks[0].steps[0].note, 5);
  const legacyOff = Melody.normalizeMelody({ tracks: [{ steps: [{ on: false, note: 3 }] }] });
  assert.deepEqual(legacyOff.tracks[0].steps[0].notes, []);
  assert.equal(legacyOff.tracks[0].steps[0].note, 3, "Note bleibt fuer Re-Aktivierung erhalten");

  let melody = Melody.clearTrack(Melody.createMelody(), 0);
  melody = Melody.toggleNote(melody, 0, 0, 0);
  assert.deepEqual(melody.tracks[0].steps[0].notes, [0]);
  assert.equal(melody.tracks[0].steps[0].on, true);
  melody = Melody.toggleNote(melody, 0, 0, 7);
  melody = Melody.toggleNote(melody, 0, 0, 4);
  assert.deepEqual(melody.tracks[0].steps[0].notes, [0, 4, 7], "sortierter Akkord");
  assert.equal(melody.tracks[0].steps[0].note, 0, "note ist die tiefste Note");
  // Entfernen: Mitte, dann Rest.
  melody = Melody.toggleNote(melody, 0, 0, 4);
  assert.deepEqual(melody.tracks[0].steps[0].notes, [0, 7]);
  melody = Melody.toggleNote(melody, 0, 0, 0);
  melody = Melody.toggleNote(melody, 0, 0, 7);
  assert.equal(melody.tracks[0].steps[0].on, false, "leer -> aus");
  assert.deepEqual(melody.tracks[0].steps[0].notes, []);
  // Ungueltige Indizes aendern nichts.
  assert.deepEqual(Melody.toggleNote(melody, 0, 99, 3), melody);
  assert.deepEqual(Melody.toggleNote(melody, 9, 0, 3), melody);
});

test("schritt-frequenzen: Akkord liefert eine Frequenz pro Note", () => {
  let melody = Melody.clearTrack(Melody.createMelody(), 0);
  melody = Melody.toggleNote(melody, 0, 2, 0);
  melody = Melody.toggleNote(melody, 0, 2, 7);
  const track = melody.tracks[0];
  assert.deepEqual(Melody.stepNotes(track, 2), [0, 7]);
  const freqs = Melody.stepFrequencies(track, 2);
  assert.equal(freqs.length, 2);
  assert.ok(Math.abs(freqs[0] - Melody.midiToFrequency(60)) < 1e-9, "C4");
  assert.ok(Math.abs(freqs[1] - Melody.midiToFrequency(67)) < 1e-9, "G4");
  assert.deepEqual(Melody.stepNotes(track, 3), [], "leerer Schritt");
  // stepFrequency bleibt die tiefste Note (Kompatibilitaet).
  assert.ok(Math.abs(Melody.stepFrequency(track, 2) - Melody.midiToFrequency(60)) < 1e-9);
});

test("velocity und laenge: neutrale defaults und clamping", () => {
  const step = Melody.normalizeStep({ on: true, note: 3 });
  assert.equal(step.velocity, Melody.VELOCITY_DEFAULT);
  assert.equal(step.length, Melody.LENGTH_DEFAULT);
  const overshoot = Melody.normalizeStep({ on: true, note: 3, velocity: 5, length: 99 });
  assert.equal(overshoot.velocity, Melody.VELOCITY_MAX);
  assert.equal(overshoot.length, Melody.LENGTH_MAX);
  const undershoot = Melody.normalizeStep({ on: true, note: 3, velocity: -1, length: 0 });
  assert.equal(undershoot.velocity, Melody.VELOCITY_MIN);
  assert.equal(undershoot.length, Melody.LENGTH_MIN);
});

test("setStepVelocity/setStepLength und adjust-Varianten mit clamping", () => {
  let melody = Melody.createMelody();
  melody = Melody.setStepNote(melody, 0, 0, 4);
  melody = Melody.setStepVelocity(melody, 0, 0, 0.3);
  assert.equal(Melody.normalizeStep(melody.tracks[0].steps[0]).velocity, 0.3);
  melody = Melody.adjustStepVelocity(melody, 0, 0, 0.05);
  assert.equal(Melody.normalizeStep(melody.tracks[0].steps[0]).velocity, 0.35);
  melody = Melody.adjustStepVelocity(melody, 0, 0, -1);
  assert.equal(Melody.normalizeStep(melody.tracks[0].steps[0]).velocity, 0, "clamping unten");
  melody = Melody.adjustStepVelocity(melody, 0, 0, 5);
  assert.equal(Melody.normalizeStep(melody.tracks[0].steps[0]).velocity, 1, "clamping oben");

  melody = Melody.setStepLength(melody, 0, 0, 4);
  assert.equal(Melody.normalizeStep(melody.tracks[0].steps[0]).length, 4);
  melody = Melody.adjustStepLength(melody, 0, 0, 1);
  assert.equal(Melody.normalizeStep(melody.tracks[0].steps[0]).length, 5);
  melody = Melody.adjustStepLength(melody, 0, 0, 100);
  assert.equal(Melody.normalizeStep(melody.tracks[0].steps[0]).length, Melody.LENGTH_MAX);
  melody = Melody.adjustStepLength(melody, 0, 0, -100);
  assert.equal(Melody.normalizeStep(melody.tracks[0].steps[0]).length, Melody.LENGTH_MIN);
});

test("toggleNote erhaelt velocity und laenge (auch bei akkorden)", () => {
  let melody = Melody.createMelody();
  melody = Melody.setStepNote(melody, 0, 0, 4);
  melody = Melody.setStepVelocity(melody, 0, 0, 0.5);
  melody = Melody.setStepLength(melody, 0, 0, 3);
  melody = Melody.toggleNote(melody, 0, 0, 7);
  const step = Melody.normalizeStep(melody.tracks[0].steps[0]);
  assert.deepEqual(step.notes, [4, 7]);
  assert.equal(step.velocity, 0.5);
  assert.equal(step.length, 3);
  melody = Melody.toggleNote(melody, 0, 0, 4);
  const rest = Melody.normalizeStep(melody.tracks[0].steps[0]);
  assert.deepEqual(rest.notes, [7]);
  assert.equal(rest.velocity, 0.5, "Werte bleiben nach Entfernen erhalten");
  assert.equal(rest.length, 3);
});
