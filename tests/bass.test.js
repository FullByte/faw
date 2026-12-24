const test = require("node:test");
const assert = require("node:assert/strict");
const Bass = require("../bass.js");

test("createBass startet mit grooviger Standard-Bassline", () => {
  const bass = Bass.createBass();
  assert.equal(bass.steps.length, 16);
  assert.equal(bass.tempo, 100);
  assert.equal(bass.octave, 0);
  assert.equal(bass.waveform, "saw");
  assert.equal(bass.cutoff, 500);
  assert.equal(bass.resonance, 0.3);
  assert.equal(Bass.countActiveSteps(bass), 6);
  assert.deepEqual(bass.steps[0], { on: true, note: 0, accent: true });
  assert.deepEqual(bass.steps[1], { on: false, note: 0, accent: false });
});

test("toggleStep schaltet um und ignoriert ungueltige Indizes", () => {
  const bass = Bass.createBass();
  const off = Bass.toggleStep(bass, 0);
  assert.equal(off.steps[0].on, false);
  assert.equal(Bass.toggleStep(off, 0).steps[0].on, true);
  assert.deepEqual(Bass.toggleStep(bass, -1), bass);
  assert.deepEqual(Bass.toggleStep(bass, 16), bass);
  // Original bleibt unveraendert (unveraenderlicher Stil).
  assert.equal(bass.steps[0].on, true);
});

test("setStepNote aktiviert den Schritt und clampt die Note", () => {
  const bass = Bass.clearBass(Bass.createBass());
  const withNote = Bass.setStepNote(bass, 3, 7);
  assert.deepEqual(withNote.steps[3], { on: true, note: 7, accent: false });
  assert.equal(Bass.setStepNote(bass, 3, 99).steps[3].note, 12);
  assert.equal(Bass.setStepNote(bass, 3, -5).steps[3].note, 0);
});

test("cycleStepNote wandert an den Raendern nicht ueber", () => {
  const bass = Bass.setStepNote(Bass.createBass(), 1, 0);
  assert.equal(Bass.cycleStepNote(bass, 1, -1).steps[1].note, 0);
  assert.equal(Bass.cycleStepNote(bass, 1, 1).steps[1].note, 1);
  const high = Bass.setStepNote(bass, 1, 12);
  assert.equal(Bass.cycleStepNote(high, 1, 1).steps[1].note, 12);
});

test("toggleAccent kippt den Akzent des Schritts", () => {
  const bass = Bass.createBass();
  assert.equal(bass.steps[0].accent, true);
  assert.equal(Bass.toggleAccent(bass, 0).steps[0].accent, false);
  assert.equal(Bass.toggleAccent(bass, 1).steps[1].accent, true);
});

test("setParam clampt alle Parameter", () => {
  const bass = Bass.createBass();
  assert.equal(Bass.setParam(bass, "tempo", 500).tempo, 240);
  assert.equal(Bass.setParam(bass, "tempo", 10).tempo, 40);
  assert.equal(Bass.setParam(bass, "octave", 5).octave, 2);
  assert.equal(Bass.setParam(bass, "octave", -1).octave, 0);
  assert.equal(Bass.setParam(bass, "waveform", "square").waveform, "square");
  assert.equal(Bass.setParam(bass, "waveform", "unsinn").waveform, "saw");
  assert.equal(Bass.setParam(bass, "cutoff", 99999).cutoff, 4000);
  assert.equal(Bass.setParam(bass, "cutoff", 1).cutoff, 80);
  assert.equal(Bass.setParam(bass, "resonance", 2).resonance, 1);
  assert.deepEqual(Bass.setParam(bass, "gibts-nicht", 1), bass);
});

test("stepFrequency und noteLabel rechnen von A1 aus", () => {
  const bass = Bass.createBass();
  assert.ok(Math.abs(Bass.stepFrequency(bass, 0) - 55) < 1e-9, "A1 = 55 Hz");
  const octaveUp = Bass.setParam(bass, "octave", 1);
  assert.ok(Math.abs(Bass.stepFrequency(octaveUp, 0) - 110) < 1e-9);
  const octaveNote = Bass.setStepNote(bass, 0, 12);
  assert.ok(Math.abs(Bass.stepFrequency(octaveNote, 0) - 110) < 1e-9, "Oktave ueber die Note");
  assert.equal(Bass.noteLabel(bass, 0), "A1");
  assert.equal(Bass.noteLabel(Bass.setStepNote(bass, 0, 3), 0), "C2");
});

