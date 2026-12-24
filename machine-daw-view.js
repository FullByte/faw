(function attachMachineDawView(root, factory) {
  const knob = typeof module === "object" && module.exports ? require("./knob.js") : root.Knob;
  const api = factory(knob);

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }

  root.MachineDawView = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createMachineDawViewModule(Knob) {
  "use strict";

  // DAW-View fuer das Störgeist-Studio: Modul-Rack mit Patch-Kabeln,
  // spielbares Klavier (Maus + Computertastatur), Mischpult und eine
  // audio-reaktive Canvas-Visualisierung (Scope, Spektrum, abstrakte Kunst
  // mit Maus-Warp). Alle DOM-Zugriffe sind fuer Fake-DOMs abgesichert.

  const CARD_WIDTH = 190;
  const CARD_HEIGHT = 280;
  const RACK_PAD = 16;
  const VIZ_MODES = Object.freeze(["scope", "spectrum", "art"]);

  function clamp(value, minimum, maximum) {
    return Math.min(maximum, Math.max(minimum, value));
  }

  function createDawView(options) {
    const { document, DawModel, callbacks = {} } = options;
    const knobFactory = options.Knob || Knob;
    const byId = (id) => document.querySelector(`#${id}`);
    const elements = {
      status: byId("daw-status"),
      transport: byId("daw-transport"),
      add: byId("daw-add"),
      rack: byId("daw-rack"),
      cables: byId("daw-cables"),
      keyboard: byId("daw-keyboard"),
      octaveLabel: byId("daw-octave-label"),
      octaveDown: byId("daw-octave-down"),
      octaveUp: byId("daw-octave-up"),
      wrap: byId("daw-rack-wrap"),
      world: byId("daw-world"),
      zoomIn: byId("daw-zoom-in"),
      zoomOut: byId("daw-zoom-out"),
      zoomLevel: byId("daw-zoom-level"),
      masterGain: byId("daw-master-gain"),
      vizModes: byId("daw-viz-modes"),
      canvas: byId("daw-canvas"),
      peakLed: byId("daw-peak-led"),
      peakValue: byId("daw-peak-value"),
      tabDaw: byId("machine-tab-daw"),
    };

    // Popover-Submenüs: Klick auf einen Wert öffnet das Einstell-Popup.
    const popovers = [];
    function registerPopover(trigger, popover) {
      if (!trigger || !popover || typeof trigger.addEventListener !== "function") {
        return;
      }
      popovers.push({ trigger, popover });
      popover.hidden = true;
      trigger.addEventListener("click", () => {
        const willOpen = popover.hidden;
        for (const entry of popovers) {
          entry.popover.hidden = true;
        }
        popover.hidden = !willOpen;
        // Feste Positionierung am Auslöser, damit Popovers im scrollbaren
        // Rack nicht abgeschnitten werden.
        if (!popover.hidden && popover.dataset.fixed === "true" && popover.style
          && typeof trigger.getBoundingClientRect === "function") {
          const rect = trigger.getBoundingClientRect();
          popover.style.position = "fixed";
          popover.style.left = `${Math.round(rect.left)}px`;
          popover.style.top = `${Math.round(rect.bottom + 4)}px`;
          popover.style.right = "auto";
        }
      });
    }

    const emit = (name, ...args) => {
      if (typeof callbacks[name] === "function") {
        callbacks[name](...args);
      }
    };

    let snapshot = null;
    let renderedSignature = "";
    // Offenes Kabel: { from: id } = Quelle scharf (Ziel-IN suchen),
    // { to: id } = Ziel scharf (Rueckwaerts-Verdrahtung, Quelle-OUT suchen).
    let pending = null;
    let pendingPoint = null;
    let suppressClickUntil = 0;
    // Zoom des Node-Canvas (Mausrad, Buttons); Welt wird per CSS skaliert.
    let zoom = 1;
    const ZOOM_MIN = 0.4;
    const ZOOM_MAX = 2.5;
    const dragPositions = new Map(); // id -> { left, top } waehrend des Ziehens
    let vizMode = "art";
    const viz = { reactivity: 1, trails: 0.82, hue: 140 };
    const warpPoints = [];
    const pressedKeys = new Set();
    const keyElements = new Map(); // midi -> button
    let ctx2d = null;
    try {
      ctx2d = elements.canvas && typeof elements.canvas.getContext === "function"
        ? elements.canvas.getContext("2d")
        : null;
    } catch (error) {
      ctx2d = null;
    }

    // ---------------------------------------------------------------- Rack

    function modulePosition(module) {
      const override = dragPositions.get(module.id);
      if (override) {
        return override;
      }
      return {
        left: RACK_PAD + module.x * CARD_WIDTH,
        top: RACK_PAD + module.y * CARD_HEIGHT,
      };
    }

    function portPoint(module, direction) {
      const position = modulePosition(module);
      return {
        x: position.left + (direction === "out" ? CARD_WIDTH - 26 : 14),
        y: position.top + 52,
      };
    }

    function buildParamControl(module, key, spec) {
      const row = document.createElement("div");
      row.className = "daw-param";
      const name = document.createElement("span");
      name.textContent = key;
      let input;
      let knobHandle = null;
      if (spec.kind === "select") {
        input = document.createElement("select");
        for (const option of spec.options) {
          const optionElement = document.createElement("option");
          optionElement.value = option;
          optionElement.textContent = option;
          input.append(optionElement);
        }
      } else if (knobFactory && typeof knobFactory.create === "function") {
        // Zahlen-Parameter als Drehregler im Popover.
        input = document.createElement("div");
        input.className = "daw-param-knob";
        const rawValue = Number(module.params[key]);
        knobHandle = knobFactory.create({
          document,
          mount: input,
          label: key,
          min: spec.min,
          max: spec.max,
          step: spec.step,
          value: Number.isFinite(rawValue) ? rawValue : spec.default,
          defaultValue: spec.default,
          format: (value) => formatParamValue(key, value),
          ariaLabel: `${module.label} ${key}`,
          onChange: (value) => emit("onParamChange", module.id, key, value),
        });
      } else {
        input = document.createElement("input");
        input.setAttribute("type", "range");
        input.setAttribute("min", String(spec.min));
        input.setAttribute("max", String(spec.max));
        input.setAttribute("step", String(spec.step));
      }
      input.dataset.param = key;
      input.dataset.moduleId = module.id;
      const output = document.createElement("output");
      output.dataset.paramValue = key;
      output.className = "daw-param-value";
      output.setAttribute("role", "button");
      output.setAttribute("tabindex", "0");
      // Einstell-Submenü: der Regler lebt im Popover, das der Wert öffnet.
      const popover = document.createElement("div");
      popover.className = "daw-param-popover machine-popover";
      popover.dataset.fixed = "true";
      popover.hidden = true;
      popover.append(input);
      row.append(name, output, popover);
      registerPopover(output, popover);
      const handler = () => {
        emit("onParamChange", module.id, key, spec.kind === "select" ? input.value : Number(input.value));
      };
      if (!knobHandle) {
        // Knobs melden sich ueber onChange; nur Selects/Fallback-Inputs
        // brauchen die Event-Handler.
        input.addEventListener("input", handler);
        input.addEventListener("change", handler);
      }
      return { row, input, output };
    }

    function buildModuleCard(module) {
      const card = document.createElement("div");
      card.className = `daw-module daw-module-${module.type}`;
      card.dataset.moduleId = module.id;
      card.dataset.type = module.type;
      const position = modulePosition(module);
      card.setAttribute("style", `left:${position.left}px;top:${position.top}px;`);

      const header = document.createElement("header");
      header.className = "daw-module-header";
      const label = document.createElement("span");
      label.className = "daw-module-label";
      label.textContent = module.label;
      header.append(label);
      if (module.type !== "output") {
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "daw-module-remove";
        remove.textContent = "×";
        remove.setAttribute("aria-label", `${module.label} entfernen`);
        remove.addEventListener("click", () => emit("onRemoveModule", module.id));
        header.append(remove);
      }
      card.append(header);

      const ports = document.createElement("div");
      ports.className = "daw-module-ports";
      if (module.inputs > 0) {
        const inPort = document.createElement("button");
        inPort.type = "button";
        inPort.className = "daw-port daw-port-in";
        inPort.dataset.port = "in";
        inPort.dataset.moduleId = module.id;
        inPort.textContent = "IN";
        inPort.setAttribute("aria-label", `Eingang ${module.label}`);
        inPort.setAttribute("title", "Eingang: Klick nimmt das Kabel auf (neu routen) oder startet die Rückwärts-Verdrahtung");
        inPort.addEventListener("click", () => handlePortClick(module.id, "in"));
        ports.append(inPort);
      }
      if (module.outputs > 0) {
        const outPort = document.createElement("button");
        outPort.type = "button";
        outPort.className = "daw-port daw-port-out";
        outPort.dataset.port = "out";
        outPort.dataset.moduleId = module.id;
        outPort.textContent = "OUT";
        outPort.setAttribute("aria-label", `Ausgang ${module.label}`);
        outPort.setAttribute("title", "Ausgang: klicken oder ziehen, dann Ziel-Modul wählen");
        outPort.addEventListener("click", () => handlePortClick(module.id, "out"));
        ports.append(outPort);
      }
      card.append(ports);

      const params = document.createElement("div");
      params.className = "daw-module-params";
      const definition = DawModel.MODULE_TYPES[module.type];
      for (const [key, spec] of Object.entries(definition.params)) {
        const control = buildParamControl(module, key, spec);
        control.input.dataset.moduleId = module.id;
        params.append(control.row);
      }
      card.append(params);

      // Kanal-Regler (Lautstaerke, Pan, Mute/Solo) direkt am Modul —
      // keine separate Mischpult-Leiste mehr unter dem Canvas.
      card.append(buildChannelFooter(module));
      return card;
    }

    function buildChannelFooter(module) {
      const footer = document.createElement("div");
      footer.className = "daw-module-channel";

      const head = document.createElement("div");
      head.className = "daw-channel-head";
      const label = document.createElement("span");
      label.className = "daw-channel-label";
      label.textContent = "Kanal";
      const meter = document.createElement("output");
      meter.dataset.channelGainValue = module.id;
      meter.setAttribute("aria-label", `Pegelen ${module.label}`);
      head.append(label, meter);
      footer.append(head);

      const gain = document.createElement("input");
      gain.setAttribute("type", "range");
      gain.setAttribute("min", "0");
      gain.setAttribute("max", "1.5");
      gain.setAttribute("step", "0.01");
      gain.dataset.channelGain = module.id;
      gain.setAttribute("aria-label", `Lautstaerke ${module.label}`);
      gain.setAttribute("title", "Kanal-Lautstaerke");
      gain.addEventListener("input", () => emit("onChannelChange", module.id, { gain: Number(gain.value) }));
      footer.append(gain);

      const pan = document.createElement("input");
      pan.setAttribute("type", "range");
      pan.setAttribute("min", "-1");
      pan.setAttribute("max", "1");
      pan.setAttribute("step", "0.01");
      pan.dataset.channelPan = module.id;
      pan.setAttribute("aria-label", `Pan ${module.label}`);
      pan.setAttribute("title", "Panorama");
      pan.addEventListener("input", () => emit("onChannelChange", module.id, { pan: Number(pan.value) }));
      footer.append(pan);

      const buttons = document.createElement("div");
      buttons.className = "daw-channel-buttons";
      // Beim Klick den AKTUELLEN Snapshot-Stand lesen, nicht den bei
      // buildChannelFooter eingefrorenen (render aktualisiert nur die
      // Karten, die Closure waere sonst stale).
      const currentChannel = () => {
        const current = snapshot && snapshot.modules
          ? snapshot.modules.find((candidate) => candidate.id === module.id)
          : null;
        return current ? current.channel : module.channel;
      };
      const mute = document.createElement("button");
      mute.type = "button";
      mute.className = "daw-channel-mute";
      mute.textContent = "M";
      mute.dataset.channelMute = module.id;
      mute.setAttribute("aria-label", `Stummschalten ${module.label}`);
      mute.addEventListener("click", () => emit("onChannelChange", module.id, { mute: !currentChannel().mute }));
      const solo = document.createElement("button");
      solo.type = "button";
      solo.className = "daw-channel-solo";
      solo.textContent = "S";
      solo.dataset.channelSolo = module.id;
      solo.setAttribute("aria-label", `Solo ${module.label}`);
      solo.addEventListener("click", () => emit("onChannelChange", module.id, { solo: !currentChannel().solo }));
      buttons.append(mute, solo);
      footer.append(buttons);
      return footer;
    }

    function handlePortClick(moduleId, direction) {
      if (Date.now() < suppressClickUntil) {
        return; // Klick gehoert zu einem gezogenen Kabel
      }
      if (direction === "out") {
        // Rueckwaerts-Modus offen: Quelle setzen und Verbindung abschliessen.
        if (pending && pending.to) {
          const to = pending.to;
          pending = null;
          pendingPoint = null;
          if (to !== moduleId) {
            emit("onConnect", moduleId, to);
          }
          renderPendingPorts();
          renderCables();
          return;
        }
        pending = pending && pending.from === moduleId ? null : { from: moduleId };
        pendingPoint = null;
        renderPendingPorts();
        renderCables();
        return;
      }
      // Eingang geklickt.
      if (pending && pending.from) {
        const from = pending.from;
        const rerouteTo = pending.rerouteTo || null;
        pending = null;
        pendingPoint = null;
        // Auf genommenes Kabel umstecken: alte Verbindung erst loesen,
        // wenn ein wirklich neues Ziel gewaehlt wurde.
        if (from !== moduleId && rerouteTo !== moduleId) {
          if (rerouteTo) {
            emit("onDisconnect", from, rerouteTo);
          }
          emit("onConnect", from, moduleId);
        }
        renderPendingPorts();
        renderCables();
        return;
      }
      if (pending && pending.to === moduleId) {
        pending = null;
        pendingPoint = null;
        renderPendingPorts();
        renderCables();
        return;
      }
      // Kein offenes Kabel: bestehendes Kabel am Eingang aufnehmen
      // (noch nichts getrennt — erst das neue Ziel entscheidet) oder
      // Rueckwaerts-Modus starten.
      const existing = snapshot
        ? snapshot.connections.filter((connection) => connection.to === moduleId)
        : [];
      if (existing.length > 0) {
        const cable = existing[existing.length - 1];
        pending = { from: cable.from, rerouteTo: cable.to };
      } else {
        pending = { to: moduleId };
      }
      pendingPoint = null;
      renderPendingPorts();
      renderCables();
    }

    function cancelPending() {
      if (!pending) {
        return;
      }
      pending = null;
      pendingPoint = null;
      renderPendingPorts();
      renderCables();
    }

    function renderCables() {
      if (!snapshot || !elements.cables) return;
      const modules = new Map(snapshot.modules.map((module) => [module.id, module]));
      let maxX = 1;
      let maxY = 1;
      for (const module of snapshot.modules) {
        maxX = Math.max(maxX, module.x + 1);
        maxY = Math.max(maxY, module.y + 1);
      }
      const width = RACK_PAD * 2 + maxX * CARD_WIDTH;
      const height = RACK_PAD * 2 + maxY * CARD_HEIGHT;
      elements.cables.setAttribute("viewBox", `0 0 ${width} ${height}`);
      elements.cables.setAttribute("width", String(width));
      elements.cables.setAttribute("height", String(height));
      if (elements.rack) {
        elements.rack.setAttribute("style", `width:${width}px;height:${height}px;`);
      }

      const paths = [];
      const NS = "http://www.w3.org/2000/svg";
      for (const connection of snapshot.connections) {
        const source = modules.get(connection.from);
        const target = modules.get(connection.to);
        if (!source || !target) continue;
        const start = portPoint(source, "out");
        const end = portPoint(target, "in");
        const bend = Math.max(40, Math.abs(end.x - start.x) * 0.5);
        const isLfo = source.type === "lfo";
        const d = `M ${start.x} ${start.y} C ${start.x + bend} ${start.y}, ${end.x - bend} ${end.y}, ${end.x} ${end.y}`;
        // Gruppe: breite unsichtbare Klickflaeche zum Kappen + sichtbarer Pfad.
        const group = document.createElementNS(NS, "g");
        group.setAttribute("class", "daw-cable-group");
        const hit = document.createElementNS(NS, "path");
        hit.setAttribute("d", d);
        hit.setAttribute("class", "daw-cable-hit");
        hit.dataset.from = connection.from;
        hit.dataset.to = connection.to;
        hit.addEventListener("click", () => emit("onDisconnect", connection.from, connection.to));
        const path = document.createElementNS(NS, "path");
        path.setAttribute("d", d);
        path.setAttribute("class", isLfo ? "daw-cable daw-cable-lfo" : "daw-cable");
        group.append(hit, path);
        paths.push(group);
      }
      // Gummiband: offenes Kabel folgt dem Zeiger waehrend des Verbindens
      // (in beide Richtungen: von der Quelle zum Zeiger oder vom Zeiger
      // zum scharf geschalteten Eingang).
      if (pending && pendingPoint) {
        let start = null;
        let end = null;
        if (pending.from) {
          const source = modules.get(pending.from);
          if (source) {
            start = portPoint(source, "out");
            end = pendingPoint;
          }
        } else if (pending.to) {
          const target = modules.get(pending.to);
          if (target) {
            start = pendingPoint;
            end = portPoint(target, "in");
          }
        }
        if (start && end) {
          const bend = Math.max(40, Math.abs(end.x - start.x) * 0.5);
          const rubber = document.createElementNS(NS, "path");
          rubber.setAttribute("d", `M ${start.x} ${start.y} C ${start.x + bend} ${start.y}, ${end.x - bend} ${end.y}, ${end.x} ${end.y}`);
          rubber.setAttribute("class", "daw-cable daw-cable-pending");
          paths.push(rubber);
        }
      }
      elements.cables.replaceChildren(...paths);
    }

    function renderRack() {
      if (!snapshot || !elements.rack) return;
      const cards = snapshot.modules.map((module) => buildModuleCard(module));
      elements.rack.replaceChildren(...cards);
      // Parameter-Werte und Kanaele nach dem Bau setzen.
      for (const module of snapshot.modules) {
        updateModuleCard(module);
      }
      renderCables();
      renderPendingPorts();
    }

    function updateModuleCard(module) {
      if (!elements.rack || typeof elements.rack.querySelector !== "function") return;
      const card = elements.rack.querySelector(`[data-module-id="${module.id}"]`);
      if (!card || typeof card.querySelectorAll !== "function") return;
      const definition = DawModel.MODULE_TYPES[module.type];
      for (const [key, spec] of Object.entries(definition.params)) {
        const input = card.querySelector(`[data-param="${key}"]`);
        const output = card.querySelector(`[data-param-value="${key}"]`);
        const value = module.params[key];
        if (input) {
          input.value = String(value);
        }
        if (output) {
          output.value = spec.kind === "select" ? String(value) : formatParamValue(key, value);
        }
      }
      const gainOutput = card.querySelector("[data-channel-gain-value]");
      if (gainOutput) {
        gainOutput.value = `${Math.round(module.effectiveGain * 100)} %`;
      }
      const gainInput = card.querySelector(`[data-channel-gain="${module.id}"]`);
      if (gainInput) {
        gainInput.value = String(module.channel.gain);
      }
      const panInput = card.querySelector(`[data-channel-pan="${module.id}"]`);
      if (panInput) {
        panInput.value = String(module.channel.pan);
      }
      const muteButton = card.querySelector(`[data-channel-mute="${module.id}"]`);
      if (muteButton) {
        muteButton.dataset.active = String(module.channel.mute);
      }
      const soloButton = card.querySelector(`[data-channel-solo="${module.id}"]`);
      if (soloButton) {
        soloButton.dataset.active = String(module.channel.solo);
      }
      card.dataset.muted = String(module.channel.mute);
      card.dataset.solo = String(module.channel.solo);
    }

    function formatParamValue(key, value) {
      if (key === "frequency") return `${Math.round(value)} Hz`;
      if (key === "rate") return `${value} Hz`;
      if (key === "time") return `${value} s`;
      if (key === "attack" || key === "release") return `${value} s`;
      if (key === "octave") return `${value > 0 ? "+" : ""}${value}`;
      if (typeof value === "number" && value >= 0 && value <= 1 && key !== "q") {
        return `${Math.round(value * 100)} %`;
      }
      return String(value);
    }

    function renderPendingPorts() {
      if (!elements.rack || typeof elements.rack.querySelectorAll !== "function") return;
      const fromId = pending && pending.from ? pending.from : null;
      const toId = pending && pending.to ? pending.to : null;
      // Belegte Eingaenge markieren (Kabel steckt).
      const connectedInputs = new Set(
        snapshot ? snapshot.connections.map((connection) => connection.to) : [],
      );
      const outPorts = elements.rack.querySelectorAll(".daw-port-out");
      for (const port of outPorts) {
        const id = port.dataset.moduleId;
        port.dataset.pending = String(fromId === id);
        // Im Rueckwaerts-Modus sind alle OUTs ausser dem Ziel als Quelle zielbar.
        port.dataset.target = String(Boolean(toId) && id !== toId);
      }
      const inPorts = elements.rack.querySelectorAll(".daw-port-in");
      for (const port of inPorts) {
        const id = port.dataset.moduleId;
        port.dataset.pending = String(toId === id);
        port.dataset.target = String(Boolean(fromId) && id !== fromId);
        port.dataset.connected = String(connectedInputs.has(id));
      }
    }

    // Drag & Drop ueber interact.js (delegiert, ueberlebt Neu-Rendern der
    // Karten). Ohne Library bleiben Klick-Klick-Verbindungen erhalten.
    function wireDragging() {
      if (typeof interact === "undefined" || !elements.rack) {
        return;
      }
      interact(".daw-module").draggable({
        allowFrom: ".daw-module-header",
        ignoreFrom: "button, input, select, output, .daw-param-value, .daw-param-popover",
        listeners: {
          move(event) {
            const card = event.target;
            const id = card.dataset.moduleId;
            if (!id || !snapshot) return;
            const module = snapshot.modules.find((candidate) => candidate.id === id);
            if (!module) return;
            const current = dragPositions.get(id) || modulePosition(module);
            // interact meldet Bildschirm-Pixel — durch den Zoom teilen.
            const next = { left: current.left + event.dx / zoom, top: current.top + event.dy / zoom };
            dragPositions.set(id, next);
            card.style.left = `${next.left}px`;
            card.style.top = `${next.top}px`;
            renderCables();
          },
          end(event) {
            const card = event.target;
            const id = card.dataset.moduleId;
            const position = dragPositions.get(id);
            dragPositions.delete(id);
            if (position && id) {
              emit("onMoveModule", id, (position.left - RACK_PAD) / CARD_WIDTH, (position.top - RACK_PAD) / CARD_HEIGHT);
            }
          },
        },
      });

      // Welt-Koordinaten aus Bildschirm-Koordinaten (Zoom beruecksichtigt).
      const worldPoint = (clientX, clientY) => {
        const rect = typeof elements.rack.getBoundingClientRect === "function"
          ? elements.rack.getBoundingClientRect()
          : { left: 0, top: 0 };
        return { x: (clientX - rect.left) / zoom, y: (clientY - rect.top) / zoom };
      };

      // Ziel-Modul unter dem Zeiger finden: zuerst der passende Port,
      // dann die ganze Karte (Drop auf der Karte steckt in deren
      // Eingang bzw. Ausgang — grosse Zielflaeche, einfaches Steckern).
      const dropModuleId = (clientX, clientY, direction) => {
        if (typeof document.elementFromPoint !== "function") {
          return null;
        }
        const element = document.elementFromPoint(clientX, clientY);
        if (!element || typeof element.closest !== "function") {
          return null;
        }
        const port = element.closest(direction === "in" ? ".daw-port-in" : ".daw-port-out");
        if (port && port.dataset.moduleId) {
          return port.dataset.moduleId;
        }
        const card = element.closest(".daw-module");
        if (card && card.dataset.moduleId && snapshot) {
          const module = snapshot.modules.find((candidate) => candidate.id === card.dataset.moduleId);
          if (module && (direction === "in" ? module.inputs > 0 : module.outputs > 0)) {
            return module.id;
          }
        }
        return null;
      };

      const highlightDrop = (clientX, clientY, direction) => {
        if (!elements.rack || typeof elements.rack.querySelectorAll !== "function") {
          return;
        }
        const hovered = dropModuleId(clientX, clientY, direction);
        for (const card of elements.rack.querySelectorAll(".daw-module")) {
          card.dataset.drop = String(Boolean(hovered) && card.dataset.moduleId === hovered);
        }
      };

      const clearDropHighlights = () => {
        if (!elements.rack || typeof elements.rack.querySelectorAll !== "function") {
          return;
        }
        for (const card of elements.rack.querySelectorAll(".daw-module")) {
          card.dataset.drop = "false";
        }
      };

      // Kabel von einem OUT ziehen.
      interact(".daw-port-out").draggable({
        listeners: {
          start(event) {
            pending = { from: event.target.dataset.moduleId };
            pendingPoint = null;
            suppressClickUntil = Date.now() + 300;
            renderPendingPorts();
            renderCables();
          },
          move(event) {
            if (!pending || !pending.from) return;
            pendingPoint = worldPoint(event.clientX, event.clientY);
            highlightDrop(event.clientX, event.clientY, "in");
            renderCables();
          },
          end(event) {
            suppressClickUntil = Date.now() + 300;
            const from = pending && pending.from;
            pending = null;
            pendingPoint = null;
            clearDropHighlights();
            const targetId = dropModuleId(event.clientX, event.clientY, "in");
            if (from && targetId && targetId !== from) {
              emit("onConnect", from, targetId);
            }
            renderPendingPorts();
            renderCables();
          },
        },
      });

      // Kabel von einem IN ziehen (rueckwaerts): ein steckendes Kabel
      // wird aufgenommen (alte Verbindung bleibt bis zum Drop bestehen),
      // ein freier Eingang startet die Rueckwaerts-Verdrahtung.
      interact(".daw-port-in").draggable({
        listeners: {
          start(event) {
            const moduleId = event.target.dataset.moduleId;
            suppressClickUntil = Date.now() + 300;
            const existing = snapshot
              ? snapshot.connections.filter((connection) => connection.to === moduleId)
              : [];
            if (existing.length > 0) {
              const cable = existing[existing.length - 1];
              pending = { from: cable.from, rerouteTo: cable.to };
            } else {
              pending = { to: moduleId };
            }
            pendingPoint = null;
            renderPendingPorts();
            renderCables();
          },
          move(event) {
            if (!pending) return;
            pendingPoint = worldPoint(event.clientX, event.clientY);
            highlightDrop(event.clientX, event.clientY, pending.from ? "in" : "out");
            renderCables();
          },
          end(event) {
            suppressClickUntil = Date.now() + 300;
            const current = pending;
            pending = null;
            pendingPoint = null;
            clearDropHighlights();
            if (current && current.from) {
              const targetId = dropModuleId(event.clientX, event.clientY, "in");
              if (targetId && targetId !== current.from && targetId !== current.rerouteTo) {
                if (current.rerouteTo) {
                  emit("onDisconnect", current.from, current.rerouteTo);
                }
                emit("onConnect", current.from, targetId);
              }
            } else if (current && current.to) {
              const sourceId = dropModuleId(event.clientX, event.clientY, "out");
              if (sourceId && sourceId !== current.to) {
                emit("onConnect", sourceId, current.to);
              }
            }
            renderPendingPorts();
            renderCables();
          },
        },
      });
    }

    // --------------------------------------------------------------- Zoom

    function applyZoom() {
      if (elements.world && elements.world.style) {
        elements.world.style.transform = `scale(${zoom})`;
      }
      if (elements.zoomLevel) {
        elements.zoomLevel.value = `${Math.round(zoom * 100)} %`;
        elements.zoomLevel.textContent = `${Math.round(zoom * 100)} %`;
      }
    }

    // Zoom um einen Bildschirm-Punkt herum (der Punkt bleibt unter dem
    // Zeiger stehen). factor > 1 = hineinzoomen.
    function zoomAt(clientX, clientY, factor) {
      const wrap = elements.wrap;
      const next = clamp(zoom * factor, ZOOM_MIN, ZOOM_MAX);
      if (next === zoom) {
        return;
      }
      if (!wrap || typeof wrap.getBoundingClientRect !== "function") {
        zoom = next;
        applyZoom();
        return;
      }
      const rect = wrap.getBoundingClientRect();
      const offsetX = clientX - rect.left;
      const offsetY = clientY - rect.top;
      const worldX = ((Number(wrap.scrollLeft) || 0) + offsetX) / zoom;
      const worldY = ((Number(wrap.scrollTop) || 0) + offsetY) / zoom;
      zoom = next;
      applyZoom();
      wrap.scrollLeft = worldX * zoom - offsetX;
      wrap.scrollTop = worldY * zoom - offsetY;
    }

    function zoomCenter(factor) {
      const wrap = elements.wrap;
      const rect = wrap && typeof wrap.getBoundingClientRect === "function"
        ? wrap.getBoundingClientRect()
        : { left: 0, top: 0, width: 960, height: 480 };
      zoomAt(
        rect.left + (rect.width || 960) / 2,
        rect.top + (rect.height || 480) / 2,
        factor,
      );
    }

    function resetZoom() {
      zoom = 1;
      applyZoom();
    }

    function wireZoomAndPan() {
      const wrap = elements.wrap;
      if (elements.zoomIn && typeof elements.zoomIn.addEventListener === "function") {
        elements.zoomIn.addEventListener("click", () => zoomCenter(1.25));
      }
      if (elements.zoomOut && typeof elements.zoomOut.addEventListener === "function") {
        elements.zoomOut.addEventListener("click", () => zoomCenter(1 / 1.25));
      }
      if (elements.zoomLevel && typeof elements.zoomLevel.addEventListener === "function") {
        elements.zoomLevel.addEventListener("click", resetZoom);
      }
      if (!wrap || typeof wrap.addEventListener !== "function") {
        applyZoom();
        return;
      }
      // Mausrad zoomt im Node-Canvas.
      wrap.addEventListener("wheel", (event) => {
        if (typeof event.preventDefault === "function") {
          event.preventDefault();
        }
        const factor = Math.exp(-(Number(event.deltaY) || 0) * 0.0015);
        zoomAt(Number(event.clientX) || 0, Number(event.clientY) || 0, factor);
      });
      // Hintergrund ziehen = Canvas verschieben (Pan). Mittlerer Button
      // zieht ueberall, linker nur auf leerem Hintergrund (Karten und
      // Ports behalten ihre eigenen Drag-Interaktionen).
      let panDrag = null;
      wrap.addEventListener("mousedown", (event) => {
        const button = typeof event.button === "number" ? event.button : 0;
        if (button !== 0 && button !== 1) {
          return;
        }
        const target = event.target;
        const onModule = target && typeof target.closest === "function"
          ? target.closest(".daw-module")
          : null;
        if (button === 0 && onModule) {
          return;
        }
        panDrag = {
          x: Number(event.clientX) || 0,
          y: Number(event.clientY) || 0,
          left: Number(wrap.scrollLeft) || 0,
          top: Number(wrap.scrollTop) || 0,
        };
        if (typeof event.preventDefault === "function") {
          event.preventDefault();
        }
      });
      if (document && typeof document.addEventListener === "function") {
        document.addEventListener("mousemove", (event) => {
          if (!panDrag) {
            return;
          }
          wrap.scrollLeft = panDrag.left - ((Number(event.clientX) || 0) - panDrag.x);
          wrap.scrollTop = panDrag.top - ((Number(event.clientY) || 0) - panDrag.y);
        });
        document.addEventListener("mouseup", () => {
          panDrag = null;
        });
      }
      applyZoom();
    }

    // ------------------------------------------------------------ Klavier

    function buildKeyboard() {
      if (!elements.keyboard) return;
      keyElements.clear();
      const octave = snapshot ? snapshot.keyboardOctave : 0;
      const midis = [];
      for (let midi = DawModel.KEYBOARD_LOW; midi <= DawModel.KEYBOARD_HIGH; midi += 1) {
        midis.push(midi);
      }
      const totalWhite = midis.filter((midi) => !DawModel.isBlackKey(midi)).length;
      const blackWidthPct = (100 / totalWhite) * 0.62;
      const buttons = [];
      let whiteIndex = 0;
      for (const midi of midis) {
        const black = DawModel.isBlackKey(midi);
        const button = document.createElement("button");
        button.type = "button";
        button.className = black ? "daw-key daw-key-black" : "daw-key daw-key-white";
        button.dataset.midi = String(midi);
        button.setAttribute("aria-label", DawModel.noteName(midi + 12 * octave));
        if (black) {
          const leftPct = (whiteIndex / totalWhite) * 100;
          button.setAttribute("style", `left:calc(${leftPct.toFixed(3)}% - ${(blackWidthPct / 2).toFixed(3)}%);width:${blackWidthPct.toFixed(3)}%;`);
        } else {
          whiteIndex += 1;
        }
        const note = midi + 12 * octave;
        button.addEventListener("mousedown", (event) => {
          event.preventDefault();
          pressKey(note, button);
        });
        button.addEventListener("mouseup", () => releaseKey(note, button));
        button.addEventListener("mouseleave", () => releaseKey(note, button));
        keyElements.set(midi, button);
        buttons.push(button);
      }
      elements.keyboard.replaceChildren(...buttons);
      updateKeyLabels();
    }

    function updateKeyLabels() {
      if (!snapshot) return;
      const octave = snapshot.keyboardOctave;
      for (const [midi, button] of keyElements) {
        button.setAttribute("aria-label", DawModel.noteName(midi + 12 * octave));
      }
      if (elements.octaveLabel) {
        elements.octaveLabel.value = `Oktave ${4 + octave}`;
      }
    }

    function pressKey(note, button) {
      if (pressedKeys.has(note)) return;
      pressedKeys.add(note);
      if (button) button.dataset.pressed = "true";
      emit("onNoteOn", note, 0.85);
    }

    function releaseKey(note, button) {
      if (!pressedKeys.has(note)) return;
      pressedKeys.delete(note);
      if (button) button.dataset.pressed = "false";
      emit("onNoteOff", note);
    }

    function handleComputerKey(event, down) {
      const tag = event.target && event.target.tagName ? event.target.tagName : "";
      if (["INPUT", "SELECT", "TEXTAREA"].includes(tag)) return;
      if (event.repeat) return;
      // Escape bricht eine offene Verkabelung ab (Kabel bleibt bestehen).
      if (down && event.key === "Escape") {
        cancelPending();
        return;
      }
      const key = typeof event.key === "string" ? event.key.toLowerCase() : "";
      const midi = DawModel.KEY_MAP[key];
      if (midi === undefined || !snapshot) return;
      const note = midi + 12 * snapshot.keyboardOctave;
      if (down) {
        if (typeof event.preventDefault === "function") event.preventDefault();
        const button = keyElements.get(midi);
        pressKey(note, button);
      } else {
        const button = keyElements.get(midi);
        releaseKey(note, button);
      }
    }

    if (document && typeof document.addEventListener === "function") {
      document.addEventListener("keydown", (event) => handleComputerKey(event, true));
      document.addEventListener("keyup", (event) => handleComputerKey(event, false));
    }

    // ------------------------------------------------------------- Master

    // Der Master-Regler lebt statisch in der Transportzeile (index.html);
    // hier nur noch binden und spiegeln.
    function updateMaster() {
      if (elements.masterGain && snapshot) {
        elements.masterGain.value = String(snapshot.master.gain);
      }
    }

    // ------------------------------------------------------ Visualisierung

    function buildVizModes() {
      if (!elements.vizModes) return;
      const buttons = VIZ_MODES.map((mode) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "daw-viz-mode";
        button.dataset.mode = mode;
        button.textContent = mode === "scope" ? "Scope" : mode === "spectrum" ? "Spektrum" : "Kunst";
        button.addEventListener("click", () => {
          vizMode = mode;
          updateVizModeButtons();
        });
        return button;
      });
      elements.vizModes.replaceChildren(...buttons);
      updateVizModeButtons();
    }

    function updateVizModeButtons() {
      if (!elements.vizModes || typeof elements.vizModes.querySelectorAll !== "function") return;
      for (const button of elements.vizModes.querySelectorAll(".daw-viz-mode")) {
        button.dataset.active = String(button.dataset.mode === vizMode);
      }
    }

    function bindVizControls() {
      // Die Viz-Parameter (Reaktivitaet/Trails/Farbton) sind entfernt;
      // die Visualisierung laeuft mit festen Werten (siehe viz-Objekt).
      // Uebrig bleibt die Maus-Warp-Interaktion auf dem Canvas.
      if (elements.canvas && typeof elements.canvas.addEventListener === "function") {
        let warping = false;
        const addWarp = (event) => {
          const rect = typeof elements.canvas.getBoundingClientRect === "function"
            ? elements.canvas.getBoundingClientRect()
            : { left: 0, top: 0, width: elements.canvas.width || 960, height: elements.canvas.height || 360 };
          warpPoints.push({
            x: event.clientX - rect.left,
            y: event.clientY - rect.top,
            strength: 26,
          });
          if (warpPoints.length > 12) warpPoints.shift();
        };
        elements.canvas.addEventListener("mousedown", (event) => {
          warping = true;
          addWarp(event);
        });
        elements.canvas.addEventListener("mousemove", (event) => {
          if (warping) addWarp(event);
        });
        elements.canvas.addEventListener("mouseup", () => { warping = false; });
        elements.canvas.addEventListener("mouseleave", () => { warping = false; });
      }
    }

    function bandEnergy(frequency, from, to) {
      if (!frequency || frequency.length === 0) return 0;
      const start = Math.max(0, Math.floor(from));
      const end = Math.min(frequency.length, Math.floor(to));
      if (end <= start) return 0;
      let sum = 0;
      for (let i = start; i < end; i += 1) sum += frequency[i];
      return sum / ((end - start) * 255);
    }

    function applyWarp(x, y) {
      let dx = 0;
      let dy = 0;
      for (const warp of warpPoints) {
        const ox = x - warp.x;
        const oy = y - warp.y;
        const distanceSq = ox * ox + oy * oy;
        const influence = warp.strength * Math.exp(-distanceSq / 9000);
        const distance = Math.sqrt(distanceSq) || 1;
        dx += (ox / distance) * influence;
        dy += (oy / distance) * influence;
      }
      return { x: x + dx, y: y + dy };
    }

    // Peak-/Clip-Anzeige im Master-Display: Peak-Hold mit langsamem Fall,
    // Clip-LED bei Uebersteuerung (Sample-Peak >= 0.99, kurz nachleuchtend).
    let peakHold = 0;
    let peakHoldAt = 0;
    let clipUntil = 0;
    function updatePeakMeter(waveform, time) {
      let peak = 0;
      if (waveform && waveform.length > 0) {
        for (let index = 0; index < waveform.length; index += 1) {
          const centered = Math.abs(waveform[index] - 128) / 128;
          if (centered > peak) {
            peak = centered;
          }
        }
      }
      if (peak >= 0.99) {
        clipUntil = time + 0.6;
      }
      if (peak >= peakHold) {
        peakHold = peak;
        peakHoldAt = time;
      } else if (time - peakHoldAt > 1.2) {
        peakHold *= 0.94;
        if (peakHold < 0.0005) {
          peakHold = 0;
        }
      }
      if (elements.peakLed) {
        elements.peakLed.dataset.clip = String(time < clipUntil);
      }
      if (elements.peakValue) {
        elements.peakValue.value = peakHold > 0.0005
          ? `${(20 * Math.log10(peakHold)).toFixed(1).replace(".", ",")} dB`
          : "−∞ dB";
      }
    }

    function renderVisualization(frame) {
      if (!ctx2d || !elements.canvas) return;
      const canvas = elements.canvas;
      const width = canvas.width || 960;
      const height = canvas.height || 360;
      const waveform = (frame && frame.waveform) || null;
      const frequency = (frame && frame.frequency) || null;
      const level = clamp(((frame && frame.level) || 0) * viz.reactivity, 0, 1.5);
      const time = (frame && frame.time) || 0;
      updatePeakMeter(waveform, time);
      const bass = bandEnergy(frequency, 1, 10) * viz.reactivity;
      const mid = bandEnergy(frequency, 10, 60) * viz.reactivity;
      const treble = bandEnergy(frequency, 60, 200) * viz.reactivity;

      // Trails: halbtransparenter Fill statt clearRect.
      const fade = clamp(1 - viz.trails, 0.04, 1);
      ctx2d.fillStyle = `rgba(7, 16, 14, ${fade})`;
      ctx2d.fillRect(0, 0, width, height);

      // Warp-Punkte altern.
      for (const warp of warpPoints) warp.strength *= 0.94;
      while (warpPoints.length > 0 && warpPoints[0].strength < 0.5) warpPoints.shift();

      // Stille Frames blenden nur aus (kein Audio, keine Kunst).
      if (!waveform && !frequency && level === 0) {
        return;
      }

      if (vizMode === "scope") {
        drawScope(ctx2d, width, height, waveform, level, time);
      } else if (vizMode === "spectrum") {
        drawSpectrum(ctx2d, width, height, frequency, time);
      } else {
        drawArt(ctx2d, width, height, { waveform, bass, mid, treble, level, time });
      }
    }

    function drawScope(ctx2d, width, height, waveform, level, time) {
      const midY = height / 2;
      ctx2d.strokeStyle = "rgba(197, 242, 119, 0.12)";
      ctx2d.lineWidth = 1;
      ctx2d.beginPath();
      ctx2d.moveTo(0, midY);
      ctx2d.lineTo(width, midY);
      ctx2d.stroke();
      if (!waveform || waveform.length === 0) return;
      ctx2d.strokeStyle = `hsl(${viz.hue}, 85%, 65%)`;
      ctx2d.lineWidth = 2;
      ctx2d.shadowColor = `hsla(${viz.hue}, 90%, 60%, 0.8)`;
      ctx2d.shadowBlur = 12 + level * 24;
      ctx2d.beginPath();
      const count = Math.min(256, waveform.length);
      for (let i = 0; i < count; i += 1) {
        const sampleIndex = Math.floor((i * (waveform.length - 1)) / Math.max(1, count - 1));
        const rawX = (i * width) / Math.max(1, count - 1);
        const rawY = midY + ((waveform[sampleIndex] - 128) / 128) * (height * 0.42);
        const point = applyWarp(rawX, rawY);
        if (i === 0) ctx2d.moveTo(point.x, point.y);
        else ctx2d.lineTo(point.x, point.y);
      }
      ctx2d.stroke();
      ctx2d.shadowBlur = 0;
    }

    function drawSpectrum(ctx2d, width, height, frequency, time) {
      if (!frequency || frequency.length === 0) return;
      const bars = 64;
      const barWidth = width / bars;
      for (let i = 0; i < bars; i += 1) {
        const bin = Math.floor(Math.pow(i / bars, 1.6) * (frequency.length - 1));
        const value = frequency[bin] / 255;
        const barHeight = Math.max(2, value * height * 0.9 * viz.reactivity);
        const x = i * barWidth;
        const hue = (viz.hue + i * 3 + time * 30) % 360;
        ctx2d.fillStyle = `hsla(${hue}, 85%, ${45 + value * 25}%, 0.9)`;
        const point = applyWarp(x + barWidth / 2, height - barHeight / 2);
        ctx2d.fillRect(point.x - barWidth / 2, height - barHeight, barWidth * 0.7, barHeight);
      }
    }

    function drawArt(ctx2d, width, height, data) {
      const cx = width / 2;
      const cy = height / 2;
      const { waveform, bass, mid, treble, level, time } = data;
      const baseHue = (viz.hue + time * 12) % 360;

      // Pulsierende, wellenverformte Ringe.
      const rings = 5;
      for (let ring = 0; ring < rings; ring += 1) {
        const hue = (baseHue + ring * 28 + treble * 120) % 360;
        ctx2d.strokeStyle = `hsla(${hue}, 85%, ${55 + ring * 4}%, ${0.75 - ring * 0.1})`;
        ctx2d.lineWidth = 1.5 + (rings - ring) * 0.4;
        ctx2d.shadowColor = `hsla(${hue}, 90%, 60%, 0.7)`;
        ctx2d.shadowBlur = 10 + bass * 30;
        ctx2d.beginPath();
        const segments = 72;
        const baseRadius = 26 + ring * 26 + bass * 90 + Math.sin(time * 1.7 + ring) * 6;
        for (let s = 0; s <= segments; s += 1) {
          const angle = (s / segments) * Math.PI * 2;
          let radius = baseRadius
            + Math.sin(angle * (3 + ring) + time * (1.2 + ring * 0.3)) * (6 + mid * 34)
            + Math.cos(angle * 5 - time * 0.8) * treble * 18;
          if (waveform && waveform.length > 0) {
            const sample = waveform[Math.floor((s / segments) * (waveform.length - 1))];
            radius += ((sample - 128) / 128) * 26 * (0.4 + level);
          }
          const rawX = cx + Math.cos(angle) * radius;
          const rawY = cy + Math.sin(angle) * radius * 0.82;
          const point = applyWarp(rawX, rawY);
          if (s === 0) ctx2d.moveTo(point.x, point.y);
          else ctx2d.lineTo(point.x, point.y);
        }
        ctx2d.closePath();
        ctx2d.stroke();
      }
      ctx2d.shadowBlur = 0;

      // Lissajous-Figur aus dem Pegel.
      ctx2d.strokeStyle = `hsla(${(baseHue + 180) % 360}, 90%, 70%, 0.8)`;
      ctx2d.lineWidth = 1.4;
      ctx2d.beginPath();
      const lissajousRadius = 40 + level * 120;
      for (let s = 0; s <= 120; s += 1) {
        const t = (s / 120) * Math.PI * 2;
        const rawX = cx + Math.sin(3 * t + time * 0.9) * lissajousRadius;
        const rawY = cy + Math.sin(2 * t + time * 1.3) * lissajousRadius * 0.7;
        const point = applyWarp(rawX, rawY);
        if (s === 0) ctx2d.moveTo(point.x, point.y);
        else ctx2d.lineTo(point.x, point.y);
      }
      ctx2d.stroke();

      // Orbitierende Partikel, gespeist aus den Frequenzbaendern.
      const particles = 36;
      for (let i = 0; i < particles; i += 1) {
        const angle = time * (0.4 + (i % 5) * 0.13) + (i / particles) * Math.PI * 2;
        const radius = 60 + ((i * 37) % 130) + bass * 70 + Math.sin(time * 2 + i) * 10;
        const rawX = cx + Math.cos(angle) * radius;
        const rawY = cy + Math.sin(angle) * radius * 0.8;
        const point = applyWarp(rawX, rawY);
        const hue = (baseHue + i * 10 + treble * 150) % 360;
        ctx2d.fillStyle = `hsla(${hue}, 90%, 68%, ${0.35 + mid * 0.5})`;
        ctx2d.beginPath();
        ctx2d.arc(point.x, point.y, 1.5 + (i % 3) + level * 3, 0, Math.PI * 2);
        ctx2d.fill();
      }
    }

    // -------------------------------------------------------------- Render

    function render(nextSnapshot) {
      snapshot = nextSnapshot;
      if (!snapshot) return;
      if (snapshot.structureSignature !== renderedSignature) {
        renderedSignature = snapshot.structureSignature;
        renderRack();
        buildKeyboard();
      } else {
        for (const module of snapshot.modules) {
          updateModuleCard(module);
        }
        updateKeyLabels();
        renderPendingPorts();
      }
      updateMaster();
    }

    function renderTransport(status) {
      const running = Boolean(status && status.running);
      if (elements.transport) {
        elements.transport.textContent = running ? "DAW stoppen" : "DAW starten";
        elements.transport.setAttribute("aria-pressed", String(running));
      }
      if (elements.status) {
        elements.status.value = running
          ? `DAW läuft · ${status.voices || 0} Stimmen · ${status.heldNotes || 0} gehalten`
          : "DAW gestoppt";
      }
      if (elements.tabDaw) {
        elements.tabDaw.value = running ? `${status.voices || 0} Stimmen` : "aus";
      }
      if (document.body) {
        document.body.dataset.dawAudio = running ? "running" : "stopped";
      }
    }

    function buildAddButtons() {
      if (!elements.add) return;
      const buttons = DawModel.MODULE_ORDER.filter((type) => type !== "output").map((type) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "daw-add-button";
        button.dataset.addType = type;
        button.textContent = `+ ${DawModel.MODULE_TYPES[type].label}`;
        button.addEventListener("click", () => emit("onAddModule", type));
        return button;
      });
      elements.add.replaceChildren(...buttons);
    }

    // Init.
    buildAddButtons();
    buildVizModes();
    bindVizControls();
    wireDragging();
    wireZoomAndPan();
    if (elements.masterGain && typeof elements.masterGain.addEventListener === "function") {
      elements.masterGain.addEventListener("input", () => {
        emit("onMasterChange", { gain: Number(elements.masterGain.value) });
      });
    }
    if (elements.transport) {
      elements.transport.addEventListener("click", () => emit("onTransportToggle"));
    }
    if (elements.octaveDown) {
      elements.octaveDown.addEventListener("click", () => {
        if (snapshot) emit("onOctaveChange", snapshot.keyboardOctave - 1);
      });
    }
    if (elements.octaveUp) {
      elements.octaveUp.addEventListener("click", () => {
        if (snapshot) emit("onOctaveChange", snapshot.keyboardOctave + 1);
      });
    }

    return {
      render,
      renderTransport,
      renderVisualization,
      getVizMode: () => vizMode,
      getPendingFrom: () => (pending && pending.from) || null,
      getZoom: () => zoom,
    };
  }

  return { createDawView, VIZ_MODES, CARD_WIDTH, CARD_HEIGHT };
});
