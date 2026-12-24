const assert = require("node:assert/strict");
const test = require("node:test");
const Knob = require("../knob.js");

// Minimales Fake-DOM: reicht fuer knob.js (createElement, append,
// dataset, style.setProperty, setAttribute, addEventListener).
function createFakeDocument() {
  const docListeners = {};
  return {
    docListeners,
    createElement(tagName) {
      return {
        tagName,
        children: [],
        dataset: {},
        attributes: {},
        listeners: {},
        className: "",
        textContent: "",
        style: {
          setProperty(name, value) {
            this[name] = value;
          },
          getPropertyValue(name) {
            return this[name];
          },
        },
        appendChild(child) {
          this.children.push(child);
        },
        append(...children) {
          this.children.push(...children);
        },
        setAttribute(name, value) {
          this.attributes[name] = value;
        },
        addEventListener(name, handler) {
          this.listeners[name] = handler;
        },
        focus() {},
      };
    },
    addEventListener(name, handler) {
      docListeners[name] = handler;
    },
    removeEventListener(name) {
      delete docListeners[name];
    },
  };
}

test("toPosition/fromPosition linear: roundtrip und clamping", () => {
  assert.equal(Knob.toPosition(5, 0, 10, false), 0.5);
  assert.equal(Knob.toPosition(-5, 0, 10, false), 0);
  assert.equal(Knob.toPosition(50, 0, 10, false), 1);
  assert.equal(Knob.fromPosition(0.5, 0, 10, false), 5);
  assert.equal(Knob.fromPosition(2, 0, 10, false), 10);
  assert.equal(Knob.fromPosition(-1, 0, 10, false), 0);
});

test("toPosition/fromPosition logarithmisch: roundtrip", () => {
  const min = 40;
  const max = 16000;
  for (const value of [40, 100, 440, 1000, 8000, 16000]) {
    const position = Knob.toPosition(value, min, max, true);
    assert.ok(Math.abs(Knob.fromPosition(position, min, max, true) - value) < 1e-6, `Roundtrip bei ${value}`);
  }
  // Log-Skala: die Mitte der Position liegt bei der geometrischen Mitte.
  const mid = Knob.fromPosition(0.5, min, max, true);
  assert.ok(Math.abs(mid - Math.sqrt(min * max)) < 1e-6);
});

test("create: Startwert geclampt, ARIA und Anzeige gemalt", () => {
  const doc = createFakeDocument();
  const handle = Knob.create({ document: doc, min: 0, max: 1, step: 0.01, value: 5, label: "Gain" });
  assert.equal(handle.getValue(), 1, "Startwert auf max geclampt");
  assert.equal(handle.element.attributes.role, "slider");
  assert.equal(handle.element.attributes["aria-valuemax"], "1");
  assert.equal(handle.element.attributes["aria-valuenow"], "1");
  assert.equal(handle.element.dataset.knobRoot, "true");
  assert.equal(handle.valueOutput.textContent, "1");
  // Dial traegt Winkel-Variablen fuer die CSS-Anzeige.
  assert.ok(handle.dial.style["--knob-angle"].endsWith("deg"));
  assert.ok(handle.dial.style["--knob-fill"].endsWith("deg"));
});

test("setValue: quantisiert auf Schritt, feuert onChange nur bei Aenderung", () => {
  const doc = createFakeDocument();
  const calls = [];
  const handle = Knob.create({
    document: doc,
    min: 0,
    max: 1,
    step: 0.05,
    value: 0,
    onChange: (value) => calls.push(value),
  });
  handle.setValue(0.33);
  assert.equal(handle.getValue(), 0.35, "auf Schritt gerastert");
  assert.deepEqual(calls, [0.35]);
  handle.setValue(0.35);
  assert.deepEqual(calls, [0.35], "keine Aenderung, kein Event");
  handle.setValue(0.5, { silent: true });
  assert.equal(handle.getValue(), 0.5);
  assert.deepEqual(calls, [0.35], "silent unterdrueckt onChange");
  handle.setValue(99);
  assert.equal(handle.getValue(), 1, "geclampt");
});

