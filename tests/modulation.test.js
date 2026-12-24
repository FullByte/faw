const test = require("node:test");
const assert = require("node:assert/strict");
const Modulation = require("../modulation.js");

test("createModulation liefert ausgeschaltete Defaults", () => {
  const mod = Modulation.createModulation();
  assert.equal(mod.lfo.on, false);
  assert.equal(mod.lfo.wave, "sine");
  assert.equal(mod.lfo.sync, 0);
  assert.equal(mod.lfo.target, "cutoff");
  assert.equal(mod.trigger.on, false);
  assert.equal(mod.trigger.target, "cutoff");
  assert.ok(mod.trigger.decay > 0);
});

test("normalizeModulation clamped und validiert alle Felder", () => {
  const mod = Modulation.normalizeModulation({
    lfo: { on: 1, wave: "kaputt", rate: 999, sync: 7, depth: 5, target: "unsinn" },
    trigger: { on: true, target: "pitch", depth: -2, decay: 99 },
  });
  assert.equal(mod.lfo.on, true);
  assert.equal(mod.lfo.wave, "sine", "unbekannte Welle faellt auf Sinus zurück");
  assert.equal(mod.lfo.rate, Modulation.MAX_RATE);
  assert.equal(mod.lfo.sync, 0, "ungueltiger Sync wird frei");
  assert.equal(mod.lfo.depth, 1);
  assert.equal(mod.lfo.target, "cutoff");
  assert.equal(mod.trigger.target, "pitch");
  assert.equal(mod.trigger.depth, 0);
  assert.equal(mod.trigger.decay, Modulation.MAX_DECAY);
});

test("setLfo und setTrigger aktualisieren unveraenderlich", () => {
  const base = Modulation.createModulation();
  const withLfo = Modulation.setLfo(base, "on", true);
  assert.equal(base.lfo.on, false, "Original bleibt unveraendert");
  assert.equal(withLfo.lfo.on, true);
  const synced = Modulation.setLfo(withLfo, "sync", 16);
  assert.equal(synced.lfo.sync, 16);
  const targeted = Modulation.setLfo(synced, "target", "pitch");
  assert.equal(targeted.lfo.target, "pitch");
  const triggered = Modulation.setTrigger(targeted, "on", true);
  assert.equal(triggered.trigger.on, true);
  assert.equal(triggered.lfo.target, "pitch", "LFO bleibt erhalten");
  const decayed = Modulation.setTrigger(triggered, "decay", 2.5);
  assert.equal(decayed.trigger.decay, 2.5);
});

test("lfoRateHz: freie Rate und tempo-synchronisierte Raten", () => {
  const free = Modulation.normalizeLfo({ rate: 2 });
  assert.equal(Modulation.lfoRateHz(free, 120), 2);
  // 16 Schritte (1 Takt) bei 120 BPM: Takt = 2 s -> 0.5 Hz.
  const bar = Modulation.normalizeLfo({ sync: 16 });
  assert.ok(Math.abs(Modulation.lfoRateHz(bar, 120) - 0.5) < 1e-9);
  // 64 Schritte (4 Takte) bei 100 BPM: 9.6 s -> ~0.104 Hz (schleichend).
  const slow = Modulation.normalizeLfo({ sync: 64 });
  assert.ok(Math.abs(Modulation.lfoRateHz(slow, 100) - 100 / (15 * 64)) < 1e-9);
  // Tempo-Aenderung verschiebt die Sync-Rate mit.
  assert.ok(Math.abs(Modulation.lfoRateHz(bar, 60) - 0.25) < 1e-9);
});

test("targetScale liefert die Ziel-Skalierung", () => {
  assert.equal(Modulation.targetScale("cutoff"), 6000);
  assert.equal(Modulation.targetScale("volume"), 0.4);
  assert.equal(Modulation.targetScale("pan"), 1);
  assert.equal(Modulation.targetScale("pitch"), 120);
  assert.equal(Modulation.targetScale("unsinn"), 6000, "Fallback auf cutoff");
});
