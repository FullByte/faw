const test = require("node:test");
const assert = require("node:assert/strict");
const Fx = require("../fx.js");

test("createFx startet mit fuenf Pads, Standardparametern und null Triggern", () => {
  const fx = Fx.createFx();
  assert.deepEqual(Object.keys(fx.params), ["riser", "impact", "zap", "sweep", "glitch"]);
  assert.deepEqual(fx.params.riser, { duration: 2, intensity: 0.6 });
  assert.deepEqual(fx.params.impact, { duration: 0.8, intensity: 0.9 });
  assert.ok(Object.values(fx.counts).every((count) => count === 0));
  assert.equal(fx.last, null);
  assert.equal(Fx.totalTriggers(fx), 0);
});

test("trigger zaehlt hoch und merkt den letzten Effekt", () => {
  const fx = Fx.createFx();
  const once = Fx.trigger(fx, "zap", 100);
  assert.equal(once.counts.zap, 1);
  assert.deepEqual(once.last, { id: "zap", at: 100 });
  const twice = Fx.trigger(once, "zap", 200);
  assert.equal(twice.counts.zap, 2);
  assert.equal(Fx.totalTriggers(twice), 2);
  // Original bleibt unveraendert.
  assert.equal(fx.counts.zap, 0);
});

test("trigger ignoriert unbekannte Effekte", () => {
  const fx = Fx.createFx();
  const result = Fx.trigger(fx, "gibts-nicht", 100);
  assert.equal(result.counts.riser, 0);
  assert.equal(result.last, null);
});

test("setParam clampt Dauer und Intensitaet pro Pad", () => {
  const fx = Fx.createFx();
  assert.equal(Fx.setParam(fx, "riser", "duration", 99).params.riser.duration, 5);
  assert.equal(Fx.setParam(fx, "riser", "duration", 0).params.riser.duration, 0.05);
  assert.equal(Fx.setParam(fx, "riser", "intensity", 2).params.riser.intensity, 1);
  assert.equal(Fx.setParam(fx, "riser", "intensity", -1).params.riser.intensity, 0);
  // Andere Pads und unbekannte Schlüssel bleiben unberuehrt.
  const untouched = Fx.setParam(fx, "riser", "unsinn", 1);
  assert.deepEqual(untouched.params.riser, fx.params.riser);
  assert.deepEqual(Fx.setParam(fx, "gibts-nicht", "duration", 1), fx);
  assert.deepEqual(fx.params.impact, { duration: 0.8, intensity: 0.9 });
});

test("randomEffectId waehlt deterministisch aus der Effektliste", () => {
  assert.equal(Fx.randomEffectId(() => 0), "riser");
  assert.equal(Fx.randomEffectId(() => 0.9999), "glitch");
  assert.equal(Fx.EFFECTS.length, 5);
});

test("normalizeFx repariert kaputte Eingaben", () => {
  const fx = Fx.normalizeFx({
    params: { riser: { duration: "lang", intensity: 99 } },
    counts: { zap: -3, impact: 2.7 },
    last: { id: "unsinn", at: 5 },
  });
  assert.deepEqual(fx.params.riser, { duration: 2, intensity: 1 });
  assert.equal(fx.counts.zap, 0);
  assert.equal(fx.counts.impact, 2);
  assert.equal(fx.last, null, "unbekannter letzter Effekt wird verworfen");
});
