const assert = require("node:assert/strict");
const test = require("node:test");
const Beat = require("../beat.js");

test("instrumente und schrittzahl sind definiert", () => {
  assert.equal(Beat.STEP_COUNT, 16);
  assert.deepEqual(Beat.INSTRUMENTS.map((i) => i.id), ["kick", "snare", "hat", "clap", "bass", "noise", "fx"]);
  assert.equal(Beat.findInstrument("bass").pitch, true);
  assert.equal(Beat.findInstrument("kick").pitch, false);
  assert.equal(Beat.findInstrument("fx").fx, true);
  assert.equal(Beat.findInstrument("unbekannt"), null);
});

test("standard-pattern ist ein spielbarer grundbeat", () => {
  const pattern = Beat.createDefaultPattern();
  assert.equal(pattern.tracks.length, 4);
  assert.equal(pattern.tempo, 100);
  assert.ok(Beat.countActiveSteps(pattern) >= 12, "Grundbeat hat genug aktive Steps");
  const kick = pattern.tracks.find((t) => t.instrument === "kick");
  assert.equal(kick.steps[0].velocity, 1);
  const snare = pattern.tracks.find((t) => t.instrument === "snare");
  assert.ok(snare.steps[4].velocity > 0 && snare.steps[12].velocity > 0, "Snare auf 2 und 4");
  const bass = pattern.tracks.find((t) => t.instrument === "bass");
  assert.ok(bass.steps.some((s) => s.pitch !== 0), "Bass hat Tonhoehen");
});

test("normalisierung clampt und fuellt fehlenden", () => {
  const pattern = Beat.normalizePattern({ tempo: 999, swing: 5, tracks: [{ instrument: "kick", steps: [127, -3] }] });
  assert.equal(pattern.tempo, Beat.MAX_TEMPO);
  assert.equal(pattern.swing, Beat.MAX_SWING);
  assert.equal(pattern.tracks[0].steps.length, 16);
  assert.equal(pattern.tracks[0].steps[0].velocity, 1, "MIDI-Velocity 127 wird zu 1");
  assert.equal(pattern.tracks[0].steps[1].velocity, 0, "negative Velocity wird 0");
  assert.equal(pattern.tracks[0].steps[15].velocity, 0, "fehlende Steps werden aus");
  const empty = Beat.normalizePattern(null);
  assert.equal(empty.tracks.length, 1, "ohne Tracks gibt es eine Kick-Spur");
});

test("swing verschiebt nur ungerade schritte", () => {
  assert.equal(Beat.swingOffset(0, 0.125, 0.4), 0);
  assert.equal(Beat.swingOffset(2, 0.125, 0.4), 0);
  assert.ok(Math.abs(Beat.swingOffset(1, 0.125, 0.4) - 0.025) < 1e-9);
  assert.ok(Math.abs(Beat.swingOffset(3, 0.125, 0.4) - 0.025) < 1e-9);
  assert.equal(Beat.swingOffset(1, 0.125, 0), 0, "ohne Swing kein Offset");
});

test("trigger-wahrscheinlichkeit arbeitet mit injiziertem rng", () => {
  const step = { velocity: 0.8, probability: 0.5 };
  assert.equal(Beat.triggersStep(step, () => 0.2), true);
  assert.equal(Beat.triggersStep(step, () => 0.8), false);
  assert.equal(Beat.triggersStep({ velocity: 0.8, probability: 1 }, () => 0.99), true, "100 % immer");
  assert.equal(Beat.triggersStep({ velocity: 0, probability: 1 }, () => 0), false, "aus loest nie aus");
});