test("Doppelklick setzt den Standardwert zurueck", () => {
  const doc = createFakeDocument();
  const handle = Knob.create({ document: doc, min: 0, max: 1, step: 0.01, value: 0.2, defaultValue: 0.8 });
  handle.setValue(0.1);
  handle.element.listeners.dblclick({ preventDefault() {} });
  assert.equal(handle.getValue(), 0.8);
});

test("Tastatur: Pfeile, Home/End, PageUp/PageDown", () => {
  const doc = createFakeDocument();
  const handle = Knob.create({ document: doc, min: 0, max: 1, step: 0.1, value: 0.5 });
  const key = (name) => handle.element.listeners.keydown({ key: name, preventDefault() {} });
  key("ArrowUp");
  assert.equal(handle.getValue(), 0.6);
  key("ArrowDown");
  key("ArrowDown");
  assert.equal(handle.getValue(), 0.4);
  key("Home");
  assert.equal(handle.getValue(), 0);
  key("End");
  assert.equal(handle.getValue(), 1);
  key("PageDown");
  assert.equal(handle.getValue(), 0, "PageDown vom Maximum: 1 - 10*0.1 geclampt auf 0");
  key("PageUp");
  assert.equal(handle.getValue(), 1);
});

test("Mausrad: rauf erhoeht, shift feiner", () => {
  const doc = createFakeDocument();
  const handle = Knob.create({ document: doc, min: 0, max: 1, step: 0.01, value: 0.5 });
  handle.element.listeners.wheel({ deltaY: -100, preventDefault() {} });
  assert.equal(handle.getValue(), 0.55, "ein Rad-Schritt = 5 Steps");
  handle.element.listeners.wheel({ deltaY: 100, shiftKey: true, preventDefault() {} });
  assert.equal(handle.getValue(), 0.54, "Shift = feiner (1 Step)");
});

test("Drag: vertikales Ziehen veraendert den Wert, pointerup beendet", () => {
  const doc = createFakeDocument();
  const handle = Knob.create({ document: doc, min: 0, max: 1, step: 0.001, value: 0.5 });
  handle.element.listeners.pointerdown({ clientY: 200, preventDefault() {} });
  assert.ok(doc.docListeners.pointermove, "document lauscht waehrend des Drags");
  doc.docListeners.pointermove({ clientY: 120 });
  // 80 px von 160 px vollem Range = +0.5
  assert.ok(Math.abs(handle.getValue() - 1) < 1e-9, "nach oben ziehen erhoeht");
  doc.docListeners.pointermove({ clientY: 200 });
  assert.ok(Math.abs(handle.getValue() - 0.5) < 1e-9, "zurueck auf Startwert");
  doc.docListeners.pointerup();
  assert.equal(doc.docListeners.pointermove, undefined, "Listener nach pointerup entfernt");
});

test("Kompatibilitaet: value-Property und input-Listener wie am Range-Input", () => {
  const doc = createFakeDocument();
  const calls = [];
  const handle = Knob.create({
    document: doc,
    min: 0,
    max: 1.5,
    step: 0.01,
    value: 0.85,
    onChange: (value) => calls.push(value),
  });
  const mount = handle.element;
  mount.value = "0.5";
  assert.equal(handle.getValue(), 0.5);
  assert.deepEqual(calls, [0.5]);
  assert.equal(mount.value, "0.5", "Getter liefert String wie ein Input");
  mount.listeners.input();
  assert.deepEqual(calls, [0.5], "input ohne Wert changement feuert nichts");
  mount.value = "2";
  assert.equal(handle.getValue(), 1.5, "Setter clampt");
});

test("Log-Knob: Mausrad veraendert frequenzartig (multiplikativ)", () => {
  const doc = createFakeDocument();
  const handle = Knob.create({
    document: doc,
    min: 40,
    max: 16000,
    step: 1,
    log: true,
    value: 1000,
  });
  const before = handle.getValue();
  handle.element.listeners.wheel({ deltaY: -100, preventDefault() {} });
  const after = handle.getValue();
  assert.ok(after > before, "Rad rauf erhoeht die Frequenz");
  // Ein Rad-Schritt sind 2 % der log-Position: Faktor (16000/40)^0.02.
  const expected = 1000 * Math.pow(16000 / 40, 0.02);
  assert.ok(Math.abs(after - expected) / expected < 0.02, "multiplikativer Schritt");
});
