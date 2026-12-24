const assert = require("node:assert/strict");
const test = require("node:test");
const Mixer = require("../mixer.js");

test("standard-mixer hat eine tonspur pro klingender audio-quelle", () => {
  const mixer = Mixer.createMixer();
  assert.deepEqual(mixer.channels.map((c) => c.id), ["beat", "studio", "begleitung", "bass"]);
  assert.deepEqual(mixer.channels.map((c) => c.label), ["Beat", "Melodie", "Begleitung", "Bass"]);
  assert.equal(mixer.master.gain, 0.9);
  assert.ok(mixer.channels.every((c) => c.gain > 0 && !c.mute && !c.solo));
});

test("gain und pan werden geclampt", () => {
  const mixer = Mixer.createMixer();
  assert.equal(Mixer.setChannelGain(mixer, "beat", 5).gain, 1.5);
  assert.equal(Mixer.setChannelGain(mixer, "beat", -2).gain, 0);
  assert.equal(Mixer.setChannelPan(mixer, "beat", -5).pan, -1);
  assert.equal(Mixer.setChannelPan(mixer, "beat", 5).pan, 1);
  assert.equal(Mixer.setChannelGain(mixer, "gibt-es-nicht", 1).ok, false);
  Mixer.setMasterGain(mixer, 42);
  assert.equal(mixer.master.gain, 1.5);
});

test("mute schaltet den kanal stumm", () => {
  const mixer = Mixer.createMixer();
  const before = Mixer.effectiveGain(mixer, "beat");
  assert.ok(before > 0);
  Mixer.toggleMute(mixer, "beat");
  assert.equal(Mixer.effectiveGain(mixer, "beat"), 0);
  assert.ok(Mixer.effectiveGain(mixer, "studio") > 0, "andere Kanaele bleiben");
  Mixer.toggleMute(mixer, "beat");
  assert.equal(Mixer.effectiveGain(mixer, "beat"), before);
});

test("solo hat Vorrang: nur solo-kanaele sind hoorbar", () => {
  const mixer = Mixer.createMixer();
  assert.equal(Mixer.anySolo(mixer), false);
  Mixer.toggleSolo(mixer, "studio");
  assert.equal(Mixer.anySolo(mixer), true);
  assert.equal(Mixer.effectiveGain(mixer, "studio") > 0, true, "Solo-Kanal hoerbar");
  assert.equal(Mixer.effectiveGain(mixer, "beat"), 0, "Nicht-Solo stumm");
  assert.equal(Mixer.effectiveGain(mixer, "begleitung"), 0);
  // Mute schlaegt auch Solo.
  Mixer.toggleMute(mixer, "studio");
  assert.equal(Mixer.effectiveGain(mixer, "studio"), 0);
  Mixer.toggleSolo(mixer, "studio");
  assert.equal(Mixer.anySolo(mixer), false);
  assert.ok(Mixer.effectiveGain(mixer, "beat") > 0, "ohne Solo wieder alle");
});

test("eq startet neutral und wird pro band geclampt", () => {
  const mixer = Mixer.createMixer();
  for (const channel of mixer.channels) {
    assert.deepEqual(channel.eq, { low: 0, mid: 0, high: 0 });
  }
  assert.deepEqual(mixer.master.eq, { low: 0, mid: 0, high: 0 });

  assert.deepEqual(Mixer.setChannelEq(mixer, "beat", "low", 6), { ok: true, band: "low", db: 6 });
  assert.equal(mixer.channels[0].eq.low, 6);
  assert.equal(Mixer.setChannelEq(mixer, "beat", "high", 99).db, Mixer.EQ_MAX, "nach oben geclampt");
  assert.equal(Mixer.setChannelEq(mixer, "beat", "mid", -99).db, Mixer.EQ_MIN, "nach unten geclampt");
  assert.equal(Mixer.setChannelEq(mixer, "beat", "volumen", 3).ok, false, "unbekanntes Band");
  assert.equal(Mixer.setChannelEq(mixer, "gibt-es-nicht", "low", 3).ok, false, "unbekannter Kanal");
  // Andere Kanaele bleiben neutral.
  assert.deepEqual(mixer.channels[1].eq, { low: 0, mid: 0, high: 0 });
});

test("master-eq wird separat gesetzt und geclampt", () => {
  const mixer = Mixer.createMixer();
  assert.deepEqual(Mixer.setMasterEq(mixer, "mid", -3), { ok: true, band: "mid", db: -3 });
  assert.equal(mixer.master.eq.mid, -3);
  assert.equal(Mixer.setMasterEq(mixer, "high", 50).db, Mixer.EQ_MAX);
  assert.equal(Mixer.setMasterEq(mixer, "unsinn", 1).ok, false);
  // Kanal-EQs bleiben unberuehrt.
  assert.ok(mixer.channels.every((c) => c.eq.low === 0 && c.eq.mid === 0 && c.eq.high === 0));
});