test("clearBass leert die Schritte und behält die Parameter", () => {
  const bass = Bass.setParam(Bass.createBass(), "tempo", 140);
  const cleared = Bass.clearBass(bass);
  assert.equal(Bass.countActiveSteps(cleared), 0);
  assert.equal(cleared.tempo, 140);
});

test("randomizeBass ist deterministisch bei injiziertem Zufall", () => {
  const bass = Bass.createBass();
  const full = Bass.randomizeBass(bass, () => 0);
  assert.equal(Bass.countActiveSteps(full), 16, "Zufall 0 fuellt alles");
  assert.ok(full.steps.every((step) => step.note === 0));
  assert.deepEqual(
    full.steps.map((step, index) => (step.accent ? index : -1)).filter((index) => index >= 0),
    [0, 4, 8, 12],
    "Akzente auf den Vierteln",
  );
  const empty = Bass.randomizeBass(bass, () => 0.9999);
  assert.equal(Bass.countActiveSteps(empty), 0, "Zufall ~1 leert die Line");
  // Parameter bleiben erhalten.
  assert.equal(full.tempo, bass.tempo);
});

test("normalizeBass repariert kaputte Eingaben", () => {
  const bass = Bass.normalizeBass({ tempo: "laut", steps: "kaputt", waveform: 42 });
  assert.equal(bass.tempo, 100);
  assert.equal(bass.steps.length, 16);
  assert.equal(bass.waveform, "saw");
  assert.ok(bass.steps.every((step) => step.on === false));
});

test("resizeBass folgt der beat-laenge und erhaelt schritte", () => {
  const bass = Bass.createBass();
  const long = Bass.resizeBass(bass, 32);
  assert.equal(long.steps.length, 32);
  assert.equal(long.steps[0].on, true, "bestehende Schritte bleiben");
  assert.equal(long.steps[31].on, false, "neue Schritte sind aus");
  const short = Bass.resizeBass(long, 16);
  assert.equal(short.steps.length, 16);
  assert.equal(short.steps[0].on, true);
  // Gedeckelt auf MIN/MAX.
  assert.equal(Bass.resizeBass(bass, 4).steps.length, Bass.MIN_STEPS);
  assert.equal(Bass.resizeBass(bass, 999).steps.length, Bass.MAX_STEPS);
  // Indizes jenseits der Laenge werden ignoriert.
  assert.deepEqual(Bass.toggleStep(long, 32), long);
  assert.equal(Bass.toggleStep(long, 31).steps[31].on, true);
  // stepFrequency/noteLabel laufen zyklisch ueber die volle Laenge.
  assert.ok(Bass.stepFrequency(long, 32) > 0);
  assert.match(Bass.noteLabel(long, 33), /^[A-G]/);
});

test("klangdesign-parameter: sub, glide, drive, gate, filterEnv und wellenformen", () => {
  let bass = Bass.createBass();
  assert.deepEqual(Bass.WAVEFORMS, ["sine", "triangle", "saw", "square"]);
  bass = Bass.setParam(bass, "waveform", "sine");
  assert.equal(bass.waveform, "sine");
  bass = Bass.setParam(bass, "waveform", "kaputt");
  assert.equal(bass.waveform, "sine", "unbekannte Welle wird ignoriert");
  bass = Bass.setParam(bass, "sub", 0.5);
  assert.equal(bass.sub, 0.5);
  bass = Bass.setParam(bass, "sub", 7);
  assert.equal(bass.sub, 1, "Sub wird geclampt");
  bass = Bass.setParam(bass, "glide", 0.2);
  assert.equal(bass.glide, 0.2);
  bass = Bass.setParam(bass, "glide", 9);
  assert.equal(bass.glide, 0.5);
  bass = Bass.setParam(bass, "drive", 0.8);
  assert.equal(bass.drive, 0.8);
  bass = Bass.setParam(bass, "gate", 0.5);
  assert.equal(bass.gate, 0.5);
  bass = Bass.setParam(bass, "gate", 0);
  assert.equal(bass.gate, 0.1, "Gate-Mindestlaenge");
  bass = Bass.setParam(bass, "filterEnv", 0.9);
  assert.equal(bass.filterEnv, 0.9);
  // Normalisierung fuellt Defaults auf.
  const fresh = Bass.normalizeBass(null);
  assert.equal(fresh.sub, 0);
  assert.equal(fresh.glide, 0);
  assert.equal(fresh.drive, 0);
  assert.equal(fresh.gate, 0.9);
  assert.equal(fresh.filterEnv, 0.3);
});
