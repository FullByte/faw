/*
 * bass-view.js — UI fuer die Störgeist-Bassline.
 *
 * 16-Schritt-Raster mit Noten-Anzeige, Klavier zum Noten-Setzen,
 * Akzent-Schalter und kompakte Klang-Regler (Tempo, Welle, Oktave,
 * Cutoff, Resonanz). Interaction: Klick auf einen Schritt schaltet ihn
 * an/aus und waehlt ihn, Mausrad aendert die Note, das Klavier setzt
 * die Note des gewaehlten Schritts.
 * UMD: window.BassView im Browser, module.exports unter Node.
 */
(function attachBassView(root, factory) {
  const knob = typeof module === "object" && module.exports ? require("./knob.js") : root.Knob;
  const api = factory(knob);
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.BassView = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createBassViewModule(Knob) {
  "use strict";

  function createBassView(options) {
    const {
      document,
      BassGame,
      onToggleTransport,
      onChange,
      onRandomize,
      onClear,
    } = options;
    const byId = (id) => document.querySelector(`#${id}`);
    const knobFactory = options.Knob || Knob;
    const percent = (value) => `${Math.round(value * 100)} %`;
    // Klang-Parameter als Drehregler: die bisherigen IDs bleiben als
    // Mount-Punkte bestehen, der Knob baut sich hinein. Die value/input-Shim
    // in knob.js haelt Slider-artige Zugriffe (Tests) funktionsfaehig.
    const KNOB_PARAMS = [
      { key: "cutoff", id: "bass-cutoff", label: "Cutoff", min: 80, max: 4000, step: 10, log: true, def: 500, format: (v) => `${Math.round(v)} Hz` },
      { key: "resonance", id: "bass-resonance", label: "Reso", min: 0, max: 1, step: 0.05, def: 0.3, format: percent },
      { key: "sub", id: "bass-sub", label: "Sub", min: 0, max: 1, step: 0.05, def: 0, format: percent },
      { key: "glide", id: "bass-glide", label: "Glide", min: 0, max: 0.5, step: 0.01, def: 0, format: (v) => `${Math.round(v * 1000)} ms` },
      { key: "drive", id: "bass-drive", label: "Drive", min: 0, max: 1, step: 0.05, def: 0, format: percent },
      { key: "gate", id: "bass-gate", label: "Gate", min: 0.1, max: 1, step: 0.05, def: 0.9, format: percent },
      { key: "filterEnv", id: "bass-filter-env", label: "Filter-Hüll", min: 0, max: 1, step: 0.05, def: 0.3, format: percent },
    ];
    const knobHandles = {};
    const elements = {
      transport: byId("bass-transport"),
      status: byId("bass-status"),
      message: byId("bass-message"),
      tempo: byId("bass-tempo"),
      tempoValue: byId("bass-tempo-value"),
      waveform: byId("bass-waveform"),
      octaveDown: byId("bass-octave-down"),
      octaveUp: byId("bass-octave-up"),
      octaveLabel: byId("bass-octave-label"),
      steps: byId("bass-steps"),
      accent: byId("bass-accent"),
      piano: byId("bass-piano"),
      randomize: byId("bass-randomize"),
      clear: byId("bass-clear"),
    };
    let selectedStep = 0;
    let lastBass = BassGame.createBass();
    let stepButtons = [];
    let keyButtons = [];

    function emit(next) {
      lastBass = next;
      if (onChange) {
        onChange(next);
      }
    }

    function noteNameFor(midi) {
      return `${BassGame.NOTE_NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
    }

    function build() {
      if (elements.steps) {
        stepButtons = [];
        const buttons = [];
        const length = lastBass.steps.length;
        for (let index = 0; index < length; index += 1) {
          const button = document.createElement("button");
          button.type = "button";
          button.className = "bass-step";
          button.dataset.index = String(index);
          button.setAttribute("aria-label", `Schritt ${index + 1}`);
          button.addEventListener("click", () => {
            selectedStep = index;
            emit(BassGame.toggleStep(lastBass, index));
          });
          button.addEventListener("wheel", (event) => {
            if (event && typeof event.preventDefault === "function") {
              event.preventDefault();
            }
            selectedStep = index;
            const direction = event && event.deltaY < 0 ? 1 : -1;
            emit(BassGame.cycleStepNote(lastBass, index, direction));
          });
          stepButtons.push(button);
          buttons.push(button);
        }
        elements.steps.replaceChildren(...buttons);
      }
      if (elements.piano) {
        keyButtons = [];
        const keys = [];
        for (let offset = 0; offset <= 12; offset += 1) {
          const key = document.createElement("button");
          key.type = "button";
          key.className = "bass-key";
          key.dataset.offset = String(offset);
          key.addEventListener("click", () => {
            emit(BassGame.setStepNote(lastBass, selectedStep, offset));
          });
          keyButtons.push(key);
          keys.push(key);
        }
        elements.piano.replaceChildren(...keys);
      }
      if (elements.transport) {
        elements.transport.addEventListener("click", () => {
          if (onToggleTransport) {
            onToggleTransport();
          }
        });
      }
      if (elements.accent) {
        elements.accent.addEventListener("click", () => {
          emit(BassGame.toggleAccent(lastBass, selectedStep));
        });
      }
      if (elements.randomize) {
        elements.randomize.addEventListener("click", () => {
          if (onRandomize) {
            onRandomize();
          }
        });
      }
      if (elements.clear) {
        elements.clear.addEventListener("click", () => {
          if (onClear) {
            onClear();
          }
        });
      }
      if (elements.tempo) {
        elements.tempo.addEventListener("input", () => {
          emit(BassGame.setParam(lastBass, "tempo", Number(elements.tempo.value)));
        });
      }
      if (elements.waveform) {
        elements.waveform.addEventListener("change", () => {
          emit(BassGame.setParam(lastBass, "waveform", elements.waveform.value));
        });
      }
      if (elements.octaveDown) {
        elements.octaveDown.addEventListener("click", () => {
          emit(BassGame.setParam(lastBass, "octave", lastBass.octave - 1));
        });
      }
      if (elements.octaveUp) {
        elements.octaveUp.addEventListener("click", () => {
          emit(BassGame.setParam(lastBass, "octave", lastBass.octave + 1));
        });
      }
    }

    // Drehregler einmalig aufbauen (build() laeuft bei Spurlaengen-Wechsel
    // wiederholt und darf keine doppelten Knobs erzeugen).
    function buildKnobs() {
      if (!knobFactory || typeof knobFactory.create !== "function") {
        return;
      }
      for (const param of KNOB_PARAMS) {
        const mount = byId(param.id);
        if (!mount || knobHandles[param.key]) {
          continue;
        }
        knobHandles[param.key] = knobFactory.create({
          document,
          mount,
          label: param.label,
          min: param.min,
          max: param.max,
          step: param.step,
          log: Boolean(param.log),
          value: lastBass[param.key],
          defaultValue: param.def,
          format: param.format,
          ariaLabel: `Bass ${param.label}`,
          onChange: (value) => {
            emit(BassGame.setParam(lastBass, param.key, value));
          },
        });
      }
    }

    // Range-Werte nur schreiben, wenn der Regler nicht gerade gezogen wird.
    function setInputValue(input, value) {
      if (input && document.activeElement !== input) {
        input.value = String(value);
      }
    }

    function render(bass, status) {
      lastBass = BassGame.normalizeBass(bass);
      // Spurlaenge geaendert (Beat-Chain): Raster neu aufbauen.
      if (elements.steps && stepButtons.length !== lastBass.steps.length) {
        build();
      }
      const running = Boolean(status && status.running);
      const currentStep = status && Number.isFinite(status.currentStep) ? status.currentStep : -1;
      // Position des laufenden Beat-Songs (vom Master-Transport gespiegelt),
      // unabhaengig vom eigenen Bass-Transport.
      const songStep = status && Number.isFinite(status.songStep) ? status.songStep : null;
      const songLength = status && Number.isFinite(status.songLength) && status.songLength > 0
        ? status.songLength
        : null;
      const activeCount = BassGame.countActiveSteps(lastBass);
      const length = lastBass.steps.length;
      const songPos = songStep !== null ? ((songStep % length) + length) % length : -1;
      if (selectedStep >= length) {
        selectedStep = 0;
      }

      if (elements.transport) {
        elements.transport.textContent = running ? "Bass stoppen" : "Bass starten";
        elements.transport.setAttribute("aria-pressed", String(running));
      }
      if (elements.status) {
        const own = running
          ? `Schritt ${(currentStep % length) + 1}/${length} · ${activeCount} aktiv`
          : `${activeCount} Schritte aktiv · gestoppt`;
        elements.status.value = songStep !== null
          ? `${own} · Beat bei ${songPos + 1}/${songLength || length}`
          : own;
      }
      for (let index = 0; index < stepButtons.length; index += 1) {
        const step = lastBass.steps[index];
        const button = stepButtons[index];
        if (!step || !button) {
          continue;
        }
        button.className = `bass-step${step.on ? " is-on" : ""}${step.accent ? " is-accent" : ""}`
          + `${index === selectedStep ? " is-selected" : ""}${running && currentStep === index ? " is-current" : ""}`
          + `${index === songPos ? " is-song" : ""}`;
        button.textContent = step.on
          ? `${index + 1}·${BassGame.noteLabel(lastBass, index)}`
          : String(index + 1);
        button.setAttribute("aria-pressed", String(step.on));
      }
      if (elements.accent) {
        const selected = lastBass.steps[selectedStep];
        elements.accent.dataset.active = String(Boolean(selected && selected.accent));
        elements.accent.textContent = `Akzent (Schritt ${selectedStep + 1})`;
      }
      for (let offset = 0; offset < keyButtons.length; offset += 1) {
        const midi = BassGame.ROOT_MIDI + lastBass.octave * 12 + offset;
        keyButtons[offset].textContent = noteNameFor(midi);
        keyButtons[offset].dataset.active = String(lastBass.steps[selectedStep]
          && lastBass.steps[selectedStep].on
          && lastBass.steps[selectedStep].note === offset);
      }
      setInputValue(elements.tempo, lastBass.tempo);
      if (elements.tempoValue) {
        elements.tempoValue.value = `${lastBass.tempo} BPM`;
      }
      if (elements.waveform && document.activeElement !== elements.waveform) {
        elements.waveform.value = lastBass.waveform;
      }
      if (elements.octaveLabel) {
        elements.octaveLabel.value = String(lastBass.octave + 1);
      }
      // Knob-Werte spiegeln (silent, damit keine onChange-Schleife entsteht).
      for (const param of KNOB_PARAMS) {
        const handle = knobHandles[param.key];
        if (handle) {
          handle.setValue(lastBass[param.key], { silent: true });
        }
      }
    }

    function setMessage(text) {
      if (elements.message) {
        elements.message.textContent = text || "";
        elements.message.hidden = !text;
      }
    }

    buildKnobs();
    build();
    render(lastBass, { running: false, currentStep: 0 });

    return { render, setMessage, build };
  }

  return { createBassView };
});
