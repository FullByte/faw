/* global window, document, module, require */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./mixer.js"), require("./knob.js"));
  } else {
    root.MixerView = factory(root.MixerGame, root.Knob);
  }
})(typeof self !== "undefined" ? self : this, function (MixerGame, Knob) {
  "use strict";

  var FILTER_TYPE_LABELS = {
    lowpass: "Tiefpass",
    highpass: "Hochpass",
    bandpass: "Bandpass"
  };

  function formatHz(value) {
    if (value >= 1000) {
      return (value / 1000).toFixed(1).replace(".", ",") + " kHz";
    }
    return Math.round(value) + " Hz";
  }

  function formatSeconds(value) {
    if (value < 1) {
      return Math.round(value * 1000) + " ms";
    }
    return value.toFixed(2).replace(".", ",") + " s";
  }

  function formatQ(value) {
    return value.toFixed(1).replace(".", ",");
  }

  function formatPercent(value) {
    return Math.round(value * 100) + " %";
  }

  function formatSize(value) {
    return value.toFixed(1).replace(".", ",") + " s";
  }

  function createView(options) {
    var opts = options || {};
    var doc = opts.document || (typeof document !== "undefined" ? document : null);
    var knobFactory = opts.Knob || Knob;
    var container = typeof opts.container === "string" ? doc.querySelector(opts.container) : (opts.container || doc.querySelector("#mixer-channels"));
    var masterContainer = typeof opts.masterContainer === "string" ? doc.querySelector(opts.masterContainer) : (opts.masterContainer || doc.querySelector("#mixer-master"));
    var statusElement = typeof opts.statusElement === "string" ? doc.querySelector(opts.statusElement) : (opts.statusElement || doc.querySelector("#mixer-status"));
    var onChannelGain = opts.onChannelGain || function () {};
    var onChannelPan = opts.onChannelPan || function () {};
    var onChannelEq = opts.onChannelEq || function () {};
    var onToggleMute = opts.onToggleMute || function () {};
    var onToggleSolo = opts.onToggleSolo || function () {};
    var onMasterGain = opts.onMasterGain || function () {};
    var onMasterEq = opts.onMasterEq || function () {};
    var onChannelFilter = opts.onChannelFilter || function () {};
    var onChannelDrive = opts.onChannelDrive || function () {};
    var onChannelDelay = opts.onChannelDelay || function () {};
    var onChannelReverb = opts.onChannelReverb || function () {};
    var onChannelReverbSend = opts.onChannelReverbSend || function () {};
    var onMasterReverbReturn = opts.onMasterReverbReturn || function () {};
    var onMasterReverbSize = opts.onMasterReverbSize || function () {};

    var parts = { channels: {}, master: null };

    function buildMeter() {
      var meter = doc.createElement("div");
      meter.className = "mixer-meter";
      var fill = doc.createElement("div");
      fill.className = "mixer-meter-fill";
      meter.appendChild(fill);
      return { meter: meter, fill: fill };
    }

    function makeKnob(config) {
      // config: { className, dataset, label, min, max, step, value, defaultValue, log, format, onChange, ariaLabel }
      var mount = doc.createElement("div");
      mount.className = config.className;
      Object.keys(config.dataset || {}).forEach(function (key) {
        mount.dataset[key] = config.dataset[key];
      });
      var handle = knobFactory.create({
        document: doc,
        mount: mount,
        label: config.label,
        min: config.min,
        max: config.max,
        step: config.step,
        value: config.value,
        defaultValue: config.defaultValue,
        log: config.log,
        format: config.format,
        ariaLabel: config.ariaLabel,
        onChange: config.onChange
      });
      return handle;
    }

    // Schlichter Range-Input (Fader/Slider) mit knob-kompatiblem Adapter,
    // damit render() fuer alle Regler-Typen uniform setValue() aufrufen kann.
    // Gain liegt als echter Fader vor (Lautstaerke gehoert aufs Pult-Fader),
    // Pan/Mix/Send als horizontale Slider ("Wie-viel"-Regler); nur
    // soundformende Parameter (EQ, Filter, Drive, Zeiten, Raum) bleiben Knobs.
    function makeRangeInput(config) {
      var input = doc.createElement("input");
      input.setAttribute("type", "range");
      input.setAttribute("min", String(config.min));
      input.setAttribute("max", String(config.max));
      input.setAttribute("step", String(config.step));
      input.className = config.className;
      Object.keys(config.dataset || {}).forEach(function (key) {
        input.dataset[key] = config.dataset[key];
      });
      input.value = String(config.value);
      input.setAttribute("aria-label", config.ariaLabel);
      if (config.orient) {
        input.setAttribute("orient", config.orient);
      }
      var listener = function () {
        config.onChange(Number(input.value));
      };
      if (typeof input.addEventListener === "function") {
        input.addEventListener("input", listener);
      }
      input.listeners = input.listeners || {};
      input.listeners.input = listener;
      return {
        element: input,
        input: input,
        setValue: function (value) {
          input.value = String(value);
        }
      };
    }

    // Beschrifteter Slider fuer den FX-Bereich (Label ueber dem Regler).
    function makeSlider(config) {
      var wrap = doc.createElement("div");
      wrap.className = "mixer-slider";
      var label = doc.createElement("span");
      label.className = "mixer-slider-label";
      label.textContent = config.label;
      var handle = makeRangeInput({
        className: "mixer-slider-input",
        dataset: config.dataset,
        min: config.min,
        max: config.max,
        step: config.step,
        value: config.value,
        ariaLabel: config.ariaLabel,
        onChange: config.onChange
      });
      wrap.appendChild(label);
      wrap.appendChild(handle.element);
      return {
        element: wrap,
        input: handle.input,
        setValue: handle.setValue
      };
    }

    function buildEqRow(channelId, eq, isMaster) {
      var row = doc.createElement("div");
      row.className = "mixer-eq";
      var inputs = {};
      var handles = {};
      ["low", "mid", "high"].forEach(function (band) {
        var cell = doc.createElement("div");
        cell.className = "mixer-eq-cell";
        var label = doc.createElement("span");
        label.className = "mixer-eq-label";
        label.textContent = band.toUpperCase();
        var onChange = function (value) {
          if (isMaster) {
            onMasterEq(band, value);
          } else {
            onChannelEq(channelId, band, value);
          }
        };
        var handle = makeKnob({
          className: "mixer-eq-input",
          dataset: { band: band, knob: "eq" },
          label: "",
          min: MixerGame.EQ_MIN,
          max: MixerGame.EQ_MAX,
          step: MixerGame.EQ_STEP,
          value: eq[band],
          defaultValue: 0,
          format: MixerGame.formatEq,
          ariaLabel: (isMaster ? "Master" : channelId) + " EQ " + band,
          onChange: onChange
        });
        cell.appendChild(label);
        cell.appendChild(handle.element);
        row.appendChild(cell);
        inputs[band] = handle.element;
        handles[band] = handle;
      });
      return { row: row, inputs: inputs, handles: handles };
    }

    function buildFilterRow(channelId, filter) {
      var row = doc.createElement("div");
      row.className = "mixer-fx-row";

      var select = doc.createElement("select");
      select.className = "mixer-filter-type";
      select.dataset.fx = "filter-type";
      Object.keys(FILTER_TYPE_LABELS).forEach(function (type) {
        var option = doc.createElement("option");
        option.value = type;
        option.textContent = FILTER_TYPE_LABELS[type];
        select.appendChild(option);
      });
      select.value = filter.type;
      var listener = function () {
        onChannelFilter(channelId, { type: select.value });
      };
      if (typeof select.addEventListener === "function") {
        select.addEventListener("change", listener);
      }
      select.listeners = select.listeners || {};
      select.listeners.change = listener;
      row.appendChild(select);

      var cutoff = makeKnob({
        className: "mixer-knob",
        dataset: { knob: "cutoff" },
        label: "Cutoff",
        min: MixerGame.CUTOFF_MIN,
        max: MixerGame.CUTOFF_MAX,
        step: 1,
        value: filter.cutoff,
        defaultValue: MixerGame.CUTOFF_DEFAULT,
        log: true,
        format: formatHz,
        ariaLabel: channelId + " Filter Cutoff",
        onChange: function (value) {
          onChannelFilter(channelId, { cutoff: value });
        }
      });
      row.appendChild(cutoff.element);

      var resonance = makeKnob({
        className: "mixer-knob",
        dataset: { knob: "resonance" },
        label: "Reso",
        min: MixerGame.RESONANCE_MIN,
        max: MixerGame.RESONANCE_MAX,
        step: 0.1,
        value: filter.resonance,
        defaultValue: MixerGame.RESONANCE_DEFAULT,
        log: true,
        format: formatQ,
        ariaLabel: channelId + " Filter Resonanz",
        onChange: function (value) {
          onChannelFilter(channelId, { resonance: value });
        }
      });
      row.appendChild(resonance.element);

      return { row: row, select: select, cutoff: cutoff, resonance: resonance };
    }

    function buildChannelStrip(channel) {
      var strip = doc.createElement("div");
      strip.className = "mixer-strip";
      strip.dataset.channel = channel.id;

      var label = doc.createElement("span");
      label.className = "mixer-strip-label";
      label.textContent = channel.label;
      strip.appendChild(label);

      var meterParts = buildMeter();
      strip.appendChild(meterParts.meter);

      var gain = makeRangeInput({
        className: "mixer-fader",
        dataset: { knob: "gain" },
        min: MixerGame.GAIN_MIN,
        max: MixerGame.GAIN_MAX,
        step: MixerGame.GAIN_STEP,
        value: channel.gain,
        orient: "vertical",
        ariaLabel: channel.label + " Lautstaerke",
        onChange: function (value) {
          onChannelGain(channel.id, value);
        }
      });
      strip.appendChild(gain.element);

      var eqParts = buildEqRow(channel.id, channel.eq, false);
      strip.appendChild(eqParts.row);

      var pan = makeRangeInput({
        className: "mixer-pan",
        dataset: { knob: "pan" },
        min: MixerGame.PAN_MIN,
        max: MixerGame.PAN_MAX,
        step: MixerGame.PAN_STEP,
        value: channel.pan,
        ariaLabel: channel.label + " Panorama",
        onChange: function (value) {
          onChannelPan(channel.id, value);
        }
      });
      strip.appendChild(pan.element);

      var fx = doc.createElement("div");
      fx.className = "mixer-fx";

      var filterParts = buildFilterRow(channel.id, channel.filter);
      fx.appendChild(filterParts.row);

      var drive = makeKnob({
        className: "mixer-knob",
        dataset: { knob: "drive" },
        label: "Drive",
        min: 0,
        max: MixerGame.DRIVE_MAX,
        step: 0.01,
        value: channel.drive,
        defaultValue: 0,
        format: formatPercent,
        ariaLabel: channel.label + " Drive",
        onChange: function (value) {
          onChannelDrive(channel.id, value);
        }
      });
      fx.appendChild(drive.element);

      var delayTime = makeKnob({
        className: "mixer-knob",
        dataset: { knob: "delay-time" },
        label: "Delay",
        min: MixerGame.DELAY_TIME_MIN,
        max: MixerGame.DELAY_TIME_MAX,
        step: 0.01,
        value: channel.delay.time,
        defaultValue: MixerGame.DELAY_TIME_DEFAULT,
        format: formatSeconds,
        ariaLabel: channel.label + " Delay Zeit",
        onChange: function (value) {
          onChannelDelay(channel.id, { time: value });
        }
      });
      fx.appendChild(delayTime.element);

      var delayFeedback = makeKnob({
        className: "mixer-knob",
        dataset: { knob: "delay-feedback" },
        label: "Feedback",
        min: MixerGame.DELAY_FEEDBACK_MIN,
        max: MixerGame.DELAY_FEEDBACK_MAX,
        step: 0.01,
        value: channel.delay.feedback,
        defaultValue: MixerGame.DELAY_FEEDBACK_DEFAULT,
        format: formatPercent,
        ariaLabel: channel.label + " Delay Feedback",
        onChange: function (value) {
          onChannelDelay(channel.id, { feedback: value });
        }
      });
      fx.appendChild(delayFeedback.element);

      var delayMix = makeSlider({
        dataset: { knob: "delay-mix" },
        label: "D-Mix",
        min: 0,
        max: 1,
        step: 0.01,
        value: channel.delay.mix,
        ariaLabel: channel.label + " Delay Mix",
        onChange: function (value) {
          onChannelDelay(channel.id, { mix: value });
        }
      });
      fx.appendChild(delayMix.element);

      var reverbSize = makeKnob({
        className: "mixer-knob",
        dataset: { knob: "reverb-size" },
        label: "Raum",
        min: MixerGame.REVERB_SIZE_MIN,
        max: MixerGame.REVERB_SIZE_MAX,
        step: 0.1,
        value: channel.reverb.size,
        defaultValue: MixerGame.REVERB_SIZE_DEFAULT,
        format: formatSize,
        ariaLabel: channel.label + " Reverb Groesse",
        onChange: function (value) {
          onChannelReverb(channel.id, { size: value });
        }
      });
      fx.appendChild(reverbSize.element);

      var reverbMix = makeSlider({
        dataset: { knob: "reverb-mix" },
        label: "R-Mix",
        min: 0,
        max: 1,
        step: 0.01,
        value: channel.reverb.mix,
        ariaLabel: channel.label + " Reverb Mix",
        onChange: function (value) {
          onChannelReverb(channel.id, { mix: value });
        }
      });
      fx.appendChild(reverbMix.element);

      // Send auf den geteilten Reverb-Bus (Return liegt am Master).
      var reverbSend = makeSlider({
        dataset: { knob: "reverb-send" },
        label: "Send",
        min: 0,
        max: MixerGame.REVERB_SEND_MAX,
        step: 0.01,
        value: channel.reverbSend,
        ariaLabel: channel.label + " Reverb Send",
        onChange: function (value) {
          onChannelReverbSend(channel.id, value);
        }
      });
      fx.appendChild(reverbSend.element);

      strip.appendChild(fx);

      var buttons = doc.createElement("div");
      buttons.className = "mixer-buttons";
      var mute = doc.createElement("button");
      mute.type = "button";
      mute.className = "mixer-mute";
      mute.textContent = "Mute";
      mute.dataset.action = "mute";
      var solo = doc.createElement("button");
      solo.type = "button";
      solo.className = "mixer-solo";
      solo.textContent = "Solo";
      solo.dataset.action = "solo";
      var muteListener = function () {
        onToggleMute(channel.id);
      };
      var soloListener = function () {
        onToggleSolo(channel.id);
      };
      if (typeof mute.addEventListener === "function") {
        mute.addEventListener("click", muteListener);
        solo.addEventListener("click", soloListener);
      }
      mute.listeners = mute.listeners || {};
      solo.listeners = solo.listeners || {};
      mute.listeners.click = muteListener;
      solo.listeners.click = soloListener;
      buttons.appendChild(mute);
      buttons.appendChild(solo);
      strip.appendChild(buttons);

      var value = doc.createElement("output");
      value.className = "mixer-value";
      strip.appendChild(value);

      return {
        strip: strip,
        meterFill: meterParts.fill,
        gain: gain,
        eq: eqParts,
        pan: pan,
        filterType: filterParts.select,
        cutoff: filterParts.cutoff,
        resonance: filterParts.resonance,
        drive: drive,
        delayTime: delayTime,
        delayFeedback: delayFeedback,
        delayMix: delayMix,
        reverbSize: reverbSize,
        reverbMix: reverbMix,
        reverbSend: reverbSend,
        muteButton: mute,
        soloButton: solo,
        value: value
      };
    }

    function buildMasterStrip() {
      var strip = doc.createElement("div");
      strip.className = "mixer-strip mixer-strip-master";
      var label = doc.createElement("span");
      label.className = "mixer-strip-label";
      label.textContent = "Master";
      strip.appendChild(label);

      // Eigener Pegelmesser neben dem Master-Fader (fuellt die volle Hoehe).
      var meterParts = buildMeter();
      strip.appendChild(meterParts.meter);

      var gain = makeRangeInput({
        className: "mixer-fader",
        dataset: { knob: "gain" },
        min: MixerGame.GAIN_MIN,
        max: MixerGame.GAIN_MAX,
        step: MixerGame.GAIN_STEP,
        value: MixerGame.DEFAULT_GAIN,
        orient: "vertical",
        ariaLabel: "Master Lautstaerke",
        onChange: function (value) {
          onMasterGain(value);
        }
      });
      strip.appendChild(gain.element);

      var eqParts = buildEqRow(null, { low: 0, mid: 0, high: 0 }, true);
      strip.appendChild(eqParts.row);

      // Return und Raumgroesse des geteilten Reverb-Bus.
      var fx = doc.createElement("div");
      fx.className = "mixer-fx";
      var reverbReturn = makeSlider({
        dataset: { knob: "reverb-return" },
        label: "Return",
        min: 0,
        max: 1.5,
        step: 0.01,
        value: MixerGame.MASTER_REVERB_RETURN_DEFAULT,
        ariaLabel: "Master Reverb Return",
        onChange: function (value) {
          onMasterReverbReturn(value);
        }
      });
      fx.appendChild(reverbReturn.element);
      var reverbSize = makeKnob({
        className: "mixer-knob",
        dataset: { knob: "reverb-size" },
        label: "Raum",
        min: MixerGame.REVERB_SIZE_MIN,
        max: MixerGame.REVERB_SIZE_MAX,
        step: 0.1,
        value: MixerGame.MASTER_REVERB_SIZE_DEFAULT,
        defaultValue: MixerGame.MASTER_REVERB_SIZE_DEFAULT,
        format: formatSize,
        ariaLabel: "Master Reverb Raumgroesse",
        onChange: function (value) {
          onMasterReverbSize(value);
        }
      });
      fx.appendChild(reverbSize.element);
      strip.appendChild(fx);

      return { strip: strip, meterFill: meterParts.fill, gain: gain, eq: eqParts, reverbReturn: reverbReturn, reverbSize: reverbSize };
    }

    function mount() {
      if (!container) {
        return;
      }
      if (typeof container.replaceChildren === "function") {
        container.replaceChildren();
      } else {
        container.innerHTML = "";
      }
      parts.channels = {};
      MixerGame.CHANNELS.forEach(function (channel, index) {
        var built = buildChannelStrip(MixerGame.normalizeChannel(channel, index));
        parts.channels[channel.id] = built;
        container.appendChild(built.strip);
      });
      if (masterContainer) {
        if (typeof masterContainer.replaceChildren === "function") {
          masterContainer.replaceChildren();
        } else {
          masterContainer.innerHTML = "";
        }
        parts.master = buildMasterStrip();
        masterContainer.appendChild(parts.master.strip);
      }
    }

    // Direkt beim Erzeugen mounten: app.js ruft mount() nicht separat auf.
    mount();

    function render(mixer, levels) {
      var state = mixer;
      if (!state) {
        return;
      }
      var safeLevels = levels || {};
      // state.channels ist ein Array; fuer den Zugriff ueber die Kanal-ID
      // wird eine Lookup-Map gebaut.
      var byId = {};
      (state.channels || []).forEach(function (channelState) {
        byId[channelState.id] = channelState;
      });
      MixerGame.CHANNELS.forEach(function (channel) {
        var channelState = byId[channel.id];
        var channelParts = parts.channels[channel.id];
        if (!channelState || !channelParts) {
          return;
        }
        var level = typeof safeLevels[channel.id] === "number" ? safeLevels[channel.id] : 0;
        // Vertikaler Meter fuellt von unten: Hoehe statt Breite setzen.
        channelParts.meterFill.style.height = Math.round(Math.min(1, Math.max(0, level)) * 100) + "%";
        channelParts.gain.setValue(channelState.gain, { silent: true });
        channelParts.pan.setValue(channelState.pan, { silent: true });
        ["low", "mid", "high"].forEach(function (band) {
          channelParts.eq.handles[band].setValue(channelState.eq[band], { silent: true });
        });
        channelParts.filterType.value = channelState.filter.type;
        channelParts.cutoff.setValue(channelState.filter.cutoff, { silent: true });
        channelParts.resonance.setValue(channelState.filter.resonance, { silent: true });
        channelParts.drive.setValue(channelState.drive, { silent: true });
        channelParts.delayTime.setValue(channelState.delay.time, { silent: true });
        channelParts.delayFeedback.setValue(channelState.delay.feedback, { silent: true });
        channelParts.delayMix.setValue(channelState.delay.mix, { silent: true });
        channelParts.reverbSize.setValue(channelState.reverb.size, { silent: true });
        channelParts.reverbMix.setValue(channelState.reverb.mix, { silent: true });
        channelParts.reverbSend.setValue(channelState.reverbSend, { silent: true });
        channelParts.muteButton.className = channelState.mute ? "mixer-mute active" : "mixer-mute";
        channelParts.soloButton.className = channelState.solo ? "mixer-solo active" : "mixer-solo";
        channelParts.value.textContent =
          (channelState.mute ? "MUTE " : "") +
          (channelState.solo ? "SOLO " : "") +
          MixerGame.formatGain(channelState.gain) +
          " · " +
          MixerGame.formatPan(channelState.pan);
      });
      if (parts.master) {
        var masterLevel = typeof safeLevels.master === "number" ? safeLevels.master : 0;
        parts.master.meterFill.style.height = Math.round(Math.min(1, Math.max(0, masterLevel)) * 100) + "%";
        parts.master.gain.setValue(state.master.gain, { silent: true });
        parts.master.reverbReturn.setValue(state.master.reverbReturn, { silent: true });
        parts.master.reverbSize.setValue(state.master.reverbSize, { silent: true });
        ["low", "mid", "high"].forEach(function (band) {
          parts.master.eq.handles[band].setValue(state.master.eq[band], { silent: true });
        });
      }
      if (statusElement) {
        var anySolo = MixerGame.CHANNELS.some(function (channel) {
          var channelState = byId[channel.id];
          return channelState && channelState.solo;
        });
        statusElement.textContent = anySolo
          ? "Solo aktiv – nur markierte Kanaele gehoert."
          : "Mischer bereit – Regler veraendern den Klang live.";
      }
    }

    return {
      mount: mount,
      render: render,
      parts: parts
    };
  }

  return {
    createMixerView: createView,
    createView: createView,
    formatHz: formatHz,
    formatSeconds: formatSeconds,
    formatPercent: formatPercent
  };
});