test("eq-werte ueberleben die normalisierung beim erneuten anlegen", () => {
  const mixer = Mixer.createMixer([
    { id: "beat", label: "Beat", eq: { low: 4, mid: -2, high: 99 } },
  ]);
  assert.deepEqual(mixer.channels[0].eq, { low: 4, mid: -2, high: Mixer.EQ_MAX });
});

test("formatierung fuer gain, pan und eq", () => {
  assert.equal(Mixer.formatGain(0.85), "85 %");
  assert.equal(Mixer.formatGain(1.5), "150 %");
  assert.equal(Mixer.formatPan(0), "Mitte");
  assert.equal(Mixer.formatPan(-0.5), "L50");
  assert.equal(Mixer.formatPan(1), "R100");
  assert.equal(Mixer.formatEq(0), "0 dB");
  assert.equal(Mixer.formatEq(3), "+3 dB");
  assert.equal(Mixer.formatEq(-4.5), "-4,5 dB");
  assert.equal(Mixer.formatEq(99), "+12 dB");
});

test("sounddesign-felder haben neutrale defaults (bestandsklang unveraendert)", () => {
  const mixer = Mixer.createMixer();
  for (const channel of mixer.channels) {
    assert.deepEqual(channel.filter, { type: "lowpass", cutoff: Mixer.CUTOFF_DEFAULT, resonance: Mixer.RESONANCE_DEFAULT });
    assert.equal(channel.drive, 0);
    assert.deepEqual(channel.delay, { time: Mixer.DELAY_TIME_DEFAULT, feedback: Mixer.DELAY_FEEDBACK_DEFAULT, mix: 0 });
    assert.deepEqual(channel.reverb, { size: Mixer.REVERB_SIZE_DEFAULT, mix: 0 });
  }
});

test("filter-setter: partielle patches, clamping und typ-pruefung", () => {
  const mixer = Mixer.createMixer();
  assert.equal(Mixer.setChannelFilter(mixer, "beat", { type: "highpass" }).ok, true);
  assert.equal(mixer.channels[0].filter.type, "highpass");
  assert.equal(mixer.channels[0].filter.cutoff, Mixer.CUTOFF_DEFAULT, "andere felder bleiben");
  Mixer.setChannelFilter(mixer, "beat", { cutoff: 5 });
  assert.equal(mixer.channels[0].filter.cutoff, Mixer.CUTOFF_MIN);
  Mixer.setChannelFilter(mixer, "beat", { cutoff: 999999 });
  assert.equal(mixer.channels[0].filter.cutoff, Mixer.CUTOFF_MAX);
  Mixer.setChannelFilter(mixer, "beat", { resonance: 0 });
  assert.equal(mixer.channels[0].filter.resonance, Mixer.RESONANCE_MIN);
  Mixer.setChannelFilter(mixer, "beat", { type: "unsinn" });
  assert.equal(mixer.channels[0].filter.type, "highpass", "ungueltiger typ wird ignoriert");
  assert.equal(Mixer.setChannelFilter(mixer, "gibt-es-nicht", { cutoff: 100 }).ok, false);
});

test("drive-, delay- und reverb-setter clamping und partielle patches", () => {
  const mixer = Mixer.createMixer();
  Mixer.setChannelDrive(mixer, "studio", 2);
  assert.equal(mixer.channels[1].drive, Mixer.DRIVE_MAX);
  Mixer.setChannelDrive(mixer, "studio", -1);
  assert.equal(mixer.channels[1].drive, 0);

  Mixer.setChannelDelay(mixer, "studio", { mix: 0.5 });
  assert.equal(mixer.channels[1].delay.mix, 0.5);
  assert.equal(mixer.channels[1].delay.time, Mixer.DELAY_TIME_DEFAULT, "zeit bleibt");
  Mixer.setChannelDelay(mixer, "studio", { time: 99, feedback: 99 });
  assert.equal(mixer.channels[1].delay.time, Mixer.DELAY_TIME_MAX);
  assert.equal(mixer.channels[1].delay.feedback, Mixer.DELAY_FEEDBACK_MAX);

  Mixer.setChannelReverb(mixer, "studio", { mix: 1 });
  assert.equal(mixer.channels[1].reverb.mix, 1);
  Mixer.setChannelReverb(mixer, "studio", { size: 0 });
  assert.equal(mixer.channels[1].reverb.size, Mixer.REVERB_SIZE_MIN);
  Mixer.setChannelReverb(mixer, "studio", { size: 99 });
  assert.equal(mixer.channels[1].reverb.size, Mixer.REVERB_SIZE_MAX);
  assert.equal(Mixer.setChannelDelay(mixer, "gibt-es-nicht", { mix: 1 }).ok, false);
  assert.equal(Mixer.setChannelReverb(mixer, "gibt-es-nicht", { mix: 1 }).ok, false);
  assert.equal(Mixer.setChannelDrive(mixer, "gibt-es-nicht", 1).ok, false);
});

