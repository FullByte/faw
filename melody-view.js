/*
 * melody-view.js — Piano-Roll-UI fuer die Störgeist-Melodie-Spuren.
 *
 * MIDI-DAW-artiger Input: links eine Klaviatur (zwei Oktaven), rechts ein
 * Zeitstrahl mit Taktpunkten ueber die aktuelle Songlaenge (folgt der
 * Beat-Chain). Klick auf eine Taste legt eine Note an der Playhead-
 * Position, Klick ins Raster toggelt die Note an der geklickten Stelle —
 * mehrere Noten pro Schritt ergeben Akkorde. Shift+Klick toggelt Akzente.
 * Pro Spur: Wellenform, Oktave, Mute, Zufall und Leer.
 * Ueber die Optionen idPrefix und label laesst sich die View mehrfach
 * instanziieren (z. B. Melodie und Begleitung mit eigenen Element-IDs).
 * UMD: window.MelodyView im Browser, module.exports unter Node.
 */
(function attachMelodyView(root, factory) {
  const knob = typeof module === "object" && module.exports ? require("./knob.js") : root.Knob;
  const api = factory(knob);
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.MelodyView = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createMelodyViewModule(Knob) {
  "use strict";

  const WAVEFORM_LABELS = { sine: "Sinus", triangle: "Dreieck", sawtooth: "Säge", square: "Rechteck" };
  const BLACK_KEYS = new Set([1, 3, 6, 8, 10]);

  function isBlackKey(note) {
    return BLACK_KEYS.has(((note % 12) + 12) % 12);
  }

  function createMelodyView(options) {
    const {
      document,
      MelodyGame,
      onToggleTransport,
      onChange,
      idPrefix = "melody",
      label = "Melodie",
      initialModel = null,
    } = options;
    const byId = (id) => document.querySelector(`#${id}`);
    const knobFactory = options.Knob || Knob;
    const elements = {
      transport: byId(`${idPrefix}-transport`),
      status: byId(`${idPrefix}-status`),
      message: byId(`${idPrefix}-message`),
      tracks: byId(`${idPrefix}-tracks`),
      length: byId(`${idPrefix}-length`),
    };

    let melody = initialModel
      ? MelodyGame.normalizeMelody(initialModel)
      : MelodyGame.createMelody();
    let activeTrack = 0;
    let playhead = 0;
    let running = false;
    let currentStep = -1;
    let lastLength = -1;
    let refs = null;
    // Position des laufenden Beat-Songs (vom Master-Transport gespiegelt).
    let songStep = null;
    let songLength = null;

    function emit(next) {
      melody = MelodyGame.normalizeMelody(next);
      if (onChange) {
        onChange(melody);
      }
      paint();
    }

    function track() {
      return melody.tracks[activeTrack];
    }

    // Normalisierter Schritt der aktiven Spur (fuer Velocity/Laenge usw.).
    function currentStepData(stepIndex) {
      const currentTrack = track();
      const raw = currentTrack && currentTrack.steps ? currentTrack.steps[stepIndex] : null;
      return raw ? MelodyGame.normalizeStep(raw) : null;
    }

    // --- Toolbar: Spur-Tabs und Parameter der aktiven Spur ---
    function buildToolbar() {
      const toolbar = document.createElement("div");
      toolbar.className = "pr-toolbar";
      const tabs = [];
      for (let index = 0; index < melody.tracks.length; index += 1) {
        const tab = document.createElement("button");
        tab.type = "button";
        tab.className = "pr-tab";
        tab.dataset.track = String(index);
        tab.textContent = melody.tracks[index].label;
        tab.addEventListener("click", () => {
          activeTrack = index;
          paint();
        });
        tabs.push(tab);
        toolbar.append(tab);
      }
      const mute = document.createElement("button");
      mute.type = "button";
      mute.className = "pr-mute";
      mute.textContent = "M";
      mute.title = "Spur stummschalten";
      mute.addEventListener("click", () => {
        emit(MelodyGame.setTrackParam(melody, activeTrack, "muted", !track().muted));
      });
      const waveform = document.createElement("select");
      waveform.className = "pr-waveform";
      waveform.setAttribute("aria-label", "Wellenform");
      for (const value of MelodyGame.WAVEFORMS) {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = WAVEFORM_LABELS[value] || value;
        waveform.append(option);
      }
      waveform.addEventListener("change", () => {
        emit(MelodyGame.setTrackParam(melody, activeTrack, "waveform", waveform.value));
      });
      const octaveDown = document.createElement("button");
      octaveDown.type = "button";
      octaveDown.className = "pr-octave";
      octaveDown.textContent = "−";
      octaveDown.setAttribute("aria-label", "Oktave tiefer");
      octaveDown.addEventListener("click", () => {
        emit(MelodyGame.setTrackParam(melody, activeTrack, "octave", track().octave - 1));
      });
      const octaveLabel = document.createElement("output");
      octaveLabel.className = "pr-octave-label";
      const octaveUp = document.createElement("button");
      octaveUp.type = "button";
      octaveUp.className = "pr-octave";
      octaveUp.textContent = "+";
      octaveUp.setAttribute("aria-label", "Oktave höher");
      octaveUp.addEventListener("click", () => {
        emit(MelodyGame.setTrackParam(melody, activeTrack, "octave", track().octave + 1));
      });
      const randomize = document.createElement("button");
      randomize.type = "button";
      randomize.className = "pr-randomize";
      randomize.textContent = "Zufall";
      randomize.addEventListener("click", () => {
        emit(MelodyGame.randomizeTrack(melody, activeTrack));
      });
      const clear = document.createElement("button");
      clear.type = "button";
      clear.className = "pr-clear";
      clear.textContent = "Leer";
      clear.addEventListener("click", () => {
        emit(MelodyGame.clearTrack(melody, activeTrack));
      });
      toolbar.append(mute, waveform, octaveDown, octaveLabel, octaveUp, randomize, clear);
      return { toolbar, tabs, mute, waveform, octaveLabel };
    }

    // --- Lineal mit Taktpunkten ---
    function buildRuler() {
      const ruler = document.createElement("div");
      ruler.className = "pr-ruler";
      const cells = [];
      for (let step = 0; step < melody.length; step += 1) {
        const cell = document.createElement("div");
        cell.className = "pr-ruler-cell";
        cell.dataset.step = String(step);
        if (step % 16 === 0) {
          cell.className += " is-bar";
          cell.textContent = String(step / 16 + 1);
        } else if (step % 4 === 0) {
          cell.className += " is-beat";
          cell.textContent = String(step + 1);
        }
        cell.addEventListener("click", () => {
          playhead = step;
          paint();
        });
        cells.push(cell);
        ruler.append(cell);
      }
      return { ruler, cells };
    }

    // --- Körper: Klaviatur + Raster ---
    // --- Noten-Menü (Rechtsklick auf aktive Note) -----------------------
    // Velocity und Laenge als Drehregler plus "Note entfernen". Schliesst
    // bei Klick ausserhalb oder Escape; Klicks/Drags innerhalb des Menüs
    // lassen es offen (Knob-pointerdown preventDefault unterdrückt Click).
    let noteMenu = null;
    let noteMenuHost = null;
    let noteMenuCleanup = null;

    function closeNoteMenu() {
      if (noteMenu && noteMenuHost && typeof noteMenuHost.removeChild === "function") {
        noteMenuHost.removeChild(noteMenu);
      }
      noteMenu = null;
      noteMenuHost = null;
      if (noteMenuCleanup) {
        noteMenuCleanup();
        noteMenuCleanup = null;
      }
    }

    function openNoteMenu(cell, stepIndex, note, stepData) {
      closeNoteMenu();
      const host = document.body && typeof document.body.appendChild === "function" ? document.body : null;
      if (!host || !knobFactory || typeof knobFactory.create !== "function") {
        return;
      }
      const menu = document.createElement("div");
      menu.className = "pr-note-menu";
      menu.dataset.step = String(stepIndex);
      menu.dataset.note = String(note);
      const title = document.createElement("span");
      title.className = "pr-note-menu-title";
      title.textContent = `Note · Schritt ${stepIndex + 1}`;
      menu.appendChild(title);

      const velocityMount = document.createElement("div");
      velocityMount.dataset.knob = "velocity";
      menu.appendChild(velocityMount);
      knobFactory.create({
        document,
        mount: velocityMount,
        label: "Velocity",
        min: MelodyGame.VELOCITY_MIN,
        max: MelodyGame.VELOCITY_MAX,
        step: 0.05,
        value: stepData.velocity,
        defaultValue: MelodyGame.VELOCITY_DEFAULT,
        format: (value) => `${Math.round(value * 100)} %`,
        ariaLabel: "Velocity",
        onChange: (value) => emit(MelodyGame.setStepVelocity(melody, activeTrack, stepIndex, value)),
      });

      const lengthMount = document.createElement("div");
      lengthMount.dataset.knob = "length";
      menu.appendChild(lengthMount);
      knobFactory.create({
        document,
        mount: lengthMount,
        label: "Länge",
        min: MelodyGame.LENGTH_MIN,
        max: MelodyGame.LENGTH_MAX,
        step: 1,
        value: stepData.length,
        defaultValue: MelodyGame.LENGTH_DEFAULT,
        format: (value) => `${value} ${value === 1 ? "Schritt" : "Schritte"}`,
        ariaLabel: "Notenlaenge",
        onChange: (value) => emit(MelodyGame.setStepLength(melody, activeTrack, stepIndex, value)),
      });

      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "pr-note-menu-remove";
      remove.textContent = "Note entfernen";
      remove.addEventListener("click", () => {
        emit(MelodyGame.toggleNote(melody, activeTrack, stepIndex, note));
        closeNoteMenu();
      });
      menu.appendChild(remove);

      if (typeof cell.getBoundingClientRect === "function") {
        const rect = cell.getBoundingClientRect();
        menu.style.position = "fixed";
        menu.style.left = `${Math.round(rect.left)}px`;
        menu.style.top = `${Math.round(rect.bottom + 4)}px`;
      }
      host.appendChild(menu);
      noteMenu = menu;
      noteMenuHost = host;
      const onDocumentClick = (event) => {
        if (!noteMenu) {
          return;
        }
        const target = event && event.target;
        if (target && typeof noteMenu.contains === "function" && noteMenu.contains(target)) {
          return;
        }
        closeNoteMenu();
      };
      const onKeyDown = (event) => {
        if (event && event.key === "Escape") {
          closeNoteMenu();
        }
      };
      if (typeof document.addEventListener === "function") {
        document.addEventListener("click", onDocumentClick);
        document.addEventListener("keydown", onKeyDown);
        noteMenuCleanup = () => {
          if (typeof document.removeEventListener === "function") {
            document.removeEventListener("click", onDocumentClick);
            document.removeEventListener("keydown", onKeyDown);
          }
        };
      }
    }

    function buildBody() {
      const body = document.createElement("div");
      body.className = "pr-body";
      const keys = document.createElement("div");
      keys.className = "pr-keys";
      const grid = document.createElement("div");
      grid.className = "pr-grid";
      const keyRefs = [];
      const rowRefs = [];
      // Hohe Noten oben: Note MAX_NOTE bis 0.
      for (let note = MelodyGame.MAX_NOTE; note >= 0; note -= 1) {
        const black = isBlackKey(note);
        const key = document.createElement("div");
        key.className = `pr-key${black ? " is-black" : " is-white"}`;
        key.dataset.note = String(note);
        const midi = MelodyGame.BASE_MIDI + note;
        if (!black && note % 12 === 0) {
          key.textContent = `${MelodyGame.NOTE_NAMES[note % 12]}${Math.floor(midi / 12) - 1}`;
        }
        key.addEventListener("click", () => {
          emit(MelodyGame.toggleNote(melody, activeTrack, playhead, note));
        });
        keyRefs.push({ key, note });
        keys.append(key);

        const row = document.createElement("div");
        row.className = `pr-row${black ? " is-black" : ""}`;
        row.dataset.note = String(note);
        const cells = [];
        for (let step = 0; step < melody.length; step += 1) {
          const cell = document.createElement("div");
          cell.className = "pr-cell";
          cell.dataset.step = String(step);
          cell.dataset.note = String(note);
          if (step % 16 === 0) {
            cell.className += " is-bar";
          } else if (step % 4 === 0) {
            cell.className += " is-beat";
          }
          cell.addEventListener("click", (event) => {
            playhead = step;
            if (event && event.shiftKey) {
              emit(MelodyGame.toggleAccent(melody, activeTrack, step));
              return;
            }
            emit(MelodyGame.toggleNote(melody, activeTrack, step, note));
          });
          // Mausrad auf aktiver Note: Velocity, Shift+Mausrad: Laenge.
          cell.addEventListener("wheel", (event) => {
            if (event && typeof event.preventDefault === "function") {
              event.preventDefault();
            }
            const stepData = currentStepData(step);
            if (!stepData || !stepData.on || stepData.notes.indexOf(note) < 0) {
              return;
            }
            const direction = event && event.deltaY > 0 ? -1 : 1;
            if (event && event.shiftKey) {
              emit(MelodyGame.adjustStepLength(melody, activeTrack, step, direction));
            } else {
              emit(MelodyGame.adjustStepVelocity(melody, activeTrack, step, direction * 0.05));
            }
          });
          // Rechtsklick auf aktiver Note: Menü mit Velocity-/Laengen-Reglern.
          cell.addEventListener("contextmenu", (event) => {
            if (event && typeof event.preventDefault === "function") {
              event.preventDefault();
            }
            const stepData = currentStepData(step);
            if (!stepData || !stepData.on || stepData.notes.indexOf(note) < 0) {
              return;
            }
            playhead = step;
            openNoteMenu(cell, step, note, stepData);
          });
          cells.push(cell);
          row.append(cell);
        }
        rowRefs.push({ row, note, cells });
        grid.append(row);
      }
      body.append(keys, grid);
      return { body, keyRefs, rowRefs };
    }

    function build() {
      if (!elements.tracks) {
        return;
      }
      const toolbarParts = buildToolbar();
      const rulerParts = buildRuler();
      const bodyParts = buildBody();
      elements.tracks.replaceChildren(toolbarParts.toolbar, rulerParts.ruler, bodyParts.body);
      refs = { ...toolbarParts, ...rulerParts, ...bodyParts };
      lastLength = melody.length;
      paint();
    }

    function paint() {
      if (!refs) {
        return;
      }
      const current = track();
      const length = Math.max(1, melody.length);
      const songPos = songStep !== null ? ((songStep % length) + length) % length : -1;
      // Toolbar
      refs.tabs.forEach((tab, index) => {
        tab.className = `pr-tab${index === activeTrack ? " is-active" : ""}`;
        tab.setAttribute("aria-pressed", String(index === activeTrack));
        tab.textContent = melody.tracks[index].label;
      });
      refs.mute.dataset.active = String(current.muted);
      if (document.activeElement !== refs.waveform) {
        refs.waveform.value = current.waveform;
      }
      refs.octaveLabel.value = String(current.octave + 1);
      // Lineal: Playhead und Song-Position markieren
      refs.cells.forEach((cell, step) => {
        let className = "pr-ruler-cell";
        if (step % 16 === 0) {
          className += " is-bar";
        } else if (step % 4 === 0) {
          className += " is-beat";
        }
        if (step === playhead) {
          className += " is-playhead";
        }
        if (step === songPos) {
          className += " is-song";
        }
        cell.className = className;
      });
      // Raster: Noten, Playhead-Spalte, laufender Schritt, Song-Position.
      // Zusaetzlich: Velocity als Helligkeit, Notenlaenge als Schwanz.
      for (const ref of refs.rowRefs) {
        const tails = new Set();
        for (let step = 0; step < ref.cells.length; step += 1) {
          const stepData = current.steps[step];
          const on = Boolean(stepData && stepData.on && stepData.notes.includes(ref.note));
          const noteLength = stepData && Number.isFinite(stepData.length) ? stepData.length : 1;
          if (on && noteLength > 1) {
            for (let offset = 1; offset < noteLength && step + offset < ref.cells.length; offset += 1) {
              tails.add(step + offset);
            }
          }
        }
        for (let step = 0; step < ref.cells.length; step += 1) {
          const cell = ref.cells[step];
          const stepData = current.steps[step];
          const on = Boolean(stepData && stepData.on && stepData.notes.includes(ref.note));
          const accent = Boolean(stepData && stepData.accent);
          let className = `pr-cell${isBlackKey(ref.note) ? " is-black" : ""}`;
          if (step % 16 === 0) {
            className += " is-bar";
          } else if (step % 4 === 0) {
            className += " is-beat";
          }
          if (on) {
            className += accent ? " is-on is-accent" : " is-on";
          } else if (tails.has(step)) {
            className += " is-tail";
          }
          if (step === playhead) {
            className += " is-playhead";
          }
          if (running && currentStep === step) {
            className += " is-current";
          }
          if (step === songPos) {
            className += " is-song";
          }
          cell.className = className;
          cell.setAttribute("aria-pressed", String(on));
          // Velocity steuert die Helligkeit der aktiven Zelle.
          if (on) {
            const velocity = stepData && Number.isFinite(stepData.velocity) ? stepData.velocity : 1;
            cell.style.opacity = String(0.35 + 0.65 * velocity);
          } else if (cell.style.opacity) {
            cell.style.opacity = "";
          }
        }
      }
      // Tastatur: Tasten mit Note an der Playhead-Position hervorheben
      const playheadNotes = MelodyGame.stepNotes(current, playhead);
      for (const ref of refs.keyRefs) {
        const active = playheadNotes.includes(ref.note);
        ref.key.className = `pr-key${isBlackKey(ref.note) ? " is-black" : " is-white"}${active ? " is-on" : ""}`;
      }
      if (elements.length) {
        elements.length.value = `${melody.length} Schritte · folgt Beat-Chain`;
      }
    }

    function render(nextMelody, status) {
      if (nextMelody) {
        melody = MelodyGame.normalizeMelody(nextMelody);
      }
      running = Boolean(status && status.running);
      currentStep = status && Number.isFinite(status.currentStep) ? status.currentStep : -1;
      songStep = status && Number.isFinite(status.songStep) ? status.songStep : null;
      songLength = status && Number.isFinite(status.songLength) && status.songLength > 0
        ? status.songLength
        : null;
      if (melody.length !== lastLength || !refs) {
        build();
      } else {
        paint();
      }
      if (elements.transport) {
        elements.transport.textContent = running ? `${label} stoppen` : `${label} starten`;
        elements.transport.setAttribute("aria-pressed", String(running));
      }
      if (elements.status) {
        const activeCount = MelodyGame.countActiveSteps(melody);
        const own = running
          ? `Schritt ${(currentStep % melody.length) + 1}/${melody.length} · ${activeCount} aktiv · ${melody.tempo} BPM`
          : `${activeCount} Schritte aktiv · gestoppt`;
        elements.status.value = songStep !== null
          ? `${own} · Beat bei ${(((songStep % melody.length) + melody.length) % melody.length) + 1}/${songLength || melody.length}`
          : own;
      }
    }

    function setMessage(text) {
      if (elements.message) {
        elements.message.textContent = text || "";
        elements.message.hidden = !text;
      }
    }

    if (elements.transport) {
      elements.transport.addEventListener("click", () => {
        if (onToggleTransport) {
          onToggleTransport();
        }
      });
    }

    build();
    render(melody, { running: false, currentStep: 0 });

    return { render, setMessage, getMelody: () => melody };
  }

  return { createMelodyView };
});
