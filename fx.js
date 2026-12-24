/*
 * fx.js — Modell fuer die Störgeist-Effekt-Pads.
 *
 * Reine Logik ohne Audio: fuenf synthetisierte Einmal-Effekte mit
 * Dauer und Intensitaet pro Pad sowie Trigger-Zaehler fuer die UI.
 * UMD: window.FxGame im Browser, module.exports unter Node.
 */
(function attachFxGame(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.FxGame = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createFxGameModule() {
  "use strict";

  const MIN_DURATION = 0.05;
  const MAX_DURATION = 5;

  // Einmal-Effekte, die die Engine synthetisiert. defaults steuern die
  // Startwerte der Pad-Regler (Dauer in Sekunden, Intensitaet 0..1).
  const EFFECTS = Object.freeze([
    Object.freeze({ id: "riser", label: "Riser", hint: "Rausch-Sweep nach oben", defaults: Object.freeze({ duration: 2, intensity: 0.6 }) }),
    Object.freeze({ id: "impact", label: "Impact", hint: "Tiefer Boom mit Klick", defaults: Object.freeze({ duration: 0.8, intensity: 0.9 }) }),
    Object.freeze({ id: "zap", label: "Zap", hint: "Schneller Pitch-Absturz", defaults: Object.freeze({ duration: 0.25, intensity: 0.8 }) }),
    Object.freeze({ id: "sweep", label: "Sweep", hint: "Gefiltertes Rauschen nach unten", defaults: Object.freeze({ duration: 1.5, intensity: 0.5 }) }),
    Object.freeze({ id: "glitch", label: "Glitch", hint: "Zufällige Kurz-Bleeps", defaults: Object.freeze({ duration: 0.6, intensity: 0.7 }) }),
  ]);

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function num(value, fallback) {
    return typeof value === "number" && Number.isFinite(value) ? value : fallback;
  }

  function findEffect(id) {
    return EFFECTS.find((effect) => effect.id === id) || null;
  }

  function normalizeParams(raw, effect) {
    const source = raw && typeof raw === "object" ? raw : {};
    return {
      duration: clamp(num(source.duration, effect.defaults.duration), MIN_DURATION, MAX_DURATION),
      intensity: clamp(num(source.intensity, effect.defaults.intensity), 0, 1),
    };
  }

  function normalizeFx(fx) {
    const raw = fx && typeof fx === "object" ? fx : {};
    const params = {};
    const counts = {};
    for (const effect of EFFECTS) {
      params[effect.id] = normalizeParams(raw.params ? raw.params[effect.id] : null, effect);
      counts[effect.id] = Math.max(0, Math.floor(num(raw.counts ? raw.counts[effect.id] : 0, 0)));
    }
    const last = raw.last && findEffect(raw.last.id)
      ? { id: raw.last.id, at: num(raw.last.at, 0) }
      : null;
    return { params, counts, last };
  }

  function createFx() {
    return normalizeFx(null);
  }

  // Trigger zaehlt hoch und merkt sich den letzten Effekt fuer die Statuszeile.
  function trigger(fx, id, now) {
    const current = normalizeFx(fx);
    if (!findEffect(id)) {
      return current;
    }
    return {
      ...current,
      counts: { ...current.counts, [id]: current.counts[id] + 1 },
      last: { id, at: num(now, 0) },
    };
  }

  function setParam(fx, id, key, value) {
    const current = normalizeFx(fx);
    const effect = findEffect(id);
    if (!effect) {
      return current;
    }
    const params = { ...current.params[id] };
    if (key === "duration") {
      params.duration = clamp(num(value, params.duration), MIN_DURATION, MAX_DURATION);
    } else if (key === "intensity") {
      params.intensity = clamp(num(value, params.intensity), 0, 1);
    }
    return { ...current, params: { ...current.params, [id]: params } };
  }

  function randomEffectId(random) {
    const rng = typeof random === "function" ? random : Math.random;
    return EFFECTS[Math.floor(rng() * EFFECTS.length)].id;
  }

  function totalTriggers(fx) {
    const current = normalizeFx(fx);
    return EFFECTS.reduce((sum, effect) => sum + current.counts[effect.id], 0);
  }

  return {
    EFFECTS,
    MIN_DURATION,
    MAX_DURATION,
    findEffect,
    normalizeFx,
    createFx,
    trigger,
    setParam,
    randomEffectId,
    totalTriggers,
  };
});
