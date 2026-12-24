(function attachMachineView(root, factory) {
  const api = factory();

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }

  root.MachineView = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createMachineViewModule() {
  "use strict";

  const decimalFormatter = new Intl.NumberFormat("de-DE", {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  const fineFormatter = new Intl.NumberFormat("de-DE", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

  function cloneWorkflow(workflow) {
    return { ...workflow, steps: [...workflow.steps] };
  }

  function formatDecimal(value) {
    return Number.isFinite(value) ? decimalFormatter.format(value) : "–";
  }

  function formatFine(value) {
    return Number.isFinite(value) ? fineFormatter.format(value) : "–";
  }

  function formatUptime(seconds) {
    if (!Number.isFinite(seconds)) return "–";
    const total = Math.max(0, Math.floor(seconds));
    const days = Math.floor(total / 86400);
    const hours = Math.floor((total % 86400) / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const remainder = total % 60;
    const pad = (value) => String(value).padStart(2, "0");
    return `${days > 0 ? `${days}d ` : ""}${pad(hours)}:${pad(minutes)}:${pad(remainder)}`;
  }

  function createMachineView(options) {
    const { document, MachineGame, onStartToggle, onRandomize, onOverclock, onWorkflowChange } = options;
    const byId = (id) => document.querySelector(`#${id}`);
    const elements = {
      entropy: byId("machine-entropy"),
      rate: byId("machine-rate"),
      multiplier: byId("machine-multiplier"),
      uptime: byId("machine-uptime"),
      primeHits: byId("machine-prime-hits"),
      astroUpdates: byId("machine-astro-updates"),
      randomizations: byId("machine-randomizations"),
      overclock: byId("machine-overclock"),
      overclockStatus: byId("machine-overclock-status"),
      primeValue: byId("machine-prime-value"),
      primeRate: byId("machine-prime-rate"),
      astroAspects: byId("machine-astro-aspects"),
      astroMoon: byId("machine-astro-moon"),
      astroRate: byId("machine-astro-rate"),
      astroSeed: byId("machine-astro-seed"),
      audioStatus: byId("machine-audio-status"),
      audioToggle: byId("machine-audio-toggle"),
      audioMessage: byId("machine-audio-message"),
      scopeLine: byId("machine-scope-line"),
      randomize: byId("workflow-randomize"),
      auto: byId("workflow-auto"),
      steps: byId("workflow-steps"),
      tabEntropy: byId("machine-tab-entropy"),
      tabAudio: byId("machine-tab-audio"),
      stageOutput: byId("workflow-stage-output-value"),
    };

    const definitions = [
      { key: "tempo", id: "workflow-tempo", output: "workflow-tempo-value", format: (value) => `${value} BPM` },
      { key: "loopLength", id: "workflow-loop-length", output: "workflow-loop-length-value", format: (value) => `${value} Schritte` },
      { key: "lfoRate", id: "workflow-lfo-rate", output: "workflow-lfo-rate-value", format: (value) => `${formatFine(value)} Hz` },
      { key: "lfoDepth", id: "workflow-lfo-depth", output: "workflow-lfo-depth-value", format: (value) => `${Math.round(value * 100)} %` },
      { key: "filterFrequency", id: "workflow-filter", output: "workflow-filter-value", format: (value) => `${Math.round(value)} Hz` },
      { key: "delayTime", id: "workflow-delay", output: "workflow-delay-value", format: (value) => `${formatFine(value)} s` },
      { key: "feedback", id: "workflow-feedback", output: "workflow-feedback-value", format: (value) => `${Math.round(value * 100)} %` },
      { key: "distortion", id: "workflow-distortion", output: "workflow-distortion-value", format: (value) => `${Math.round(value * 100)} %` },
      { key: "pan", id: "workflow-pan", output: "workflow-pan-value", format: (value) => `${formatFine(value)}` },
    ].map((definition) => ({
      ...definition,
      element: byId(definition.id),
      outputElement: byId(definition.output),
    }));
    // Signalstufen des Störgeist: ein Button pro Stufe, sein Popover bündelt
    // die Parameter der Stufe. Die Badges fassen die Werte kompakt zusammen.
    const STAGES = [
      { id: "rauschen", params: [] },
      { id: "loop", params: ["tempo", "loopLength"] },
      { id: "lfo", params: ["lfoRate", "lfoDepth"] },
      { id: "filter", params: ["filterFrequency"] },
      { id: "drive", params: ["distortion"] },
      { id: "delay", params: ["delayTime", "feedback"] },
      { id: "pan", params: ["pan"] },
      { id: "output", params: [] },
    ].map((stage) => ({ ...stage, badge: byId(`workflow-stage-${stage.id}-value`) }));
    let workflow = cloneWorkflow(MachineGame.WORKFLOW_DEFAULTS);
    let steps = [...workflow.steps];
    let currentStep = -1;

    // Popover-Submenüs: Klick auf einen Wert öffnet das Einstell-Popup,
    // ein anderes Popup schließt dabei alle zuvor geöffneten.
    const popovers = [];
    function closeAllPopovers() {
      for (const entry of popovers) {
        entry.popover.hidden = true;
        if (typeof entry.trigger.setAttribute === "function") {
          entry.trigger.setAttribute("aria-expanded", "false");
        }
      }
    }
    // Contains hilft ueber Mock-DOMs hinweg, die kein contains() kennen.
    function containsNode(root, node) {
      if (!root || !node) {
        return false;
      }
      if (root === node) {
        return true;
      }
      if (typeof root.contains === "function") {
        return root.contains(node);
      }
      for (const child of root.children || []) {
        if (containsNode(child, node)) {
          return true;
        }
      }
      return false;
    }
    let popoverKeysRegistered = false;
    function registerPopoverKeys() {
      if (popoverKeysRegistered || typeof document === "undefined" || typeof document.addEventListener !== "function") {
        return;
      }
      popoverKeysRegistered = true;
      // Escape schließt alle Popover.
      document.addEventListener("keydown", (event) => {
        if (event && event.key === "Escape") {
          closeAllPopovers();
        }
      });
      // Klick außerhalb von Trigger und Popover schließt das offene Popover.
      document.addEventListener("click", (event) => {
        const target = event ? event.target : null;
        for (const entry of popovers) {
          if (entry.popover.hidden) {
            continue;
          }
          if (containsNode(entry.trigger, target) || containsNode(entry.popover, target)) {
            continue;
          }
          entry.popover.hidden = true;
          if (typeof entry.trigger.setAttribute === "function") {
            entry.trigger.setAttribute("aria-expanded", "false");
          }
        }
      });
    }
    function registerPopover(trigger, popover) {
      if (!trigger || !popover || typeof trigger.addEventListener !== "function") {
        return;
      }
      registerPopoverKeys();
      popovers.push({ trigger, popover });
      popover.hidden = true;
      trigger.addEventListener("click", () => {
        const willOpen = popover.hidden;
        closeAllPopovers();
        popover.hidden = !willOpen;
        if (typeof trigger.setAttribute === "function") {
          trigger.setAttribute("aria-expanded", String(willOpen));
        }
      });
    }

    // Tabs: Mixer / Reaktor / Beat / Melodie / Visualisierung schalten die Panels um.
    const tabs = typeof document.querySelectorAll === "function"
      ? [...document.querySelectorAll("[data-machine-tab]")]
      : [];
    const panels = typeof document.querySelectorAll === "function"
      ? [...document.querySelectorAll("[data-machine-panel]")]
      : [];
    function selectTab(name) {
      for (const tab of tabs) {
        tab.setAttribute("aria-selected", String(tab.dataset.machineTab === name));
      }
      for (const panel of panels) {
        panel.hidden = panel.dataset.machinePanel !== name;
      }
    }
    for (const tab of tabs) {
      tab.addEventListener("click", () => selectTab(tab.dataset.machineTab));
    }

    function renderSteps() {
      [...elements.steps.children].forEach((button, index) => {
        const active = steps[index] > 0;
        button.className = `workflow-step${active ? " is-active" : ""}${index === currentStep ? " is-current" : ""}`;
        button.setAttribute("aria-pressed", String(active));
        button.dataset.velocity = steps[index].toFixed(2);
      });
    }

    function getWorkflow() {
      const current = cloneWorkflow(workflow);
      for (const definition of definitions) {
        current[definition.key] = Number(definition.element.value);
      }
      current.steps = [...steps];
      current.autoRandomize = Boolean(elements.auto.checked);
      return current;
    }

    function renderStageBadges() {
      for (const stage of STAGES) {
        if (!stage.badge || stage.params.length === 0) {
          continue;
        }
        stage.badge.value = stage.params
          .map((key) => definitions.find((definition) => definition.key === key).format(workflow[key]))
          .join(" · ");
      }
    }

    function emitChange() {
      workflow = getWorkflow();
      for (const definition of definitions) {
        definition.outputElement.value = definition.format(workflow[definition.key]);
      }
      renderStageBadges();
      if (onWorkflowChange) {
        onWorkflowChange(cloneWorkflow(workflow));
      }
    }

    function renderWorkflow(nextWorkflow) {
      workflow = cloneWorkflow(nextWorkflow);
      steps = [...nextWorkflow.steps];
      for (const definition of definitions) {
        definition.element.value = String(nextWorkflow[definition.key]);
        definition.outputElement.value = definition.format(nextWorkflow[definition.key]);
      }
      elements.auto.checked = Boolean(nextWorkflow.autoRandomize);
      renderStageBadges();
      renderSteps();
    }

    function buildSteps() {
      const buttons = [];
      for (let index = 0; index < 16; index += 1) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "workflow-step";
        button.dataset.step = String(index);
        button.textContent = String(index + 1).padStart(2, "0");
        button.setAttribute("aria-label", `Loop-Schritt ${index + 1}`);
        button.setAttribute("aria-pressed", "false");
        button.addEventListener("click", () => {
          steps[index] = steps[index] > 0 ? 0 : 0.8;
          renderSteps();
          emitChange();
        });
        buttons.push(button);
      }
      elements.steps.replaceChildren(...buttons);
      renderSteps();
    }

    function render(state) {
      elements.entropy.value = formatDecimal(state.entropy);
      if (elements.tabEntropy) {
        elements.tabEntropy.value = formatDecimal(state.entropy);
      }
      elements.rate.value = `${formatDecimal(state.rate)}/s`;
      elements.multiplier.value = `x${formatFine(state.multiplier)}`;
      const overclockActive = Number(state.overclockUntil) > Number(state.lastTickTimestamp ?? 0);
      if (elements.overclockStatus) {
        elements.overclockStatus.value = overclockActive
          ? `aktiv · +${formatFine(state.overclockBonus ?? 0)}`
          : "bereit";
      }
      if (elements.overclock) {
        elements.overclock.disabled = overclockActive;
      }
      elements.uptime.value = formatUptime(state.totalTicks);
      elements.primeHits.value = String(state.primeHits);
      elements.astroUpdates.value = String(state.astroUpdates);
      elements.randomizations.value = String(state.randomizations);
      elements.primeValue.value = formatFine(state.primeValue);
      elements.primeRate.value = `${formatDecimal(state.primeRate)}/s`;
      const astro = state.astroInput;
      elements.astroAspects.value = astro
        ? `${astro.activeAspects} · ${astro.exactAspects} exakt`
        : "–";
      elements.astroMoon.value = astro
        ? `${Math.round(astro.moonIllumination * 100)} %${astro.voidOfCourse ? " · VOC" : ""}`
        : "–";
      elements.astroRate.value = astro ? `${formatDecimal(state.astroRate)}/s` : "–";
      elements.astroSeed.value = astro
        ? Math.floor(astro.longitudeSeed * 4294967295).toString(16).padStart(8, "0")
        : "–";
    }

    function renderAudio(status) {
      const step = Number.isFinite(status.currentStep) ? status.currentStep + 1 : 1;
      const loopLength = Number.isFinite(status.loopLength) ? status.loopLength : workflow.loopLength;
      currentStep = status.running && Number.isFinite(status.currentStep) ? status.currentStep : -1;
      renderSteps();
      elements.audioStatus.value = status.running
        ? `Störgeist läuft · Schritt ${step}/${loopLength}`
        : "Störgeist gestoppt";
      elements.audioToggle.textContent = status.running ? "Störgeist stoppen" : "Störgeist starten";
      elements.audioToggle.setAttribute("aria-pressed", String(status.running));
      if (elements.tabAudio) {
        elements.tabAudio.value = status.running ? `Schritt ${step}/${loopLength}` : "aus";
      }
      if (elements.stageOutput) {
        elements.stageOutput.value = status.running ? `Schritt ${step}/${loopLength}` : "aus";
      }
      document.body.dataset.machineAudio = status.running ? "running" : "stopped";
    }

    function renderScope(waveform) {
      if (!waveform || waveform.length === 0) {
        elements.scopeLine.setAttribute("points", "");
        return;
      }
      const count = Math.min(128, waveform.length);
      const points = [];
      for (let index = 0; index < count; index += 1) {
        const sampleIndex = Math.floor(index * (waveform.length - 1) / Math.max(1, count - 1));
        const x = (index * 600 / Math.max(1, count - 1)).toFixed(2);
        const y = (80 + (waveform[sampleIndex] - 128) / 128 * 70).toFixed(2);
        points.push(`${x},${y}`);
      }
      elements.scopeLine.setAttribute("points", points.join(" "));
    }

    function setMessage(text) {
      elements.audioMessage.textContent = text;
      elements.audioMessage.hidden = !text;
    }

    buildSteps();
    renderWorkflow(MachineGame.WORKFLOW_DEFAULTS);
    for (const stage of STAGES) {
      registerPopover(byId(`workflow-stage-btn-${stage.id}`), byId(`workflow-stage-${stage.id}`));
    }
    const studioJump = byId("workflow-stage-studio");
    if (studioJump && typeof studioJump.addEventListener === "function") {
      studioJump.addEventListener("click", () => selectTab("studio"));
    }
    elements.audioToggle.addEventListener("click", () => {
      if (onStartToggle) return onStartToggle();
      return undefined;
    });
    elements.randomize.addEventListener("click", () => {
      if (onRandomize) onRandomize();
    });
    if (elements.overclock) {
      elements.overclock.addEventListener("click", () => {
        if (onOverclock) onOverclock();
      });
    }
    elements.auto.addEventListener("change", emitChange);
    for (const definition of definitions) {
      definition.element.addEventListener("input", emitChange);
    }

    return {
      render,
      renderWorkflow,
      renderAudio,
      renderScope,
      setMessage,
      getWorkflow,
    };
  }

  return { createMachineView };
});
