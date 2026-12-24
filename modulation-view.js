/*
 * modulation-view.js — UI fuer die Störgeist-Modulations-Racks.
 *
 * Gemeinsames Rack fuer Beat, Bass und Melodie: eine LFO-Zeile
 * (Welle, Rate oder Tempo-Sync, Tiefe, Ziel) und eine Trigger-Zeile
 * (Ziel, Tiefe, Decay). Die Ziel-Listen kommen je Kanal von aussen.
 * UMD: window.ModulationView im Browser, module.exports unter Node.
 */
(function attachModulationView(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.ModulationView = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createModulationViewModule() {
  "use strict";

  function createModulationView(options) {
    const {
      document,
      container,
      Modulation,
      lfoTargets,
      triggerTargets,
      onChange,
    } = options;
    if (!container || !Modulation) {
      return { render() {} };
    }
    const emit = typeof onChange === "function" ? onChange : () => {};

    function buildSelect(className, entries, ariaLabel, onPick) {
      const select = document.createElement("select");
      select.className = className;
      select.setAttribute("aria-label", ariaLabel);
      for (const entry of entries) {
        const option = document.createElement("option");
        option.value = String(entry.value);
        option.textContent = entry.label;
        select.append(option);
      }
      select.addEventListener("change", () => onPick(select.value));
      return select;
    }

    function buildRange(className, min, max, step, ariaLabel, onInput) {
      const input = document.createElement("input");
      input.type = "range";
      input.className = className;
      input.min = String(min);
      input.max = String(max);
      input.step = String(step);
      input.setAttribute("aria-label", ariaLabel);
      input.addEventListener("input", () => onInput(Number(input.value)));
      return input;
    }

    function buildOutput(className) {
      const output = document.createElement("output");
      output.className = className;
      return output;
    }

    function buildToggle(ariaLabel, onToggle) {
      const input = document.createElement("input");
      input.type = "checkbox";
      input.className = "mod-toggle";
      input.setAttribute("aria-label", ariaLabel);
      input.addEventListener("change", () => onToggle(Boolean(input.checked)));
      return input;
    }

    // --- Kopf ---
    const heading = document.createElement("div");
    heading.className = "section-heading beat-divider";
    const title = document.createElement("h2");
    title.textContent = "Modulation";
    heading.append(title);

    // --- LFO-Zeile ---
    const lfoRow = document.createElement("div");
    lfoRow.className = "mod-row mod-lfo-row";
    const lfoToggle = buildToggle("LFO aktivieren", (value) => emit("lfo", "on", value));
    const lfoLabel = document.createElement("span");
    lfoLabel.className = "mod-label";
    lfoLabel.textContent = "LFO";
    const waveSelect = buildSelect(
      "mod-select",
      Modulation.LFO_WAVES.map((wave) => ({ value: wave, label: Modulation.WAVE_LABELS[wave] })),
      "LFO-Wellenform",
      (value) => emit("lfo", "wave", value),
    );
    const rateInput = buildRange("mod-range", Modulation.MIN_RATE, Modulation.MAX_RATE, 0.01, "LFO-Rate", (value) => emit("lfo", "rate", value));
    const rateOutput = buildOutput("mod-value");
    const syncSelect = buildSelect(
      "mod-select",
      Modulation.SYNC_STEPS.map((steps) => ({ value: steps, label: Modulation.SYNC_LABELS[steps] })),
      "LFO-Sync",
      (value) => emit("lfo", "sync", Number(value)),
    );
    const depthInput = buildRange("mod-range", 0, 1, 0.01, "LFO-Tiefe", (value) => emit("lfo", "depth", value));
    const depthOutput = buildOutput("mod-value");
    const targetSelect = buildSelect(
      "mod-select",
      lfoTargets || Modulation.TARGETS.map((target) => ({ value: target, label: Modulation.TARGET_LABELS[target] })),
      "LFO-Ziel",
      (value) => emit("lfo", "target", value),
    );
    lfoRow.append(lfoToggle, lfoLabel, waveSelect, rateInput, rateOutput, syncSelect, depthInput, depthOutput, targetSelect);

    // --- Trigger-Zeile ---
    const triggerRow = document.createElement("div");
    triggerRow.className = "mod-row mod-trigger-row";
    const triggerToggle = buildToggle("Trigger aktivieren", (value) => emit("trigger", "on", value));
    const triggerLabel = document.createElement("span");
    triggerLabel.className = "mod-label";
    triggerLabel.textContent = "Trigger";
    const triggerTargetSelect = buildSelect(
      "mod-select",
      triggerTargets || Modulation.TARGETS.map((target) => ({ value: target, label: Modulation.TARGET_LABELS[target] })),
      "Trigger-Ziel",
      (value) => emit("trigger", "target", value),
    );
    const triggerDepthInput = buildRange("mod-range", 0, 1, 0.01, "Trigger-Tiefe", (value) => emit("trigger", "depth", value));
    const triggerDepthOutput = buildOutput("mod-value");
    const decayInput = buildRange("mod-range", Modulation.MIN_DECAY, Modulation.MAX_DECAY, 0.05, "Trigger-Decay", (value) => emit("trigger", "decay", value));
    const decayOutput = buildOutput("mod-value");
    triggerRow.append(triggerToggle, triggerLabel, triggerTargetSelect, triggerDepthInput, triggerDepthOutput, decayInput, decayOutput);

    container.replaceChildren(heading, lfoRow, triggerRow);

    function setValue(input, value) {
      if (input && document.activeElement !== input) {
        input.value = String(value);
      }
    }

    // render(mod, tempo): spiegelt das Modell in die Controls. tempo wird
    // fuer die Anzeige der synchronisierten LFO-Rate benoetigt.
    function render(mod, tempo) {
      const current = Modulation.normalizeModulation(mod);
      lfoToggle.checked = current.lfo.on;
      setValue(waveSelect, current.lfo.wave);
      setValue(rateInput, current.lfo.rate);
      rateInput.disabled = current.lfo.sync > 0;
      rateOutput.value = `${Modulation.lfoRateHz(current.lfo, tempo).toFixed(2)} Hz`;
      setValue(syncSelect, current.lfo.sync);
      setValue(depthInput, current.lfo.depth);
      depthOutput.value = `${Math.round(current.lfo.depth * 100)} %`;
      setValue(targetSelect, current.lfo.target);
      triggerToggle.checked = current.trigger.on;
      setValue(triggerTargetSelect, current.trigger.target);
      setValue(triggerDepthInput, current.trigger.depth);
      triggerDepthOutput.value = `${Math.round(current.trigger.depth * 100)} %`;
      setValue(decayInput, current.trigger.decay);
      decayOutput.value = `${current.trigger.decay.toFixed(2)} s`;
    }

    render(Modulation.createModulation(), 100);
    return { render };
  }

  return { createModulationView };
});
