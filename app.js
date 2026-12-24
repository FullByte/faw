/*
 * app.js — Störgeist Studio: Verdrahtung der Musik-Module.
 *
 * Eigenstaendiger Ableger der Störgeist-Musik-App: Mixer & Reaktor, Beat,
 * DAW-Studio/Melodie, Begleitung und Bass plus FX, Modulation und
 * Song-Entropie. Ohne Wettbuero, Patches, Uhr und die anderen Spiele.
 * Die Musik-Module liegen als eigene Dateien daneben (UMD: window.* im
 * Browser, module.exports unter Node); diese Datei erzeugt die States,
 * Views und Audio-Engines und verbindet sie miteinander.
 */
(function () {
  "use strict";

  // --- Shell: Audio-Kontext, Speicher und Loop-Zustand --------------------

  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  let audioContext = null;

  function getBrowserStorage() {
    try {
      return window.localStorage || null;
    } catch (error) {
      return null;
    }
  }

  const AUTO_RANDOMIZE_ENTROPY_STEP = 50;
  let displayedTimestamp = null;
  let displayedPrime = false;
  let lastAutoRandomizeStage = 0;
  let lastSongStepSeen = null;
  let lastFrameRenderAt = null;
  let mixerPanelEl = null;

  // --- Musik-State und View-Erzeugung -------------------------------------

  const machineState = window.MachineGame.createState();
  const machineAudio = window.MachineAudio.createEngine();
  const beatAudio = window.BeatAudio.createEngine();
  let beatSong = window.BeatGame.createSong(null);
  let beatEffects = { filterFrequency: 16000, delayTime: 0.25, feedback: 0.2, delayMix: 0.18, distortion: 0, pan: 0 };

  const machineView = window.MachineView.createMachineView({
    document,
    MachineGame: window.MachineGame,
    onStartToggle: toggleMachineAudio,
    onRandomize: () => randomizeMachineWorkflow(Math.floor(Date.now() / 1000), true),
    onOverclock: () => {
      const result = window.MachineGame.overclock(machineState, Math.floor(Date.now() / 1000));
      machineView.setMessage(result.ok
        ? `Overclock aktiv: +${window.MachineGame.OVERCLOCK_BONUS} Multiplikator für ${window.MachineGame.OVERCLOCK_DURATION_SECONDS} s.`
        : result.reason);
      machineView.render(machineState);
    },
    onWorkflowChange: updateMachineWorkflow,
  });

  // Song uebernehmen: Engine fuettern, Laengen- und Tempo-Kopplung an
  // Bass und Melodie-Spuren nachziehen, Views synchronisieren.
  // Der Beat fuehrt: Tempo und Takt (Chain) gibt er vor, alle anderen
  // Spuren orientieren sich daran.
  function applyBeatSong(song) {
    const previousSteps = window.BeatGame.songStepCount(beatSong);
    beatSong = window.BeatGame.normalizeSong(song);
    beatAudio.update(beatSong);
    const steps = window.BeatGame.songStepCount(beatSong);
    if (steps !== previousSteps) {
      // Melodie- und Bass-Spuren folgen der Beat-Laenge (Chain).
      // Beim Kuerzen gehen hintere Schritte verloren — das ist gewollt.
      bassModel = window.BassGame.resizeBass(bassModel, steps);
      bassAudio.update(bassModel);
      melodyModel = window.MelodyGame.resizeMelody(melodyModel, steps);
      melodyAudio.update(melodyModel);
      begleitungModel = window.MelodyGame.resizeMelody(begleitungModel, steps);
      begleitungAudio.update(begleitungModel);
      syncBass();
      syncMelody();
      syncBegleitung();
    }
    if (bassModel.tempo !== beatSong.tempo) {
      // Bass-Tempo folgt dem Beat.
      bassModel = window.BassGame.setParam(bassModel, "tempo", beatSong.tempo);
      bassAudio.update(bassModel);
      syncBass();
    }
    if (melodyModel.tempo !== beatSong.tempo) {
      // Melodie-Tempo folgt dem Beat.
      melodyModel = window.MelodyGame.setTempo(melodyModel, beatSong.tempo);
      melodyAudio.update(melodyModel);
      syncMelody();
    }
    if (begleitungModel.tempo !== beatSong.tempo) {
      // Begleitung-Tempo folgt dem Beat.
      begleitungModel = window.MelodyGame.setTempo(begleitungModel, beatSong.tempo);
      begleitungAudio.update(begleitungModel);
      syncBegleitung();
    }
    beatView.render(beatSong, beatAudio.getStatus());
  }

  // Startposition fuer folgende Spuren: laeuft der Beat, starten Bass und
  // Melodie phasengleich an seiner aktuellen Position statt bei Schritt 0.
  function followingStartStep(trackLength) {
    const status = beatAudio.getStatus();
    if (!status.running || !Number.isFinite(status.currentStep)) {
      return 0;
    }
    const length = Math.max(1, trackLength);
    return ((status.currentStep % length) + length) % length;
  }

  // Beat-Sequenzer: eigener Multi-Track-Sequenzer mit Drum-Synthese.
  const beatView = window.BeatView.createBeatView({
    document,
    BeatGame: window.BeatGame,
    onToggleTransport: toggleBeat,
    onSongChange: (song) => {
      applyBeatSong(song);
    },
    onRandomize: () => {
      applyBeatSong({ ...beatSong, edit: window.BeatGame.randomizePattern(beatSong.edit) });
    },
    onClear: () => {
      applyBeatSong({
        ...beatSong,
        edit: window.BeatGame.normalizePattern({
          ...beatSong.edit,
          tracks: beatSong.edit.tracks.map((track) => ({
            ...track,
            steps: track.steps.map(() => ({ velocity: 0, probability: 1, pitch: 0, fx: null })),
          })),
        }),
      });
    },
    onEffectsChange: (effects) => {
      beatEffects = effects;
      beatAudio.updateEffects(effects);
    },
    onAddTrack: (instrumentId) => {
      // Instrument wird im +Spur-Menu der View gewaehlt (FX inklusive).
      applyBeatSong({ ...beatSong, edit: window.BeatGame.addTrack(beatSong.edit, instrumentId) });
    },
    onRemoveTrack: (trackId) => {
      const result = window.BeatGame.removeTrack(beatSong.edit, trackId);
      if (!result.ok) {
        beatView.setMessage(result.reason);
        return;
      }
      beatView.setMessage("");
      applyBeatSong({ ...beatSong, edit: result.pattern });
    },
  });

  // Mischpult: ein Kanal pro Audio-Quelle, Graph wird beim Audio-Unlock gebaut.
  const mixerState = window.MixerGame.createMixer();
  let mixerGraph = null;
  const mixerView = window.MixerView.createMixerView({
    document,
    MixerGame: window.MixerGame,
    onChannelGain: (channelId, gain) => {
      window.MixerGame.setChannelGain(mixerState, channelId, gain);
      applyMixer();
      syncMixer();
    },
    onChannelPan: (channelId, pan) => {
      window.MixerGame.setChannelPan(mixerState, channelId, pan);
      applyMixer();
      syncMixer();
    },
    onChannelEq: (channelId, band, db) => {
      window.MixerGame.setChannelEq(mixerState, channelId, band, db);
      applyMixer();
      syncMixer();
    },
    onToggleMute: (channelId) => {
      window.MixerGame.toggleMute(mixerState, channelId);
      applyMixer();
      syncMixer();
    },
    onToggleSolo: (channelId) => {
      window.MixerGame.toggleSolo(mixerState, channelId);
      applyMixer();
      syncMixer();
    },
    onMasterGain: (gain) => {
      window.MixerGame.setMasterGain(mixerState, gain);
      applyMixer();
      syncMixer();
    },
    onMasterEq: (band, db) => {
      window.MixerGame.setMasterEq(mixerState, band, db);
      applyMixer();
      syncMixer();
    },
    onChannelFilter: (channelId, patch) => {
      window.MixerGame.setChannelFilter(mixerState, channelId, patch);
      applyMixer();
      syncMixer();
    },
    onChannelDrive: (channelId, amount) => {
      window.MixerGame.setChannelDrive(mixerState, channelId, amount);
      applyMixer();
      syncMixer();
    },
    onChannelDelay: (channelId, patch) => {
      window.MixerGame.setChannelDelay(mixerState, channelId, patch);
      applyMixer();
      syncMixer();
    },
    onChannelReverb: (channelId, patch) => {
      window.MixerGame.setChannelReverb(mixerState, channelId, patch);
      applyMixer();
      syncMixer();
    },
    onChannelReverbSend: (channelId, amount) => {
      window.MixerGame.setChannelReverbSend(mixerState, channelId, amount);
      applyMixer();
      syncMixer();
    },
    onMasterReverbReturn: (amount) => {
      window.MixerGame.setMasterReverbReturn(mixerState, amount);
      applyMixer();
      syncMixer();
    },
    onMasterReverbSize: (seconds) => {
      window.MixerGame.setMasterReverbSize(mixerState, seconds);
      applyMixer();
      syncMixer();
    },
  });

  // Bass: 16-Schritt-Bassline mit eigenem Synth und Mixer-Kanal.
  let bassModel = window.BassGame.createBass();
  const bassAudio = window.BassAudio.createEngine();
  const bassView = window.BassView.createBassView({
    document,
    BassGame: window.BassGame,
    onToggleTransport: toggleBass,
    onChange: (next) => {
      bassModel = next;
      bassAudio.update(bassModel);
      syncBass();
    },
    onRandomize: () => {
      bassModel = window.BassGame.randomizeBass(bassModel);
      bassAudio.update(bassModel);
      syncBass();
    },
    onClear: () => {
      bassModel = window.BassGame.clearBass(bassModel);
      bassAudio.update(bassModel);
      syncBass();
    },
  });

  // Effekte: Trigger-Pads mit eigenem Mixer-Kanal.
  let fxState = window.FxGame.createFx();
  const fxAudio = window.FxAudio.createEngine();
  const fxView = window.FxView.createFxView({
    document,
    FxGame: window.FxGame,
    onTrigger: (id) => triggerFx(id),
    onParam: (id, key, value) => {
      fxState = window.FxGame.setParam(fxState, id, key, value);
      syncFx();
    },
  });

  // Modulations-Racks (LFO + Trigger) fuer Beat, Bass, Melodie und Begleitung.
  // Die Engines lesen die States live ueber Provider-Funktion aus.
  const MOD_TARGET_LABELS = window.ModulationGame.TARGET_LABELS;
  const modTargets = (names) => names.map((name) => ({ value: name, label: MOD_TARGET_LABELS[name] }));
  let beatModulation = window.ModulationGame.createModulation();
  let bassModulation = window.ModulationGame.createModulation();
  let melodyModulation = window.ModulationGame.createModulation();
  let begleitungModulation = window.ModulationGame.createModulation();
  const beatModView = window.ModulationView.createModulationView({
    document,
    container: document.querySelector("#beat-modulation"),
    Modulation: window.ModulationGame,
    lfoTargets: modTargets(["cutoff", "volume", "pan"]),
    triggerTargets: modTargets(["cutoff", "volume"]),
    onChange: (section, key, value) => {
      beatModulation = section === "lfo"
        ? window.ModulationGame.setLfo(beatModulation, key, value)
        : window.ModulationGame.setTrigger(beatModulation, key, value);
      syncBeat();
    },
  });
  const bassModView = window.ModulationView.createModulationView({
    document,
    container: document.querySelector("#bass-modulation"),
    Modulation: window.ModulationGame,
    lfoTargets: modTargets(["cutoff", "pitch", "volume"]),
    triggerTargets: modTargets(["cutoff", "pitch", "volume"]),
    onChange: (section, key, value) => {
      bassModulation = section === "lfo"
        ? window.ModulationGame.setLfo(bassModulation, key, value)
        : window.ModulationGame.setTrigger(bassModulation, key, value);
      syncBass();
    },
  });
  const melodyModView = window.ModulationView.createModulationView({
    document,
    container: document.querySelector("#melody-modulation"),
    Modulation: window.ModulationGame,
    lfoTargets: modTargets(["cutoff", "pitch", "volume"]),
    triggerTargets: modTargets(["cutoff", "pitch", "volume"]),
    onChange: (section, key, value) => {
      melodyModulation = section === "lfo"
        ? window.ModulationGame.setLfo(melodyModulation, key, value)
        : window.ModulationGame.setTrigger(melodyModulation, key, value);
      syncMelody();
    },
  });
  const begleitungModView = window.ModulationView.createModulationView({
    document,
    container: document.querySelector("#begleitung-modulation"),
    Modulation: window.ModulationGame,
    lfoTargets: modTargets(["cutoff", "pitch", "volume"]),
    triggerTargets: modTargets(["cutoff", "pitch", "volume"]),
    onChange: (section, key, value) => {
      begleitungModulation = section === "lfo"
        ? window.ModulationGame.setLfo(begleitungModulation, key, value)
        : window.ModulationGame.setTrigger(begleitungModulation, key, value);
      syncBegleitung();
    },
  });

  // Melodie-Spuren: zwei Loop-Sequenzer auf dem Melodie-Kanal. Laenge
  // folgt der Beat-Chain, Tempo folgt dem Beat.
  let melodyModel = window.MelodyGame.createMelody();
  melodyModel = window.MelodyGame.setTempo(melodyModel, beatSong.tempo);
  melodyModel = window.MelodyGame.resizeMelody(melodyModel, window.BeatGame.songStepCount(beatSong));
  const melodyAudio = window.MelodyAudio.createEngine();
  const melodyView = window.MelodyView.createMelodyView({
    document,
    MelodyGame: window.MelodyGame,
    onToggleTransport: toggleMelody,
    onChange: (next) => {
      melodyModel = next;
      melodyAudio.update(melodyModel);
      syncMelody();
    },
  });

  // Begleitung: funktionale Kopie der Melodie-Spuren mit eigenem Tab,
  // eigener Audio-Engine, eigener Modulation und eigenem Mixer-Kanal.
  // Modell und Engine laufen als separate Instanzen, die View ueber
  // idPrefix/label mit eigenen Element-IDs.
  let begleitungModel = window.MelodyGame.createMelody();
  begleitungModel = window.MelodyGame.setTrackParam(begleitungModel, 0, "label", "Begleitung 1");
  begleitungModel = window.MelodyGame.setTrackParam(begleitungModel, 1, "label", "Begleitung 2");
  begleitungModel = window.MelodyGame.setTempo(begleitungModel, beatSong.tempo);
  begleitungModel = window.MelodyGame.resizeMelody(begleitungModel, window.BeatGame.songStepCount(beatSong));
  const begleitungAudio = window.MelodyAudio.createEngine();
  const begleitungView = window.MelodyView.createMelodyView({
    document,
    MelodyGame: window.MelodyGame,
    idPrefix: "begleitung",
    label: "Begleitung",
    initialModel: begleitungModel,
    onToggleTransport: toggleBegleitung,
    onChange: (next) => {
      begleitungModel = next;
      begleitungAudio.update(begleitungModel);
      syncBegleitung();
    },
  });

  // Song-Entropie: Spektral-Messung am Master plus 30-Sekunden-Punkte.
  // Im Studio gibt es kein Wettbuero — gemessen und angezeigt wird
  // trotzdem, ausgezahlt wird nichts (siehe syncSongEntropy).
  const songScore = window.EntropyScore.createScore();
  const entropyScoreView = window.EntropyScoreView.createEntropyScoreView({ document });

  // --- Mixer-Graph ---------------------------------------------------------

  // 3-Band-EQ-Kette: Tiefen (Low-Shelf 200 Hz) -> Mitten (Peaking 1 kHz)
  // -> Höhen (High-Shelf 4 kHz). Liefert null, wenn der Kontext keine
  // BiquadFilter kennt — dann wird der EQ im Graph übersprungen.
  function buildEqChain(context, eq) {
    if (typeof context.createBiquadFilter !== "function") {
      return null;
    }
    const low = context.createBiquadFilter();
    low.type = "lowshelf";
    low.frequency.value = 200;
    low.gain.value = eq.low;
    const mid = context.createBiquadFilter();
    mid.type = "peaking";
    mid.frequency.value = 1000;
    mid.Q.value = 1;
    mid.gain.value = eq.mid;
    const high = context.createBiquadFilter();
    high.type = "highshelf";
    high.frequency.value = 4000;
    high.gain.value = eq.high;
    low.connect(mid);
    mid.connect(high);
    return { input: low, output: high, filters: { low, mid, high } };
  }

  // Sounddesign-Inserts pro Kanal: Filter -> Drive -> Delay -> Reverb.
  // Jeder Baustein ist optional (guards fuer eingeschraenkte Kontexte)
  // und liefert { input, output } zum Verketteten. Die Knoten werden in
  // fx gespeichert, damit applyMixer() sie live nachfuehren kann.
  function makeReverbImpulse(context, seconds) {
    const rate = context.sampleRate || 44100;
    const length = Math.max(1, Math.floor(rate * seconds));
    const impulse = context.createBuffer(2, length, rate);
    for (let channel = 0; channel < 2; channel += 1) {
      const data = impulse.getChannelData(channel);
      for (let index = 0; index < length; index += 1) {
        data[index] = (Math.random() * 2 - 1) * Math.pow(1 - index / length, 2.5);
      }
    }
    return impulse;
  }

  function buildChannelFx(context, channel) {
    const fx = { filter: null, shaper: null, delay: null, reverb: null, input: null, output: null };
    let tail = null;
    const link = (node) => {
      if (!tail) {
        fx.input = node;
      } else {
        tail.connect(node);
      }
      tail = node;
    };

    // Filter: Typ + Cutoff + Resonanz formt das Spektrum zuerst.
    if (typeof context.createBiquadFilter === "function") {
      const filter = context.createBiquadFilter();
      filter.type = channel.filter.type;
      filter.frequency.value = channel.filter.cutoff;
      filter.Q.value = channel.filter.resonance;
      fx.filter = filter;
      link(filter);
    }

    // Drive: Saettigung erst nach dem Filter (klingt musicalischer).
    if (typeof context.createWaveShaper === "function") {
      const shaper = context.createWaveShaper();
      shaper.curve = window.MixerGame.makeDriveCurve(channel.drive);
      if ("oversample" in shaper) {
        shaper.oversample = channel.drive > 0 ? "2x" : "none";
      }
      fx.shaper = shaper;
      link(shaper);
    }

    // Delay: paralleler Wet-Pfad mit Feedback, Dry/Wet-Crossfade ueber Mix.
    if (typeof context.createDelay === "function") {
      const input = context.createGain();
      const dry = context.createGain();
      const wet = context.createGain();
      const delayNode = context.createDelay(2);
      const feedback = context.createGain();
      const output = context.createGain();
      input.connect(dry);
      dry.connect(output);
      input.connect(delayNode);
      delayNode.connect(wet);
      wet.connect(output);
      delayNode.connect(feedback);
      feedback.connect(delayNode);
      delayNode.delayTime.value = channel.delay.time;
      feedback.gain.value = channel.delay.feedback;
      wet.gain.value = channel.delay.mix;
      dry.gain.value = 1 - channel.delay.mix;
      fx.delay = { input, dry, wet, node: delayNode, feedback, output };
      link(input);
      tail = output;
    }

    // Reverb: faltungsbasiert mit prozedural erzeugter Impulse-Response;
    // die Groesse skaliert die Abklingzeit, neu erzeugt nur bei Aenderung.
    if (typeof context.createConvolver === "function" && typeof context.createBuffer === "function") {
      const input = context.createGain();
      const dry = context.createGain();
      const wet = context.createGain();
      const convolver = context.createConvolver();
      const output = context.createGain();
      input.connect(dry);
      dry.connect(output);
      input.connect(convolver);
      convolver.connect(wet);
      wet.connect(output);
      convolver.buffer = makeReverbImpulse(context, channel.reverb.size);
      wet.gain.value = channel.reverb.mix;
      dry.gain.value = 1 - channel.reverb.mix;
      fx.reverb = { input, dry, wet, convolver, output, lastSize: channel.reverb.size };
      link(input);
      tail = output;
    }

    if (!fx.input) {
      // Keine Insert-Nodes verfuegbar: direkter Durchgang.
      const passthrough = context.createGain();
      fx.input = passthrough;
      tail = passthrough;
    }
    fx.output = tail;
    return fx;
  }

  // Graph pro Kanal: Engine -> Fader -> EQ -> Filter -> Drive -> Delay ->
  // Reverb -> Analyser (Meter) -> Pan -> Master.
  // Master: Master-Fader -> Master-EQ -> Limiter -> Analyser -> Destination.
  // Zusaetzlich ein geteilter Reverb-Send-Bus: Kanal-Fader -> Send-Gain ->
  // gemeinsamer Convolver -> Return-Gain -> Master-Eingang.
  function buildMixerGraph(context) {
    const graph = { faders: {}, panners: {}, analysers: {}, eq: {}, fx: {}, sends: {}, reverbBus: null, limiter: null, master: null, masterEq: null, masterAnalyser: null, context };
    const master = context.createGain();
    master.gain.value = mixerState.master.gain;
    let masterTail = master;
    const masterEqChain = buildEqChain(context, mixerState.master.eq);
    if (masterEqChain) {
      master.connect(masterEqChain.input);
      masterTail = masterEqChain.output;
      graph.masterEq = masterEqChain.filters;
    }
    // Master-Limiter: schuetzt vor Clipping (Drive und heisse Summen
    // boosteten bisher ungebremst in den Ausgang).
    if (typeof context.createDynamicsCompressor === "function") {
      const limiter = context.createDynamicsCompressor();
      limiter.threshold.value = -6;
      limiter.knee.value = 0;
      limiter.ratio.value = 20;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.25;
      masterTail.connect(limiter);
      masterTail = limiter;
      graph.limiter = limiter;
    }
    let masterAnalyser = null;
    if (typeof context.createAnalyser === "function") {
      masterAnalyser = context.createAnalyser();
      masterAnalyser.fftSize = 1024;
      masterTail.connect(masterAnalyser);
      masterAnalyser.connect(context.destination);
    } else {
      masterTail.connect(context.destination);
    }
    graph.master = master;
    graph.masterAnalyser = masterAnalyser;

    // Geteilter Reverb-Bus (Send/Return): ein Convolver fuer alle Kanaele.
    if (typeof context.createConvolver === "function" && typeof context.createBuffer === "function") {
      const busInput = context.createGain();
      const convolver = context.createConvolver();
      const returnGain = context.createGain();
      busInput.connect(convolver);
      convolver.connect(returnGain);
      returnGain.connect(master);
      convolver.buffer = makeReverbImpulse(context, mixerState.master.reverbSize);
      returnGain.gain.value = mixerState.master.reverbReturn;
      graph.reverbBus = { input: busInput, convolver, returnGain, lastSize: mixerState.master.reverbSize };
    }
    for (const channel of mixerState.channels) {
      const fader = context.createGain();
      fader.gain.value = window.MixerGame.effectiveGain(mixerState, channel.id);
      // Reverb-Send post-Fader (Mute/Solo wirken auf den Send mit), vor den
      // Kanal-Inserts abgegriffen.
      if (graph.reverbBus) {
        const sendGain = context.createGain();
        sendGain.gain.value = channel.reverbSend;
        fader.connect(sendGain);
        sendGain.connect(graph.reverbBus.input);
        graph.sends[channel.id] = sendGain;
      }
      let tail = fader;
      const eqChain = buildEqChain(context, channel.eq);
      if (eqChain) {
        fader.connect(eqChain.input);
        tail = eqChain.output;
        graph.eq[channel.id] = eqChain.filters;
      }
      const fx = buildChannelFx(context, channel);
      tail.connect(fx.input);
      tail = fx.output;
      graph.fx[channel.id] = fx;
      if (typeof context.createAnalyser === "function") {
        const analyser = context.createAnalyser();
        analyser.fftSize = 1024;
        tail.connect(analyser);
        graph.analysers[channel.id] = analyser;
        tail = analyser;
      }
      let panner = null;
      if (typeof context.createStereoPanner === "function") {
        panner = context.createStereoPanner();
        panner.pan.value = channel.pan;
        tail.connect(panner);
        tail = panner;
      }
      tail.connect(master);
      graph.faders[channel.id] = fader;
      graph.panners[channel.id] = panner;
    }
    return graph;
  }

  function applyMixer() {
    if (!mixerGraph) {
      return;
    }
    for (const channel of mixerState.channels) {
      const fader = mixerGraph.faders[channel.id];
      if (fader) {
        fader.gain.value = window.MixerGame.effectiveGain(mixerState, channel.id);
      }
      const panner = mixerGraph.panners[channel.id];
      if (panner && panner.pan) {
        panner.pan.value = channel.pan;
      }
      const eqFilters = mixerGraph.eq[channel.id];
      if (eqFilters) {
        for (const band of window.MixerGame.EQ_BANDS) {
          eqFilters[band].gain.value = channel.eq[band];
        }
      }
      const send = mixerGraph.sends[channel.id];
      if (send) {
        send.gain.value = channel.reverbSend;
      }
      const fx = mixerGraph.fx[channel.id];
      if (fx) {
        if (fx.filter) {
          fx.filter.type = channel.filter.type;
          fx.filter.frequency.value = channel.filter.cutoff;
          fx.filter.Q.value = channel.filter.resonance;
        }
        if (fx.shaper) {
          fx.shaper.curve = window.MixerGame.makeDriveCurve(channel.drive);
          if ("oversample" in fx.shaper) {
            fx.shaper.oversample = channel.drive > 0 ? "2x" : "none";
          }
        }
        if (fx.delay) {
          fx.delay.node.delayTime.value = channel.delay.time;
          fx.delay.feedback.gain.value = channel.delay.feedback;
          fx.delay.wet.gain.value = channel.delay.mix;
          fx.delay.dry.gain.value = 1 - channel.delay.mix;
        }
        if (fx.reverb) {
          if (fx.reverb.lastSize !== channel.reverb.size && mixerGraph.context) {
            fx.reverb.convolver.buffer = makeReverbImpulse(mixerGraph.context, channel.reverb.size);
            fx.reverb.lastSize = channel.reverb.size;
          }
          fx.reverb.wet.gain.value = channel.reverb.mix;
          fx.reverb.dry.gain.value = 1 - channel.reverb.mix;
        }
      }
    }
    if (mixerGraph.master) {
      mixerGraph.master.gain.value = mixerState.master.gain;
    }
    if (mixerGraph.reverbBus) {
      const bus = mixerGraph.reverbBus;
      if (bus.lastSize !== mixerState.master.reverbSize && mixerGraph.context) {
        bus.convolver.buffer = makeReverbImpulse(mixerGraph.context, mixerState.master.reverbSize);
        bus.lastSize = mixerState.master.reverbSize;
      }
      bus.returnGain.gain.value = mixerState.master.reverbReturn;
    }
    if (mixerGraph.masterEq) {
      for (const band of window.MixerGame.EQ_BANDS) {
        mixerGraph.masterEq[band].gain.value = mixerState.master.eq[band];
      }
    }
  }

  function analyserLevel(analyser) {
    if (!analyser || typeof analyser.getByteTimeDomainData !== "function") {
      return 0;
    }
    const data = new Uint8Array(analyser.fftSize || 1024);
    analyser.getByteTimeDomainData(data);
    let sum = 0;
    for (let index = 0; index < data.length; index++) {
      const centered = (data[index] - 128) / 128;
      sum += centered * centered;
    }
    return Math.min(1, Math.sqrt(sum / data.length) * 3);
  }

  function mixerLevels() {
    if (!mixerGraph) {
      return null;
    }
    const levels = {};
    for (const channel of mixerState.channels) {
      levels[channel.id] = analyserLevel(mixerGraph.analysers[channel.id]);
    }
    levels.master = analyserLevel(mixerGraph.masterAnalyser);
    return levels;
  }

  function syncMixer() {
    mixerView.render(mixerState, mixerLevels());
  }

  function mixerOutput(channelId) {
    return mixerGraph && mixerGraph.faders[channelId] ? mixerGraph.faders[channelId] : undefined;
  }

  // Direktzugang auf den Master (fuer Quellen ohne eigenen Kanal-Strip,
  // z. B. den Reaktor-Sound des Störgeist-Workflows).
  function mixerMasterInput() {
    return mixerGraph ? mixerGraph.master : undefined;
  }

  // --- DAW (Störgeist-Melodie): Modell, Audio-Engine und View --------------

  const dawModel = window.MachineDaw.createDaw();
  const dawAudio = window.MachineDawAudio.createEngine();
  const dawView = window.MachineDawView.createDawView({
    document,
    DawModel: window.MachineDaw,
    callbacks: {
      onConnect: (from, to) => {
        window.MachineDaw.connect(dawModel, from, to);
        syncDaw();
      },
      onDisconnect: (from, to) => {
        window.MachineDaw.disconnect(dawModel, from, to);
        syncDaw();
      },
      onMoveModule: (moduleId, x, y) => {
        window.MachineDaw.setModulePosition(dawModel, moduleId, x, y);
        syncDaw();
      },
      onAddModule: (type) => {
        window.MachineDaw.addModule(dawModel, type);
        syncDaw();
      },
      onRemoveModule: (moduleId) => {
        window.MachineDaw.removeModule(dawModel, moduleId);
        syncDaw();
      },
      onParamChange: (moduleId, key, value) => {
        window.MachineDaw.setModuleParam(dawModel, moduleId, key, value);
        syncDaw();
      },
      onChannelChange: (moduleId, patch) => {
        window.MachineDaw.setChannel(dawModel, moduleId, patch);
        syncDaw();
      },
      onMasterChange: (patch) => {
        window.MachineDaw.setMaster(dawModel, patch);
        syncDaw();
      },
      onOctaveChange: (octave) => {
        window.MachineDaw.setKeyboardOctave(dawModel, octave);
        syncDaw();
      },
      onNoteOn: (note, velocity) => {
        handleDawNoteOn(note, velocity);
      },
      onNoteOff: (note) => {
        dawAudio.noteOff(note);
        syncDawTransport();
      },
      onTransportToggle: () => {
        toggleDaw();
      },
    },
  });

  // --- Workflow- und Transport-Funktionen ----------------------------------

  function updateMachineWorkflow(workflow) {
    machineState.workflow = workflow;
    machineAudio.update(workflow);
  }

  function updateMachineAudioInput() {
    const rate = Math.max(0, machineState.rate);
    machineAudio.setInput({
      primeValue: machineState.primeValue,
      astroSeed: machineState.astroInput.longitudeSeed,
      entropyRate: rate / (1 + rate),
    });
  }

  function renderMachine() {
    machineView.render(machineState);
    updateMachineAudioInput();
  }

  function randomizeMachineWorkflow(timestamp, charge = false) {
    if (charge) {
      // Manuelles Randomize kostet Entropie (Auto-Randomize bleibt gratis).
      const spent = window.MachineGame.spendEntropy(machineState, window.MachineGame.RANDOMIZE_COST);
      if (!spent.ok) {
        machineView.setMessage(spent.reason);
        return;
      }
      machineView.setMessage("");
    }
    const workflow = window.MachineGame.randomizeWorkflow(machineState, timestamp);
    machineView.renderWorkflow(workflow);
    machineAudio.update(workflow);
    machineView.render(machineState);
    // Melodie spielt mit: Randomize würfelt auch die DAW-Modul-Parameter neu.
    window.MachineDaw.randomizeParams(dawModel);
    syncDaw();
  }

  function syncMachineAudio() {
    const status = machineAudio.getStatus();
    machineView.renderAudio(status);
    machineView.renderScope(status.running ? machineAudio.getWaveform() : null);
  }

  async function toggleBeat() {
    if (beatAudio.getStatus().running) {
      beatAudio.stop();
      beatView.setMessage("");
      syncBeat();
      return;
    }
    const unlocked = await unlockAudio();
    if (!unlocked || !audioContext) {
      beatView.setMessage("Audio konnte nicht entsperrt werden. Bitte erneut klicken oder eine Taste drücken.");
      syncBeat();
      return;
    }
    try {
      // FX-Spur nutzt die gebauten Pad-Parameter (Dauer/Intensitaet),
      // das Modulations-Rack steuert LFO und Loop-Trigger.
      beatAudio.start(audioContext, beatSong, beatEffects, mixerOutput("beat"), () => fxState, () => beatModulation);
      beatView.setMessage("");
    } catch (error) {
      const message = error && error.message ? error.message : String(error);
      beatView.setMessage(`Beat konnte nicht starten: ${message}`);
      console.error(error);
    }
    syncBeat();
  }

  // Spiegelt die Position des laufenden Beat-Songs in den Status der
  // folgenden Editoren (Bass/Melodie), damit deren Playhead die Song-
  // Position zeigt — unabhaengig vom eigenen Transport.
  function withSongPosition(status) {
    const beat = beatAudio.getStatus();
    if (!beat.running || !Number.isFinite(beat.currentStep)) {
      return { ...status, songStep: null, songLength: null };
    }
    return {
      ...status,
      songStep: beat.currentStep,
      songLength: Number.isFinite(beat.stepCount) && beat.stepCount > 0 ? beat.stepCount : null,
    };
  }

  function syncBeat() {
    const status = beatAudio.getStatus();
    beatView.renderTransport(status);
    beatModView.render(beatModulation, beatSong.tempo);
    // Tab-Badge zeigt die Position in der Chain, solange der Beat laeuft.
    if (status.running) {
      const tabAudio = document.querySelector("#machine-tab-audio");
      if (tabAudio) {
        const chainPos = Number.isFinite(status.chainPos) ? status.chainPos : 0;
        const localStep = Number.isFinite(status.localStep) ? status.localStep : status.currentStep;
        const stepCount = Number.isFinite(status.stepCount) ? status.stepCount : 16;
        tabAudio.value = `P${chainPos + 1} · ${((localStep % 16) + 16) % 16 + 1}/${stepCount}`;
      }
    }
  }

  async function toggleBass() {
    if (bassAudio.getStatus().running) {
      bassAudio.stop();
      bassView.setMessage("");
      syncBass();
      return;
    }
    const unlocked = await unlockAudio();
    if (!unlocked || !audioContext) {
      bassView.setMessage("Audio konnte nicht entsperrt werden. Bitte erneut klicken oder eine Taste drücken.");
      syncBass();
      return;
    }
    try {
      bassAudio.start(audioContext, bassModel, mixerOutput("bass"), followingStartStep(bassModel.steps.length), () => bassModulation);
      bassView.setMessage("");
    } catch (error) {
      const message = error && error.message ? error.message : String(error);
      bassView.setMessage(`Bass konnte nicht starten: ${message}`);
      console.error(error);
    }
    syncBass();
  }

  function syncBass() {
    const status = bassAudio.getStatus();
    bassView.render(bassModel, withSongPosition(status));
    bassModView.render(bassModulation, bassModel.tempo);
    const tabBass = document.querySelector("#machine-tab-bass");
    if (tabBass) {
      tabBass.value = status.running ? `Schritt ${(status.currentStep % 16) + 1}/16` : "aus";
    }
  }

  // Effekt-Pad ausloesen: erst Audio entsperren, dann synthetisieren und
  // den Trigger im Modell zaehlen.
  async function triggerFx(id) {
    const unlocked = audioContext && audioContext.state === "running" ? true : await unlockAudio();
    if (!unlocked || !audioContext) {
      syncFx();
      return;
    }
    try {
      fxAudio.trigger(audioContext, fxState, id, mixerOutput("beat"));
      fxState = window.FxGame.trigger(fxState, id, Date.now() / 1000);
    } catch (error) {
      console.error(error);
    }
    syncFx();
  }

  function syncFx() {
    fxView.render(fxState, Date.now() / 1000);
  }

  // --- Melodie-Soundweg: DAW-Rack oder eigener Synth ---------------------
  // Rack-Modus (Default): Die Piano-Roll triggert das DAW-Rack per
  // noteOn/noteOff mit Velocity und Dauer — was oben im Rack designt wird,
  // hoert man unten. Eigener Synth: bisherige MelodyAudio-Engine mit
  // Waveform/Oktave/Gain und Modulations-Sektion.
  const SOUND_MODE_KEY = "primetime.melodysoundmode.v1";
  function loadSoundMode() {
    try {
      const storage = getBrowserStorage();
      const stored = storage ? storage.getItem(SOUND_MODE_KEY) : null;
      return stored === "synth" ? "synth" : "rack";
    } catch (error) {
      return "rack";
    }
  }
  let melodySoundMode = loadSoundMode();

  // Rack-Trigger: Der Melodie-Scheduler plant mit Lookahead voraus —
  // Note-On wird auf den geplanten Zeitpunkt verzoegert, Note-Off folgt
  // nach der Notendauer. Retrigger derselben Midi ersetzt alte Timer,
  // damit kein frueheres Note-Off die neue Stimme abwuergt.
  const rackNotes = new Map();
  function rackClearTimer(timer) {
    if (timer && typeof window.clearTimeout === "function") {
      window.clearTimeout(timer);
    }
  }
  function rackTrigger(note) {
    if (!audioContext || !dawAudio.getStatus().running) {
      return;
    }
    const midi = note.midi;
    const previous = rackNotes.get(midi);
    if (previous) {
      rackClearTimer(previous.onTimer);
      rackClearTimer(previous.offTimer);
    }
    const entry = { onTimer: null, offTimer: null };
    const delayMs = Math.max(0, (note.time - audioContext.currentTime) * 1000);
    entry.onTimer = window.setTimeout(() => {
      if (!dawAudio.getStatus().running) {
        rackNotes.delete(midi);
        return;
      }
      dawAudio.noteOn(midi, note.velocity);
      entry.offTimer = window.setTimeout(() => {
        rackNotes.delete(midi);
        if (dawAudio.getStatus().running) {
          dawAudio.noteOff(midi);
        }
      }, Math.max(30, note.duration * 1000));
    }, delayMs);
    rackNotes.set(midi, entry);
  }

  function rackAllNotesOff() {
    for (const entry of rackNotes.values()) {
      rackClearTimer(entry.onTimer);
      rackClearTimer(entry.offTimer);
    }
    rackNotes.clear();
    if (dawAudio.getStatus().running) {
      dawAudio.allNotesOff();
    }
  }

  async function ensureDawRunning() {
    if (dawAudio.getStatus().running) {
      return true;
    }
    return startDaw();
  }

  async function toggleMelody() {
    if (melodyAudio.getStatus().running) {
      melodyAudio.stop();
      rackAllNotesOff();
      melodyView.setMessage("");
      syncMelody();
      return;
    }
    const unlocked = await unlockAudio();
    if (!unlocked || !audioContext) {
      melodyView.setMessage("Audio konnte nicht entsperrt werden. Bitte erneut klicken oder eine Taste drücken.");
      syncMelody();
      return;
    }
    try {
      if (melodySoundMode === "rack" && !(await ensureDawRunning())) {
        melodyView.setMessage("DAW-Rack konnte nicht starten. Bitte erneut klicken.");
        syncMelody();
        return;
      }
      melodyAudio.start(
        audioContext,
        melodyModel,
        mixerOutput("studio"),
        followingStartStep(melodyModel.length),
        () => melodyModulation,
        melodySoundMode === "rack" ? rackTrigger : null,
      );
      melodyView.setMessage("");
    } catch (error) {
      const message = error && error.message ? error.message : String(error);
      melodyView.setMessage(`Melodie konnte nicht starten: ${message}`);
      console.error(error);
    }
    syncMelody();
  }

  function syncMelody() {
    const status = melodyAudio.getStatus();
    melodyView.render(melodyModel, withSongPosition(status));
    melodyModView.render(melodyModulation, melodyModel.tempo);
    const tabDaw = document.querySelector("#machine-tab-daw");
    if (tabDaw && status.running) {
      const steps = Number.isFinite(status.steps) && status.steps > 0 ? status.steps : 16;
      tabDaw.value = `Schritt ${(status.currentStep % steps) + 1}/${steps}`;
    }
  }

  async function toggleBegleitung() {
    if (begleitungAudio.getStatus().running) {
      begleitungAudio.stop();
      rackAllNotesOff();
      begleitungView.setMessage("");
      syncBegleitung();
      return;
    }
    const unlocked = await unlockAudio();
    if (!unlocked || !audioContext) {
      begleitungView.setMessage("Audio konnte nicht entsperrt werden. Bitte erneut klicken oder eine Taste drücken.");
      syncBegleitung();
      return;
    }
    try {
      if (melodySoundMode === "rack" && !(await ensureDawRunning())) {
        begleitungView.setMessage("DAW-Rack konnte nicht starten. Bitte erneut klicken.");
        syncBegleitung();
        return;
      }
      begleitungAudio.start(
        audioContext,
        begleitungModel,
        mixerOutput("begleitung"),
        followingStartStep(begleitungModel.length),
        () => begleitungModulation,
        melodySoundMode === "rack" ? rackTrigger : null,
      );
      begleitungView.setMessage("");
    } catch (error) {
      const message = error && error.message ? error.message : String(error);
      begleitungView.setMessage(`Begleitung konnte nicht starten: ${message}`);
      console.error(error);
    }
    syncBegleitung();
  }

  function syncBegleitung() {
    const status = begleitungAudio.getStatus();
    begleitungView.render(begleitungModel, withSongPosition(status));
    begleitungModView.render(begleitungModulation, begleitungModel.tempo);
    const tabBegleitung = document.querySelector("#machine-tab-begleitung");
    if (tabBegleitung) {
      const steps = Math.max(1, begleitungModel.length);
      tabBegleitung.value = status.running && Number.isFinite(status.currentStep)
        ? `Schritt ${(status.currentStep % steps) + 1}/${steps}`
        : "aus";
    }
  }

  // Song-Entropie am Master messen und den 30-Sekunden-Hold verfolgen.
  // Im Studio haengt kein Wettbuero daran: die Messung laeuft mit
  // owned=true (Hold/Progress-Logik aktiv), aber eine Auszahlung
  // (result.awarded) wird bewusst nicht gutgeschrieben — es gibt weder
  // Scribs noch Wetten, die sie skalieren koennten.
  function syncSongEntropy(now) {
    const owned = true;
    let raw = 0;
    const analyser = mixerGraph && mixerGraph.masterAnalyser;
    if (analyser && typeof analyser.getByteFrequencyData === "function") {
      const bins = analyser.frequencyBinCount || (analyser.fftSize ? analyser.fftSize / 2 : 512);
      const data = new Uint8Array(bins);
      analyser.getByteFrequencyData(data);
      raw = window.EntropyScore.spectralEntropy(data);
    }
    const result = window.EntropyScore.sample(songScore, raw, now, owned);
    if (result.awarded) {
      // Hold erreicht: Zaehler steht im Score, ausgezahlt wird nichts.
      songScore.lastPayout = 0;
    }
    const openBets = 0;
    const streak = 0;
    entropyScoreView.render({
      value: songScore.value,
      threshold: songScore.threshold,
      holdSeconds: songScore.holdSeconds,
      progress: window.EntropyScore.progress(songScore, now),
      remaining: window.EntropyScore.remaining(songScore, now),
      payout: window.EntropyScore.payoutFor({ openBets, streak }, songScore.base),
      openBets,
      streak,
      locked: false,
      awards: songScore.awards,
      lastPayout: songScore.lastPayout,
      lastAwardAt: songScore.lastAwardAt,
      now,
      history: songScore.history,
    });
  }

  // --- Audio-Unlock und DAW-Transport --------------------------------------

  async function unlockAudio() {
    if (!AudioContextClass) {
      return false;
    }

    try {
      if (!audioContext) {
        audioContext = new AudioContextClass();
      }
      if (!mixerGraph) {
        mixerGraph = buildMixerGraph(audioContext);
        applyMixer();
      }

      if (audioContext.state !== "running") {
        await audioContext.resume();
      }

      return audioContext.state === "running";
    } catch (error) {
      console.error(error);
      return false;
    }
  }

  async function toggleMachineAudio() {
    if (machineAudio.getStatus().running) {
      machineAudio.stop();
      machineView.setMessage("");
      syncMachineAudio();
      return;
    }

    const unlocked = await unlockAudio();
    if (!unlocked || !audioContext) {
      machineView.setMessage("Audio konnte nicht entsperrt werden. Bitte erneut klicken oder eine Taste drücken.");
      syncMachineAudio();
      return;
    }

    try {
      machineAudio.start(audioContext, machineState.workflow, mixerMasterInput());
      machineView.setMessage("");
    } catch (error) {
      const message = error && error.message ? error.message : String(error);
      machineView.setMessage(`Audio konnte nicht starten: ${message}`);
      console.error(error);
    }
    syncMachineAudio();
  }

  function syncDaw() {
    const snapshot = window.MachineDaw.getSnapshot(dawModel);
    dawAudio.sync(snapshot);
    dawView.render(snapshot);
    syncDawTransport();
  }

  function syncDawTransport() {
    dawView.renderTransport(dawAudio.getStatus());
  }

  async function startDaw() {
    const unlocked = await unlockAudio();
    if (!unlocked || !audioContext) {
      return false;
    }
    try {
      dawAudio.start(audioContext, window.MachineDaw.getSnapshot(dawModel), mixerOutput("studio"));
    } catch (error) {
      console.error(error);
      return false;
    }
    syncDawTransport();
    return true;
  }

  // --- Sound-Modus-Umschalter und Rack-Presets ---------------------------
  function applySoundMode(mode) {
    melodySoundMode = mode === "synth" ? "synth" : "rack";
    try {
      const storage = getBrowserStorage();
      if (storage) {
        storage.setItem(SOUND_MODE_KEY, melodySoundMode);
      }
    } catch (error) {
      /* Speicher egal */
    }
    const select = document.querySelector("#daw-soundmode");
    if (select) {
      select.value = melodySoundMode;
    }
    // Laufende Melodien neu starten, damit der Modus sofort greift.
    const melodyRunning = melodyAudio.getStatus().running;
    const begleitungRunning = begleitungAudio.getStatus().running;
    if (melodyRunning) {
      melodyAudio.stop();
      rackAllNotesOff();
    }
    if (begleitungRunning) {
      begleitungAudio.stop();
      rackAllNotesOff();
    }
    if (melodyRunning) {
      toggleMelody().catch((error) => console.error(error));
    }
    if (begleitungRunning) {
      toggleBegleitung().catch((error) => console.error(error));
    }
    syncMelody();
    syncBegleitung();
  }

  const DAW_PRESETS_KEY = "primetime.dawpresets.v1";
  function loadDawPresets() {
    try {
      const storage = getBrowserStorage();
      const parsed = JSON.parse((storage && storage.getItem(DAW_PRESETS_KEY)) || "[]");
      return Array.isArray(parsed) ? parsed.filter((preset) => preset && preset.model) : [];
    } catch (error) {
      return [];
    }
  }
  let dawPresets = loadDawPresets();

  function persistDawPresets() {
    try {
      const storage = getBrowserStorage();
      if (storage) {
        storage.setItem(DAW_PRESETS_KEY, JSON.stringify(dawPresets));
      }
    } catch (error) {
      /* Speicher egal */
    }
  }

  function renderDawPresets(selectedId) {
    const select = document.querySelector("#daw-preset-select");
    if (!select || typeof select.replaceChildren !== "function") {
      return;
    }
    const options = dawPresets.map((preset) => {
      const option = document.createElement("option");
      option.value = preset.id;
      option.textContent = preset.name;
      return option;
    });
    select.replaceChildren(...options);
    if (selectedId) {
      select.value = selectedId;
    }
  }

  function wireDawSoundControls() {
    const modeSelect = document.querySelector("#daw-soundmode");
    if (modeSelect) {
      modeSelect.value = melodySoundMode;
      modeSelect.addEventListener("change", () => applySoundMode(modeSelect.value));
    }
    const nameInput = document.querySelector("#daw-preset-name");
    const saveButton = document.querySelector("#daw-preset-save");
    const select = document.querySelector("#daw-preset-select");
    const loadButton = document.querySelector("#daw-preset-load");
    const deleteButton = document.querySelector("#daw-preset-delete");
    if (saveButton) {
      saveButton.addEventListener("click", () => {
        const name = (nameInput && nameInput.value ? String(nameInput.value).trim() : "")
          || `Sound ${dawPresets.length + 1}`;
        const preset = {
          id: `preset-${Date.now()}`,
          name: name.slice(0, 60),
          savedAt: Date.now(),
          model: window.MachineDaw.extractRackModel(dawModel),
        };
        dawPresets.push(preset);
        persistDawPresets();
        renderDawPresets(preset.id);
        if (nameInput) {
          nameInput.value = "";
        }
      });
    }
    if (loadButton) {
      loadButton.addEventListener("click", () => {
        const id = select ? select.value : "";
        const preset = dawPresets.find((candidate) => candidate.id === id);
        if (!preset) {
          return;
        }
        const result = window.MachineDaw.applyRackModel(dawModel, preset.model);
        if (result.ok) {
          syncDaw();
        }
      });
    }
    if (deleteButton) {
      deleteButton.addEventListener("click", () => {
        const id = select ? select.value : "";
        const before = dawPresets.length;
        dawPresets = dawPresets.filter((candidate) => candidate.id !== id);
        if (dawPresets.length !== before) {
          persistDawPresets();
          renderDawPresets();
        }
      });
    }
    renderDawPresets();
  }

  async function toggleDaw() {
    if (dawAudio.getStatus().running) {
      dawAudio.allNotesOff();
      dawAudio.stop();
      syncDawTransport();
      return;
    }
    await startDaw();
  }

  async function handleDawNoteOn(note, velocity) {
    // Tastendruck ist eine Nutzer-Geste: die DAW startet bei Bedarf selbst.
    if (!dawAudio.getStatus().running) {
      const started = await startDaw();
      if (!started) {
        return;
      }
    }
    dawAudio.noteOn(note, velocity);
    syncDawTransport();
  }

  // --- Tick- und Render-Loops ----------------------------------------------

  // 200-ms-Takt: bei Sekundenwechsel laeuft der Machine-Tick (Primzahl-
  // Erkennung, Entropie, Workflow) samt Auto-Randomize; die Song-Entropie
  // wird in jedem Tick gemessen (nicht im rAF-Loop, der in Hintergrund-
  // Tabs pausiert).
  function tick() {
    const timestamp = Math.floor(Date.now() / 1000);
    if (timestamp !== displayedTimestamp) {
      displayedTimestamp = timestamp;
      displayedPrime = window.PrimeTimestamp.isPrime(timestamp);
      window.MachineGame.tick(machineState, timestamp, displayedPrime);
      renderMachine();

      const autoRandomizeStage = Math.floor(machineState.entropy / AUTO_RANDOMIZE_ENTROPY_STEP);
      if (machineState.workflow.autoRandomize && autoRandomizeStage > lastAutoRandomizeStage) {
        lastAutoRandomizeStage = autoRandomizeStage;
        randomizeMachineWorkflow(timestamp);
      } else if (!machineState.workflow.autoRandomize) {
        lastAutoRandomizeStage = autoRandomizeStage;
      }
    }
    syncSongEntropy(Date.now() / 1000);
  }

  // Render-Loop: alle 80 ms die laufenden Engines in die Views spiegeln,
  // dazu den Melodie-Playhead-Sync und das Master-Display im Mixer-Tab.
  function loop() {
    const frameAt = Date.now();
    if (lastFrameRenderAt === null || frameAt - lastFrameRenderAt >= 80) {
      syncMachineAudio();
      syncBeat();
      syncBass();
      syncMixer();
      // Melodie-Editor spiegelt die Song-Position des Beats (Playhead in
      // allen Editoren) — aber nur bei Schrittwechsel neu zeichnen, die
      // Piano-Roll ist rechenintensiv. Bass wird oben schon jede Runde
      // gerendert und bekommt die Position ueber withSongPosition.
      const beatStatus = beatAudio.getStatus();
      if (beatStatus.running && Number.isFinite(beatStatus.currentStep)) {
        if (beatStatus.currentStep !== lastSongStepSeen) {
          lastSongStepSeen = beatStatus.currentStep;
          syncMelody();
          syncBegleitung();
        }
      } else if (lastSongStepSeen !== null) {
        lastSongStepSeen = null;
        syncMelody();
        syncBegleitung();
      }
      lastFrameRenderAt = frameAt;
    }
    // Master-Display im Mixer-Tab: Visualisierung des Summen-Signals
    // hinter dem Master-Fader (unabhaengig davon, welche Engine laeuft).
    // Nur zeichnen, wenn der Mixer-Tab sichtbar ist — das Spektrum zu
    // malen, waehrend das Panel versteckt ist, waere reine Verschwendung.
    if (mixerPanelEl === null) {
      mixerPanelEl = document.querySelector('[data-machine-panel="mixer"]');
    }
    const mixerPanelVisible = !mixerPanelEl || !mixerPanelEl.hidden;
    const masterAnalyser = mixerPanelVisible && mixerGraph && mixerGraph.masterAnalyser;
    if (masterAnalyser && typeof masterAnalyser.getByteTimeDomainData === "function") {
      const timeData = new Uint8Array(masterAnalyser.fftSize || 1024);
      masterAnalyser.getByteTimeDomainData(timeData);
      let frequencyData = null;
      if (typeof masterAnalyser.getByteFrequencyData === "function") {
        frequencyData = new Uint8Array(masterAnalyser.frequencyBinCount || (masterAnalyser.fftSize ? masterAnalyser.fftSize / 2 : 512));
        masterAnalyser.getByteFrequencyData(frequencyData);
      }
      let energy = 0;
      for (let index = 0; index < timeData.length; index += 1) {
        const centered = (timeData[index] - 128) / 128;
        energy += centered * centered;
      }
      dawView.renderVisualization({
        waveform: timeData,
        frequency: frequencyData,
        level: Math.sqrt(energy / Math.max(1, timeData.length)),
        time: frameAt / 1000,
      });
    }
    window.requestAnimationFrame(loop);
  }

  // Zurueck aus dem Hintergrund-Tab: sofort einen Tick nachholen.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      tick();
    }
  });

  // --- Init ----------------------------------------------------------------

  syncDaw();
  wireDawSoundControls();
  beatView.render(beatSong, beatAudio.getStatus());
  syncBass();
  syncMelody();
  syncBegleitung();
  syncFx();
  syncSongEntropy(Date.now() / 1000);
  syncMixer();
  syncMachineAudio();
  tick();
  window.setInterval(tick, 200);
  window.requestAnimationFrame(loop);
})();
