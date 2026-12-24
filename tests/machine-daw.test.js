const test = require("node:test");
const assert = require("node:assert/strict");
const MachineDaw = require("../machine-daw.js");

test("createDaw liefert das Default-Rack mit sechs Modulen und fuenf Kabeln", () => {
  const daw = MachineDaw.createDaw();
  const snapshot = MachineDaw.getSnapshot(daw);
  assert.equal(snapshot.modules.length, 6);
  assert.deepEqual(snapshot.modules.map((module) => module.type), ["osc", "lfo", "filter", "drive", "delay", "output"]);
  assert.equal(snapshot.connections.length, 5);
  assert.equal(snapshot.master.gain, 0.8);
  assert.equal(snapshot.keyboardOctave, 0);
  const osc = snapshot.modules.find((module) => module.type === "osc");
  assert.equal(osc.outputs, 1);
  assert.equal(osc.inputs, 0);
  assert.equal(osc.params.waveform, "sawtooth");
  const output = snapshot.modules.find((module) => module.type === "output");
  assert.equal(output.inputs, 1);
  assert.equal(output.outputs, 0);
});

test("noteToFrequency, isBlackKey und noteName folgen der MIDI-Logik", () => {
  assert.equal(MachineDaw.noteToFrequency(69), 440);
  assert.ok(Math.abs(MachineDaw.noteToFrequency(60) - 261.626) < 0.01);
  assert.equal(MachineDaw.noteToFrequency(81), 880);
  assert.equal(MachineDaw.isBlackKey(60), false);
  assert.equal(MachineDaw.isBlackKey(61), true);
  assert.equal(MachineDaw.noteName(60), "C4");
  assert.equal(MachineDaw.noteName(61), "C#4");
  assert.equal(MachineDaw.noteName(69), "A4");
});

test("connect validiert Ports, Duplikate und Selbstverbindungen", () => {
  const daw = MachineDaw.createDaw();
  const snapshot = () => MachineDaw.getSnapshot(daw);
  const osc = snapshot().modules.find((module) => module.type === "osc").id;
  const filter = snapshot().modules.find((module) => module.type === "filter").id;
  const output = snapshot().modules.find((module) => module.type === "output").id;

  assert.equal(MachineDaw.connect(daw, osc, osc).ok, false, "keine Selbstverbindung");
  assert.equal(MachineDaw.connect(daw, output, filter).ok, false, "Output hat keinen Ausgang");
  assert.equal(MachineDaw.connect(daw, filter, osc).ok, false, "Osc hat keinen Eingang");
  assert.equal(MachineDaw.connect(daw, osc, filter).ok, false, "Kabel existiert bereits");
  assert.equal(MachineDaw.connect(daw, "mod-x", filter).ok, false, "unbekanntes Modul");

  const drive = snapshot().modules.find((module) => module.type === "drive").id;
  const result = MachineDaw.connect(daw, osc, drive);
  assert.equal(result.ok, true);
  assert.equal(MachineDaw.getSnapshot(daw).connections.length, 6);
});

test("disconnect und disconnectInput entfernen Kabel", () => {
  const daw = MachineDaw.createDaw();
  const filter = MachineDaw.getSnapshot(daw).modules.find((module) => module.type === "filter").id;
  assert.equal(MachineDaw.getSnapshot(daw).connections.length, 5);
  const removed = MachineDaw.disconnectInput(daw, filter);
  assert.equal(removed.ok, true);
  const snapshot = MachineDaw.getSnapshot(daw);
  assert.equal(snapshot.connections.length, 3, "osc->filter und lfo->filter sind weg");
  assert.ok(snapshot.connections.every((connection) => connection.to !== filter));
  assert.equal(MachineDaw.disconnectInput(daw, filter).ok, false, "nichts mehr zu trennen");
});

test("addModule und removeModule pflegen Module und Kabel", () => {
  const daw = MachineDaw.createDaw();
  const added = MachineDaw.addModule(daw, "filter");
  assert.equal(added.ok, true);
  let snapshot = MachineDaw.getSnapshot(daw);
  assert.equal(snapshot.modules.length, 7);
  const newFilter = snapshot.modules[snapshot.modules.length - 1];
  assert.equal(newFilter.type, "filter");

  const connected = MachineDaw.connect(daw, newFilter.id, snapshot.modules.find((m) => m.type === "output").id);
  assert.equal(connected.ok, true);
  assert.equal(MachineDaw.removeModule(daw, newFilter.id).ok, true);
  snapshot = MachineDaw.getSnapshot(daw);
  assert.equal(snapshot.modules.length, 6);
  assert.ok(snapshot.connections.every((connection) => connection.from !== newFilter.id && connection.to !== newFilter.id));

  assert.equal(MachineDaw.addModule(daw, "output").ok, false, "nur ein Output");
  const output = snapshot.modules.find((module) => module.type === "output").id;
  assert.equal(MachineDaw.removeModule(daw, output).ok, false, "Output bleibt");
  assert.equal(MachineDaw.addModule(daw, "gibtsnicht").ok, false);
});