test("frequenzen: midi-umrechnung und bass-spur mit pitch", () => {
  assert.ok(Math.abs(Beat.midiToFrequency(69) - 440) < 1e-9);
  assert.ok(Math.abs(Beat.midiToFrequency(36) - 65.406) < 0.01, "C2 ca. 65 Hz");
  const track = Beat.normalizeTrack({ instrument: "bass", steps: [{ velocity: 1, pitch: 12 }] }, 0);
  const f0 = Beat.trackFrequency(track, 0);
  assert.ok(Math.abs(f0 - Beat.midiToFrequency(48)) < 1e-6, "Basis 36 + 12 Halbtone");
  const kick = Beat.normalizeTrack({ instrument: "kick", steps: [1] }, 0);
  assert.ok(Beat.trackFrequency(kick, 0) > 0, "auch Drum-Spuren haben eine Frequenz");
});

test("zyklus-helfer fuer mausrad: velocity, wahrscheinlichkeit, pitch", () => {
  const off = { velocity: 0, probability: 1, pitch: 0 };
  const louder = Beat.cycleStepField(off, "velocity", 1);
  assert.ok(louder.velocity > 0, "aus -> erster Velocity-Wert");
  const backOff = Beat.cycleStepField({ velocity: 1, probability: 1, pitch: 0 }, "velocity", 1);
  assert.equal(backOff.velocity, 0, "laut -> wieder aus");
  const prob = Beat.cycleStepField({ velocity: 1, probability: 1, pitch: 0 }, "probability", -1);
  assert.equal(prob.probability, 0.25, "1 -> 0.25 rueckwaerts");
  const pitch = Beat.cycleStepField({ velocity: 1, probability: 1, pitch: 0 }, "pitch", 1);
  assert.equal(pitch.pitch, 1);
  const clamped = Beat.cycleStepField({ velocity: 1, probability: 1, pitch: 24 }, "pitch", 1);
  assert.equal(clamped.pitch, 24, "Pitch wird geclampt");
});

test("randomize ist deterministisch und haelt grundstruktur", () => {
  const sequence = (seed) => {
    let state = seed;
    return () => {
      state = (state * 1664525 + 1013904223) % 4294967296;
      return state / 4294967296;
    };
  };
  const base = Beat.createDefaultPattern();
  const a = Beat.randomizePattern(base, sequence(42));
  const b = Beat.randomizePattern(base, sequence(42));
  assert.deepEqual(a, b, "gleicher Seed -> gleiches Pattern");
  const c = Beat.randomizePattern(base, sequence(7));
  assert.notDeepEqual(a, c, "anderer Seed -> anderes Pattern");
  const kick = a.tracks.find((t) => t.instrument === "kick");
  assert.equal(kick.steps[0].velocity, 1, "Kick auf 1 bleibt gesetzt");
  assert.ok(Beat.countActiveSteps(a) > 0, "Randomize erzeugt aktive Steps");
  // Wahrscheinlichkeiten bleiben im erlaubten Raster.
  for (const track of a.tracks) {
    for (const step of track.steps) {
      assert.ok(step.probability === 0 || Beat.PROBABILITY_STEPS.includes(step.probability) || step.probability === 1);
    }
  }
});

test("weitere tonspuren: hinzufuegen und entfernen", () => {
  const base = Beat.createDefaultPattern();
  assert.equal(base.tracks.length, 4);

  const withClap = Beat.addTrack(base, "clap");
  assert.equal(withClap.tracks.length, 5);
  assert.equal(withClap.tracks[4].instrument, "clap");
  assert.equal(withClap.tracks[4].label, "Clap");
  assert.equal(withClap.tracks[4].steps.length, 16);

  // Doppeltes Instrument bekommt ein eigenes Label und eine eigene ID.
  const withSecondKick = Beat.addTrack(withClap, "kick");
  assert.equal(withSecondKick.tracks.length, 6);
  assert.equal(withSecondKick.tracks[5].label, "Kick 2");
  assert.notEqual(withSecondKick.tracks[5].id, withSecondKick.tracks[0].id);

  // Entfernen funktioniert, die letzte Spur bleibt jedoch immer.
  const removed = Beat.removeTrack(withSecondKick, withSecondKick.tracks[5].id);
  assert.equal(removed.ok, true);
  assert.equal(removed.pattern.tracks.length, 5);
  const unknown = Beat.removeTrack(removed.pattern, "gibt-es-nicht");
  assert.equal(unknown.ok, false);

  const single = Beat.normalizePattern({ tracks: [{ instrument: "kick" }] });
  const lastStanding = Beat.removeTrack(single, single.tracks[0].id);
  assert.equal(lastStanding.ok, false, "letzte Spur bleibt");
  assert.match(lastStanding.reason, /Mindestens eine Spur/);
});

