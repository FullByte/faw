/*
 * knob.js — Drehregler (Knob) fuer das Störgeist-Sounddesign.
 *
 * Ein runder Regler aus divs (kein SVG noetig): Drehteller mit Zeiger,
 * Bogen-Anzeige ueber CSS-Variablen, WertAnzeige und Label. Bedienung:
 * vertikaler Drag (oben = mehr), Mausrad, Doppelklick = Standardwert,
 * Pfeiltasten/Home/End. Logarithmische Skala fuer Frequenzen.
 *
 * Der Wurzelknoten traegt eine `value`-Property und einen `input`-Listener
 * als Kompatibilitaetsschicht, damit bestehende Slider-Tests und Skripte
 * (el.value = x; el.listeners.input()) weiter funktionieren.
 *
 * UMD: window.Knob im Browser, module.exports unter Node.
 */
(function attachKnob(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.Knob = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createKnobModule() {
  "use strict";

  const ANGLE_MIN = -135;
  const ANGLE_RANGE = 270;
  const DRAG_PIXELS_FULL_RANGE = 160;

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function defaultFormat(value) {
    const rounded = Math.round(value * 100) / 100;
    return String(rounded);
  }

  // Position 0..1 fuer einen Wert; log skaliert frequenzartig.
  function toPosition(value, min, max, log) {
    if (log && min > 0) {
      return Math.log(clamp(value, min, max) / min) / Math.log(max / min);
    }
    return (clamp(value, min, max) - min) / (max - min);
  }

  function fromPosition(position, min, max, log) {
    const t = clamp(position, 0, 1);
    if (log && min > 0) {
      return min * Math.pow(max / min, t);
    }
    return min + t * (max - min);
  }

  function create(options) {
    const opts = options || {};
    const doc = opts.document || (typeof document !== "undefined" ? document : null);
    if (!doc || typeof doc.createElement !== "function") {
      throw new Error("Knob.create braucht ein document.");
    }
    const min = typeof opts.min === "number" ? opts.min : 0;
    const max = typeof opts.max === "number" ? opts.max : 1;
    const step = typeof opts.step === "number" && opts.step > 0 ? opts.step : (max - min) / 100;
    const log = Boolean(opts.log);
    const format = typeof opts.format === "function" ? opts.format : defaultFormat;
    const onChange = typeof opts.onChange === "function" ? opts.onChange : null;
    const label = typeof opts.label === "string" ? opts.label : "";

    let value = clamp(typeof opts.value === "number" ? opts.value : min, min, max);
    const defaultValue = clamp(typeof opts.defaultValue === "number" ? opts.defaultValue : value, min, max);

    const mount = opts.mount || doc.createElement("div");
    // Kein zusaetzlicher Klassenname: der Aufrufer behaelt die Kontrolle
    // ueber className (Bestands-Tests suchen exakte Klassennamen).
    // Gemeinsames Styling laeuft ueber [data-knob-root].
    mount.dataset.knobRoot = "true";
    mount.setAttribute("role", "slider");
    mount.setAttribute("tabindex", "0");
    mount.setAttribute("aria-label", label || "Regler");
    mount.setAttribute("aria-valuemin", String(min));
    mount.setAttribute("aria-valuemax", String(max));

    const dial = doc.createElement("div");
    dial.className = "knob-dial";
    const indicator = doc.createElement("div");
    indicator.className = "knob-indicator";
    dial.append(indicator);
    const valueOutput = doc.createElement("output");
    valueOutput.className = "knob-value";
    const labelSpan = doc.createElement("span");
    labelSpan.className = "knob-label";
    labelSpan.textContent = label;
    mount.append(dial, valueOutput, labelSpan);

    function quantize(raw) {
      const stepped = min + Math.round((raw - min) / step) * step;
      // Floating-Point-Rauschen an der Step-Groesse abschneiden.
      const decimals = Math.max(0, Math.ceil(-Math.log10(step)) + 1);
      return clamp(Number(stepped.toFixed(Math.min(decimals, 6))), min, max);
    }

    function paint() {
      const position = toPosition(value, min, max, log);
      const angle = ANGLE_MIN + ANGLE_RANGE * position;
      if (dial.style && typeof dial.style.setProperty === "function") {
        dial.style.setProperty("--knob-angle", `${angle}deg`);
        dial.style.setProperty("--knob-fill", `${ANGLE_RANGE * position}deg`);
      }
      valueOutput.textContent = format(value);
      mount.setAttribute("aria-valuenow", String(value));
      mount.setAttribute("aria-valuetext", format(value));
    }

    function setValue(raw, options2) {
      const next = quantize(typeof raw === "number" && Number.isFinite(raw) ? raw : value);
      const changed = next !== value;
      value = next;
      // Nur bei echter Aenderung neu malen: render()-Syncs (z. B. der
      // Mixer alle 80 ms) sollen unveraenderte Knobs nicht staendig
      // neu zeichnen. force erzwingt das Malen (z. B. nach Re-Mount).
      if (changed || (options2 && options2.force)) {
        paint();
      }
      if (changed && !(options2 && options2.silent) && onChange) {
        onChange(value);
      }
      return value;
    }

    function getValue() {
      return value;
    }

    // --- Interaktion -------------------------------------------------------
    let dragState = null;

    function onPointerDown(event) {
      if (event && typeof event.preventDefault === "function") {
        event.preventDefault();
      }
      dragState = {
        startY: event && typeof event.clientY === "number" ? event.clientY : 0,
        startValue: value,
      };
      if (doc && typeof doc.addEventListener === "function") {
        doc.addEventListener("pointermove", onPointerMove);
        doc.addEventListener("pointerup", onPointerUp);
      }
      if (mount && typeof mount.focus === "function") {
        mount.focus();
      }
    }

    function onPointerMove(event) {
      if (!dragState) {
        return;
      }
      const y = event && typeof event.clientY === "number" ? event.clientY : dragState.startY;
      const delta = (dragState.startY - y) / DRAG_PIXELS_FULL_RANGE;
      const raw = fromPosition(toPosition(dragState.startValue, min, max, log) + delta, min, max, log);
      setValue(raw);
    }

    function onPointerUp() {
      dragState = null;
      if (doc && typeof doc.removeEventListener === "function") {
        doc.removeEventListener("pointermove", onPointerMove);
        doc.removeEventListener("pointerup", onPointerUp);
      }
    }

    function onWheel(event) {
      if (event && typeof event.preventDefault === "function") {
        event.preventDefault();
      }
      const deltaY = event && typeof event.deltaY === "number" ? event.deltaY : 0;
      if (!deltaY) {
        return;
      }
      const direction = deltaY < 0 ? 1 : -1;
      const fine = event && event.shiftKey;
      if (log && min > 0) {
        // Log-Skala: Position schrittweise, Shift feiner.
        const position = toPosition(value, min, max, log) + direction * (fine ? 0.002 : 0.02);
        setValue(fromPosition(position, min, max, log));
      } else {
        // Linear: ein Rad-Schritt = 5 Steps, mit Shift nur 1 Step.
        setValue(value + direction * step * (fine ? 1 : 5));
      }
    }

    function onDoubleClick(event) {
      if (event && typeof event.preventDefault === "function") {
        event.preventDefault();
      }
      setValue(defaultValue);
    }

    function onKeyDown(event) {
      const key = event && event.key;
      let handled = true;
      if (key === "ArrowUp" || key === "ArrowRight") {
        setValue(value + step);
      } else if (key === "ArrowDown" || key === "ArrowLeft") {
        setValue(value - step);
      } else if (key === "Home") {
        setValue(min);
      } else if (key === "End") {
        setValue(max);
      } else if (key === "PageUp") {
        setValue(value + step * 10);
      } else if (key === "PageDown") {
        setValue(value - step * 10);
      } else {
        handled = false;
      }
      if (handled && event && typeof event.preventDefault === "function") {
        event.preventDefault();
      }
    }

    mount.addEventListener("pointerdown", onPointerDown);
    mount.addEventListener("wheel", onWheel);
    mount.addEventListener("dblclick", onDoubleClick);
    mount.addEventListener("keydown", onKeyDown);

    // Kompatibilitaetsschicht fuer Slider-artige Zugriffe (Tests/Skripte):
    // el.value = x und el.listeners.input() wirken wie am Range-Input.
    try {
      Object.defineProperty(mount, "value", {
        configurable: true,
        get() {
          return String(value);
        },
        set(raw) {
          setValue(Number(raw));
        },
      });
    } catch (error) {
      // DefineProperty nicht moeglich: setValue/getValue bleiben nutzbar.
    }
    mount.addEventListener("input", () => {
      setValue(Number(mount.value));
    });
    mount.setValue = setValue;
    mount.getValue = getValue;

    paint();
    return { element: mount, setValue, getValue, dial, valueOutput };
  }

  return { create, toPosition, fromPosition, ANGLE_MIN, ANGLE_RANGE };
});
