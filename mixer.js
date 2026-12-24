/*
 * mixer.js — Modell fuer das Störgeist-Mischpult.
 *
 * Ein Kanal pro Audio-Quelle (Beat, Melodie, Begleitung, Bass) plus Master.
 * Pro Kanal: 3-Band-EQ (Tiefen/Mitten/Höhen in dB), Gain, Pan, Mute/Solo.
 * Reine Logik: Solo-Vorrang und effektive Gains.
 * Die eigentliche Knoten-Verdrahtung liegt in app.js.
 * UMD: window.MixerGame im Browser, module.exports unter Node.
 */
(function attachMixerGame(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.MixerGame = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createMixerGameModule() {
  "use strict";

  // Eine Tonspur pro klingender Audio-Quelle des Störgeists.
  const CHANNELS = Object.freeze([
    Object.freeze({ id: "beat", label: "Beat", tab: "stoergeist" }),
    Object.freeze({ id: "studio", label: "Melodie", tab: "studio" }),
    Object.freeze({ id: "begleitung", label: "Begleitung", tab: "begleitung" }),
    Object.freeze({ id: "bass", label: "Bass", tab: "bass" }),
  ]);

  // 3-Band-EQ pro Kanal und im Master: Tiefen (Low-Shelf), Mitten (Peaking),
  // Höhen (High-Shelf). Werte in dB, Neutralstellung 0.
  const EQ_BANDS = Object.freeze(["low", "mid", "high"]);
  const EQ_MIN = -12;
  const EQ_MAX = 12;
  const EQ_STEP = 0.5;

  // Gain und Pan pro Kanal sowie Master-Gain.
  const GAIN_MIN = 0;
  const GAIN_MAX = 1.5;
  const GAIN_STEP = 0.01;
  const DEFAULT_GAIN = 0.85;
  const PAN_MIN = -1;
  const PAN_MAX = 1;
  const PAN_STEP = 0.01;

  // Sounddesign-Inserts pro Kanal (Reihenfolge im Graph:
  // Filter -> Drive -> Delay -> Reverb). Alle Defaults sind neutral,
  // damit der Bestand Klang unveraendert bleibt.
  const FILTER_TYPES = Object.freeze(["lowpass", "highpass", "bandpass"]);
  const CUTOFF_MIN = 40;
  const CUTOFF_MAX = 16000;
  const CUTOFF_DEFAULT = 16000;
  const RESONANCE_MIN = 0.1;
  const RESONANCE_MAX = 20;
  const RESONANCE_DEFAULT = 0.7;
  const DRIVE_MAX = 1;
  const DELAY_TIME_MIN = 0.02;
  const DELAY_TIME_MAX = 1.5;
  const DELAY_TIME_DEFAULT = 0.25;
  const DELAY_FEEDBACK_MIN = 0;
  const DELAY_FEEDBACK_MAX = 0.85;
  const DELAY_FEEDBACK_DEFAULT = 0.3;
  const REVERB_SIZE_MIN = 0.1;
  const REVERB_SIZE_MAX = 4;
  const REVERB_SIZE_DEFAULT = 1.2;

  // Geteilter Reverb-Send-Bus: Send pro Kanal (0..1), Return und Raumgroesse
  // am Master.
  const REVERB_SEND_MAX = 1;
  const MASTER_REVERB_RETURN_DEFAULT = 0.9;
  const MASTER_REVERB_SIZE_DEFAULT = 2.2;

  function normalizeFilter(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    return {
      type: FILTER_TYPES.includes(source.type) ? source.type : "lowpass",
      cutoff: clamp(num(source.cutoff, CUTOFF_DEFAULT), CUTOFF_MIN, CUTOFF_MAX),
      resonance: clamp(num(source.resonance, RESONANCE_DEFAULT), RESONANCE_MIN, RESONANCE_MAX),
    };
  }

  function normalizeDelay(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    return {
      time: clamp(num(source.time, DELAY_TIME_DEFAULT), DELAY_TIME_MIN, DELAY_TIME_MAX),
      feedback: clamp(num(source.feedback, DELAY_FEEDBACK_DEFAULT), DELAY_FEEDBACK_MIN, DELAY_FEEDBACK_MAX),
      mix: clamp(num(source.mix, 0), 0, 1),
    };
  }

  function normalizeReverb(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    return {
      size: clamp(num(source.size, REVERB_SIZE_DEFAULT), REVERB_SIZE_MIN, REVERB_SIZE_MAX),
      mix: clamp(num(source.mix, 0), 0, 1),
    };
  }

  // Saettigungs-Kurve fuer den Drive (WaveShaper), wie im DAW.
  function makeDriveCurve(amount) {
    if (!(amount > 0)) {
      return null;
    }
    const k = amount * 100;
    const samples = 1024;
    const curve = new Float32Array(samples);
    for (let index = 0; index < samples; index += 1) {
      const x = (index * 2) / (samples - 1) - 1;
      curve[index] = ((1 + k) * x) / (1 + k * Math.abs(x));
    }
    return curve;
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function num(value, fallback) {
    return typeof value === "number" && Number.isFinite(value) ? value : fallback;
  }

  function normalizeEq(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    const eq = {};
    for (const band of EQ_BANDS) {
      eq[band] = clamp(num(source[band], 0), EQ_MIN, EQ_MAX);
    }
    return eq;
  }

  function normalizeChannel(channel, index) {
    const raw = channel && typeof channel === "object" ? channel : {};
    const definition = CHANNELS[index] || { id: `channel-${index + 1}`, label: `Kanal ${index + 1}` };
    return {
      id: typeof raw.id === "string" && raw.id ? raw.id : definition.id,
      label: typeof raw.label === "string" && raw.label ? raw.label : definition.label,
      gain: clamp(num(raw.gain, DEFAULT_GAIN), GAIN_MIN, GAIN_MAX),
      pan: clamp(num(raw.pan, 0), PAN_MIN, PAN_MAX),
      mute: Boolean(raw.mute),
      solo: Boolean(raw.solo),
      eq: normalizeEq(raw.eq),
      filter: normalizeFilter(raw.filter),
      drive: clamp(num(raw.drive, 0), 0, DRIVE_MAX),
      delay: normalizeDelay(raw.delay),
      reverb: normalizeReverb(raw.reverb),
      reverbSend: clamp(num(raw.reverbSend, 0), 0, REVERB_SEND_MAX),
    };
  }

  function createMixer(channels) {
    const list = Array.isArray(channels) && channels.length > 0
      ? channels
      : CHANNELS.map((definition) => ({ id: definition.id, label: definition.label }));
    return {
      channels: list.map(normalizeChannel),
      master: {
        gain: clamp(num(null, 0.9), 0, 1.5),
        eq: normalizeEq(null),
        reverbReturn: clamp(num(null, MASTER_REVERB_RETURN_DEFAULT), 0, 1.5),
        reverbSize: clamp(num(null, MASTER_REVERB_SIZE_DEFAULT), REVERB_SIZE_MIN, REVERB_SIZE_MAX),
      },
    };
  }

  function findChannel(mixer, channelId) {
    return mixer.channels.find((channel) => channel.id === channelId) || null;
  }

  function anySolo(mixer) {
    return mixer.channels.some((channel) => channel.solo);
  }

  // Effektiver Gain: Mute schaltet stumm, bei aktivem Solo hoert man nur
  // die Solo-Kanaele. Der MasterGain wird separat angewendet.
  function effectiveGain(mixer, channelId) {
    const channel = findChannel(mixer, channelId);
    if (!channel) {
      return 0;
    }
    if (channel.mute) {
      return 0;
    }
    if (anySolo(mixer) && !channel.solo) {
      return 0;
    }
    return channel.gain;
  }

  function setChannelGain(mixer, channelId, gain) {
    const channel = findChannel(mixer, channelId);
    if (!channel) {
      return { ok: false, reason: "Unbekannter Kanal." };
    }
    channel.gain = clamp(num(gain, channel.gain), GAIN_MIN, GAIN_MAX);
    return { ok: true, gain: channel.gain };
  }

  function setChannelPan(mixer, channelId, pan) {
    const channel = findChannel(mixer, channelId);
    if (!channel) {
      return { ok: false, reason: "Unbekannter Kanal." };
    }
    channel.pan = clamp(num(pan, channel.pan), PAN_MIN, PAN_MAX);
    return { ok: true, pan: channel.pan };
  }

  function toggleMute(mixer, channelId) {
    const channel = findChannel(mixer, channelId);
    if (!channel) {
      return { ok: false, reason: "Unbekannter Kanal." };
    }
    channel.mute = !channel.mute;
    return { ok: true, mute: channel.mute };
  }

  function toggleSolo(mixer, channelId) {
    const channel = findChannel(mixer, channelId);
    if (!channel) {
      return { ok: false, reason: "Unbekannter Kanal." };
    }
    channel.solo = !channel.solo;
    return { ok: true, solo: channel.solo };
  }

  function setMasterGain(mixer, gain) {
    mixer.master.gain = clamp(num(gain, mixer.master.gain), GAIN_MIN, GAIN_MAX);
    return mixer.master.gain;
  }

  // EQBand an einem Kanal setzen (band: "low" | "mid" | "high", Wert in dB).
  function setChannelEq(mixer, channelId, band, db) {
    const channel = findChannel(mixer, channelId);
    if (!channel) {
      return { ok: false, reason: "Unbekannter Kanal." };
    }
    if (!EQ_BANDS.includes(band)) {
      return { ok: false, reason: "Unbekanntes EQ-Band." };
    }
    channel.eq[band] = clamp(num(db, channel.eq[band]), EQ_MIN, EQ_MAX);
    return { ok: true, band, db: channel.eq[band] };
  }

  function setMasterEq(mixer, band, db) {
    if (!EQ_BANDS.includes(band)) {
      return { ok: false, reason: "Unbekanntes EQ-Band." };
    }
    mixer.master.eq[band] = clamp(num(db, mixer.master.eq[band]), EQ_MIN, EQ_MAX);
    return { ok: true, band, db: mixer.master.eq[band] };
  }

  // Sounddesign-Setter: Filter (Typ/Cutoff/Resonanz), Drive, Delay, Reverb.
  // Patch-Objekte duerfen teilweise sein; fehlende Felder bleiben bestehen.
  function setChannelFilter(mixer, channelId, patch) {
    const channel = findChannel(mixer, channelId);
    if (!channel) {
      return { ok: false, reason: "Unbekannter Kanal." };
    }
    const source = patch && typeof patch === "object" ? patch : {};
    if (source.type !== undefined) {
      channel.filter.type = FILTER_TYPES.includes(source.type) ? source.type : channel.filter.type;
    }
    if (source.cutoff !== undefined) {
      channel.filter.cutoff = clamp(num(source.cutoff, channel.filter.cutoff), CUTOFF_MIN, CUTOFF_MAX);
    }
    if (source.resonance !== undefined) {
      channel.filter.resonance = clamp(num(source.resonance, channel.filter.resonance), RESONANCE_MIN, RESONANCE_MAX);
    }
    return { ok: true, filter: { ...channel.filter } };
  }

  function setChannelDrive(mixer, channelId, amount) {
    const channel = findChannel(mixer, channelId);
    if (!channel) {
      return { ok: false, reason: "Unbekannter Kanal." };
    }
    channel.drive = clamp(num(amount, channel.drive), 0, DRIVE_MAX);
    return { ok: true, drive: channel.drive };
  }

  function setChannelDelay(mixer, channelId, patch) {
    const channel = findChannel(mixer, channelId);
    if (!channel) {
      return { ok: false, reason: "Unbekannter Kanal." };
    }
    const source = patch && typeof patch === "object" ? patch : {};
    if (source.time !== undefined) {
      channel.delay.time = clamp(num(source.time, channel.delay.time), DELAY_TIME_MIN, DELAY_TIME_MAX);
    }
    if (source.feedback !== undefined) {
      channel.delay.feedback = clamp(num(source.feedback, channel.delay.feedback), DELAY_FEEDBACK_MIN, DELAY_FEEDBACK_MAX);
    }
    if (source.mix !== undefined) {
      channel.delay.mix = clamp(num(source.mix, channel.delay.mix), 0, 1);
    }
    return { ok: true, delay: { ...channel.delay } };
  }

  function setChannelReverb(mixer, channelId, patch) {
    const channel = findChannel(mixer, channelId);
    if (!channel) {
      return { ok: false, reason: "Unbekannter Kanal." };
    }
    const source = patch && typeof patch === "object" ? patch : {};
    if (source.size !== undefined) {
      channel.reverb.size = clamp(num(source.size, channel.reverb.size), REVERB_SIZE_MIN, REVERB_SIZE_MAX);
    }
    if (source.mix !== undefined) {
      channel.reverb.mix = clamp(num(source.mix, channel.reverb.mix), 0, 1);
    }
    return { ok: true, reverb: { ...channel.reverb } };
  }

  // Send/Return am geteilten Reverb-Bus.
  function setChannelReverbSend(mixer, channelId, amount) {
    const channel = findChannel(mixer, channelId);
    if (!channel) {
      return { ok: false, reason: "Unbekannter Kanal." };
    }
    channel.reverbSend = clamp(num(amount, channel.reverbSend), 0, REVERB_SEND_MAX);
    return { ok: true, reverbSend: channel.reverbSend };
  }

  function setMasterReverbReturn(mixer, amount) {
    mixer.master.reverbReturn = clamp(num(amount, mixer.master.reverbReturn), 0, 1.5);
    return mixer.master.reverbReturn;
  }

  function setMasterReverbSize(mixer, seconds) {
    mixer.master.reverbSize = clamp(num(seconds, mixer.master.reverbSize), REVERB_SIZE_MIN, REVERB_SIZE_MAX);
    return mixer.master.reverbSize;
  }

  // Pegel in dB-artiger Anzeige (0..1 linear auf Prozent).
  function formatGain(gain) {
    return `${Math.round(clamp(num(gain, 0), 0, 1.5) * 100)} %`;
  }

  function formatPan(pan) {
    const value = clamp(num(pan, 0), -1, 1);
    if (Math.abs(value) < 0.01) {
      return "Mitte";
    }
    return `${value < 0 ? "L" : "R"}${Math.round(Math.abs(value) * 100)}`;
  }

  // EQ-Anzeige in dB, z. B. "+3 dB", "0 dB", "-4,5 dB".
  function formatEq(db) {
    const value = Math.round(clamp(num(db, 0), EQ_MIN, EQ_MAX) * 10) / 10;
    const sign = value > 0 ? "+" : "";
    return `${sign}${String(value).replace(".", ",")} dB`;
  }

  return {
    CHANNELS,
    EQ_BANDS,
    EQ_MIN,
    EQ_MAX,
    EQ_STEP,
    GAIN_MIN,
    GAIN_MAX,
    GAIN_STEP,
    DEFAULT_GAIN,
    PAN_MIN,
    PAN_MAX,
    PAN_STEP,
    FILTER_TYPES,
    CUTOFF_MIN,
    CUTOFF_MAX,
    CUTOFF_DEFAULT,
    RESONANCE_MIN,
    RESONANCE_MAX,
    RESONANCE_DEFAULT,
    DRIVE_MAX,
    DELAY_TIME_MIN,
    DELAY_TIME_MAX,
    DELAY_TIME_DEFAULT,
    DELAY_FEEDBACK_MIN,
    DELAY_FEEDBACK_MAX,
    DELAY_FEEDBACK_DEFAULT,
    REVERB_SIZE_MIN,
    REVERB_SIZE_MAX,
    REVERB_SIZE_DEFAULT,
    REVERB_SEND_MAX,
    MASTER_REVERB_RETURN_DEFAULT,
    MASTER_REVERB_SIZE_DEFAULT,
    createMixer,
    normalizeChannel,
    findChannel,
    anySolo,
    effectiveGain,
    setChannelGain,
    setChannelPan,
    setChannelEq,
    setMasterEq,
    setChannelFilter,
    setChannelDrive,
    setChannelDelay,
    setChannelReverb,
    setChannelReverbSend,
    setMasterReverbReturn,
    setMasterReverbSize,
    makeDriveCurve,
    toggleMute,
    toggleSolo,
    setMasterGain,
    formatGain,
    formatPan,
    formatEq,
  };
});