test("addModule respektiert das Modul-Limit", () => {
  const daw = MachineDaw.createDaw();
  for (let index = 0; index < MachineDaw.MAX_MODULES; index += 1) {
    MachineDaw.addModule(daw, "drive");
  }
  const result = MachineDaw.addModule(daw, "drive");
  assert.equal(result.ok, false);
  assert.match(result.reason, /Maximal/);
});

test("setModuleParam clamped Werte und validiert Selects", () => {
  const daw = MachineDaw.createDaw();
  const filter = MachineDaw.getSnapshot(daw).modules.find((module) => module.type === "filter").id;
  assert.equal(MachineDaw.setModuleParam(daw, filter, "frequency", 99999).value, 16000);
  assert.equal(MachineDaw.setModuleParam(daw, filter, "frequency", -5).value, 40);
  assert.equal(MachineDaw.setModuleParam(daw, filter, "type", "lowpass").value, "lowpass");
  assert.equal(MachineDaw.setModuleParam(daw, filter, "type", "quatsch").value, "lowpass", "ungueltig -> Default");
  assert.equal(MachineDaw.setModuleParam(daw, filter, "gibtsnicht", 1).ok, false);
  assert.equal(MachineDaw.setModuleParam(daw, "mod-x", "frequency", 100).ok, false);
});

test("Mischpult: Mute und Solo steuern die effektiven Kanaele", () => {
  const daw = MachineDaw.createDaw();
  const snapshot = () => MachineDaw.getSnapshot(daw);
  const osc = snapshot().modules.find((module) => module.type === "osc");
  const filter = snapshot().modules.find((module) => module.type === "filter");

  assert.equal(osc.effectiveGain, 0.8);
  MachineDaw.setChannel(daw, osc.id, { mute: true });
  assert.equal(MachineDaw.getSnapshot(daw).modules.find((m) => m.id === osc.id).effectiveGain, 0);

  MachineDaw.setChannel(daw, osc.id, { mute: false, solo: true });
  let current = MachineDaw.getSnapshot(daw);
  assert.equal(current.modules.find((m) => m.id === osc.id).effectiveGain, 0.8, "Solo-Kanal bleibt");
  assert.equal(current.modules.find((m) => m.id === filter.id).effectiveGain, 0, "andere werden stumm");

  MachineDaw.setChannel(daw, osc.id, { solo: false, gain: 0.5, pan: 2 });
  current = MachineDaw.getSnapshot(daw);
  const oscNow = current.modules.find((m) => m.id === osc.id);
  assert.equal(oscNow.effectiveGain, 0.5);
  assert.equal(oscNow.channel.pan, 1, "Pan geclampt");
});

test("setMaster und setKeyboardOctave clamppen", () => {
  const daw = MachineDaw.createDaw();
  MachineDaw.setMaster(daw, { gain: 99 });
  assert.equal(MachineDaw.getSnapshot(daw).master.gain, 1.5);
  MachineDaw.setMaster(daw, { gain: -3 });
  assert.equal(MachineDaw.getSnapshot(daw).master.gain, 0);
  MachineDaw.setKeyboardOctave(daw, 9);
  assert.equal(MachineDaw.getSnapshot(daw).keyboardOctave, 2);
  MachineDaw.setKeyboardOctave(daw, -9);
  assert.equal(MachineDaw.getSnapshot(daw).keyboardOctave, -2);
});

test("structureSignature aendert sich nur bei Struktur, nicht bei Parametern", () => {
  const daw = MachineDaw.createDaw();
  const before = MachineDaw.structureSignature(daw);
  const filter = MachineDaw.getSnapshot(daw).modules.find((module) => module.type === "filter").id;
  MachineDaw.setModuleParam(daw, filter, "frequency", 500);
  MachineDaw.setChannel(daw, filter, { gain: 0.3 });
  assert.equal(MachineDaw.structureSignature(daw), before, "Parameter aendern keine Struktur");
  const drive = MachineDaw.getSnapshot(daw).modules.find((module) => module.type === "drive").id;
  const osc = MachineDaw.getSnapshot(daw).modules.find((module) => module.type === "osc").id;
  MachineDaw.connect(daw, osc, drive);
  assert.notEqual(MachineDaw.structureSignature(daw), before);
});

