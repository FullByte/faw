const test = require("node:test");
const assert = require("node:assert/strict");
const AstroData = require("../astro.js");
const Symbolic = require("../symbolic-astro.js");
const { getNextPrime } = require("../prime.js");
const MachineGame = require("../machine.js");

function assertClose(actual, expected, tolerance, message) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: ${actual} != ${expected} (Toleranz ${tolerance})`);
}

function createSyntheticAstro(options = {}) {
  const activeAspects = options.activeAspects ?? 4;
  const exactFlags = options.exactFlags ?? [true, false, true];
  const illuminatedFraction = options.illuminatedFraction ?? 0.5;
  const voidOfCourse = options.voidOfCourse ?? true;
  const moonLongitude = options.moonLongitude ?? 123.456;
  const snapshot = {
    time: new Date("2026-05-17T12:00:00Z"),
    positions: [
      { body: "Sun", geo: { longitude: 55.5 } },
      { body: "Moon", geo: { longitude: moonLongitude } },
    ],
    aspects: exactFlags.map((aspectExact, index) => ({
      body1: "Sun",
      body2: `Body${index}`,
      aspectExact,
    })),
    moon: { illuminatedFraction },
  };
  const symbolicModel = {
    time: snapshot.time,
    activeAspects: Array.from({ length: activeAspects }, () => ({ active: true })),
    aspects: [],
    moon: {
      illuminatedFraction,
      position: { body: "Moon", longitude: moonLongitude },
      voidOfCourse: { active: voidOfCourse },
    },
  };
  return { snapshot, symbolicModel };
}

test("UMD-Export stellt module.exports und globalThis.MachineGame mit der vollen API bereit", () => {
  assert.equal(globalThis.MachineGame, MachineGame);
  for (const name of [
    "createState", "tick", "applyAstroSample", "randomizeWorkflow",
    "createRandom", "createSystemRandom", "hash01",
  ]) {
    assert.equal(typeof MachineGame[name], "function", `${name} fehlt`);
  }
  assert.equal(typeof MachineGame.WORKFLOW_DEFAULTS, "object");
});

test("createState liefert den dokumentierten Grundzustand mit unabhängigen Kopien", () => {
  const state = MachineGame.createState();

  assert.equal(state.entropy, 0);
  assert.equal(state.rate, 0);
  assert.equal(state.primeRate, 0);
  assert.equal(state.astroRate, 0);
  assert.equal(state.multiplier, 1);
  assert.equal(state.totalTicks, 0);
  assert.equal(state.primeHits, 0);
  assert.equal(state.astroUpdates, 0);
  assert.equal(state.randomizations, 0);
  assert.equal(state.lastPrimeTimestamp, null);
  assert.equal(state.lastTickTimestamp, null);
  assert.equal(state.primeValue, 0);
  assert.deepEqual(state.astroInput, {
    rate: 0,
    activeAspects: 0,
    exactAspects: 0,
    moonIllumination: 0,
    voidOfCourse: false,
    longitudeSeed: 0,
  });
  assert.deepEqual(state.events, []);
  assert.equal(state.workflow.tempo, MachineGame.WORKFLOW_DEFAULTS.tempo);
  assert.equal(state.workflow.loopLength, MachineGame.WORKFLOW_DEFAULTS.loopLength);
  assert.equal(state.workflow.steps.length, 16);
  assert.equal(state.workflow.autoRandomize, false);
  assert.notEqual(state.workflow.steps, MachineGame.WORKFLOW_DEFAULTS.steps, "Steps muessen kopiert sein");
  assert.ok(Object.isFrozen(MachineGame.WORKFLOW_DEFAULTS));
  assert.ok(Object.isFrozen(MachineGame.WORKFLOW_DEFAULTS.steps));

  const other = MachineGame.createState();
  assert.notEqual(state.workflow.steps, other.workflow.steps, "Zustaende teilen keine Steps-Referenz");
  assert.notEqual(state.astroInput, other.astroInput);
  state.workflow.steps[0] = 0.123;
  assert.equal(MachineGame.WORKFLOW_DEFAULTS.steps[0], 1, "Defaults bleiben unveraendert");
});

test("WORKFLOW_DEFAULTS liegen in denselben Bereichen wie randomizeWorkflow", () => {
  const defaults = MachineGame.WORKFLOW_DEFAULTS;
  assert.ok(defaults.tempo >= 70 && defaults.tempo <= 180);
  assert.ok([4, 8, 16].includes(defaults.loopLength));
  assert.equal(defaults.steps.length, 16);
  assert.ok(defaults.steps.every((velocity) => typeof velocity === "number"));
  assert.ok(defaults.steps.filter((velocity) => velocity > 0).length >= 2);
  assert.ok(defaults.lfoRate >= 0.05 && defaults.lfoRate <= 8);
  assert.ok(defaults.lfoDepth >= 0 && defaults.lfoDepth <= 1);
  assert.ok(defaults.filterFrequency >= 120 && defaults.filterFrequency <= 6000);
  assert.ok(defaults.delayTime >= 0.05 && defaults.delayTime <= 0.8);
  assert.ok(defaults.feedback >= 0 && defaults.feedback <= 0.75);
  assert.ok(defaults.distortion >= 0 && defaults.distortion <= 0.8);
  assert.ok(defaults.pan >= -1 && defaults.pan <= 1);
  assert.equal(typeof defaults.autoRandomize, "boolean");
});

test("hash01 ist deterministisch, liegt in [0,1) und streut", () => {
  assert.equal(MachineGame.hash01(123), MachineGame.hash01(123));
  assert.equal(MachineGame.hash01("abc"), MachineGame.hash01("abc"));
  assert.equal(MachineGame.hash01(1000000007), 0.8246632318478078);
  assert.equal(MachineGame.hash01(123.456), 0.3566304633859545);

  const values = [0, 1, -1, 2.5, -17.25, "x", "Primzahl", 1000000007, 123.456, Number.MAX_SAFE_INTEGER];
  for (const value of values) {
    const hashed = MachineGame.hash01(value);
    assert.ok(hashed >= 0 && hashed < 1, `hash01(${value}) = ${hashed} ausserhalb [0,1)`);
  }
  assert.notEqual(MachineGame.hash01(1), MachineGame.hash01(2));
  const hashes = new Set(values.map((value) => MachineGame.hash01(value)));
  assert.ok(hashes.size >= values.length - 1, "hash01 streut ueber verschiedene Eingaben");
});

test("createRandom ist deterministisch xorshift32 und bleibt in [0,1)", () => {
  const first = MachineGame.createRandom(42);
  const second = MachineGame.createRandom(42);
  const sequence = Array.from({ length: 8 }, () => first());
  assert.deepEqual(sequence, Array.from({ length: 8 }, () => second()));
  assert.deepEqual(sequence, [
    0.002643892541527748, 0.660311977379024, 0.11095708678476512, 0.8493769019842148,
    0.8754393914714456, 0.3356109685264528, 0.8646088745445013, 0.5661613154225051,
  ], "Referenzsequenz des xorshift32 mit Seed 42");
  assert.ok(sequence.every((value) => value >= 0 && value < 1));

  // Kanonischer xorshift32-Lauf mit Seed 1: 1 -> 270369 -> ...
  const seeded = MachineGame.createRandom(1);
  assertClose(seeded(), 270369 / 4294967296, 1e-15, "Erster xorshift32-Wert mit Seed 1");

  const other = MachineGame.createRandom(43);
  assert.notDeepEqual(Array.from({ length: 8 }, () => other()), sequence);

  const zeroSeed = MachineGame.createRandom(0);
  const zeroSequence = Array.from({ length: 8 }, () => zeroSeed());
  assert.ok(zeroSequence.every((value) => value >= 0 && value < 1));
  assert.ok(zeroSequence.some((value) => value !== 0), "Seed 0 darf nicht degenerieren");
});

test("createSystemRandom liefert Werte in [0,1)", () => {
  const random = MachineGame.createSystemRandom();
  assert.equal(typeof random, "function");
  for (let index = 0; index < 64; index += 1) {
    const value = random();
    assert.ok(value >= 0 && value < 1, `System-Random ${value} ausserhalb [0,1)`);
  }
});

test("passive Accrual: Ticks ohne Prime und Astro erhoehen Entropie exakt nach Formel", () => {
  const state = MachineGame.createState();

  MachineGame.tick(state, 100, false);
  assert.equal(state.totalTicks, 1);
  assert.equal(state.multiplier, 1);
  assert.equal(state.lastTickTimestamp, 100);
  assertClose(state.primeRate, 1, 1e-12, "Prime-DauerRate ohne Primewert");
  assertClose(state.astroRate, 0, 1e-12, "Astro-Rate vor dem ersten Sample");
  assertClose(state.entropy, 1, 1e-12, "Erster Tick zählt 1 Sekunde");
  assertClose(state.rate, 1, 1e-12, "Angezeigte Rate");
  assert.equal(state.primeHits, 0);
  assert.deepEqual(state.events, []);

  MachineGame.tick(state, 103, false);
  assertClose(state.entropy, 1 + 3, 1e-12, "3 Sekunden Nachholen");
  assertClose(state.rate, 1, 1e-12);

  MachineGame.tick(state, 103, false);
  assertClose(state.entropy, 4 + 1, 1e-12, "Gleicher Timestamp wird auf 1 Sekunde begrenzt");
  assert.equal(state.totalTicks, 3);

  let previous = state.entropy;
  for (let index = 0; index < 50; index += 1) {
    MachineGame.tick(state, 104 + index, false);
    assert.ok(state.entropy > previous, "Entropie waechst monoton");
    previous = state.entropy;
  }
});

test("Multiplier folgt floor(totalTicks/60)*0.1 und ist bei +3 gedeckelt", () => {
  const state = MachineGame.createState();

  for (let index = 1; index <= 59; index += 1) {
    MachineGame.tick(state, index, false);
  }
  assertClose(state.multiplier, 1, 1e-12, "Vor dem 60. Tick kein Bonus");

  MachineGame.tick(state, 60, false);
  assert.equal(state.totalTicks, 60);
  assertClose(state.multiplier, 1.1, 1e-12, "Ab dem 60. Tick +0,1");
  assertClose(state.primeRate, 1.1, 1e-12, "Prime-Rate skaliert mit dem Multiplier");

  for (let index = 61; index <= 1800; index += 1) {
    MachineGame.tick(state, index, false);
  }
  assertClose(state.multiplier, 4, 1e-12, "Deckel bei 1 + 3");
  MachineGame.tick(state, 1801, false);
  assertClose(state.multiplier, 4, 1e-12, "Deckel bleibt");

  assertClose(
    state.multiplier,
    1 + Math.min(3, Math.floor(state.totalTicks / 60) * 0.1),
    1e-12,
    "Invariante multiplier == Formel(totalTicks)",
  );
});

test("Prime-Ticks: Burst und primeValue nur einmal pro Timestamp", () => {
  const state = MachineGame.createState();
  const primeTimestamp = 1_000_000_007;
  const primeValue = MachineGame.hash01(primeTimestamp);

  MachineGame.tick(state, primeTimestamp, true);
  assert.equal(state.primeHits, 1);
  assert.equal(state.lastPrimeTimestamp, primeTimestamp);
  assertClose(state.primeValue, primeValue, 1e-15, "primeValue aus hash01(Timestamp)");
  const primeRate = (1 + primeValue * 2) * 1;
  assertClose(state.primeRate, primeRate, 1e-12);
  assertClose(state.entropy, primeRate * 1 + 25, 1e-9, "Erster Tick: 1s DauerRate + Burst");
  assertClose(state.rate, primeRate + 25, 1e-9, "Angezeigte Rate enthaelt den aktuellen Burst");
  assert.equal(state.events.length, 1);
  assert.equal(state.events[0].kind, "prime");
  assert.equal(state.events[0].timestamp, primeTimestamp);

  const entropyBefore = state.entropy;
  MachineGame.tick(state, primeTimestamp, true);
  assert.equal(state.primeHits, 1, "Doppelter Timestamp zaehlt nicht doppelt");
  assert.equal(state.lastPrimeTimestamp, primeTimestamp);
  assertClose(state.entropy - entropyBefore, primeRate * 1, 1e-9, "Kein zweiter Burst, 1s verstrichen");
  assertClose(state.rate, primeRate, 1e-12, "Burst ist nach dem Tick nicht mehr aktuell");
  assert.equal(state.events.length, 1, "Kein doppeltes Event");

  const nextPrime = 1_000_000_009;
  MachineGame.tick(state, nextPrime, true);
  assert.equal(state.primeHits, 2);
  assert.equal(state.lastPrimeTimestamp, nextPrime);
  assertClose(state.primeValue, MachineGame.hash01(nextPrime), 1e-15);
  assert.equal(state.events.length, 2);
  assert.equal(state.events[0].timestamp, nextPrime, "Neuestes Event zuerst");

  MachineGame.tick(state, 1_000_000_010, false);
  assert.equal(state.primeHits, 2, "Nicht-Prime-Tick veraendert Prime-Zustand nicht");
  assert.equal(state.lastPrimeTimestamp, nextPrime);

  const functional = MachineGame.createState();
  MachineGame.tick(functional, 97, (timestamp) => timestamp === 97);
  assert.equal(functional.primeHits, 1, "isPrime darf auch als Funktion uebergeben werden");
  MachineGame.tick(functional, 98, (timestamp) => timestamp === 97);
  assert.equal(functional.primeHits, 1);
});

test("Elapsed wird auf 1..3600 Sekunden begrenzt (Catch-up und Cap)", () => {
  const state = MachineGame.createState();

  MachineGame.tick(state, 0, false);
  assertClose(state.entropy, 1, 1e-12, "Erster Tick zaehlt 1 Sekunde");

  MachineGame.tick(state, 10, false);
  assertClose(state.entropy, 1 + 10, 1e-12, "10 Sekunden Catch-up");

  MachineGame.tick(state, 10 + 3660, false);
  assertClose(state.entropy, 11 + 3600, 1e-9, "Gap ueber eine Stunde wird auf 3600s gedeckelt");

  MachineGame.tick(state, 5, false);
  assertClose(state.entropy, 11 + 3600 + 1, 1e-9, "Rueckwaertssprung wird auf 1s begrenzt");

  MachineGame.tick(state, 5, false);
  assertClose(state.entropy, 11 + 3600 + 2, 1e-9, "Gleicher Timestamp zaehlt 1s");

  const capped = MachineGame.createState();
  MachineGame.tick(capped, 1_000_000, false);
  MachineGame.tick(capped, 1_000_000 + 90_000, false);
  assertClose(capped.entropy, 1 + 3600, 1e-9, "25 Stunden Gap zählt nur 3600s");
});

test("Astro-Sample vor dem ersten Tick: Rate 0, danach kontinuierliche Accrual", () => {
  const state = MachineGame.createState();
  MachineGame.tick(state, 1000, false);
  assert.equal(state.astroInput.rate, 0, "Vor dem ersten Sample ist die Astro-Rate 0");
  assertClose(state.astroRate, 0, 1e-12);
  assertClose(state.entropy, 1, 1e-12, "Nur der Prime-Anteil accruiert");

  const { snapshot, symbolicModel } = createSyntheticAstro();
  MachineGame.applyAstroSample(state, snapshot, symbolicModel);
  assert.equal(state.astroUpdates, 1);
  assertClose(state.astroInput.rate, 10, 1e-12, "1 + 4*0.25 + 2*2 + 0.5*2 + 3");
  assertClose(state.astroRate, 10 * state.multiplier, 1e-12);

  const before = state.entropy;
  MachineGame.tick(state, 1002, false);
  const primeRate = (1 + state.primeValue * 2) * state.multiplier;
  assertClose(state.entropy - before, (primeRate + 10 * state.multiplier) * 2, 1e-9, "2s mit Astro-Anteil");
  assertClose(state.rate, primeRate + 10 * state.multiplier, 1e-12);
});

test("applyAstroSample bildet die Formel exakt aus Snapshot und Symbolikmodell ab", () => {
  const state = MachineGame.createState();
  const { snapshot, symbolicModel } = createSyntheticAstro();
  MachineGame.applyAstroSample(state, snapshot, symbolicModel);

  assert.equal(state.astroInput.activeAspects, 4);
  assert.equal(state.astroInput.exactAspects, 2);
  assertClose(state.astroInput.moonIllumination, 0.5, 1e-12);
  assert.equal(state.astroInput.voidOfCourse, true);
  assertClose(state.astroInput.longitudeSeed, MachineGame.hash01(123.456), 1e-15);
  assertClose(state.astroInput.rate, 1 + 4 * 0.25 + 2 * 2 + 0.5 * 2 + 3, 1e-12);
  assert.equal(state.astroUpdates, 1);
  assert.equal(state.events.length, 1);
  assert.equal(state.events[0].kind, "astro");
  assert.equal(state.events[0].timestamp, Math.floor(snapshot.time.getTime() / 1000), "Event-Timestamp in Unix-Sekunden");

  const minimal = createSyntheticAstro({
    activeAspects: 0,
    exactFlags: [],
    illuminatedFraction: 0,
    voidOfCourse: false,
  });
  const other = MachineGame.createState();
  MachineGame.applyAstroSample(other, minimal.snapshot, minimal.symbolicModel);
  assertClose(other.astroInput.rate, 1, 1e-12, "Nur der Grundwert ohne Himmelseinfluss");
  assert.equal(other.astroInput.voidOfCourse, false);

  const noVoc = createSyntheticAstro({ voidOfCourse: false });
  const third = MachineGame.createState();
  MachineGame.applyAstroSample(third, noVoc.snapshot, noVoc.symbolicModel);
  assertClose(third.astroInput.rate, 1 + 4 * 0.25 + 2 * 2 + 0.5 * 2, 1e-12, "Ohne VOC fehlt der +3-Zuschlag");
});

test("applyAstroSample erhaelt den aktuellen Burst in der angezeigten Rate", () => {
  const state = MachineGame.createState();
  MachineGame.tick(state, 1_000_000_007, true);
  assertClose(state.rate - state.primeRate - state.astroRate, 25, 1e-9, "Burst nach Prime-Tick");

  const { snapshot, symbolicModel } = createSyntheticAstro();
  MachineGame.applyAstroSample(state, snapshot, symbolicModel);
  assertClose(state.rate - state.primeRate - state.astroRate, 25, 1e-9, "Burst bleibt nach Astro-Sample sichtbar");
  assertClose(state.astroRate, state.astroInput.rate * state.multiplier, 1e-12);

  MachineGame.tick(state, 1_000_000_008, false);
  assertClose(state.rate - state.primeRate - state.astroRate, 0, 1e-9, "Naechster Tick ohne Prime hat keinen Burst");
});

test("Astro-Mapping mit echtem Snapshot und symbolischem Modell der Engine", () => {
  const date = new Date("2221-12-18T12:43:40.758Z");
  const snapshot = AstroData.getAstronomySnapshot(date);
  const model = Symbolic.createSymbolicSnapshot(snapshot, { includeTrend: false });
  const state = MachineGame.createState();

  MachineGame.applyAstroSample(state, snapshot, model);

  const expectedActive = model.activeAspects.length;
  const expectedExact = snapshot.aspects.filter((aspect) => aspect.aspectExact === true).length;
  const expectedIllumination = snapshot.moon.illuminatedFraction;
  const expectedVoc = model.moon.voidOfCourse.active === true;
  const moonLongitude = snapshot.positions.find((position) => position.body === "Moon").geo.longitude;
  const expectedRate = 1 + expectedActive * 0.25 + expectedExact * 2 + expectedIllumination * 2 + (expectedVoc ? 3 : 0);

  assert.equal(state.astroInput.activeAspects, expectedActive, "Aktive Aspekte aus dem Symbolikmodell");
  assert.equal(state.astroInput.exactAspects, expectedExact, "Exakte Aspekte aus dem Snapshot");
  assertClose(state.astroInput.moonIllumination, expectedIllumination, 1e-12, "Mondbeleuchtung aus dem Snapshot");
  assert.equal(state.astroInput.voidOfCourse, expectedVoc, "Void of Course aus dem Symbolikmodell");
  assertClose(state.astroInput.longitudeSeed, MachineGame.hash01(moonLongitude), 1e-15, "Seed aus der Mondlaenge");
  assertClose(state.astroInput.rate, expectedRate, 1e-12, "Rate folgt der Formel aus echten Himmelsdaten");
  assert.equal(state.astroUpdates, 1);
  assertClose(state.astroRate, expectedRate * state.multiplier, 1e-12);

  const startSeconds = Math.floor(date.getTime() / 1000);
  MachineGame.tick(state, startSeconds, false);
  const before = state.entropy;
  MachineGame.tick(state, startSeconds + 2, false);
  const primeRate = (1 + state.primeValue * 2) * state.multiplier;
  assertClose(
    state.entropy - before,
    (primeRate + expectedRate * state.multiplier) * 2,
    1e-9,
    "Echte Astro-Rate accruiert ueber die vergangene Tick-Dauer",
  );

  const otherDate = new Date("2221-06-18T12:43:40.758Z");
  const otherSnapshot = AstroData.getAstronomySnapshot(otherDate);
  const otherModel = Symbolic.createSymbolicSnapshot(otherSnapshot, { includeTrend: false });
  const other = MachineGame.createState();
  MachineGame.applyAstroSample(other, otherSnapshot, otherModel);
  assert.notEqual(
    other.astroInput.longitudeSeed,
    state.astroInput.longitudeSeed,
    "Anderer Himmel erzeugt einen anderen Längen-Seed",
  );
});

test("randomizeWorkflow haelt alle Bereiche, 16 Steps und autoRandomize ein", () => {
  const state = MachineGame.createState();
  state.workflow.autoRandomize = true;
  const random = MachineGame.createRandom(1234);

  for (let index = 0; index < 200; index += 1) {
    const workflow = MachineGame.randomizeWorkflow(state, 1000 + index, random);
    assert.equal(workflow, state.workflow, "Rueckgabe ist der neue Workflow");
    assert.ok(Number.isInteger(workflow.tempo) && workflow.tempo >= 70 && workflow.tempo <= 180, `Tempo ${workflow.tempo}`);
    assert.ok([4, 8, 16].includes(workflow.loopLength), `Loop ${workflow.loopLength}`);
    assert.equal(workflow.steps.length, 16);
    assert.ok(workflow.steps.every((velocity) => typeof velocity === "number" && Number.isFinite(velocity)));
    assert.ok(workflow.steps.filter((velocity) => velocity > 0).length >= 2, "Mindestens zwei aktive Steps");
    assert.ok(workflow.lfoRate >= 0.05 && workflow.lfoRate <= 8, `lfoRate ${workflow.lfoRate}`);
    assert.ok(workflow.lfoDepth >= 0 && workflow.lfoDepth <= 1, `lfoDepth ${workflow.lfoDepth}`);
    assert.ok(workflow.filterFrequency >= 120 && workflow.filterFrequency <= 6000, `Filter ${workflow.filterFrequency}`);
    assert.ok(workflow.delayTime >= 0.05 && workflow.delayTime <= 0.8, `Delay ${workflow.delayTime}`);
    assert.ok(workflow.feedback >= 0 && workflow.feedback <= 0.75, `Feedback ${workflow.feedback}`);
    assert.ok(workflow.distortion >= 0 && workflow.distortion <= 0.8, `Distortion ${workflow.distortion}`);
    assert.ok(workflow.pan >= -1 && workflow.pan <= 1, `Pan ${workflow.pan}`);
    assert.equal(workflow.autoRandomize, true, "autoRandomize bleibt erhalten");
  }

  assert.equal(state.randomizations, 200);
  assert.equal(state.events[0].kind, "workflow");
  assert.equal(state.events[0].timestamp, 1199);
});

test("randomizeWorkflow ist mit injiziertem Random deterministisch", () => {
  const first = MachineGame.createState();
  const second = MachineGame.createState();
  const randomFirst = MachineGame.createRandom(42);
  const randomSecond = MachineGame.createRandom(42);

  for (let index = 0; index < 10; index += 1) {
    MachineGame.randomizeWorkflow(first, index, randomFirst);
    MachineGame.randomizeWorkflow(second, index, randomSecond);
  }

  assert.deepEqual(first.workflow, second.workflow);
  assert.equal(first.randomizations, second.randomizations);

  const third = MachineGame.createState();
  MachineGame.randomizeWorkflow(third, 0, MachineGame.createRandom(43));
  assert.notDeepEqual(third.workflow, first.workflow, "Anderer Seed erzeugt anderen Workflow");
});

test("randomizeWorkflow erzwingt zwei aktive Steps auch bei degeneriertem Random", () => {
  const state = MachineGame.createState();

  const zeroWorkflow = MachineGame.randomizeWorkflow(state, 0, () => 0);
  assert.ok(zeroWorkflow.steps.filter((velocity) => velocity > 0).length >= 2, "Null-Random: zwei aktive Steps");
  assert.equal(zeroWorkflow.tempo, 70);
  assert.equal(zeroWorkflow.loopLength, 4);
  assertClose(zeroWorkflow.lfoRate, 0.05, 1e-12);
  assertClose(zeroWorkflow.filterFrequency, 120, 1e-12);
  assertClose(zeroWorkflow.pan, -1, 1e-12);

  const maxWorkflow = MachineGame.randomizeWorkflow(state, 1, () => 0.999999999);
  assert.ok(maxWorkflow.steps.filter((velocity) => velocity > 0).length >= 2);
  assert.ok(maxWorkflow.tempo <= 180);
  assert.ok(maxWorkflow.pan <= 1 && maxWorkflow.pan >= -1);
  assert.ok(maxWorkflow.filterFrequency <= 6000);
  assert.ok(maxWorkflow.lfoRate <= 8);
  assert.ok(maxWorkflow.feedback <= 0.75);
  assert.ok(maxWorkflow.distortion <= 0.8);
  assert.ok(maxWorkflow.delayTime <= 0.8);

  const constantWorkflow = MachineGame.randomizeWorkflow(state, 2, () => 0.5);
  assert.ok(constantWorkflow.steps.filter((velocity) => velocity > 0).length >= 2);
});

test("randomizeWorkflow ohne injiziertes Random nutzt das System-Random", () => {
  const state = MachineGame.createState();
  const workflow = MachineGame.randomizeWorkflow(state, 123);

  assert.equal(workflow, state.workflow);
  assert.equal(state.randomizations, 1);
  assert.equal(workflow.steps.length, 16);
  assert.ok(workflow.steps.filter((velocity) => velocity > 0).length >= 2);
  assert.ok(workflow.tempo >= 70 && workflow.tempo <= 180);
  assert.equal(workflow.autoRandomize, false);
  assert.equal(state.events.length, 1);
  assert.equal(state.events[0].kind, "workflow");
  assert.equal(state.events[0].timestamp, 123);
});

test("Event-Feed bleibt auf 12 Eintraege begrenzt, neueste zuerst", () => {
  const state = MachineGame.createState();
  let timestamp = 1_000_000_006;

  for (let index = 0; index < 20; index += 1) {
    timestamp = getNextPrime(timestamp);
    MachineGame.tick(state, timestamp, true);
  }

  assert.equal(state.primeHits, 20);
  assert.equal(state.events.length, 12, "Feed ist auf 12 begrenzt");
  assert.equal(state.events[0].timestamp, timestamp, "Neuestes Event steht vorn");
  for (let index = 1; index < state.events.length; index += 1) {
    assert.ok(
      state.events[index - 1].timestamp >= state.events[index].timestamp,
      "Events sind absteigend nach Timestamp sortiert",
    );
  }
  for (const event of state.events) {
    assert.equal(event.kind, "prime");
    assert.equal(typeof event.text, "string");
    assert.equal(typeof event.timestamp, "number");
    assert.deepEqual(Object.keys(event).sort(), ["kind", "text", "timestamp"]);
  }

  const { snapshot, symbolicModel } = createSyntheticAstro();
  for (let index = 0; index < 15; index += 1) {
    MachineGame.applyAstroSample(state, snapshot, symbolicModel);
  }
  assert.equal(state.events.length, 12, "Astro-Events verdraengen aeltere Eintraege");
  assert.ok(state.events.every((event) => event.kind === "astro"));
  assert.equal(state.events[0].timestamp, Math.floor(snapshot.time.getTime() / 1000));

  for (let index = 0; index < 15; index += 1) {
    MachineGame.randomizeWorkflow(state, 5000 + index, MachineGame.createRandom(index + 1));
  }
  assert.equal(state.events.length, 12);
  assert.ok(state.events.every((event) => event.kind === "workflow"));
  assert.equal(state.events[0].timestamp, 5014, "Neuestes Workflow-Event zuerst");
});

test("Gesamtsystem: Prime, Astro und Workflow spielen über die State-Felder zusammen", () => {
  const state = MachineGame.createState();
  const { snapshot, symbolicModel } = createSyntheticAstro();

  MachineGame.applyAstroSample(state, snapshot, symbolicModel);
  MachineGame.randomizeWorkflow(state, 500, MachineGame.createRandom(7));
  MachineGame.tick(state, 1_000_000_007, true);
  MachineGame.tick(state, 1_000_002_007, false);

  assert.equal(state.astroUpdates, 1);
  assert.equal(state.randomizations, 1);
  assert.equal(state.primeHits, 1);
  assert.equal(state.totalTicks, 2);
  assert.equal(state.lastPrimeTimestamp, 1_000_000_007);
  assert.equal(state.lastTickTimestamp, 1_000_002_007);
  assert.ok(state.entropy > 0);
  assertClose(
    state.multiplier,
    1 + Math.min(3, Math.floor(state.totalTicks / 60) * 0.1),
    1e-12,
  );
  assertClose(state.primeRate, (1 + state.primeValue * 2) * state.multiplier, 1e-12);
  assertClose(state.astroRate, state.astroInput.rate * state.multiplier, 1e-12);
  assertClose(state.rate, state.primeRate + state.astroRate, 1e-12, "Letzter Tick ohne neuen Prime-Burst");
  assert.equal(state.events.length, 3);
  assert.deepEqual(state.events.map((event) => event.kind), ["prime", "workflow", "astro"]);
});

test("addEntropy speist externe Quellen wie Fahrlinien in den Reaktor", () => {
  const state = MachineGame.createState();
  MachineGame.addEntropy(state, 12.5, "Fahrlinien");
  assert.equal(state.entropy, 12.5);
  assert.ok(state.events.some((event) => event.kind === "external" && event.text.includes("Fahrlinien")));
  MachineGame.addEntropy(state, -5, "Fahrlinien");
  MachineGame.addEntropy(state, Number.NaN, "Fahrlinien");
  assert.equal(state.entropy, 12.5, "negative und ungueltige Betraege werden ignoriert");
});

test("spendEntropy und overclock machen Entropie zur Waehrung", () => {
  const state = MachineGame.createState();
  assert.equal(MachineGame.spendEntropy(state, 10).ok, false, "ohne Entropie nicht moeglich");
  MachineGame.addEntropy(state, 100, "Test");
  const spent = MachineGame.spendEntropy(state, 30);
  assert.equal(spent.ok, true);
  assert.equal(state.entropy, 70);

  const clock = MachineGame.overclock(state, 1000);
  assert.equal(clock.ok, true);
  assert.equal(state.entropy, 30, "Overclock kostet 40");
  assert.equal(state.overclockUntil, 1000 + MachineGame.OVERCLOCK_DURATION_SECONDS);
  assert.equal(MachineGame.overclock(state, 1001).ok, false, "Overclock laeuft bereits");

  // Tick waehrend Overclock: Multiplikator erhaelt den Bonus.
  MachineGame.tick(state, 1001, false);
  const base = 1 + Math.min(3, Math.floor(state.totalTicks / 60) * 0.1);
  assert.ok(Math.abs(state.multiplier - (base + MachineGame.OVERCLOCK_BONUS)) < 1e-9,
    `Multiplier mit Overclock: ${state.multiplier}`);

  // Nach Ablauf faellt der Bonus weg.
  MachineGame.tick(state, 1000 + MachineGame.OVERCLOCK_DURATION_SECONDS + 1, false);
  const baseAfter = 1 + Math.min(3, Math.floor(state.totalTicks / 60) * 0.1);
  assert.ok(Math.abs(state.multiplier - baseAfter) < 1e-9, "Overclock abgelaufen");
});
