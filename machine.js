(function attachMachineGame(root, factory) {
  const api = factory();

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }

  root.MachineGame = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createMachineGameModule() {
  "use strict";

  const EVENT_LIMIT = 12;
  const ELAPSED_MIN_SECONDS = 1;
  const ELAPSED_MAX_SECONDS = 3600;
  const PRIME_BURST = 25;
  const OVERCLOCK_COST = 40;
  const OVERCLOCK_DURATION_SECONDS = 60;
  const OVERCLOCK_BONUS = 1;
  const RANDOMIZE_COST = 15;
  const MULTIPLIER_TICKS_PER_STEP = 60;
  const MULTIPLIER_STEP_BONUS = 0.1;
  const MULTIPLIER_MAX_BONUS = 3;
  const STEP_COUNT = 16;
  const MIN_ACTIVE_STEPS = 2;
  const EXACT_ORB_DEGREES = 1;
  const LOOP_LENGTHS = Object.freeze([4, 8, 16]);
  const DEFAULT_STEPS = Object.freeze([1, 0, 0.5, 0, 0.75, 0, 0.5, 0.25, 1, 0, 0.5, 0, 0.75, 0.25, 0.5, 0]);
  const WORKFLOW_DEFAULTS = Object.freeze({
    tempo: 120,
    loopLength: 8,
    steps: DEFAULT_STEPS,
    lfoRate: 0.5,
    lfoDepth: 0.35,
    filterFrequency: 1800,
    delayTime: 0.28,
    feedback: 0.3,
    distortion: 0.15,
    pan: 0,
    autoRandomize: false,
  });

  function clamp(value, minimum, maximum) {
    return Math.min(maximum, Math.max(minimum, value));
  }

  function round(value, digits) {
    const factor = 10 ** digits;
    return Math.round(value * factor) / factor;
  }

  // Deterministischer FNV-1a-Hash mit Murmur3-Finalizer, abgebildet auf [0, 1).
  function hash01(value) {
    const text = String(value);
    let hash = 2166136261 >>> 0;

    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 16777619) >>> 0;
    }

    hash ^= hash >>> 16;
    hash = Math.imul(hash, 2246822507) >>> 0;
    hash ^= hash >>> 13;
    hash = Math.imul(hash, 3266489909) >>> 0;
    hash ^= hash >>> 16;
    return (hash >>> 0) / 4294967296;
  }

  // Deterministischer xorshift32-Generator; Seed 0 wird auf einen Nicht-Null-Zustand abgebildet.
  function createRandom(seed) {
    const numeric = Number(seed);
    let value = (Number.isFinite(numeric) ? numeric : 0) >>> 0;

    if (value === 0) {
      value = 0x9e3779b9;
    }

    return function random() {
      value ^= value << 13;
      value ^= value >>> 17;
      value ^= value << 5;
      return (value >>> 0) / 4294967296;
    };
  }

  function getCrypto() {
    if (typeof globalThis !== "undefined" && globalThis.crypto) {
      return globalThis.crypto;
    }
    if (typeof window !== "undefined" && window.crypto) {
      return window.crypto;
    }
    if (typeof self !== "undefined" && self.crypto) {
      return self.crypto;
    }
    return null;
  }

  function createSystemRandom() {
    const cryptoObject = getCrypto();

    if (cryptoObject && typeof cryptoObject.getRandomValues === "function") {
      const buffer = new Uint32Array(1);
      return function random() {
        cryptoObject.getRandomValues(buffer);
        return buffer[0] / 4294967296;
      };
    }

    return function random() {
      return Math.random();
    };
  }

  function logEvent(state, kind, text, timestamp) {
    state.events.unshift({ kind, text, timestamp });
    if (state.events.length > EVENT_LIMIT) {
      state.events.length = EVENT_LIMIT;
    }
  }

  // Entropie ausgeben (Overclock, Randomize): zieht den Betrag ab, wenn
  // genug vorhanden ist.
  function spendEntropy(state, amount) {
    const value = Number(amount);
    if (!Number.isFinite(value) || value <= 0) {
      return { ok: false, reason: "Ungueltiger Betrag.", balance: state.entropy };
    }
    if (state.entropy < value) {
      return {
        ok: false,
        reason: `Nicht genug Entropie: ${Math.floor(state.entropy)} von ${value} noetig.`,
        balance: state.entropy,
      };
    }
    state.entropy -= value;
    return { ok: true, balance: state.entropy };
  }

  // Overclock: kostet OVERCLOCK_COST Entropie und gibt fuer
  // OVERCLOCK_DURATION_SECONDS den zusaetzlichen Multiplikator OVERCLOCK_BONUS.
  function overclock(state, now) {
    const timestamp = Number.isFinite(Number(now)) ? Number(now) : (state.lastTickTimestamp ?? 0);
    if (timestamp < state.overclockUntil) {
      return { ok: false, reason: "Overclock laeuft bereits.", until: state.overclockUntil };
    }
    const spent = spendEntropy(state, OVERCLOCK_COST);
    if (!spent.ok) {
      return spent;
    }
    state.overclockUntil = timestamp + OVERCLOCK_DURATION_SECONDS;
    state.overclockBonus = OVERCLOCK_BONUS;
    logEvent(state, "overclock", `Overclock aktiviert · +${OVERCLOCK_BONUS} Multiplikator fuer ${OVERCLOCK_DURATION_SECONDS}s`, timestamp);
    return { ok: true, until: state.overclockUntil, balance: state.entropy };
  }

  // Externe Entropie-Quellen (z. B. Fahrlinien des Fahrzeug-Leitstands)
  // speisen den Reaktor: Der Betrag wird auf die Entropie aufgeschlagen und
  // als eigenes Ereignis protokolliert.
  function addEntropy(state, amount, source) {
    const value = Number(amount);
    if (!Number.isFinite(value) || value <= 0) {
      return state;
    }
    state.entropy += value;
    logEvent(
      state,
      "external",
      `${source || "Externe Quelle"}: +${Math.round(value * 100) / 100} Entropie`,
      state.lastTickTimestamp ?? 0,
    );
    return state;
  }

  function createAstroInput() {
    return {
      rate: 0,
      activeAspects: 0,
      exactAspects: 0,
      moonIllumination: 0,
      voidOfCourse: false,
      longitudeSeed: 0,
    };
  }

  function createWorkflow() {
    return { ...WORKFLOW_DEFAULTS, steps: [...WORKFLOW_DEFAULTS.steps] };
  }

  function createState() {
    return {
      entropy: 0,
      rate: 0,
      primeRate: 0,
      astroRate: 0,
      multiplier: 1,
      totalTicks: 0,
      primeHits: 0,
      astroUpdates: 0,
      randomizations: 0,
      overclockUntil: 0,
      overclockBonus: 0,
      lastPrimeTimestamp: null,
      lastTickTimestamp: null,
      primeValue: 0,
      astroInput: createAstroInput(),
      workflow: createWorkflow(),
      events: [],
    };
  }

  function getMultiplier(totalTicks) {
    const bonus = Math.floor(totalTicks / MULTIPLIER_TICKS_PER_STEP) * MULTIPLIER_STEP_BONUS;
    return 1 + Math.min(MULTIPLIER_MAX_BONUS, bonus);
  }

  // Die angezeigte Rate enthaelt immer den Burst des aktuellsten Ticks;
  // er ist als Differenz rate - primeRate - astroRate rueckrechenbar.
  function getCurrentBurst(state) {
    const burst = state.rate - state.primeRate - state.astroRate;
    return burst > 0 ? burst : 0;
  }

  // Timestamps sind Unix-Sekunden (wie in prime.js); ein Tick zaehlt mindestens 1 Sekunde.
  function tick(state, timestamp, isPrime) {
    const numeric = Number(timestamp);
    const now = Number.isFinite(numeric) ? numeric : (state.lastTickTimestamp ?? 0);
    let elapsed = ELAPSED_MIN_SECONDS;

    if (state.lastTickTimestamp !== null && Number.isFinite(state.lastTickTimestamp)) {
      elapsed = clamp(now - state.lastTickTimestamp, ELAPSED_MIN_SECONDS, ELAPSED_MAX_SECONDS);
    }

    state.totalTicks += 1;

    const primeHit = typeof isPrime === "function" ? isPrime(now) === true : Boolean(isPrime);
    let burst = 0;

    if (primeHit && now !== state.lastPrimeTimestamp) {
      state.primeHits += 1;
      state.lastPrimeTimestamp = now;
      state.primeValue = hash01(now);
      burst = PRIME_BURST;
      logEvent(state, "prime", `Primzahl ${now} · +${PRIME_BURST} Entropie-Schub`, now);
    }

    const overclockActive = now < state.overclockUntil;
    state.multiplier = getMultiplier(state.totalTicks) + (overclockActive ? state.overclockBonus : 0);
    state.primeRate = (1 + state.primeValue * 2) * state.multiplier;
    state.astroRate = state.astroInput.rate * state.multiplier;
    state.entropy += (state.primeRate + state.astroRate) * elapsed + burst;
    state.rate = state.primeRate + state.astroRate + burst;
    state.lastTickTimestamp = now;
    return state;
  }

  function countActiveAspects(snapshot, symbolicModel) {
    if (symbolicModel && Array.isArray(symbolicModel.activeAspects)) {
      return symbolicModel.activeAspects.length;
    }
    if (symbolicModel && Array.isArray(symbolicModel.aspects)) {
      return symbolicModel.aspects.filter((aspect) => aspect && aspect.active === true).length;
    }
    return 0;
  }

  function countExactAspects(snapshot, symbolicModel) {
    if (snapshot && Array.isArray(snapshot.aspects)) {
      return snapshot.aspects.filter((aspect) => aspect && aspect.aspectExact === true).length;
    }
    if (symbolicModel && Array.isArray(symbolicModel.aspects)) {
      return symbolicModel.aspects.filter((aspect) => (
        aspect && Number.isFinite(aspect.orb) && aspect.orb <= EXACT_ORB_DEGREES
      )).length;
    }
    return 0;
  }

  function getMoonIllumination(snapshot, symbolicModel) {
    if (snapshot && snapshot.moon && Number.isFinite(snapshot.moon.illuminatedFraction)) {
      return snapshot.moon.illuminatedFraction;
    }
    if (symbolicModel && symbolicModel.moon && Number.isFinite(symbolicModel.moon.illuminatedFraction)) {
      return symbolicModel.moon.illuminatedFraction;
    }
    return 0;
  }

  function getMoonLongitude(snapshot, symbolicModel) {
    if (snapshot && Array.isArray(snapshot.positions)) {
      const moon = snapshot.positions.find((position) => position && position.body === "Moon");
      if (moon && moon.geo && Number.isFinite(moon.geo.longitude)) {
        return moon.geo.longitude;
      }
    }
    const position = symbolicModel && symbolicModel.moon ? symbolicModel.moon.position : null;
    if (position && Number.isFinite(position.longitude)) {
      return position.longitude;
    }
    if (position && position.geo && Number.isFinite(position.geo.longitude)) {
      return position.geo.longitude;
    }
    return 0;
  }

  function getSampleTimestamp(state, snapshot) {
    const time = snapshot ? snapshot.time : null;
    if (time instanceof Date && Number.isFinite(time.getTime())) {
      return Math.floor(time.getTime() / 1000);
    }
    const numeric = Number(time);
    if (Number.isFinite(numeric)) {
      return numeric;
    }
    return state.lastTickTimestamp ?? 0;
  }

  function applyAstroSample(state, snapshot, symbolicModel) {
    const activeAspects = countActiveAspects(snapshot, symbolicModel);
    const exactAspects = countExactAspects(snapshot, symbolicModel);
    const moonIllumination = clamp(getMoonIllumination(snapshot, symbolicModel), 0, 1);
    const voidOfCourse = Boolean(
      symbolicModel && symbolicModel.moon && symbolicModel.moon.voidOfCourse
      && symbolicModel.moon.voidOfCourse.active === true,
    );
    const longitudeSeed = hash01(getMoonLongitude(snapshot, symbolicModel));
    const rate = 1 + activeAspects * 0.25 + exactAspects * 2 + moonIllumination * 2 + (voidOfCourse ? 3 : 0);
    const burst = getCurrentBurst(state);

    state.astroInput = {
      rate,
      activeAspects,
      exactAspects,
      moonIllumination,
      voidOfCourse,
      longitudeSeed,
    };
    state.astroUpdates += 1;
    state.astroRate = rate * state.multiplier;
    state.rate = state.primeRate + state.astroRate + burst;
    logEvent(
      state,
      "astro",
      `Astro-Sample #${state.astroUpdates} · Rate ${round(rate, 2)} · ${activeAspects} aktive Aspekte`,
      getSampleTimestamp(state, snapshot),
    );
    return state;
  }

  function pickIndex(random, length) {
    const value = Math.floor(Number(random()) * length);
    return ((value % length) + length) % length;
  }

  function createRandomSteps(random) {
    const steps = Array.from({ length: STEP_COUNT }, () => round(Number(random()), 2));
    let active = steps.reduce((count, velocity) => count + (velocity > 0 ? 1 : 0), 0);

    if (active < MIN_ACTIVE_STEPS) {
      const first = pickIndex(random, STEP_COUNT);
      let second = pickIndex(random, STEP_COUNT);
      if (second === first) {
        second = (first + 1) % STEP_COUNT;
      }
      for (const index of [first, second]) {
        if (!(steps[index] > 0)) {
          steps[index] = Math.max(round(0.25 + Number(random()) * 0.75, 2), 0.01);
          active += 1;
        }
      }
    }

    // Sicherheitsnetz: auch bei degeneriertem Random bleiben mindestens zwei Steps aktiv.
    for (let index = 0; index < STEP_COUNT && active < MIN_ACTIVE_STEPS; index += 1) {
      if (!(steps[index] > 0)) {
        steps[index] = 0.5;
        active += 1;
      }
    }

    return steps;
  }

  function randomizeWorkflow(state, timestamp, random) {
    const randomFn = typeof random === "function" ? random : createSystemRandom();
    const previous = state.workflow || createWorkflow();
    const workflow = {
      tempo: 70 + pickIndex(randomFn, 111),
      loopLength: LOOP_LENGTHS[pickIndex(randomFn, LOOP_LENGTHS.length)],
      steps: createRandomSteps(randomFn),
      lfoRate: round(0.05 + Number(randomFn()) * (8 - 0.05), 4),
      lfoDepth: round(Number(randomFn()), 4),
      filterFrequency: clamp(Math.round(120 * (6000 / 120) ** Number(randomFn())), 120, 6000),
      delayTime: round(0.05 + Number(randomFn()) * (0.8 - 0.05), 4),
      feedback: round(Number(randomFn()) * 0.75, 4),
      distortion: round(Number(randomFn()) * 0.8, 4),
      pan: round(Number(randomFn()) * 2 - 1, 4),
      autoRandomize: previous.autoRandomize === true,
    };

    state.workflow = workflow;
    state.randomizations += 1;
    const numeric = Number(timestamp);
    logEvent(
      state,
      "workflow",
      `Workflow #${state.randomizations} · Tempo ${workflow.tempo} · Loop ${workflow.loopLength}`,
      Number.isFinite(numeric) ? numeric : (state.lastTickTimestamp ?? 0),
    );
    return workflow;
  }

  return {
    EVENT_LIMIT,
    PRIME_BURST,
    OVERCLOCK_COST,
    OVERCLOCK_DURATION_SECONDS,
    OVERCLOCK_BONUS,
    RANDOMIZE_COST,
    WORKFLOW_DEFAULTS,
    createState,
    tick,
    addEntropy,
    spendEntropy,
    overclock,
    applyAstroSample,
    randomizeWorkflow,
    createRandom,
    createSystemRandom,
    hash01,
  };
});
