(function attachMachineDaw(root, factory) {
  const api = factory();

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }

  root.MachineDaw = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createMachineDawModule() {
  "use strict";

  // Reines, deterministisches DAW-Modell fuer das Störgeist-Studio:
  // steckbare Module (Oszillator, Filter, Drive, Delay, LFO, Output),
  // Patch-Kabel zwischen den Ports, Mischpult-Kanaele mit Mute/Solo,
  // Synth-Parameter und Noten-Helfer. Alle Werte sind fiktiv.

  const MODULE_TYPES = Object.freeze({
    osc: Object.freeze({
      label: "Oszillator",
      inputs: 0,
      outputs: 1,
      params: Object.freeze({
        waveform: Object.freeze({ kind: "select", options: ["sine", "square", "sawtooth", "triangle"], default: "sawtooth" }),
        octave: Object.freeze({ kind: "number", min: -2, max: 2, step: 1, default: 0 }),
        detune: Object.freeze({ kind: "number", min: -100, max: 100, step: 1, default: 0 }),
        attack: Object.freeze({ kind: "number", min: 0.005, max: 2, step: 0.005, default: 0.01 }),
        release: Object.freeze({ kind: "number", min: 0.05, max: 4, step: 0.05, default: 0.3 }),
        gain: Object.freeze({ kind: "number", min: 0, max: 1, step: 0.01, default: 0.5 }),
      }),
    }),
    filter: Object.freeze({
      label: "Filter",
      inputs: 1,
      outputs: 1,
      params: Object.freeze({
        type: Object.freeze({ kind: "select", options: ["lowpass", "highpass", "bandpass"], default: "lowpass" }),
        frequency: Object.freeze({ kind: "number", min: 40, max: 16000, step: 10, default: 1200 }),
        q: Object.freeze({ kind: "number", min: 0.1, max: 20, step: 0.1, default: 1 }),
      }),
    }),
    drive: Object.freeze({
      label: "Drive",
      inputs: 1,
      outputs: 1,
      params: Object.freeze({
        amount: Object.freeze({ kind: "number", min: 0, max: 1, step: 0.01, default: 0.3 }),
      }),
    }),
    delay: Object.freeze({
      label: "Delay",
      inputs: 1,
      outputs: 1,
      params: Object.freeze({
        time: Object.freeze({ kind: "number", min: 0.02, max: 1.5, step: 0.01, default: 0.25 }),
        feedback: Object.freeze({ kind: "number", min: 0, max: 0.85, step: 0.01, default: 0.35 }),
        mix: Object.freeze({ kind: "number", min: 0, max: 1, step: 0.01, default: 0.4 }),
      }),
    }),
    lfo: Object.freeze({
      label: "LFO",
      inputs: 0,
      outputs: 1,
      params: Object.freeze({
        rate: Object.freeze({ kind: "number", min: 0.05, max: 20, step: 0.05, default: 2 }),
        depth: Object.freeze({ kind: "number", min: 0, max: 1, step: 0.01, default: 0.5 }),
      }),
    }),
    output: Object.freeze({
      label: "Output",
      inputs: 1,
      outputs: 0,
      params: Object.freeze({}),
    }),
  });

  const MODULE_ORDER = Object.freeze(["osc", "filter", "drive", "delay", "lfo", "output"]);

  // Computertastatur: zwei Oktaven ab C4 (MIDI 60), wie ein Tracker-Layout.
  const KEY_MAP = Object.freeze({
    a: 60, w: 61, s: 62, e: 63, d: 64, f: 65, t: 66,
    g: 67, z: 68, h: 69, u: 70, j: 71, k: 72, o: 73,
    l: 74, p: 75, ";": 76,
  });

  const KEYBOARD_LOW = 48; // C3
  const KEYBOARD_HIGH = 84; // C6
  const MAX_MODULES = 12;
  const CURVE_SAMPLES = 1024;

  function clamp(value, minimum, maximum) {
    return Math.min(maximum, Math.max(minimum, value));
  }

  function round(value, digits) {
    const factor = 10 ** digits;
    return Math.round(value * factor) / factor;
  }

  function noteToFrequency(midi) {
    return 440 * 2 ** ((midi - 69) / 12);
  }

  function isBlackKey(midi) {
    const semitone = ((midi % 12) + 12) % 12;
    return [1, 3, 6, 8, 10].includes(semitone);
  }

  function noteName(midi) {
    const names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
    const semitone = ((midi % 12) + 12) % 12;
    return `${names[semitone]}${Math.floor(midi / 12) - 1}`;
  }

  function defaultParams(type) {
    const definition = MODULE_TYPES[type];
    const params = {};
    for (const [key, spec] of Object.entries(definition.params)) {
      params[key] = spec.default;
    }
    return params;
  }

  function normalizeParam(type, key, value) {
    const spec = MODULE_TYPES[type] && MODULE_TYPES[type].params[key];
    if (!spec) {
      return undefined;
    }
    if (spec.kind === "select") {
      return spec.options.includes(value) ? value : spec.default;
    }
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) {
      return spec.default;
    }
    return clamp(numeric, spec.min, spec.max);
  }

  function defaultChannel() {
    return { gain: 0.8, pan: 0, mute: false, solo: false };
  }

  function normalizeChannel(channel) {
    const source = channel || {};
    return {
      gain: clamp(Number.isFinite(Number(source.gain)) ? Number(source.gain) : 0.8, 0, 1.5),
      pan: clamp(Number.isFinite(Number(source.pan)) ? Number(source.pan) : 0, -1, 1),
      mute: Boolean(source.mute),
      solo: Boolean(source.solo),
    };
  }

  let nextModuleNumber = 1;

  function createModule(type, x, y) {
    const definition = MODULE_TYPES[type];
    if (!definition) {
      return null;
    }
    const id = `mod-${nextModuleNumber}`;
    nextModuleNumber += 1;
    return {
      id,
      type,
      label: `${definition.label} ${nextModuleNumber - 1}`,
      x,
      y,
      params: defaultParams(type),
      channel: defaultChannel(),
    };
  }

  function createDaw() {
    nextModuleNumber = 1;
    const daw = {
      modules: [],
      connections: [],
      master: { gain: 0.8 },
      keyboardOctave: 0,
      nextId: 1,
    };
    // Default-Rack: Osc -> Filter -> Drive -> Delay -> Output, LFO moduliert das Filter.
    const layout = [
      ["osc", 0, 0],
      ["lfo", 0, 1],
      ["filter", 1, 0],
      ["drive", 2, 0],
      ["delay", 3, 0],
      ["output", 4, 0],
    ];
    for (const [type, x, y] of layout) {
      const module = createModule(type, x, y);
      module.id = `mod-${daw.nextId}`;
      module.label = `${MODULE_TYPES[type].label} ${daw.nextId}`;
      daw.nextId += 1;
      daw.modules.push(module);
    }
    const byType = (type) => daw.modules.find((module) => module.type === type).id;
    daw.connections.push(
      { from: byType("osc"), to: byType("filter") },
      { from: byType("filter"), to: byType("drive") },
      { from: byType("drive"), to: byType("delay") },
      { from: byType("delay"), to: byType("output") },
      { from: byType("lfo"), to: byType("filter") },
    );
    return daw;
  }

  function findModule(daw, id) {
    return daw.modules.find((module) => module.id === id) || null;
  }

  function portCount(type, direction) {
    const definition = MODULE_TYPES[type];
    if (!definition) {
      return 0;
    }
    return direction === "in" ? definition.inputs : definition.outputs;
  }

  function hasConnection(daw, from, to) {
    return daw.connections.some((connection) => connection.from === from && connection.to === to);
  }

  function connect(daw, from, to) {
    const source = findModule(daw, from);
    const target = findModule(daw, to);
    if (!source || !target) {
      return { ok: false, reason: "Unbekanntes Modul." };
    }
    if (from === to) {
      return { ok: false, reason: "Modul kann nicht mit sich selbst verbunden werden." };
    }
    if (portCount(source.type, "out") < 1) {
      return { ok: false, reason: `${source.label} hat keinen Ausgang.` };
    }
    if (portCount(target.type, "in") < 1) {
      return { ok: false, reason: `${target.label} hat keinen Eingang.` };
    }
    if (hasConnection(daw, from, to)) {
      return { ok: false, reason: "Kabel existiert bereits." };
    }
    daw.connections.push({ from, to });
    return { ok: true };
  }

  function disconnect(daw, from, to) {
    const before = daw.connections.length;
    daw.connections = daw.connections.filter(
      (connection) => !(connection.from === from && connection.to === to),
    );
    return { ok: daw.connections.length < before };
  }

  function disconnectInput(daw, to) {
    const before = daw.connections.length;
    daw.connections = daw.connections.filter((connection) => connection.to !== to);
    return { ok: daw.connections.length < before };
  }

  function addModule(daw, type) {
    if (!MODULE_TYPES[type]) {
      return { ok: false, reason: "Unbekannter Modultyp." };
    }
    if (daw.modules.length >= MAX_MODULES) {
      return { ok: false, reason: `Maximal ${MAX_MODULES} Module.` };
    }
    if (type === "output" && daw.modules.some((module) => module.type === "output")) {
      return { ok: false, reason: "Es gibt bereits einen Output." };
    }
    const module = createModule(type, daw.modules.length % 6, Math.floor(daw.modules.length / 6));
    module.id = `mod-${daw.nextId}`;
    module.label = `${MODULE_TYPES[type].label} ${daw.nextId}`;
    daw.nextId += 1;
    daw.modules.push(module);
    return { ok: true, id: module.id };
  }

  function removeModule(daw, id) {
    const module = findModule(daw, id);
    if (!module) {
      return { ok: false, reason: "Unbekanntes Modul." };
    }
    if (module.type === "output") {
      return { ok: false, reason: "Der Output bleibt immer bestehen." };
    }
    daw.modules = daw.modules.filter((candidate) => candidate.id !== id);
    daw.connections = daw.connections.filter(
      (connection) => connection.from !== id && connection.to !== id,
    );
    return { ok: true };
  }

  // Position im Rack (Grid-Einheiten, float erlaubt) — fuer Drag & Drop.
  function setModulePosition(daw, id, x, y) {
    const module = findModule(daw, id);
    if (!module) {
      return { ok: false, reason: "Unbekanntes Modul." };
    }
    const nextX = Number(x);
    const nextY = Number(y);
    if (!Number.isFinite(nextX) || !Number.isFinite(nextY)) {
      return { ok: false, reason: "Ungueltige Position." };
    }
    module.x = round(Math.max(0, nextX), 3);
    module.y = round(Math.max(0, nextY), 3);
    return { ok: true, x: module.x, y: module.y };
  }

  function setModuleParam(daw, id, key, value) {
    const module = findModule(daw, id);
    if (!module) {
      return { ok: false, reason: "Unbekanntes Modul." };
    }
    const normalized = normalizeParam(module.type, key, value);
    if (normalized === undefined) {
      return { ok: false, reason: "Unbekannter Parameter." };
    }
    module.params[key] = normalized;
    return { ok: true, value: normalized };
  }

  // Spielt mit dem Störgeist-Workflow zusammen: Randomize würfelt alle
  // Modul-Parameter innerhalb ihrer erlaubten Bereiche neu aus.
  function randomizeParams(daw, random = Math.random) {
    for (const module of daw.modules) {
      const definition = MODULE_TYPES[module.type];
      for (const [key, spec] of Object.entries(definition.params)) {
        let value;
        if (spec.kind === "select") {
          value = spec.options[Math.floor(random() * spec.options.length) % spec.options.length];
        } else {
          const raw = spec.min + random() * (spec.max - spec.min);
          value = Math.round(raw / spec.step) * spec.step;
        }
        setModuleParam(daw, module.id, key, value);
      }
    }
    return daw;
  }

  function setChannel(daw, id, patch) {
    const module = findModule(daw, id);
    if (!module) {
      return { ok: false, reason: "Unbekanntes Modul." };
    }
    module.channel = normalizeChannel({ ...module.channel, ...patch });
    return { ok: true };
  }

  function setMaster(daw, patch) {
    const gain = Number(patch && patch.gain);
    if (Number.isFinite(gain)) {
      daw.master.gain = clamp(gain, 0, 1.5);
    }
    return { ok: true };
  }

  function setKeyboardOctave(daw, octave) {
    daw.keyboardOctave = clamp(Math.round(Number(octave) || 0), -2, 2);
    return { ok: true };
  }

  // Effektiver Kanal-Verstaerkungsfaktor unter Beruecksichtigung von Mute/Solo.
  function effectiveChannelGain(daw, module) {
    const anySolo = daw.modules.some((candidate) => candidate.channel.solo);
    if (module.channel.mute) {
      return 0;
    }
    if (anySolo && !module.channel.solo) {
      return 0;
    }
    return module.channel.gain;
  }

  // Struktur-Signatur: aendert sich nur bei Modulen/Kabeln (fuer Graph-Rebuilds).
  function structureSignature(daw) {
    const modules = daw.modules.map((module) => `${module.id}:${module.type}@${module.x},${module.y}`).join(",");
    const connections = daw.connections
      .map((connection) => `${connection.from}>${connection.to}`)
      .sort()
      .join(",");
    return `${modules}|${connections}`;
  }

  function getSnapshot(daw) {
    return {
      modules: daw.modules.map((module) => ({
        id: module.id,
        type: module.type,
        label: module.label,
        x: module.x,
        y: module.y,
        params: { ...module.params },
        channel: { ...module.channel },
        effectiveGain: round(effectiveChannelGain(daw, module), 3),
        inputs: portCount(module.type, "in"),
        outputs: portCount(module.type, "out"),
      })),
      connections: daw.connections.map((connection) => ({ ...connection })),
      master: { ...daw.master },
      keyboardOctave: daw.keyboardOctave,
      structureSignature: structureSignature(daw),
    };
  }

  // Delay-Feedback-Kurve wie im Störgeist, damit Drive und Delay konsistent klingen.
  function makeDriveCurve(amount) {
    if (!(amount > 0)) {
      return null;
    }
    const k = amount * 100;
    const curve = new Float32Array(CURVE_SAMPLES);
    for (let index = 0; index < CURVE_SAMPLES; index += 1) {
      const x = (index * 2) / (CURVE_SAMPLES - 1) - 1;
      curve[index] = ((1 + k) * x) / (1 + k * Math.abs(x));
    }
    return curve;
  }

  // Rack-Modell fuer Sound-Presets: tiefe Kopie aller klingenden Teile
  // (Module mit Parametern und Kanaelen, Kabel, Master, Oktave).
  function extractRackModel(daw) {
    return JSON.parse(JSON.stringify({
      modules: daw.modules,
      connections: daw.connections,
      master: daw.master,
      keyboardOctave: daw.keyboardOctave,
      nextId: daw.nextId,
    }));
  }

  // Preset auf ein Rack anwenden (mutiert daw). Validiert grob und
  // verwirft ungueltige Module/Kabel; nextId wird ueber alle vorhandenen
  // IDs hinausgesetzt, damit neue Module nicht kollidieren.
  function applyRackModel(daw, model) {
    if (!model || !Array.isArray(model.modules) || !Array.isArray(model.connections)) {
      return { ok: false, reason: "Ungueltiges Preset." };
    }
    const modules = model.modules
      .filter((module) => module && typeof module.id === "string" && MODULE_TYPES[module.type])
      .map((module) => JSON.parse(JSON.stringify(module)));
    const ids = new Set(modules.map((module) => module.id));
    const connections = model.connections
      .filter((connection) => connection && ids.has(connection.from) && ids.has(connection.to))
      .map((connection) => ({ from: connection.from, to: connection.to }));
    daw.modules = modules.slice(0, MAX_MODULES);
    daw.connections = connections;
    daw.master = { gain: clamp(Number(model.master && model.master.gain) || 0.8, 0, 1.5) };
    daw.keyboardOctave = clamp(Math.round(Number(model.keyboardOctave) || 0), -2, 2);
    let maxId = 0;
    for (const module of daw.modules) {
      const match = /^mod-(\d+)$/.exec(module.id);
      if (match) {
        maxId = Math.max(maxId, Number(match[1]));
      }
    }
    daw.nextId = Math.max(Math.round(Number(model.nextId) || 1), maxId + 1);
    return { ok: true };
  }

  return {
    MODULE_TYPES,
    MODULE_ORDER,
    KEY_MAP,
    KEYBOARD_LOW,
    KEYBOARD_HIGH,
    MAX_MODULES,
    noteToFrequency,
    isBlackKey,
    noteName,
    createDaw,
    extractRackModel,
    applyRackModel,
    getSnapshot,
    findModule,
    connect,
    disconnect,
    disconnectInput,
    addModule,
    removeModule,
    setModuleParam,
    setModulePosition,
    randomizeParams,
    setChannel,
    setMaster,
    setKeyboardOctave,
    effectiveChannelGain,
    structureSignature,
    makeDriveCurve,
  };
});