test("normalisierung uebernimmt sounddesign-rohwerte mit clamping", () => {
  const mixer = Mixer.createMixer([
    {
      id: "beat",
      label: "Beat",
      filter: { type: "bandpass", cutoff: 100000, resonance: -5 },
      drive: 7,
      delay: { time: 0.001, feedback: 5, mix: 2 },
      reverb: { size: 999, mix: -1 },
    },
  ]);
  const channel = mixer.channels[0];
  assert.deepEqual(channel.filter, { type: "bandpass", cutoff: Mixer.CUTOFF_MAX, resonance: Mixer.RESONANCE_MIN });
  assert.equal(channel.drive, Mixer.DRIVE_MAX);
  assert.deepEqual(channel.delay, { time: Mixer.DELAY_TIME_MIN, feedback: Mixer.DELAY_FEEDBACK_MAX, mix: 1 });
  assert.deepEqual(channel.reverb, { size: Mixer.REVERB_SIZE_MAX, mix: 0 });
});

test("drive-kurve: null bei 0, saettigend bei amount > 0", () => {
  assert.equal(Mixer.makeDriveCurve(0), null);
  assert.equal(Mixer.makeDriveCurve(-1), null);
  const curve = Mixer.makeDriveCurve(0.5);
  assert.equal(curve.length, 1024);
  // Kurve ist ungerade und saettigt gegen +/-1.
  assert.ok(Math.abs(curve[0] + 1) < 1e-6);
  assert.ok(Math.abs(curve[1023] - 1) < 1e-6);
  assert.ok(Math.abs(curve[511] + curve[512]) < 1e-6, "kurve ist ungerade um die mitte");
  const soft = Mixer.makeDriveCurve(0.1);
  assert.ok(Math.abs(soft[256]) < Math.abs(curve[256]), "mehr drive = staerkere saettigung");
});

test("reverb-send und master-return haben neutrale defaults", () => {
  const mixer = Mixer.createMixer();
  assert.ok(mixer.channels.every((c) => c.reverbSend === 0), "Send default 0");
  assert.equal(mixer.master.reverbReturn, Mixer.MASTER_REVERB_RETURN_DEFAULT);
  assert.equal(mixer.master.reverbSize, Mixer.MASTER_REVERB_SIZE_DEFAULT);
});

test("send/return-setter clamping", () => {
  const mixer = Mixer.createMixer();
  assert.equal(Mixer.setChannelReverbSend(mixer, "beat", 0.5).reverbSend, 0.5);
  assert.equal(mixer.channels[0].reverbSend, 0.5);
  Mixer.setChannelReverbSend(mixer, "beat", 99);
  assert.equal(mixer.channels[0].reverbSend, Mixer.REVERB_SEND_MAX);
  Mixer.setChannelReverbSend(mixer, "beat", -1);
  assert.equal(mixer.channels[0].reverbSend, 0);
  assert.equal(Mixer.setChannelReverbSend(mixer, "gibt-es-nicht", 1).ok, false);

  Mixer.setMasterReverbReturn(mixer, 42);
  assert.equal(mixer.master.reverbReturn, 1.5);
  Mixer.setMasterReverbReturn(mixer, 0.7);
  assert.equal(mixer.master.reverbReturn, 0.7);
  Mixer.setMasterReverbSize(mixer, 99);
  assert.equal(mixer.master.reverbSize, Mixer.REVERB_SIZE_MAX);
  Mixer.setMasterReverbSize(mixer, 0);
  assert.equal(mixer.master.reverbSize, Mixer.REVERB_SIZE_MIN);
});

test("normalisierung uebernimmt reverbSend mit clamping", () => {
  const mixer = Mixer.createMixer([{ id: "beat", label: "Beat", reverbSend: 7 }]);
  assert.equal(mixer.channels[0].reverbSend, Mixer.REVERB_SEND_MAX);
});
