const test = require("node:test");
const assert = require("node:assert/strict");
const Score = require("../entropy-score.js");

test("spectralEntropy: Stille und Einzel-Bin sind 0, Gleichverteilung ist 1", () => {
  assert.equal(Score.spectralEntropy(null), 0);
  assert.equal(Score.spectralEntropy([]), 0);
  assert.equal(Score.spectralEntropy([0, 0, 0, 0]), 0, "Stille");
  assert.equal(Score.spectralEntropy([255, 0, 0, 0]), 0, "ein Bin");
  assert.ok(Math.abs(Score.spectralEntropy([255, 255, 255, 255]) - 1) < 1e-9, "gleichverteilt");
  assert.ok(Math.abs(Score.spectralEntropy([255, 255, 0, 0]) - 0.5) < 1e-9, "zwei von vier Bins");
  assert.ok(Score.spectralEntropy([255, 128, 64, 32]) > 0, "gestreutes Spektrum");
});

test("createScore startet mit Schwellwert, Hold und Basis", () => {
  const score = Score.createScore();
  assert.equal(score.threshold, 0.55);
  assert.equal(score.holdSeconds, 30);
  assert.equal(score.base, 25);
  assert.equal(score.value, 0);
  assert.equal(score.awards, 0);
  assert.equal(score.aboveSince, null);
  assert.deepEqual(score.history, []);
});

test("sample glaettet den Messwert per EMA", () => {
  const score = Score.createScore();
  Score.sample(score, 1, 0);
  assert.ok(Math.abs(score.value - 0.25) < 1e-9, "erstes Sample: 0 + 1 * 0,25");
  Score.sample(score, 1, 1);
  assert.ok(Math.abs(score.value - 0.4375) < 1e-9, "zweites Sample");
  assert.equal(score.history.length, 2);
});

test("30 Sekunden ueber Schwellwert loesen eine Auszahlung aus, dann neuer Zyklus", () => {
  const score = Score.createScore({ threshold: 0.2, holdSeconds: 30 });
  assert.deepEqual(Score.sample(score, 1, 0), { awarded: false });
  assert.equal(score.aboveSince, 0, "Hold startet beim Ueberschreiten");
  assert.deepEqual(Score.sample(score, 1, 29), { awarded: false }, "noch nicht 30 s");
  assert.deepEqual(Score.sample(score, 1, 30), { awarded: true }, "genau 30 s");
  assert.equal(score.awards, 1);
  assert.equal(score.aboveSince, 30, "neuer Zyklus startet sofort");
  assert.deepEqual(Score.sample(score, 1, 59), { awarded: false });
  assert.deepEqual(Score.sample(score, 1, 60), { awarded: true }, "alle 30 s wieder");
  assert.equal(score.awards, 2);
});

test("Unterschreiten des Schwellwerts setzt den Hold zurueck", () => {
  const score = Score.createScore({ threshold: 0.55, holdSeconds: 30 });
  score.value = 0.9;
  score.aboveSince = 5;
  Score.sample(score, 0, 10); // EMA: 0,675 — noch ueber dem Schwellwert
  assert.equal(score.aboveSince, 5, "Hold laeuft weiter");
  Score.sample(score, 0, 11); // EMA: ~0,506 — unter dem Schwellwert
  assert.equal(score.aboveSince, null, "Hold zurueckgesetzt");
  assert.equal(Score.progress(score, 12), 0);
  assert.equal(score.awards, 0);
});

test("ohne Aktivierung (Patch fehlt) gibt es keinen Hold und keine Punkte", () => {
  const score = Score.createScore({ threshold: 0.2, holdSeconds: 30 });
  Score.sample(score, 1, 0, false);
  assert.ok(score.value > 0, "Messung laeuft trotzdem");
  assert.equal(score.aboveSince, null);
  assert.deepEqual(Score.sample(score, 1, 100, false), { awarded: false });
  assert.equal(score.awards, 0);
});

test("progress und remaining melden den Hold-Fortschritt", () => {
  const score = Score.createScore({ holdSeconds: 30 });
  assert.equal(Score.progress(score, 100), 0);
  assert.equal(Score.remaining(score, 100), 30);
  score.aboveSince = 100;
  assert.ok(Math.abs(Score.progress(score, 115) - 0.5) < 1e-9);
  assert.equal(Score.remaining(score, 115), 15);
  assert.equal(Score.progress(score, 200), 1, "gedeckelt auf 1");
  assert.equal(Score.remaining(score, 200), 0);
});

test("payoutFor skaliert mit offenen Wetten und Gewinnserie", () => {
  const plain = Score.payoutFor({});
  assert.equal(plain.total, 25);
  assert.equal(plain.comboMult, 1);
  assert.equal(plain.streakMult, 1);

  const combo = Score.payoutFor({ openBets: 2 });
  assert.equal(combo.comboMult, 1.5);
  assert.equal(combo.total, 38, "25 * 1,5 = 37,5 -> 38");

  const streak = Score.payoutFor({ streak: 3 });
  assert.ok(Math.abs(streak.streakMult - 1.3) < 1e-9);
  assert.equal(streak.total, 33);

  const both = Score.payoutFor({ openBets: 4, streak: 5 });
  assert.equal(both.total, 75, "25 * 2 * 1,5");

  const capped = Score.payoutFor({ openBets: 99, streak: 99 });
  assert.equal(capped.comboMult, 2, "max. 4 Wetten");
  assert.ok(Math.abs(capped.streakMult - 1.5) < 1e-9, "max. Serie 5");
  assert.equal(capped.total, 75);

  assert.equal(Score.payoutFor({}, 100).total, 100, "Basis ueberschreibbar");
});

test("History ist auf HISTORY_LIMIT gedeckelt", () => {
  const score = Score.createScore();
  for (let index = 0; index < 500; index += 1) {
    Score.sample(score, 0.5, index);
  }
  assert.equal(score.history.length, Score.HISTORY_LIMIT);
  assert.equal(score.history[score.history.length - 1].t, 499);
});