test("fx-schritt: normalisierung, zyklus und randomize erhaelt auswahl", () => {
  const step = Beat.normalizeStep({ velocity: 0.8, fx: "zap" });
  assert.equal(step.fx, "zap");
  assert.equal(Beat.normalizeStep({ velocity: 1, fx: "gibts-nicht" }).fx, null);
  assert.equal(Beat.normalizeStep(1).fx, null);

  // Zyklus: aus -> riser -> ... -> glitch -> aus, mit Intensitaet.
  let current = Beat.normalizeStep({ velocity: 0, fx: null });
  current = Beat.cycleStepField(current, "fx", 1);
  assert.equal(current.fx, "riser");
  assert.ok(current.velocity > 0, "Einschalten setzt Intensitaet");
  for (const id of ["impact", "zap", "sweep", "glitch"]) {
    current = Beat.cycleStepField(current, "fx", 1);
    assert.equal(current.fx, id);
  }
  current = Beat.cycleStepField(current, "fx", 1);
  assert.equal(current.fx, null);
  assert.equal(current.velocity, 0, "Ausschalten schaltet stumm");

  // Randomize wirfelt Velocity neu, behaelt aber die FX-Auswahl.
  const pattern = Beat.normalizePattern({
    tracks: [{ instrument: "fx", steps: [{ velocity: 0.8, fx: "impact" }] }],
  });
  const randomized = Beat.randomizePattern(pattern, () => 0.1);
  assert.equal(randomized.tracks[0].steps[0].fx, "impact");
});

test("song: slots speichern/laden/leeren und chain laengt den beat", () => {
  const song = Beat.createSong(Beat.createDefaultPattern());
  assert.equal(Beat.songStepCount(song), 16, "Standard: eine Pattern-Laenge");
  assert.equal(song.chain.length, 1);
  assert.ok(song.slots[0], "Slot A ist mit dem Start-Pattern gefuellt");
  assert.equal(song.slots[1], null);

  // Edit veraendern und in Slot B speichern.
  const edited = Beat.normalizePattern({
    ...song.edit,
    tracks: song.edit.tracks.map((track) => ({
      ...track,
      steps: track.steps.map(() => ({ velocity: 0, probability: 1, pitch: 0, fx: null })),
    })),
  });
  let next = Beat.saveSlot({ ...song, edit: edited }, 1);
  assert.ok(next.slots[1], "Slot B gefuellt");
  assert.equal(Beat.countActiveSteps(next.slots[1]), 0, "Slot B hat das leere Edit-Pattern");

  // Laden holt den Slot zurueck ins Edit-Pattern.
  next = Beat.loadSlot(next, 1);
  assert.equal(Beat.countActiveSteps(next.edit), 0);
  next = Beat.loadSlot(next, 0);
  assert.ok(Beat.countActiveSteps(next.edit) > 0, "Slot A laden stellt den Grundbeat her");

  // Leere Slots aendern beim Laden nichts.
  const before = Beat.countActiveSteps(next.edit);
  assert.equal(Beat.countActiveSteps(Beat.loadSlot(next, 3).edit), before);

  // Chain: Reihenfolge mit Wiederholung, Laenge waechst.
  next = Beat.setChain(next, [0, 1, 0]);
  assert.equal(next.chain.length, 3);
  assert.equal(Beat.songStepCount(next), 48);
  const chain = Beat.chainPatterns(next);
  assert.equal(chain.length, 3);
  assert.ok(chain[0] && chain[2], "Slot A zweimal in der Chain");
  assert.ok(chain[1], "Slot B in der Chain");

  // Leeren eines Slots: Chain-Eintrag bleibt, Pattern wird null (Stille).
  next = Beat.clearSlot(next, 1);
  assert.equal(next.slots[1], null);
  assert.equal(Beat.chainPatterns(next)[1], null);

  // Ungueltige Chain-Eintraege werden verworfen, leere Chain faellt auf [0] zurueck.
  assert.deepEqual(Beat.setChain(next, [0, 99, -1, "x"]).chain, [0]);
  assert.deepEqual(Beat.setChain(next, []).chain, [0]);
  assert.equal(Beat.setChain(next, [0, 1, 2, 3, 0, 1]).chain.length, Beat.MAX_CHAIN, "Chain ist gedeckelt");
});

