/*
 * beat-view.js — UI fuer den Störgeist-Beat-Sequenzer.
 *
 * Multi-Track-Raster ueber die ganze Songlaenge: ein 16-Schritt-Block pro
 * Chain-Position (bis zu 4 Bloecke = 64 Schritte, wie Bass und Melodie).
 * Der fokusierte Block zeigt das live bearbeitete Edit-Pattern, alle
 * anderen ihr Slot-Pattern; Grid-Aenderungen werden automatisch in den
 * Slot zurueckgeschrieben (sofort hoerbar). Vier Pattern-Slots (A-D) zum
 * Speichern/Laden und eine Chain, die die Abspiel-Reihenfolge festlegt.
 * FX-Spuren triggern Einmal-Effekte pro Step. Der Playhead wandert ueber
 * die absolute Song-Position.
 * Bedienung:
 *   Klick         Step an/aus (FX-Spur: Effekt durchschalten)
 *   Mausrad       Velocity zyklisch (FX-Spur: Intensitaet)
 *   Shift+Mausrad Trigger-Wahrscheinlichkeit zyklisch
 *   Bass-Spur: zusaetzliche Pitch-Reihe, Mausrad aendert die Tonhoehe
 * UMD: window.BeatView im Browser, module.exports unter Node.
 */