test("makeDriveCurve liefert null bei 0 und eine Kurve bei Drive", () => {
  assert.equal(MachineDaw.makeDriveCurve(0), null);
  const curve = MachineDaw.makeDriveCurve(0.5);
  assert.ok(curve instanceof Float32Array);
  assert.equal(curve.length, 1024);
  assert.ok(Math.abs(curve[1023]) <= 1.0001);
});

test("randomizeParams wuerfelt alle Modul-Parameter innerhalb ihrer Bereiche", () => {
  const daw = MachineDaw.createDaw();
  const before = MachineDaw.getSnapshot(daw);
  // Deterministischer Zufall: abwechselnd Minimum und Maximum.
  let call = 0;
  const random = () => {
    call += 1;
    return call % 2 === 1 ? 0 : 0.999999;
  };
  MachineDaw.randomizeParams(daw, random);
  const after = MachineDaw.getSnapshot(daw);

  for (const module of after.modules) {
    const definition = MachineDaw.MODULE_TYPES[module.type];
    for (const [key, spec] of Object.entries(definition.params)) {
      const value = module.params[key];
      if (spec.kind === "select") {
        assert.ok(spec.options.includes(value), `${module.type}.${key} ist eine gueltige Option`);
      } else {
        assert.ok(value >= spec.min && value <= spec.max, `${module.type}.${key} liegt im Bereich`);
      }
    }
  }

  // Mit Minimum-Wuerfen aendern sich die Defaults garantiert.
  const oscBefore = before.modules.find((module) => module.type === "osc");
  const oscAfter = after.modules.find((module) => module.type === "osc");
  assert.notEqual(oscAfter.params.waveform, oscBefore.params.waveform);
  assert.notEqual(oscAfter.params.octave, oscBefore.params.octave);
});

test("setModulePosition verschiebt Module frei und clamped negative Werte", () => {
  const daw = MachineDaw.createDaw();
  const osc = MachineDaw.getSnapshot(daw).modules.find((module) => module.type === "osc");
  const moved = MachineDaw.setModulePosition(daw, osc.id, 2.5, 1.25);
  assert.equal(moved.ok, true);
  assert.equal(moved.x, 2.5);
  assert.equal(moved.y, 1.25);
  const movedOsc = MachineDaw.getSnapshot(daw).modules.find((module) => module.id === osc.id);
  assert.equal(movedOsc.x, 2.5);
  assert.equal(movedOsc.y, 1.25);

  const clamped = MachineDaw.setModulePosition(daw, osc.id, -3, -1);
  assert.equal(clamped.ok, true);
  assert.equal(clamped.x, 0);
  assert.equal(clamped.y, 0);

  assert.equal(MachineDaw.setModulePosition(daw, "mod-x", 1, 1).ok, false, "unbekanntes Modul");
  assert.equal(MachineDaw.setModulePosition(daw, osc.id, Number.NaN, 1).ok, false, "ungueltige Position");
});

test("rack-presets: extract/apply roundtrip, validierung, nextId-schutz", () => {
  const daw = MachineDaw.createDaw();
  daw.master.gain = 0.5;
  const model = MachineDaw.extractRackModel(daw);

  const target = MachineDaw.createDaw();
  assert.equal(MachineDaw.applyRackModel(target, model).ok, true);
  assert.equal(target.modules.length, daw.modules.length);
  assert.equal(target.connections.length, daw.connections.length);
  assert.equal(target.master.gain, 0.5);
  assert.deepEqual(MachineDaw.extractRackModel(target), model, "roundtrip identisch");

  assert.equal(MachineDaw.applyRackModel(target, null).ok, false);
  assert.equal(MachineDaw.applyRackModel(target, { modules: "unsinn" }).ok, false);

  // nextId muss ueber allen vorhandenen IDs liegen (Kollisionsschutz)
  MachineDaw.applyRackModel(target, { ...model, nextId: 1 });
  assert.ok(target.nextId > 6, `nextId ${target.nextId}`);

  // Verwaiste Kabel werden verworfen
  const dangling = { ...model, connections: [...model.connections, { from: "mod-1", to: "mod-999" }] };
  MachineDaw.applyRackModel(target, dangling);
  assert.equal(target.connections.length, model.connections.length);
});