test("normalizeSound: Defaults und Clamping der Klang-Parameter", () => {
  assert.deepEqual(Beat.normalizeSound(null), { tune: 0, decay: 1, tone: 0.5, fxGain: 1 });
  assert.deepEqual(Beat.normalizeSound({}), { tune: 0, decay: 1, tone: 0.5, fxGain: 1 });
  const loud = Beat.normalizeSound({ tune: 99, decay: 99, tone: 99, fxGain: 99 });
  assert.equal(loud.tune, 24, "Tune nach oben geclampt");
  assert.equal(loud.decay, 4, "Decay nach oben geclampt");
  assert.equal(loud.tone, 1, "Tone nach oben geclampt");
  assert.equal(loud.fxGain, 2, "fxGain nach oben geclampt");
  const low = Beat.normalizeSound({ tune: -99, decay: 0, tone: -1, fxGain: -1 });
  assert.equal(low.tune, -24);
  assert.equal(low.decay, 0.1, "Decay bleibt positiv");
  assert.equal(low.tone, 0);
  assert.equal(low.fxGain, 0);
  assert.equal(Beat.normalizeSound({ tune: 7.6 }).tune, 8, "Tune wird gerundet");
});

test("normalizeTrack uebernimmt den Sound und normalisiert ihn", () => {
  const track = Beat.normalizeTrack({ instrument: "kick", sound: { tune: 5, tone: 0.8 } }, 0);
  assert.deepEqual(track.sound, { tune: 5, decay: 1, tone: 0.8, fxGain: 1 });
  const defaultTrack = Beat.normalizeTrack({ instrument: "kick" }, 0);
  assert.deepEqual(defaultTrack.sound, { tune: 0, decay: 1, tone: 0.5, fxGain: 1 });
});

test("soundControlsFor: Regler pro Instrument, FX mit Intensitaet und Dauer", () => {
  const kick = Beat.soundControlsFor("kick").map((control) => control.key);
  assert.deepEqual(kick, ["gain", "tune", "decay", "tone"]);
  const fx = Beat.soundControlsFor("fx").map((control) => control.key);
  assert.deepEqual(fx, ["fxGain", "decay", "tone", "tune"]);
  // Formatter liefern lesbare Werte.
  const gain = Beat.soundControlsFor("kick")[0];
  assert.equal(gain.format(0.9), "90 %");
  const tune = Beat.soundControlsFor("kick")[1];
  assert.equal(tune.format(12), "+12 st");
  assert.equal(tune.format(-5), "-5 st");
  // Jede Spec hat Min/Max/Step fuer den Range-Input.
  for (const instrument of Beat.INSTRUMENTS.map((i) => i.id)) {
    for (const control of Beat.soundControlsFor(instrument)) {
      assert.ok(control.min < control.max, `${instrument}/${control.key} hat Range`);
      assert.ok(control.step > 0);
      assert.equal(typeof control.format(0.5), "string");
    }
  }
});
