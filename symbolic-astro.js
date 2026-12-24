(function attachSymbolicAstro(root, factory) {
  const astronomy = root.Astronomy || (typeof require === "function" ? require("astronomy-engine") : null);
  const astroData = root.AstroData || (typeof require === "function" ? require("./astro.js") : null);
  const api = factory(astronomy, astroData);

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }

  root.SymbolicAstro = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createSymbolicAstro(Astronomy, AstroData) {
  "use strict";

  if (!Astronomy || !AstroData) {
    throw new Error("Symbolic Astro benötigt Astronomy Engine und AstroData.");
  }

  const BODY_NAMES = Object.freeze({
    Sun: "Sonne",
    Moon: "Mond",
    Mercury: "Merkur",
    Venus: "Venus",
    Mars: "Mars",
    Jupiter: "Jupiter",
    Saturn: "Saturn",
    Uranus: "Uranus",
    Neptune: "Neptun",
    Pluto: "Pluto",
  });
  const BODY_SHORT = Object.freeze({
    Sun: "So",
    Moon: "Mo",
    Mercury: "Me",
    Venus: "Ve",
    Mars: "Ma",
    Jupiter: "Ju",
    Saturn: "Sa",
    Uranus: "Ur",
    Neptune: "Ne",
    Pluto: "Pl",
  });
  const SIGNS = Object.freeze([
    { name: "Widder", short: "Wid", element: "Feuer", modality: "Kardinal", ruler: "Mars", decanRulers: ["Mars", "Sun", "Venus"], meaning: "Initiativkraft, Mut und klare Kante" },
    { name: "Stier", short: "Sti", element: "Erde", modality: "Fix", ruler: "Venus", decanRulers: ["Mercury", "Moon", "Saturn"], meaning: "Beständigkeit, Sinnesfreude und Substanz" },
    { name: "Zwillinge", short: "Zwi", element: "Luft", modality: "Wechsel", ruler: "Mercury", decanRulers: ["Jupiter", "Mars", "Sun"], meaning: "Neugier, Sprache und bewegliche Verbindungen" },
    { name: "Krebs", short: "Kre", element: "Wasser", modality: "Kardinal", ruler: "Moon", decanRulers: ["Venus", "Mercury", "Moon"], meaning: "Schutz, Erinnerung und Zugehörigkeit" },
    { name: "Löwe", short: "Löw", element: "Feuer", modality: "Fix", ruler: "Sun", decanRulers: ["Saturn", "Jupiter", "Mars"], meaning: "Ausdruck, Wärme und kreative Sichtbarkeit" },
    { name: "Jungfrau", short: "Jun", element: "Erde", modality: "Wechsel", ruler: "Mercury", decanRulers: ["Sun", "Venus", "Mercury"], meaning: "Analyse, Pflege und konkrete Verbesserung" },
    { name: "Waage", short: "Waa", element: "Luft", modality: "Kardinal", ruler: "Venus", decanRulers: ["Moon", "Saturn", "Jupiter"], meaning: "Ausgleich, Beziehung und ästhetische Abwägung" },
    { name: "Skorpion", short: "Sko", element: "Wasser", modality: "Fix", ruler: "Mars", decanRulers: ["Mars", "Sun", "Venus"], meaning: "Tiefe, Wandlung und verborgene Motive" },
    { name: "Schütze", short: "Sch", element: "Feuer", modality: "Wechsel", ruler: "Jupiter", decanRulers: ["Mercury", "Moon", "Saturn"], meaning: "Weite, Bedeutung und geistige Bewegung" },
    { name: "Steinbock", short: "Ste", element: "Erde", modality: "Kardinal", ruler: "Saturn", decanRulers: ["Jupiter", "Mars", "Sun"], meaning: "Struktur, Verantwortung und Langzeitblick" },
    { name: "Wassermann", short: "Was", element: "Luft", modality: "Fix", ruler: "Saturn", decanRulers: ["Venus", "Mercury", "Moon"], meaning: "Eigenständigkeit, Netzwerk und Zukunftsbilder" },
    { name: "Fische", short: "Fis", element: "Wasser", modality: "Wechsel", ruler: "Jupiter", decanRulers: ["Saturn", "Jupiter", "Mars"], meaning: "Intuition, Mitgefühl und auflösende Grenzen" },
  ].map((sign) => Object.freeze({
    ...sign,
    decanRulers: Object.freeze(sign.decanRulers),
  })));
  const ELEMENT_MEANINGS = Object.freeze({
    Feuer: "Mut, Sichtbarkeit und klare Impulse",
    Erde: "Beständigkeit, Körper und konkrete Ergebnisse",
    Luft: "Gedanken, Austausch und Perspektiven",
    Wasser: "Gefühle, Intuition und Bindung",
  });
  const MODALITY_MEANINGS = Object.freeze({
    Kardinal: "Neuanfang und Richtung",
    Fix: "Beharrung und Vertiefung",
    Wechsel: "Anpassung und Vermittlung",
  });
  const PLANET_MEANINGS = Object.freeze({
    Sun: "Sichtbarkeit und klare Absicht",
    Moon: "Stimmung und innere Reaktion",
    Mercury: "Austausch und bewegliches Denken",
    Venus: "Verbindung und ästhetischer Ausgleich",
    Mars: "Impuls und konfrontative Energie",
    Jupiter: "Ausdehnung und Deutungsweite",
    Saturn: "Grenze, Struktur und Ausdauer",
    Uranus: "Bruch und unerwartete Perspektive",
    Neptune: "Traum und diffuse Resonanz",
    Pluto: "Macht, Tiefe und Wandlungsdruck",
  });
  const ASPECTS = Object.freeze([
    { name: "Konjunktion", angle: 0, kind: "fusion", meaning: "Bündelung: Beide Prinzipen werden symbolisch zusammen gelesen." },
    { name: "Sextil", angle: 60, kind: "harmonic", meaning: "Gelegenheit: Zusammenarbeit und leichte Verbindung." },
    { name: "Quadrat", angle: 90, kind: "tension", meaning: "Spannung: Reibung und eine handlungsreiche Konfliktlinie." },
    { name: "Trigon", angle: 120, kind: "harmonic", meaning: "Fluss: vertraute Ressource und harmonische Verbindung." },
    { name: "Quinkunx", angle: 150, kind: "adjustment", meaning: "Anpassung: Unverbundene Prinzipen verlangen justierende Bewegung." },
    { name: "Opposition", angle: 180, kind: "tension", meaning: "Achse: Gegenpole und Beziehungsspannung." },
  ].map((aspect) => Object.freeze(aspect)));
  const ASPECT_LONGITUDES = Object.freeze([
    { longitude: 0, angle: 0 },
    { longitude: 60, angle: 60 },
    { longitude: 90, angle: 90 },
    { longitude: 120, angle: 120 },
    { longitude: 180, angle: 180 },
    { longitude: 240, angle: 120 },
    { longitude: 270, angle: 90 },
    { longitude: 300, angle: 60 },
  ].map((entry) => Object.freeze(entry)));
  const ORB_LIMITS = Object.freeze({
    Sun: 8,
    Moon: 8,
    Mercury: 6,
    Venus: 6,
    Mars: 6,
    Jupiter: 6,
    Saturn: 6,
    Uranus: 4,
    Neptune: 4,
    Pluto: 4,
  });
  const PATTERN_ORB = 6;
  const BOUNDARY_ORB = 1;
  const VOC_BODIES = Object.freeze(["Sun", "Mercury", "Venus", "Mars", "Jupiter", "Saturn", "Uranus", "Neptune", "Pluto"]);
  const CHALDEAN_ORDER = Object.freeze(["Saturn", "Jupiter", "Mars", "Sun", "Venus", "Mercury", "Moon"]);
  const DAY_RULERS = Object.freeze(["Sun", "Moon", "Mars", "Mercury", "Jupiter", "Venus", "Saturn"]);
  const PHASES = Object.freeze([
    { name: "Neumond", meaning: "Symbolischer Neuanfang und noch unsichtbares Potenzial." },
    { name: "Zunehmende Sichel", meaning: "Symbolischer Aufbau und erste sichtbare Bewegung." },
    { name: "Erstes Viertel", meaning: "Symbolische Entscheidung und handlungsreiche Spannung." },
    { name: "Zunehmender Mond", meaning: "Symbolische Sammlung und Stärkung des eingeschlagenen Wegs." },
    { name: "Vollmond", meaning: "Symbolische Kulmination und volle Sichtbarkeit." },
    { name: "Abnehmender Mond", meaning: "Symbolische Auswertung und weitergegebenes Lernen." },
    { name: "Letztes Viertel", meaning: "Symbolisches Loslassen und korrigierende Distanz." },
    { name: "Abnehmende Sichel", meaning: "Symbolische Ruhe und Vorbereitung auf einen neuen Zyklus." },
  ].map((phase) => Object.freeze(phase)));
  const PATTERN_MEANINGS = Object.freeze({
    stellium: "Bündelung im Zeichen; das Thema wird symbolisch verstärkt.",
    grandTrine: "Drei Trigon-Verbindungen; symbolischer Ressourcenfluss.",
    tSquare: "Opposition mit zwei Quadraten; symbolischer Spannungsaufbau.",
    yod: "Sextil mit zwei Quinkunces; symbolischer Anpassungsdruck auf den Apex.",
  });
  const PATTERN_NAMES = Object.freeze({
    stellium: "Stellium",
    grandTrine: "Großes Trigon",
    tSquare: "T-Quadrat",
    yod: "Yod",
  });
  const QUARTER_NAMES = Object.freeze(["Neumond", "Erstes Viertel", "Vollmond", "Letztes Viertel"]);
  const ECLIPSE_NAMES = Object.freeze({
    penumbral: "Penumbral",
    partial: "Partiell",
    annular: "Ringförmig",
    total: "Total",
  });
  const NUMBER_FORMAT = new Intl.NumberFormat("de-DE", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

  function normalizeLongitude(value) {
    return ((value % 360) + 360) % 360;
  }

  function longitudeOffset(value) {
    let offset = value;
    while (offset <= -180) offset += 360;
    while (offset > 180) offset -= 360;
    return offset;
  }

  function asTime(date) {
    return Astronomy.MakeTime(date);
  }

  function isValidDate(date) {
    return date && typeof date.getTime === "function" && Number.isFinite(date.getTime());
  }

  function formatDegrees(value) {
    return Number.isFinite(value) ? `${NUMBER_FORMAT.format(value)}°` : "–";
  }

  function getLongitude(position) {
    return normalizeLongitude(typeof position === "number" ? position : position.geo.longitude);
  }

  function getLongitudeAt(body, time) {
    return normalizeLongitude(Astronomy.Ecliptic(Astronomy.GeoVector(body, time, true)).elon);
  }

  function getZodiacPosition(position) {
    const longitude = getLongitude(position);
    const signIndex = Math.floor(longitude / 30) % 12;
    const sign = SIGNS[signIndex];
    const degreeInSign = longitude - signIndex * 30;
    const decanIndex = Math.floor(degreeInSign / 10);
    const nextDecanLongitude = normalizeLongitude(signIndex * 30 + (decanIndex + 1) * 10);
    const nextSignLongitude = normalizeLongitude((signIndex + 1) * 30);
    const decanDistance = normalizeLongitude(nextDecanLongitude - longitude);
    const signDistance = normalizeLongitude(nextSignLongitude - longitude);
    const body = typeof position === "object" && position !== null ? position.body : null;

    return {
      ...(typeof position === "object" && position !== null ? position : {}),
      body,
      longitude,
      signIndex,
      sign: sign.name,
      signShort: sign.short,
      signData: sign,
      element: sign.element,
      modality: sign.modality,
      ruler: sign.ruler,
      degreeInSign,
      decanIndex,
      decanNumber: decanIndex + 1,
      decanRuler: sign.decanRulers[decanIndex],
      nextDecan: { longitude: nextDecanLongitude, distance: decanDistance },
      nextSign: { longitude: nextSignLongitude, distance: signDistance },
      nearestBoundary: decanDistance <= signDistance
        ? { type: "Dekan", longitude: nextDecanLongitude, distance: decanDistance }
        : { type: "Zeichen", longitude: nextSignLongitude, distance: signDistance },
    };
  }

  function getDominantTheme(positions) {
    const elements = { Feuer: 0, Erde: 0, Luft: 0, Wasser: 0 };
    const modalities = { Kardinal: 0, Fix: 0, Wechsel: 0 };

    for (const position of positions) {
      const zodiac = position.signData ? position : getZodiacPosition(position);
      elements[zodiac.element] += 1;
      modalities[zodiac.modality] += 1;
    }

    const leaders = (counts) => {
      const maximum = Math.max(...Object.values(counts));
      return Object.keys(counts).filter((key) => counts[key] === maximum && maximum > 0);
    };

    return {
      elements,
      modalities,
      elementLeaders: leaders(elements),
      modalityLeaders: leaders(modalities),
      weighting: "Jeder erfasste Himmelskörper zählt gleich; Gleichstand wird vollständig ausgegeben.",
    };
  }

  function getOrbLimit(body1, body2) {
    return Math.max(ORB_LIMITS[body1] ?? PATTERN_ORB, ORB_LIMITS[body2] ?? PATTERN_ORB);
  }

  function getAspectBetween(position1, position2, options = {}) {
    const body1 = position1.body;
    const body2 = position2.body;
    const relativeLongitude = normalizeLongitude(getLongitude(position1) - getLongitude(position2));
    const angle = Math.min(relativeLongitude, 360 - relativeLongitude);
    let nearest = ASPECTS[0];
    let orb = Math.abs(angle - nearest.angle);

    for (const candidate of ASPECTS.slice(1)) {
      const candidateOrb = Math.abs(angle - candidate.angle);
      if (candidateOrb < orb) {
        nearest = candidate;
        orb = candidateOrb;
      }
    }

    const baseOrbLimit = getOrbLimit(body1, body2);
    const orbScale = Number.isFinite(options.orbScale) ? Math.max(0, options.orbScale) : 1;
    const maxOrb = Number.isFinite(options.maxOrb) ? Math.max(0, options.maxOrb) : Infinity;
    const orbLimit = Math.min(baseOrbLimit * orbScale, maxOrb);
    const patternOrb = Math.min(PATTERN_ORB * orbScale, maxOrb);
    return {
      body1,
      body2,
      relativeLongitude,
      angle,
      aspect: nearest.name,
      aspectTarget: nearest.angle,
      aspectOrb: orb,
      orb,
      orbLimit,
      baseOrbLimit,
      patternOrb,
      kind: nearest.kind,
      meaning: nearest.meaning,
      active: orb <= orbLimit,
      patternActive: orb <= patternOrb,
    };
  }

  function buildPairAspects(positions, nextPositions = null, options = {}) {
    const aspects = [];

    for (let first = 0; first < positions.length; first += 1) {
      for (let second = first + 1; second < positions.length; second += 1) {
        const aspect = getAspectBetween(positions[first], positions[second], options);
        if (nextPositions) {
          const next = getAspectBetween(nextPositions[first], nextPositions[second], options);
          aspect.nextOrb = next.orb;
          aspect.applying = next.orb < aspect.orb;
        } else {
          aspect.nextOrb = null;
          aspect.applying = null;
        }
        aspects.push(aspect);
      }
    }

    return aspects;
  }

  function detectAspectPatterns(positions, pairAspects = buildPairAspects(positions)) {
    const patterns = [];
    const order = new Map(positions.map((position, index) => [position.body, index]));
    const pairMap = new Map(pairAspects.map((aspect) => [`${aspect.body1}|${aspect.body2}`, aspect]));
    const pair = (first, second) => {
      const key = order.get(first) < order.get(second)
        ? `${first}|${second}`
        : `${second}|${first}`;
      return pairMap.get(key);
    };
    const add = (type, bodies, aspects, extra = {}) => {
      patterns.push({
        type,
        name: PATTERN_NAMES[type],
        bodies: [...bodies],
        maxOrb: aspects.length > 0 ? Math.max(...aspects.map((aspect) => aspect.orb)) : null,
        meaning: PATTERN_MEANINGS[type],
        ...extra,
      });
    };
    const signGroups = new Map();

    for (const position of positions) {
      const zodiac = position.signData ? position : getZodiacPosition(position);
      if (!signGroups.has(zodiac.signIndex)) {
        signGroups.set(zodiac.signIndex, { sign: zodiac.sign, signIndex: zodiac.signIndex, bodies: [] });
      }
      signGroups.get(zodiac.signIndex).bodies.push(zodiac.body);
    }
    for (const group of signGroups.values()) {
      if (group.bodies.length >= 3) {
        add("stellium", group.bodies, [], { sign: group.sign, signIndex: group.signIndex });
      }
    }

    for (let first = 0; first < positions.length; first += 1) {
      for (let second = first + 1; second < positions.length; second += 1) {
        for (let third = second + 1; third < positions.length; third += 1) {
          const bodies = [positions[first].body, positions[second].body, positions[third].body];
          const aspects = [pair(bodies[0], bodies[1]), pair(bodies[0], bodies[2]), pair(bodies[1], bodies[2])];
          if (aspects.some((aspect) => !aspect || !aspect.patternActive)) continue;
          const targets = aspects.map((aspect) => aspect.aspectTarget).sort((a, b) => a - b);

          if (targets.every((target) => target === 120)) {
            add("grandTrine", bodies, aspects);
          }
          if (targets.join(",") === "90,90,180") {
            const oppositionIndex = aspects.findIndex((aspect) => aspect.aspectTarget === 180);
            const apex = bodies[2 - oppositionIndex];
            add("tSquare", bodies, aspects, { apex });
          }
          if (targets.join(",") === "60,150,150") {
            const sextileIndex = aspects.findIndex((aspect) => aspect.aspectTarget === 60);
            const sextileBodies = sextileIndex === 0
              ? [bodies[0], bodies[1]]
              : sextileIndex === 1 ? [bodies[0], bodies[2]] : [bodies[1], bodies[2]];
            const apex = bodies.find((body) => !sextileBodies.includes(body));
            add("yod", bodies, aspects, { apex });
          }
        }
      }
    }

    return patterns.sort((first, second) => (
      first.type.localeCompare(second.type) || (first.maxOrb ?? 0) - (second.maxOrb ?? 0)
    ));
  }

  function getNextMoonIngress(date) {
    const start = asTime(date);
    const startLongitude = getLongitudeAt(Astronomy.Body.Moon, start);
    const signIndex = Math.floor(startLongitude / 30) % 12;
    const targetLongitude = normalizeLongitude((signIndex + 1) * 30);
    const offset = (time) => longitudeOffset(getLongitudeAt(Astronomy.Body.Moon, time) - targetLongitude);
    let previousTime = start;
    let previousValue = offset(start);
    const stepMs = 6 * 60 * 60 * 1000;

    for (let step = 1; step <= 128; step += 1) {
      const currentTime = asTime(new Date(date.getTime() + step * stepMs));
      const currentValue = offset(currentTime);
      if (previousValue < 0 && currentValue >= 0 && Math.abs(currentValue - previousValue) < 180) {
        const result = Astronomy.Search(offset, previousTime, currentTime, { dt_tolerance_seconds: 0.05 });
        if (result) {
          return {
            time: result.date,
            targetLongitude,
            signIndex: Math.floor(targetLongitude / 30) % 12,
            sign: SIGNS[Math.floor(targetLongitude / 30) % 12].name,
            frame: "geozentrische ekliptikale Länge ECT mit Aberration",
          };
        }
      }
      previousTime = currentTime;
      previousValue = currentValue;
    }

    return { time: null, targetLongitude, signIndex: null, sign: null, frame: "geozentrische ekliptikale Länge ECT mit Aberration" };
  }

  function getMoonVoidOfCourse(date, ingress = null) {
    const moonIngress = ingress || getNextMoonIngress(date);
    const end = isValidDate(moonIngress.time)
      ? moonIngress.time
      : new Date(date.getTime() + 3 * 86400000);
    const stepMs = 6 * 60 * 60 * 1000;
    const sampleTimes = [date];
    while (sampleTimes[sampleTimes.length - 1].getTime() < end.getTime()) {
      const next = new Date(Math.min(end.getTime(), sampleTimes[sampleTimes.length - 1].getTime() + stepMs));
      sampleTimes.push(next);
      if (next.getTime() === sampleTimes[sampleTimes.length - 2].getTime()) break;
    }
    const bodies = ["Moon", ...VOC_BODIES];
    const samples = sampleTimes.map((sampleDate) => {
      const time = asTime(sampleDate);
      return {
        date: sampleDate,
        longitudes: Object.fromEntries(bodies.map((body) => [body, getLongitudeAt(body, time)])),
      };
    });
    let nextAspect = null;

    for (const body of VOC_BODIES) {
      for (let index = 0; index < samples.length - 1; index += 1) {
        const first = samples[index];
        const second = samples[index + 1];
        const firstRelative = normalizeLongitude(first.longitudes.Moon - first.longitudes[body]);
        const secondRelative = normalizeLongitude(second.longitudes.Moon - second.longitudes[body]);
        const forward = normalizeLongitude(secondRelative - firstRelative);
        if (forward <= 0 || forward > 30) continue;
        let found = false;

        for (const target of ASPECT_LONGITUDES) {
          const distance = normalizeLongitude(target.longitude - firstRelative);
          if (distance <= 1e-7 || distance > forward + 1e-7) continue;
          const offset = (time) => longitudeOffset(
            normalizeLongitude(getLongitudeAt(Astronomy.Body.Moon, time) - getLongitudeAt(body, time)) - target.longitude,
          );
          const result = Astronomy.Search(offset, asTime(first.date), asTime(second.date), { dt_tolerance_seconds: 0.05 });
          if (result && result.date.getTime() > date.getTime() && result.date.getTime() <= end.getTime()) {
            const aspect = ASPECTS.find((entry) => entry.angle === target.angle);
            const candidate = {
              body,
              aspect: aspect.name,
              aspectTarget: target.angle,
              relativeLongitude: target.longitude,
              time: result.date,
            };
            if (!nextAspect || candidate.time < nextAspect.time) nextAspect = candidate;
            found = true;
            break;
          }
        }
        if (found) break;
      }
    }

    const ingressTime = isValidDate(moonIngress.time) ? moonIngress.time.getTime() : null;
    const aspectBeforeIngress = nextAspect && ingressTime !== null && nextAspect.time.getTime() < ingressTime - 1000
      ? nextAspect
      : null;

    return {
      available: ingressTime !== null,
      active: ingressTime !== null && !aspectBeforeIngress,
      ingress: moonIngress,
      nextAspect: aspectBeforeIngress,
      nextEvent: aspectBeforeIngress
        ? { type: "aspect", time: aspectBeforeIngress.time, body: aspectBeforeIngress.body, aspect: aspectBeforeIngress.aspect }
        : { type: "ingress", time: moonIngress.time, sign: moonIngress.sign },
      bodies: [...VOC_BODIES],
      definition: "Void of Course ist hier aktiv, wenn vor dem nächsten Zeichenwechsel keiner der fünf Haupaspekte Konjunktion, Sextil, Quadrat, Trigon oder Opposition des Mondes zu den neun anderen erfassten Körpern liegt. Der Quinkunx ist ein Nebenaspekt und zählt für diesen VOC-Status ausdrücklich nicht.",
    };
  }

  function getWeekdayIndex(date, timeZone) {
    const weekday = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short" }).format(date);
    return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(weekday);
  }

  function getPlanetaryHour(date, observer = AstroData.createObserver(), timeZone = AstroData.LOCATION.timeZone) {
    const time = asTime(date);
    const previousRise = Astronomy.SearchRiseSet(Astronomy.Body.Sun, observer, 1, time, -3);
    const previousSet = Astronomy.SearchRiseSet(Astronomy.Body.Sun, observer, -1, time, -3);
    const nextRise = Astronomy.SearchRiseSet(Astronomy.Body.Sun, observer, 1, time, 3);
    const nextSet = Astronomy.SearchRiseSet(Astronomy.Body.Sun, observer, -1, time, 3);

    if (!previousRise || !previousSet || !nextRise || !nextSet) {
      return {
        available: false,
        reason: "Ohne vollständige Sonnenauf- und -untergänge sind keine planetaren Stunden ableitbar.",
        start: null,
        end: null,
        hourStart: null,
        hourEnd: null,
      };
    }

    const isDay = previousRise.ut > previousSet.ut;
    const start = isDay ? previousRise.date : previousSet.date;
    const end = isDay ? nextSet.date : nextRise.date;
    const dayStart = previousRise.date;
    const segmentDuration = end.getTime() - start.getTime();
    const elapsed = date.getTime() - start.getTime();
    if (!(segmentDuration > 0 && elapsed >= 0 && elapsed < segmentDuration)) {
      return {
        available: false,
        reason: "Der aktuelle Zeitpunkt liegt nicht im berechneten Tags- oder Nachtintervall.",
        start,
        end,
        hourStart: null,
        hourEnd: null,
      };
    }

    const hourIndex = Math.min(11, Math.floor(elapsed / segmentDuration * 12));
    const hourStart = new Date(start.getTime() + segmentDuration * hourIndex / 12);
    const hourEnd = new Date(start.getTime() + segmentDuration * (hourIndex + 1) / 12);
    const weekdayIndex = getWeekdayIndex(dayStart, timeZone);
    const dayRuler = DAY_RULERS[weekdayIndex];
    const dayRulerIndex = CHALDEAN_ORDER.indexOf(dayRuler);
    const absoluteHourIndex = (isDay ? 0 : 12) + hourIndex;
    const ruler = CHALDEAN_ORDER[(dayRulerIndex + absoluteHourIndex) % 7];
    const nextRuler = CHALDEAN_ORDER[(dayRulerIndex + absoluteHourIndex + 1) % 7];

    return {
      available: true,
      isDay,
      dayNight: isDay ? "Tag" : "Nacht",
      hourIndex,
      hourNumber: hourIndex + 1,
      absoluteHourIndex,
      hourOfDay: absoluteHourIndex + 1,
      start,
      end,
      dayStart,
      hourStart,
      hourEnd,
      progress: elapsed / segmentDuration,
      hourProgress: (elapsed - (hourStart.getTime() - start.getTime())) / (hourEnd.getTime() - hourStart.getTime()),
      ruler,
      nextRuler,
      dayRuler,
      weekdayIndex,
      timeZone,
      definition: "Zwölf gleiche Tages- und zwölf gleiche Nachtstunden zwischen echten Sonnenauf- und -untergängen; chaldäische Reihenfolge ab dem Wochentag des letzten Sonnenaufgangs.",
    };
  }

  function getMoonPhase(phaseLongitude) {
    const index = Math.floor((normalizeLongitude(phaseLongitude) + 22.5) / 45) % 8;
    return { index, ...PHASES[index] };
  }

  function getEclipseFoci(snapshot) {
    const observer = new Astronomy.Observer(
      snapshot.observer.latitude,
      snapshot.observer.longitude,
      snapshot.observer.height,
    );
    const build = (category, label, eclipse, peak) => {
      if (!isValidDate(peak)) return null;
      const sun = AstroData.getBodyPosition(Astronomy.Body.Sun, peak, observer);
      const moon = AstroData.getBodyPosition(Astronomy.Body.Moon, peak, observer);
      const focus = category === "lunar" ? getZodiacPosition(moon) : getZodiacPosition(sun);
      return {
        category,
        label,
        eclipseKind: eclipse.kind,
        eclipseKindName: ECLIPSE_NAMES[eclipse.kind] || eclipse.kind,
        peak,
        obscuration: eclipse.obscuration ?? null,
        visibleAtPeak: category === "local" ? eclipse.visibleAtPeak : null,
        signIndex: focus.signIndex,
        sign: focus.sign,
        degreeInSign: focus.degreeInSign,
        element: focus.element,
        ruler: focus.ruler,
        meaning: focus.signData.meaning,
        sunLongitude: sun.geo.longitude,
        moonLongitude: moon.geo.longitude,
      };
    };
    const lunar = build("lunar", "Mondfinsternis", snapshot.lunarEclipse, snapshot.lunarEclipse.peak);
    const globalSolar = build("global", "Sonne global", snapshot.globalSolarEclipse, snapshot.globalSolarEclipse.peak);
    const localSolar = build("local", "Sonne lokal", snapshot.localSolarEclipse, snapshot.localSolarEclipse.peak?.time);
    const events = [lunar, globalSolar, localSolar].filter(Boolean).sort((first, second) => first.peak - second.peak);

    return { lunar, globalSolar, localSolar, events, next: events[0] || null };
  }

  function getNextThresholdEvent(snapshot) {
    const events = [];
    const add = (label, date, frame = "") => {
      if (isValidDate(date)) events.push({ label, date, frame });
    };

    add(QUARTER_NAMES[snapshot.moon.nextQuarter.quarter], snapshot.moon.nextQuarter.time);
    add("Neumond", snapshot.moon.nextNew);
    add("Vollmond", snapshot.moon.nextFull);
    add("Sonnenmittag", snapshot.solar.noon.time, "topozentrisch");
    const sun = snapshot.riseSet.find((entry) => entry.body === "Sun");
    if (sun?.nextEvent) {
      add(sun.nextEvent.type === "rise" ? "Sonnenaufgang" : "Sonnenuntergang", sun.nextEvent.date, "topozentrisch");
    }
    for (const event of snapshot.relativeEvents.slice(0, 3)) {
      add(`${BODY_NAMES[event.body]} · ${event.kind} · ${event.targetRelLon}°`, event.time, "heliozentrisch");
    }
    add("Mondfinsternis", snapshot.lunarEclipse.peak);
    add("Sonnenfinsternis", snapshot.globalSolarEclipse.peak);

    return events.sort((first, second) => first.date - second.date)[0] || null;
  }

  function createSymbolicSnapshot(snapshot, options = {}) {
    const positions = snapshot.positions.map(getZodiacPosition);
    const includeTrend = options.includeTrend !== false;
    const nextPositions = includeTrend
      ? snapshot.positions.map((position) => AstroData.getBodyPosition(
        position.body,
        new Date(snapshot.time.getTime() + 3600000),
        new Astronomy.Observer(
          snapshot.observer.latitude,
          snapshot.observer.longitude,
          snapshot.observer.height,
        ),
      ))
      : null;
    const aspects = buildPairAspects(positions, nextPositions, {
      orbScale: options.orbScale,
      maxOrb: options.maxOrb,
    });
    const activeAspects = aspects.filter((aspect) => aspect.active).sort((first, second) => first.orb - second.orb);
    const patterns = detectAspectPatterns(positions, aspects);
    const moonPosition = positions.find((position) => position.body === "Moon");
    const ingress = getNextMoonIngress(snapshot.time);
    const voidOfCourse = getMoonVoidOfCourse(snapshot.time, ingress);
    const observer = new Astronomy.Observer(
      snapshot.observer.latitude,
      snapshot.observer.longitude,
      snapshot.observer.height,
    );
    const planetaryHour = getPlanetaryHour(
      snapshot.time,
      observer,
      options.timeZone || AstroData.LOCATION.timeZone,
    );

    return {
      time: snapshot.time,
      positions,
      aspects,
      activeAspects,
      patterns,
      theme: getDominantTheme(positions),
      moon: {
        position: moonPosition,
        phase: getMoonPhase(snapshot.moon.phaseLongitude),
        illuminatedFraction: snapshot.moon.illuminatedFraction,
        phaseLongitude: snapshot.moon.phaseLongitude,
        nextQuarter: snapshot.moon.nextQuarter,
        voidOfCourse,
      },
      planetaryHour,
      eclipses: getEclipseFoci(snapshot),
      nextEvent: getNextThresholdEvent(snapshot),
      config: {
        orbLimits: ORB_LIMITS,
        patternOrb: PATTERN_ORB,
        orbScale: Number.isFinite(options.orbScale) ? options.orbScale : 1,
        maxOrb: Number.isFinite(options.maxOrb) ? options.maxOrb : null,
        orbCombination: "Für Paare gilt der höhere der beiden Körper-Orbs (Maximum).",
        boundaryOrb: BOUNDARY_ORB,
        traditionalRulers: true,
        zodiac: "tropisch",
      },
    };
  }


  return {
    BODY_NAMES,
    BODY_SHORT,
    SIGNS,
    ASPECTS,
    ORB_LIMITS,
    PATTERN_ORB,
    BOUNDARY_ORB,
    VOC_BODIES,
    CHALDEAN_ORDER,
    PHASES,
    ECLIPSE_NAMES,
    ELEMENT_MEANINGS,
    MODALITY_MEANINGS,
    PLANET_MEANINGS,
    PATTERN_MEANINGS,
    normalizeLongitude,
    longitudeOffset,
    formatDegrees,
    getZodiacPosition,
    getDominantTheme,
    getAspectBetween,
    buildPairAspects,
    detectAspectPatterns,
    getNextMoonIngress,
    getMoonVoidOfCourse,
    getPlanetaryHour,
    getMoonPhase,
    getEclipseFoci,
    getNextThresholdEvent,
    createSymbolicSnapshot,
  };
});
