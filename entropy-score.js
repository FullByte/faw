/*
 * entropy-score.js — Song-Entropie und 30-Sekunden-Punkte fuer den Mixer.
 *
 * Misst die Shannon-Entropie des aktuellen Klangspektrums (0..1),
 * glaettet sie und vergibt Punkte, wenn die Entropie durchgehend
 * HOLD_SECONDS ueber dem Schwellwert liegt. Die Auszahlung skaliert
 * mit parallel laufenden Wetten und der Gewinnserie (Kombi-Boni).
 * Reine Logik mit injizierbarer Zeit — deterministisch testbar.
 * UMD: window.EntropyScore im Browser, module.exports unter Node.
 */
(function attachEntropyScore(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EntropyScore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createEntropyScoreModule() {
  "use strict";

  const THRESHOLD = 0.55;
  const HOLD_SECONDS = 30;
  const BASE_SCRIBS = 25;
  const COMBO_STEP = 0.25; // +25 % je parallel offener Wette
  const COMBO_MAX_BETS = 4;
  const STREAK_STEP = 0.1; // +10 % je Gewinn in Serie
  const STREAK_MAX = 5;
  const SMOOTHING = 0.25; // Gewicht des neuen Samples in der EMA
  const HISTORY_LIMIT = 400;

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function num(value, fallback) {
    return typeof value === "number" && Number.isFinite(value) ? value : fallback;
  }

  // Shannon-Entropie eines Spektrums (Byte-Werte), normiert auf 0..1.
  // Stille -> 0, ein einzelner Bin -> 0, gleichverteilte Bins -> 1.
  function spectralEntropy(data) {
    if (!data || typeof data.length !== "number" || data.length === 0) {
      return 0;
    }
    let total = 0;
    for (let index = 0; index < data.length; index += 1) {
      total += Math.max(0, num(data[index], 0));
    }
    if (total <= 0) {
      return 0;
    }
    let entropy = 0;
    for (let index = 0; index < data.length; index += 1) {
      const value = Math.max(0, num(data[index], 0));
      if (value <= 0) {
        continue;
      }
      const p = value / total;
      entropy -= p * Math.log2(p);
    }
    const norm = Math.log2(data.length);
    return norm > 0 ? clamp(entropy / norm, 0, 1) : 0;
  }

  function createScore(options = {}) {
    return {
      value: 0,
      aboveSince: null,
      awards: 0,
      lastAwardAt: null,
      lastPayout: 0,
      history: [],
      threshold: clamp(num(options.threshold, THRESHOLD), 0.05, 0.95),
      holdSeconds: Math.max(1, num(options.holdSeconds, HOLD_SECONDS)),
      base: Math.max(1, Math.floor(num(options.base, BASE_SCRIBS))),
    };
  }

  // Neuen Messwert verarbeiten. active=false (Patch fehlt) laesst die
  // Messung laufen, aber kein Hold und keine Auszahlung entstehen.
  // Rueckgabe: { awarded: boolean }.
  function sample(score, raw, now, active = true) {
    const value = clamp(num(raw, 0), 0, 1);
    score.value = score.value + (value - score.value) * SMOOTHING;
    score.history.push({ t: now, v: score.value });
    if (score.history.length > HISTORY_LIMIT) {
      score.history.splice(0, score.history.length - HISTORY_LIMIT);
    }
    if (!active) {
      score.aboveSince = null;
      return { awarded: false };
    }
    if (score.value >= score.threshold) {
      if (score.aboveSince === null) {
        score.aboveSince = now;
      } else if (now - score.aboveSince >= score.holdSeconds) {
        score.awards += 1;
        score.lastAwardAt = now;
        score.aboveSince = now; // neuer 30-Sekunden-Zyklus beginnt sofort
        return { awarded: true };
      }
    } else {
      score.aboveSince = null; // Unter Schwellwert: Zaehler startet von vorn
    }
    return { awarded: false };
  }

  function progress(score, now) {
    if (score.aboveSince === null) {
      return 0;
    }
    return clamp((now - score.aboveSince) / score.holdSeconds, 0, 1);
  }

  function remaining(score, now) {
    if (score.aboveSince === null) {
      return score.holdSeconds;
    }
    return Math.max(0, score.holdSeconds - (now - score.aboveSince));
  }

  // Auszahlung mit Kombi-Boni: +25 % je parallel offener Wette (max. 4),
  // +10 % je Gewinn in Serie (max. 5). info = { openBets, streak }.
  function payoutFor(info = {}, base = BASE_SCRIBS) {
    const openBets = Math.max(0, Math.floor(num(info.openBets, 0)));
    const streak = Math.max(0, Math.floor(num(info.streak, 0)));
    const comboMult = 1 + COMBO_STEP * Math.min(openBets, COMBO_MAX_BETS);
    const streakMult = 1 + STREAK_STEP * Math.min(streak, STREAK_MAX);
    return {
      base,
      comboMult,
      streakMult,
      openBets: Math.min(openBets, COMBO_MAX_BETS),
      streak: Math.min(streak, STREAK_MAX),
      total: Math.round(base * comboMult * streakMult),
    };
  }

  return {
    THRESHOLD,
    HOLD_SECONDS,
    BASE_SCRIBS,
    COMBO_STEP,
    COMBO_MAX_BETS,
    STREAK_STEP,
    STREAK_MAX,
    SMOOTHING,
    HISTORY_LIMIT,
    spectralEntropy,
    createScore,
    sample,
    progress,
    remaining,
    payoutFor,
  };
});
