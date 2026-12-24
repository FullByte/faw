/*
 * fx-view.js — UI fuer die Störgeist-Effekt-Pads.
 *
 * Ein Pad pro Effekt: grosse Trigger-Flaeche mit Zaehler, darunter
 * Regler fuer Dauer und Intensitaet. Dazu ein Zufalls-Pad und eine
 * Statuszeile mit dem zuletzt ausgeloesten Effekt.
 * UMD: window.FxView im Browser, module.exports unter Node.
 */
(function attachFxView(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.FxView = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createFxViewModule() {
  "use strict";

  function createFxView(options) {
    const {
      document,
      FxGame,
      onTrigger,
      onRandom,
      onParam,
    } = options;
    const byId = (id) => document.querySelector(`#${id}`);
    const elements = {
      pads: byId("fx-pads"),
      random: byId("fx-random"),
      status: byId("fx-status"),
    };
    let lastFx = FxGame.createFx();
    const pads = new Map(); // id -> { button, count, duration, durationValue, intensity, intensityValue }

    function buildPad(effect) {
      const pad = document.createElement("div");
      pad.className = "fx-pad";
      pad.dataset.effect = effect.id;

      const button = document.createElement("button");
      button.type = "button";
      button.className = "fx-pad-button";
      button.title = effect.hint;
      const label = document.createElement("span");
      label.className = "fx-pad-label";
      label.textContent = effect.label;
      const count = document.createElement("output");
      count.className = "fx-pad-count";
      button.append(label, count);
      button.addEventListener("click", () => {
        if (onTrigger) {
          onTrigger(effect.id);
        }
      });

      const params = document.createElement("div");
      params.className = "fx-pad-params";
      const duration = document.createElement("input");
      duration.type = "range";
      duration.min = String(FxGame.MIN_DURATION);
      duration.max = String(FxGame.MAX_DURATION);
      duration.step = "0.05";
      duration.className = "fx-param";
      duration.dataset.param = "duration";
      duration.setAttribute("aria-label", `Dauer ${effect.label}`);
      duration.addEventListener("input", () => {
        if (onParam) {
          onParam(effect.id, "duration", Number(duration.value));
        }
      });
      const durationValue = document.createElement("output");
      durationValue.className = "fx-param-value";
      const intensity = document.createElement("input");
      intensity.type = "range";
      intensity.min = "0";
      intensity.max = "1";
      intensity.step = "0.05";
      intensity.className = "fx-param";
      intensity.dataset.param = "intensity";
      intensity.setAttribute("aria-label", `Intensität ${effect.label}`);
      intensity.addEventListener("input", () => {
        if (onParam) {
          onParam(effect.id, "intensity", Number(intensity.value));
        }
      });
      const intensityValue = document.createElement("output");
      intensityValue.className = "fx-param-value";
      params.append(duration, durationValue, intensity, intensityValue);

      pad.append(button, params);
      pads.set(effect.id, { button, count, duration, durationValue, intensity, intensityValue });
      return pad;
    }

    function build() {
      if (elements.pads) {
        elements.pads.replaceChildren(...FxGame.EFFECTS.map(buildPad));
      }
      if (elements.random) {
        elements.random.addEventListener("click", () => {
          if (onRandom) {
            onRandom();
          }
        });
      }
    }

    function setInputValue(input, value) {
      if (input && document.activeElement !== input) {
        input.value = String(value);
      }
    }

    // render(fx, now): now in Sekunden fuer die Status-Zeile.
    function render(fx, now) {
      lastFx = FxGame.normalizeFx(fx);
      for (const effect of FxGame.EFFECTS) {
        const parts = pads.get(effect.id);
        if (!parts) {
          continue;
        }
        const params = lastFx.params[effect.id];
        parts.count.value = String(lastFx.counts[effect.id]);
        parts.button.dataset.active = String(lastFx.last && lastFx.last.id === effect.id);
        setInputValue(parts.duration, params.duration);
        setInputValue(parts.intensity, params.intensity);
        parts.durationValue.value = `${params.duration.toFixed(2)} s`;
        parts.intensityValue.value = `${Math.round(params.intensity * 100)} %`;
      }
      if (elements.status) {
        if (lastFx.last) {
          const effect = FxGame.findEffect(lastFx.last.id);
          const age = Number.isFinite(now) ? Math.max(0, Math.round(now - lastFx.last.at)) : 0;
          elements.status.value = `Zuletzt: ${effect ? effect.label : lastFx.last.id} · vor ${age}s · ${FxGame.totalTriggers(lastFx)} Trigger gesamt`;
        } else {
          elements.status.value = "Bereit · noch kein Effekt ausgelöst";
        }
      }
    }

    build();
    render(lastFx, 0);

    return { render, build };
  }

  return { createFxView };
});