(function attachBeatView(root, factory) {
  const knob = typeof module === "object" && module.exports ? require("./knob.js") : root.Knob;
  const api = factory(knob);
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.BeatView = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createBeatViewModule(Knob) {
  "use strict";

  const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "H"];
  const FX_SHORT = { riser: "RIS", impact: "IMP", zap: "ZAP", sweep: "SWP", glitch: "GLT" };
  const FX_LABELS = { riser: "Riser", impact: "Impact", zap: "Zap", sweep: "Sweep", glitch: "Glitch" };

  function noteName(midi) {
    const name = NOTE_NAMES[((midi % 12) + 12) % 12];
    const octave = Math.floor(midi / 12) - 1;
    return `${name}${octave}`;
  }

  function createBeatView(options) {
    const {
      document,
      BeatGame,
      onToggleTransport,
      onSongChange,
      onRandomize,
      onClear,
      onEffectsChange,
      onAddTrack,
      onRemoveTrack,
    } = options;
    const byId = (id) => document.querySelector(`#${id}`);
    const knobFactory = options.Knob || Knob;
    const percent = (value) => `${Math.round(value * 100)} %`;
    const elements = {
      transport: byId("beat-transport"),
      tempo: byId("beat-tempo"),
      tempoValue: byId("beat-tempo-value"),
      swing: byId("beat-swing"),
      swingValue: byId("beat-swing-value"),
      randomize: byId("beat-randomize"),
      clear: byId("beat-clear"),
      addTrack: byId("beat-add-track"),
      fxButton: byId("beat-fx-button"),
      fxPopover: byId("beat-fx"),
      tracks: byId("beat-tracks"),
      slots: byId("beat-slots"),
      chain: byId("beat-chain"),
      songLength: byId("beat-song-length"),
      status: byId("beat-status"),
      message: byId("beat-message"),
      addMenu: byId("beat-add-menu"),
    };
    // FX-Popover als Drehregler: die bisherigen IDs bleiben Mount-Punkte.
    const FX_KNOBS = [
      { key: "filterFrequency", id: "beat-fx-filter", label: "Filter", min: 80, max: 18000, step: 10, log: true, format: (v) => (v >= 1000 ? `${(v / 1000).toFixed(1).replace(".", ",")} kHz` : `${Math.round(v)} Hz`) },
      { key: "delayTime", id: "beat-fx-delay", label: "Delay", min: 0, max: 1.5, step: 0.01, format: (v) => (v < 1 ? `${Math.round(v * 1000)} ms` : `${v.toFixed(2).replace(".", ",")} s`) },
      { key: "feedback", id: "beat-fx-feedback", label: "Feedback", min: 0, max: 0.75, step: 0.01, format: percent },
      { key: "delayMix", id: "beat-fx-mix", label: "Mix", min: 0, max: 1, step: 0.01, format: percent },
      { key: "distortion", id: "beat-fx-drive", label: "Drive", min: 0, max: 1, step: 0.01, format: percent },
      { key: "pan", id: "beat-fx-pan", label: "Pan", min: -1, max: 1, step: 0.01, format: (v) => (Math.abs(v) < 0.01 ? "Mitte" : `${v < 0 ? "L" : "R"}${Math.round(Math.abs(v) * 100)}`) },
    ];
    const fxKnobHandles = {};

    let song = BeatGame.createSong(null);
    let effects = { filterFrequency: 16000, delayTime: 0.25, feedback: 0.2, delayMix: 0.18, distortion: 0, pan: 0 };
    let currentStep = -1;
    let running = false;
    let trackRows = [];
    let lastStructureSig = null;
    // Aufgeklappte Sound-Editor-Panels (pro Spur-ID) und Referenzen auf
    // deren Regler fuer die Wert-Synchronisation.
    const expandedSound = new Set();
    let soundInputs = [];
    // Slot, den das Edit-Pattern gerade spiegelt. Das Raster zeigt die
    // ganze Songlaenge (Chain x 16 Schritte, bis 64): der Block dieses
    // Slots zeigt das live bearbeitete Edit-Pattern, alle anderen Bloecke
    // ihr Slot-Pattern. Grid-Aenderungen werden automatisch in den Slot
    // zurueckgeschrieben, damit man sofort hoert, was man sieht.
    let editSlot = 0;

    function emitSong() {
      song = BeatGame.normalizeSong(song);
      if (onSongChange) {
        onSongChange(song);
      }
      renderStructure();
      paintSteps();
      paintSoundInputs();
    }

    function emitEffects() {
      if (onEffectsChange) {
        onEffectsChange(effects);
      }
    }

    // Struktur-Signatur: nur bei Spur-/Slot-/Chain-/Fokus-/Mute-Aenderungen neu bauen.
    function structureSignature() {
      const tracks = song.edit.tracks.map((track) => `${track.id}:${track.instrument}:${track.muted ? 1 : 0}`).join(",");
      const slots = song.slots.map((slot) => (slot ? "1" : "0")).join("");
      return `${tracks}|${slots}|${song.chain.join(".")}|${editSlot}`;
    }

    // ------------------------------------------------------------- Bloecke

    // Absoluter Schritt -> Chain-Position, Slot und lokaler Schritt.
    function blockOf(absoluteStep) {
      const chainPos = Math.floor(absoluteStep / BeatGame.STEP_COUNT);
      return {
        chainPos,
        slotIndex: song.chain[chainPos],
        localStep: absoluteStep % BeatGame.STEP_COUNT,
      };
    }

    // Pattern, das ein Block anzeigt: der Fokus-Block zeigt das live
    // bearbeitete Edit-Pattern, alle anderen ihr Slot-Pattern.
    function patternOf(slotIndex) {
      if (slotIndex === editSlot) {
        return song.edit;
      }
      return song.slots[slotIndex] || null;
    }

    // Schaltet den Edit-Fokus auf einen Slot um. Leere Slots sind nicht
    // bearbeitbar (false), der Fokus bleibt dann unveraendert.
    function focusSlot(slotIndex) {
      if (slotIndex === editSlot) {
        return true;
      }
      if (!song.slots[slotIndex]) {
        return false;
      }
      song = BeatGame.loadSlot(song, slotIndex);
      editSlot = slotIndex;
      return true;
    }

    // Wendet eine Aenderung auf einen Grid-Schritt an: Fokus auf den Block,
    // Edit-Pattern aendern, automatisch in den Slot zurueckschreiben.
    function editStep(slotIndex, trackIndex, localStep, mutate) {
      if (!focusSlot(slotIndex)) {
        return;
      }
      const track = song.edit.tracks[trackIndex];
      if (!track || !track.steps[localStep]) {
        emitSong(); // Fokuswechsel trotzdem sichtbar machen
        return;
      }
      track.steps[localStep] = mutate(track.steps[localStep]);
      song = BeatGame.saveSlot(song, editSlot);
      emitSong();
    }

    // Spur-weite Aenderungen (Mute, Sound) gelten fuer den ganzen Song:
    // sie werden ins Edit-Pattern UND in alle Slot-Patterns geschrieben
    // (Match per Spur-ID, Fallback Index), damit sie sofort hoerbar sind —
    // die Wiedergabe liest die Slots, nicht das Edit-Pattern.
    function propagateTrack(trackIndex, mutate) {
      const source = song.edit.tracks[trackIndex];
      if (!source) {
        return;
      }
      const patterns = [song.edit, ...song.slots.filter((slot) => slot)];
      for (const pattern of patterns) {
        const track = pattern.tracks.find((candidate) => candidate.id === source.id)
          || pattern.tracks[trackIndex];
        if (track) {
          mutate(track);
        }
      }
    }

    // ------------------------------------------------------------- Steps

    function stepTitle(track, step, index) {
      const parts = [`Schritt ${index + 1}`];
      const instrument = BeatGame.findInstrument(track.instrument);
      if (instrument && instrument.fx) {
        parts.push(step.fx ? `Effekt ${step.fx} · Intensitaet ${Math.round(step.velocity * 100)} %` : "aus");
        return parts.join(" · ");
      }
      parts.push(step.velocity > 0 ? `Velocity ${Math.round(step.velocity * 100)} %` : "aus");
      if (step.probability < 1) {
        parts.push(`Wahrscheinlichkeit ${Math.round(step.probability * 100)} %`);
      }
      if (instrument && instrument.pitch) {
        const base = instrument.baseMidi || 36;
        parts.push(`Ton ${noteName(base + step.pitch)}`);
      }
      return parts.join(" · ");
    }

    // FX-Effektwaehler: Rechtsklick auf einen FX-Schritt oeffnet ein Menu
    // mit allen Effekten plus "Aus" (Eintrag entfernen). Der Linksklick
    // schaltet weiterhin der Reihe nach durch die Effekte.
    let fxPicker = null;
    let fxPickerHost = null;
    let fxPickerCleanup = null;

    function closeFxPicker() {
      if (fxPicker && fxPickerHost && typeof fxPickerHost.removeChild === "function") {
        fxPickerHost.removeChild(fxPicker);
      }
      fxPicker = null;
      fxPickerHost = null;
      if (fxPickerCleanup) {
        fxPickerCleanup();
        fxPickerCleanup = null;
      }
    }

    function openFxPicker(button, trackIndex, localStep, slotIndex) {
      closeFxPicker();
      const host = document.body && typeof document.body.appendChild === "function" ? document.body : null;
      if (!host || !focusSlot(slotIndex)) {
        return;
      }
      const track = song.edit.tracks[trackIndex];
      const step = track && track.steps[localStep];
      if (!step) {
        return;
      }
      const picker = document.createElement("div");
      picker.className = "beat-fx-picker";
      picker.dataset.track = String(trackIndex);
      picker.dataset.step = String(localStep);
      const title = document.createElement("span");
      title.className = "beat-fx-picker-title";
      title.textContent = "Effekt wählen";
      picker.appendChild(title);
      const entries = [{ id: null, label: "Aus (entfernen)" }].concat(
        BeatGame.FX_IDS.map((id) => ({ id, label: FX_LABELS[id] || id })),
      );
      for (const entry of entries) {
        const option = document.createElement("button");
        option.type = "button";
        option.className = "beat-fx-picker-option";
        option.dataset.fx = entry.id || "";
        option.textContent = entry.label;
        if ((step.fx || null) === entry.id) {
          option.dataset.active = "true";
        }
        option.addEventListener("click", () => {
          editStep(slotIndex, trackIndex, localStep, (current) => (entry.id
            ? { ...current, fx: entry.id, velocity: current.velocity > 0 ? current.velocity : 0.8 }
            : { ...current, fx: null, velocity: 0 }));
          closeFxPicker();
        });
        picker.appendChild(option);
      }
      if (typeof button.getBoundingClientRect === "function") {
        const rect = button.getBoundingClientRect();
        picker.style.position = "fixed";
        picker.style.left = `${Math.round(rect.left)}px`;
        picker.style.top = `${Math.round(rect.bottom + 4)}px`;
      }
      host.appendChild(picker);
      fxPicker = picker;
      fxPickerHost = host;
      // Schliessen bei Klick ausserhalb (Bubble-Phase: Options-Klicks
      // laufen zuerst und schliessen selbst) oder bei Escape.
      const onDocumentClick = () => {
        if (fxPicker) {
          closeFxPicker();
        }
      };
      const onKeyDown = (event) => {
        if (event && event.key === "Escape") {
          closeFxPicker();
        }
      };
      if (typeof document.addEventListener === "function") {
        document.addEventListener("click", onDocumentClick);
        document.addEventListener("keydown", onKeyDown);
        fxPickerCleanup = () => {
          if (typeof document.removeEventListener === "function") {
            document.removeEventListener("click", onDocumentClick);
            document.removeEventListener("keydown", onKeyDown);
          }
        };
      }
    }

    function buildStepButton(track, trackIndex, absoluteStep, localStep, slotIndex) {
      const instrument = BeatGame.findInstrument(track.instrument);
      const isFx = Boolean(instrument && instrument.fx);
      const button = document.createElement("button");
      button.type = "button";
      button.className = isFx ? "beat-step beat-step-fx" : "beat-step";
      button.dataset.track = String(trackIndex);
      button.dataset.step = String(absoluteStep);
      button.dataset.slot = String(slotIndex);
      if (localStep === 0 && absoluteStep > 0) {
        button.dataset.blockStart = "true";
      }
      button.addEventListener("click", () => {
        editStep(slotIndex, trackIndex, localStep, (step) => (isFx
          ? BeatGame.cycleStepField(step, "fx", 1)
          : { ...step, velocity: step.velocity > 0 ? 0 : 0.85 }));
      });
      if (isFx) {
        button.title = "Klick: Effekt weiter schalten · Rechtsklick: Effekt wählen oder entfernen · Mausrad: Intensität";
        button.addEventListener("contextmenu", (event) => {
          if (event && typeof event.preventDefault === "function") {
            event.preventDefault();
          }
          openFxPicker(button, trackIndex, localStep, slotIndex);
        });
      }
      button.addEventListener("wheel", (event) => {
        if (event && typeof event.preventDefault === "function") {
          event.preventDefault();
        }
        const direction = event && event.deltaY > 0 ? -1 : 1;
        const field = event && event.shiftKey ? "probability" : "velocity";
        editStep(slotIndex, trackIndex, localStep, (step) => BeatGame.cycleStepField(step, field, direction));
      });
      return button;
    }

    function buildPitchButton(track, trackIndex, absoluteStep, localStep, slotIndex) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "beat-pitch";
      button.dataset.track = String(trackIndex);
      button.dataset.step = String(absoluteStep);
      button.dataset.slot = String(slotIndex);
      if (localStep === 0 && absoluteStep > 0) {
        button.dataset.blockStart = "true";
      }
      button.addEventListener("wheel", (event) => {
        if (event && typeof event.preventDefault === "function") {
          event.preventDefault();
        }
        const direction = event && event.deltaY > 0 ? -1 : 1;
        editStep(slotIndex, trackIndex, localStep, (step) => BeatGame.cycleStepField(step, "pitch", direction));
      });
      button.addEventListener("click", () => {
        editStep(slotIndex, trackIndex, localStep, (step) => BeatGame.cycleStepField(step, "pitch", 1));
      });
      return button;
    }

    function buildTrackRow(track, trackIndex) {
      const row = document.createElement("div");
      row.className = "beat-track";
      row.dataset.instrument = track.instrument;

      const head = document.createElement("div");
      head.className = "beat-track-head";
      const label = document.createElement("span");
      label.className = "beat-track-label";
      label.textContent = track.label;
      const mute = document.createElement("button");
      mute.type = "button";
      mute.className = "beat-mute";
      mute.textContent = "M";
      mute.title = `${track.label} stummschalten`;
      mute.dataset.active = String(track.muted);
      mute.addEventListener("click", () => {
        const track2 = song.edit.tracks[trackIndex];
        if (!track2) {
          return;
        }
        // Mute gilt fuer den ganzen Song: Edit-Pattern und alle Slots,
        // sonst bleibt die Wiedergabe (die die Slots liest) unveraendert.
        const next = !track2.muted;
        propagateTrack(trackIndex, (t) => {
          t.muted = next;
        });
        emitSong();
      });
      const soundToggle = document.createElement("button");
      soundToggle.type = "button";
      soundToggle.className = "beat-sound-toggle";
      soundToggle.textContent = "Sound";
      soundToggle.title = `Klang der Spur ${track.label} bearbeiten`;
      soundToggle.dataset.open = String(expandedSound.has(track.id));
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "beat-track-remove";
      remove.textContent = "×";
      remove.title = `${track.label} entfernen`;
      remove.addEventListener("click", () => {
        if (onRemoveTrack) onRemoveTrack(track.id);
      });
      head.append(label, mute, soundToggle, remove);
      row.append(head);

      const steps = document.createElement("div");
      steps.className = "beat-steps";
      const instrument = BeatGame.findInstrument(track.instrument);
      const hasPitch = Boolean(instrument && instrument.pitch);
      // Ein Block pro Chain-Position (16 Schritte); Pitch-Buttons stehen
      // direkt unter den Steps ihres Blocks, damit alles aligned bleibt.
      for (let chainPos = 0; chainPos < song.chain.length; chainPos += 1) {
        const slotIndex = song.chain[chainPos];
        for (let localStep = 0; localStep < BeatGame.STEP_COUNT; localStep += 1) {
          const absoluteStep = chainPos * BeatGame.STEP_COUNT + localStep;
          steps.append(buildStepButton(track, trackIndex, absoluteStep, localStep, slotIndex));
        }
        if (hasPitch) {
          for (let localStep = 0; localStep < BeatGame.STEP_COUNT; localStep += 1) {
            const absoluteStep = chainPos * BeatGame.STEP_COUNT + localStep;
            steps.append(buildPitchButton(track, trackIndex, absoluteStep, localStep, slotIndex));
          }
        }
      }
      row.append(steps);

      // Sound-Editor der Spur: Regler gemaess soundControlsFor, Aenderungen
      // propagieren wie Mute in alle Patterns (sofort hoerbar).
      const panel = document.createElement("div");
      panel.className = "beat-sound";
      panel.hidden = !expandedSound.has(track.id);
      for (const control of BeatGame.soundControlsFor(track.instrument)) {
        const controlLabel = document.createElement("label");
        controlLabel.className = "beat-sound-control";
        const name = document.createElement("span");
        name.textContent = control.label;
        const initial = control.key === "gain"
          ? track.gain
          : (track.sound && Number.isFinite(track.sound[control.key]) ? track.sound[control.key] : 0);
        const output = document.createElement("output");
        output.value = control.format(initial);
        const applyValue = (next) => {
          output.value = control.format(next);
          propagateTrack(trackIndex, (t) => {
            if (control.key === "gain") {
              t.gain = next;
            } else {
              t.sound = { ...(t.sound || {}), [control.key]: next };
            }
          });
          emitSong();
        };
        let input;
        let handle = null;
        if (knobFactory && typeof knobFactory.create === "function") {
          // Sound-Regler als Drehregler.
          input = document.createElement("div");
          input.className = "beat-sound-knob";
          handle = knobFactory.create({
            document,
            mount: input,
            label: control.label,
            min: control.min,
            max: control.max,
            step: control.step,
            value: initial,
            defaultValue: initial,
            format: control.format,
            ariaLabel: `${track.label}: ${control.label}`,
            onChange: applyValue,
          });
        } else {
          input = document.createElement("input");
          input.type = "range";
          input.min = String(control.min);
          input.max = String(control.max);
          input.step = String(control.step);
          input.value = String(initial);
          input.addEventListener("input", () => applyValue(Number(input.value)));
        }
        input.dataset.sound = control.key;
        input.setAttribute("aria-label", `${track.label}: ${control.label}`);
        controlLabel.append(name, input, output);
        panel.append(controlLabel);
        soundInputs.push({ input, handle, output, control, trackIndex });
      }
      soundToggle.addEventListener("click", () => {
        const open = !expandedSound.has(track.id);
        if (open) {
          expandedSound.add(track.id);
        } else {
          expandedSound.delete(track.id);
        }
        panel.hidden = !open;
        soundToggle.dataset.open = String(open);
      });
      row.append(panel);
      return row;
    }

    function renderTracks() {
      if (!elements.tracks) {
        return;
      }
      soundInputs = [];
      trackRows = song.edit.tracks.map(buildTrackRow);
      elements.tracks.replaceChildren(...trackRows);
      paintSteps();
      paintSoundInputs();
    }

    // Sound-Regler mit den Modellwerten synchronisieren (ausser dem
    // gerade gezogenen Regler, damit das Ziehen nicht unterbrochen wird).
    function paintSoundInputs() {
      for (const ref of soundInputs) {
        const track = song.edit.tracks[ref.trackIndex];
        if (!track) {
          continue;
        }
        const value = ref.control.key === "gain"
          ? track.gain
          : (track.sound && Number.isFinite(track.sound[ref.control.key])
            ? track.sound[ref.control.key]
            : 0);
        if (ref.handle) {
          ref.handle.setValue(value, { silent: true });
        } else if (document.activeElement !== ref.input) {
          ref.input.value = String(value);
        }
        ref.output.value = ref.control.format(value);
      }
    }

    // ---------------------------------------------------- Slots und Chain

    function renderSong() {
      if (elements.slots) {
        const cells = [];
        for (let index = 0; index < BeatGame.SLOT_COUNT; index += 1) {
          const cell = document.createElement("span");
          cell.className = "beat-slot";
          const load = document.createElement("button");
          load.type = "button";
          load.className = "beat-slot-load";
          load.dataset.slot = String(index);
          load.dataset.filled = String(Boolean(song.slots[index]));
          load.textContent = BeatGame.SLOT_LABELS[index];
          load.title = song.slots[index]
            ? `Slot ${BeatGame.SLOT_LABELS[index]} ins Edit-Pattern laden`
            : `Slot ${BeatGame.SLOT_LABELS[index]} ist leer`;
          load.addEventListener("click", () => {
            if (!song.slots[index]) {
              return; // leere Slots lassen sich nicht laden
            }
            song = BeatGame.loadSlot(song, index);
            editSlot = index;
            emitSong();
          });
          const save = document.createElement("button");
          save.type = "button";
          save.className = "beat-slot-save";
          save.dataset.slot = String(index);
          save.textContent = "S";
          save.title = `Edit-Pattern in Slot ${BeatGame.SLOT_LABELS[index]} speichern`;
          save.addEventListener("click", () => {
            song = BeatGame.saveSlot(song, index);
            emitSong();
          });
          cell.append(load, save);
          cells.push(cell);
        }
        elements.slots.replaceChildren(...cells);
      }
      if (elements.chain) {
        const parts = [];
        song.chain.forEach((slotIndex, position) => {
          const entry = document.createElement("button");
          entry.type = "button";
          entry.className = "beat-chain-entry";
          entry.dataset.position = String(position);
          entry.dataset.slot = String(slotIndex);
          entry.dataset.filled = String(Boolean(song.slots[slotIndex]));
          entry.textContent = BeatGame.SLOT_LABELS[slotIndex];
          entry.title = song.chain.length > 1
            ? `Pattern ${BeatGame.SLOT_LABELS[slotIndex]} aus der Chain entfernen`
            : "Die Chain braucht mindestens ein Pattern";
          entry.addEventListener("click", () => {
            if (song.chain.length <= 1) {
              return;
            }
            song = BeatGame.setChain(song, song.chain.filter((_, i) => i !== position));
            emitSong();
          });
          parts.push(entry);
        });
        for (let index = 0; index < BeatGame.SLOT_COUNT; index += 1) {
          const append = document.createElement("button");
          append.type = "button";
          append.className = "beat-chain-append";
          append.dataset.slot = String(index);
          append.textContent = `+${BeatGame.SLOT_LABELS[index]}`;
          append.title = `Slot ${BeatGame.SLOT_LABELS[index]} an die Chain anhaengen`;
          append.disabled = song.chain.length >= BeatGame.MAX_CHAIN;
          append.addEventListener("click", () => {
            song = BeatGame.setChain(song, [...song.chain, index]);
            emitSong();
          });
          parts.push(append);
        }
        elements.chain.replaceChildren(...parts);
      }
      if (elements.songLength) {
        elements.songLength.value = `${BeatGame.songStepCount(song)} Schritte`;
      }
    }

    function renderStructure() {
      const sig = structureSignature();
      if (sig !== lastStructureSig) {
        lastStructureSig = sig;
        renderTracks();
        renderSong();
      }
    }

    function paintSteps() {
      if (!elements.tracks || typeof elements.tracks.querySelectorAll !== "function") {
        return;
      }
      const total = Math.max(1, BeatGame.songStepCount(song));
      const songPos = running && Number.isFinite(currentStep) && currentStep >= 0
        ? ((currentStep % total) + total) % total
        : -1;
      const buttons = elements.tracks.querySelectorAll(".beat-step");
      for (const button of buttons) {
        const trackIndex = Number(button.dataset.track);
        const absoluteStep = Number(button.dataset.step);
        const { slotIndex, localStep } = blockOf(absoluteStep);
        const pattern = patternOf(slotIndex);
        const track = pattern ? pattern.tracks[trackIndex] : null;
        const step = track ? BeatGame.normalizeStep(track.steps[localStep]) : null;
        if (!step) {
          // Leerer Slot oder Spur im Block nicht vorhanden: gesperrt.
          button.dataset.active = "false";
          button.dataset.current = "false";
          button.disabled = true;
          button.textContent = "";
          button.title = "Leerer Slot — erst ein Pattern speichern";
          continue;
        }
        button.disabled = false;
        const instrument = BeatGame.findInstrument(track.instrument);
        const isFx = Boolean(instrument && instrument.fx);
        const active = isFx ? Boolean(step.fx) && step.velocity > 0 : step.velocity > 0;
        button.dataset.active = String(active);
        button.dataset.probability = String(step.probability);
        button.dataset.current = String(absoluteStep === songPos);
        button.style.setProperty("--beat-level", String(step.velocity));
        if (isFx) {
          button.textContent = active ? (FX_SHORT[step.fx] || step.fx) : "";
        } else {
          button.textContent = active ? String(Math.round(step.velocity * 100)) : "";
        }
        button.title = stepTitle(track, step, absoluteStep);
      }
      const pitches = elements.tracks.querySelectorAll(".beat-pitch");
      for (const button of pitches) {
        const trackIndex = Number(button.dataset.track);
        const absoluteStep = Number(button.dataset.step);
        const { slotIndex, localStep } = blockOf(absoluteStep);
        const pattern = patternOf(slotIndex);
        const track = pattern ? pattern.tracks[trackIndex] : null;
        const step = track ? BeatGame.normalizeStep(track.steps[localStep]) : null;
        if (!step) {
          button.dataset.current = "false";
          button.dataset.active = "false";
          button.disabled = true;
          button.textContent = "";
          continue;
        }
        button.disabled = false;
        const instrument = BeatGame.findInstrument(track.instrument);
        const base = instrument && instrument.baseMidi ? instrument.baseMidi : 36;
        const midi = base + step.pitch;
        button.dataset.current = String(absoluteStep === songPos && step.velocity > 0);
        button.dataset.active = String(step.velocity > 0 && step.pitch !== 0);
        button.style.setProperty("--beat-pitch", String((step.pitch + 24) / 48));
        button.textContent = step.velocity > 0 ? noteName(midi) : "";
      }
    }

    // ------------------------------------------------------------- Transport

    function renderTransport(status) {
      running = Boolean(status && status.running);
      currentStep = status && Number.isFinite(status.currentStep) ? status.currentStep : -1;
      if (elements.transport) {
        elements.transport.textContent = running ? "Beat stoppen" : "Beat starten";
        elements.transport.setAttribute("aria-pressed", String(running));
      }
      if (elements.status) {
        const total = Math.max(1, BeatGame.songStepCount(song));
        const chainPos = Math.floor(Math.max(0, currentStep) / BeatGame.STEP_COUNT);
        const absolute = ((currentStep % total) + total) % total;
        elements.status.value = running
          ? `Pattern ${Math.min(chainPos + 1, song.chain.length)}/${song.chain.length} · Schritt ${absolute + 1}/${total} · ${song.tempo} BPM · Swing ${Math.round(song.swing * 100)} %`
          : `Beat gestoppt · ${total} Schritte`;
      }
      paintSteps();
    }

    function render(nextSong, status) {
      if (nextSong) {
        song = BeatGame.normalizeSong(nextSong);
        renderStructure();
      }
      if (elements.tempo) {
        elements.tempo.value = String(song.tempo);
      }
      if (elements.tempoValue) {
        elements.tempoValue.value = `${song.tempo} BPM`;
      }
      if (elements.swing) {
        elements.swing.value = String(song.swing);
      }
      if (elements.swingValue) {
        elements.swingValue.value = `${Math.round(song.swing * 100)} %`;
      }
      renderTransport(status || { running, currentStep });
      paintSoundInputs();
    }

    function setMessage(text) {
      if (elements.message) {
        elements.message.textContent = text || "";
        elements.message.hidden = !text;
      }
    }

    // ------------------------------------------------------------- Events

    if (elements.transport) {
      elements.transport.addEventListener("click", () => {
        if (onToggleTransport) {
          onToggleTransport();
        }
      });
    }
    if (elements.tempo) {
      elements.tempo.addEventListener("input", () => {
        song = BeatGame.normalizeSong({ ...song, tempo: Number(elements.tempo.value) });
        if (elements.tempoValue) {
          elements.tempoValue.value = `${song.tempo} BPM`;
        }
        emitSong();
      });
    }
    if (elements.swing) {
      elements.swing.addEventListener("input", () => {
        song = BeatGame.normalizeSong({ ...song, swing: Number(elements.swing.value) });
        if (elements.swingValue) {
          elements.swingValue.value = `${Math.round(song.swing * 100)} %`;
        }
        emitSong();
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
    // + Spur: Klick oeffnet ein Menu, in dem das Instrument gewaehlt wird
    // (inklusive FX-Spur fuer Effekte).
    if (elements.addTrack && elements.addMenu) {
      elements.addMenu.hidden = true;
      const options = BeatGame.INSTRUMENTS.map((instrument) => {
        const option = document.createElement("button");
        option.type = "button";
        option.className = "beat-add-option";
        option.dataset.instrument = instrument.id;
        option.textContent = instrument.label;
        option.title = `${instrument.label}-Spur hinzufuegen`;
        option.addEventListener("click", () => {
          elements.addMenu.hidden = true;
          elements.addTrack.setAttribute("aria-expanded", "false");
          if (onAddTrack) {
            onAddTrack(instrument.id);
          }
        });
        return option;
      });
      elements.addMenu.replaceChildren(...options);
      elements.addTrack.setAttribute("aria-expanded", "false");
      elements.addTrack.addEventListener("click", () => {
        elements.addMenu.hidden = !elements.addMenu.hidden;
        elements.addTrack.setAttribute("aria-expanded", String(!elements.addMenu.hidden));
      });
    }
    if (elements.fxButton && elements.fxPopover) {
      elements.fxPopover.hidden = true;
      elements.fxButton.addEventListener("click", () => {
        elements.fxPopover.hidden = !elements.fxPopover.hidden;
        elements.fxButton.setAttribute("aria-expanded", String(!elements.fxPopover.hidden));
      });
    }
    if (knobFactory && typeof knobFactory.create === "function") {
      for (const param of FX_KNOBS) {
        const mount = byId(param.id);
        if (!mount) {
          continue;
        }
        fxKnobHandles[param.key] = knobFactory.create({
          document,
          mount,
          label: param.label,
          min: param.min,
          max: param.max,
          step: param.step,
          log: Boolean(param.log),
          value: effects[param.key],
          defaultValue: effects[param.key],
          format: param.format,
          ariaLabel: `Beat FX ${param.label}`,
          onChange: (value) => {
            effects = { ...effects, [param.key]: value };
            emitEffects();
          },
        });
      }
    }
    renderStructure();

    return {
      render,
      renderTransport,
      renderTracks,
      renderSong,
      setMessage,
      getSong: () => song,
      getEffects: () => effects,
    };
  }

  return { createBeatView, noteName };
});
