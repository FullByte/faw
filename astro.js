(function attachAstroData(root, factory) {
  const astronomy = root.Astronomy || (typeof require === "function" ? require("astronomy-engine") : null);
  const api = factory(astronomy);

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }

  root.AstroData = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createAstroData(Astronomy) {
  "use strict";

  if (!Astronomy) {
    throw new Error("Astronomy Engine wurde nicht geladen.");
  }

  const LOCATION = Object.freeze({
    name: "Mitteldeutschland (Niederdorla)",
    latitude: 51.163361,
    longitude: 10.447683,
    height: 203,
    timeZone: "Europe/Berlin",
  });
  const BODIES = Object.freeze([
    "Sun", "Moon", "Mercury", "Venus", "Mars",
    "Jupiter", "Saturn", "Uranus", "Neptune", "Pluto",
  ]);
  const PAIRS = Object.freeze(BODIES.flatMap((body1, index) => (
    BODIES.slice(index + 1).map((body2) => Object.freeze([body1, body2]))
  )));
  const MAJOR_ASPECTS = Object.freeze([
    Object.freeze({ name: "Konjunktion", angle: 0 }),
    Object.freeze({ name: "Sextil", angle: 60 }),
    Object.freeze({ name: "Quadrat", angle: 90 }),
    Object.freeze({ name: "Trigon", angle: 120 }),
    Object.freeze({ name: "Opposition", angle: 180 }),
  ]);
  const RELATIVE_PLANETS = Object.freeze([
    "Mercury", "Venus", "Mars", "Jupiter", "Saturn", "Uranus", "Neptune", "Pluto",
  ]);
  const ACCURACY = Object.freeze({
    time: "AstroTime setzt UT1 und UTC gleich; TT verwendet das Delta-T-Modell der Bibliothek. Hat ein reales Schaltjahr keinen entsprechenden Astro-Schalttag, werden 28./29. Februar gemeinsam auf den Astro-28. Februar mit halber Geschwindigkeit komprimiert, damit die Abbildung monoton bleibt.",
    riseSet: "Rise/Set nutzt 34 Bogenminuten Standardrefraktion und den sichtbaren Scheibenrand; Wetter ist nicht modelliert.",
    frames: "GeoVector/HelioVector: EQJ und AU. Ecliptic/EclipticLongitude: ECT in Grad. Equator/Horizon: topozentrisch.",
    transit: "SearchHourAngle mit 0 berechnet die topozentrische Kulmination; Sichtbarkeit wird über den Horizontalwinkel geprüft.",
    moon: "MoonPhase ist die ekliptikale Längendifferenz; Illumination.phase_angle ist der Phasenwinkel von 0 bis 180 Grad.",
  });
  const REAL_BASE_YEAR = 2026;
  const ASTRO_BASE_YEAR = 2221;

  function isLeapYear(year) {
    return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  }

  function getAstroDate(date = new Date()) {
    const realYear = date.getUTCFullYear();
    const year = ASTRO_BASE_YEAR + (realYear - REAL_BASE_YEAR);
    const month = date.getUTCMonth();
    const day = date.getUTCDate();

    if (isLeapYear(realYear) && !isLeapYear(year) && month === 1 && (day === 28 || day === 29)) {
      const timeOfDay = ((date.getUTCHours() * 60 + date.getUTCMinutes()) * 60 + date.getUTCSeconds()) * 1000
        + date.getUTCMilliseconds();
      const secondDayOffset = day === 29 ? 43200000 : 0;
      return new Date(Date.UTC(year, 1, 28) + secondDayOffset + timeOfDay / 2);
    }

    const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    return new Date(Date.UTC(
      year,
      month,
      Math.min(day, lastDay),
      date.getUTCHours(),
      date.getUTCMinutes(),
      date.getUTCSeconds(),
      date.getUTCMilliseconds(),
    ));
  }

  function asTime(date) {
    return Astronomy.MakeTime(date);
  }

  function createObserver(location = LOCATION) {
    return new Astronomy.Observer(location.latitude, location.longitude, location.height);
  }

  function getBodyPosition(body, date, observer = createObserver()) {
    const time = asTime(date);
    const geoVector = Astronomy.GeoVector(body, time, true);
    const geoEcliptic = Astronomy.Ecliptic(geoVector);
    const equatorJ2000 = Astronomy.Equator(body, time, observer, false, true);
    const equatorOfDate = Astronomy.Equator(body, time, observer, true, true);
    const horizon = Astronomy.Horizon(time, observer, equatorOfDate.ra, equatorOfDate.dec, "normal");
    const isSun = body === Astronomy.Body.Sun;

    return {
      body,
      geo: {
        center: "geozentrisch",
        frame: "ECT",
        longitude: geoEcliptic.elon,
        latitude: geoEcliptic.elat,
        distanceAu: geoVector.Length(),
      },
      helio: {
        center: "heliozentrisch",
        frame: "ECT",
        longitude: isSun ? null : Astronomy.EclipticLongitude(body, time),
        distanceAu: isSun ? null : Astronomy.HelioDistance(body, time),
      },
      equatorialJ2000: {
        center: "topozentrisch",
        frame: "EQJ",
        ra: equatorJ2000.ra,
        dec: equatorJ2000.dec,
        distanceAu: equatorJ2000.dist,
      },
      horizontal: {
        center: "topozentrisch",
        frame: "Horizontal",
        azimuth: horizon.azimuth,
        altitude: horizon.altitude,
        refraction: "normal",
      },
    };
  }

  function getPairAspect(body1, body2, date) {
    const time = asTime(date);
    const firstVector = Astronomy.GeoVector(body1, time, true);
    const secondVector = Astronomy.GeoVector(body2, time, true);
    const firstLongitude = Astronomy.Ecliptic(firstVector).elon;
    const secondLongitude = Astronomy.Ecliptic(secondVector).elon;
    const relativeLongitude = ((firstLongitude - secondLongitude) % 360 + 360) % 360;
    const conjunctionOrb = Math.min(relativeLongitude, 360 - relativeLongitude);
    const oppositionOrb = Math.abs(180 - relativeLongitude);
    let nearestAspect = MAJOR_ASPECTS[0];
    let aspectOrb = Math.abs(conjunctionOrb - nearestAspect.angle);

    for (const candidate of MAJOR_ASPECTS.slice(1)) {
      const candidateOrb = Math.abs(conjunctionOrb - candidate.angle);
      if (candidateOrb < aspectOrb) {
        nearestAspect = candidate;
        aspectOrb = candidateOrb;
      }
    }

    return {
      body1,
      body2,
      relativeLongitude,
      skyAngle: Astronomy.AngleBetween(firstVector, secondVector),
      conjunctionOrb,
      oppositionOrb,
      aspect: nearestAspect.name,
      aspectOrb,
      aspectTarget: nearestAspect.angle,
      aspectExact: aspectOrb <= 1,
      orbDegrees: 1,
      longitudeDefinition: "Geozentrische ekliptikale Längendifferenz (ECT, mit Aberration)",
      skyDefinition: "3D-Winkel zwischen geozentrischen EQJ-Vektoren (mit Aberration)",
    };
  }

  function getNextRelativeLongitudeEvent(body, targetRelLon, date) {
    const event = Astronomy.SearchRelativeLongitude(body, targetRelLon, asTime(date));
    const inferior = body === Astronomy.Body.Mercury || body === Astronomy.Body.Venus;
    let kind = inferior ? "Obere Konjunktion" : "Konjunktion";

    if (targetRelLon === 0) {
      kind = inferior ? "Untere Konjunktion" : "Opposition";
    }

    return {
      body,
      targetRelLon,
      kind,
      time: event.date,
      frame: "heliozentrisch",
      definition: "Relative ekliptikale Länge Erde–Planet, von der Sonne aus gesehen",
    };
  }

  function getNextTransit(body, date, observer = createObserver()) {
    const event = Astronomy.SearchHourAngle(body, observer, 0, asTime(date), 1);

    return {
      body,
      time: event.time.date,
      altitude: event.hor.altitude,
      azimuth: event.hor.azimuth,
      frame: "topozentrisch",
      coordinateSystem: "Horizontal",
    };
  }

  function getMoonQuarterCountdown(date, count = 4) {
    const quarters = [];
    let quarter = Astronomy.SearchMoonQuarter(asTime(date));

    for (let index = 0; index < count; index += 1) {
      quarters.push({ quarter: quarter.quarter, time: quarter.time.date });
      quarter = Astronomy.NextMoonQuarter(quarter);
    }

    return quarters;
  }

  function getMoonData(date) {
    const time = asTime(date);
    const illumination = Astronomy.Illumination(Astronomy.Body.Moon, time);
    const nextQuarter = Astronomy.SearchMoonQuarter(time);
    const nextNew = Astronomy.SearchMoonPhase(0, time, 40);
    const nextFull = Astronomy.SearchMoonPhase(180, time, 40);

    return {
      phaseLongitude: Astronomy.MoonPhase(time),
      phaseAngle: illumination.phase_angle,
      illuminatedFraction: illumination.phase_fraction,
      nextQuarter: {
        quarter: nextQuarter.quarter,
        time: nextQuarter.time.date,
      },
      nextNew: nextNew ? nextNew.date : null,
      nextFull: nextFull ? nextFull.date : null,
      quarters: getMoonQuarterCountdown(date, 4),
    };
  }

  function getVisibilityPeriod(body, date, observer = createObserver(), limitDays = 30) {
    const time = asTime(date);
    const rise = Astronomy.SearchRiseSet(body, observer, 1, time, limitDays);
    const set = Astronomy.SearchRiseSet(body, observer, -1, time, limitDays);
    const setAfterRise = rise
      ? Astronomy.SearchRiseSet(body, observer, -1, rise, limitDays)
      : null;
    const equator = Astronomy.Equator(body, time, observer, true, true);
    const horizon = Astronomy.Horizon(time, observer, equator.ra, equator.dec, "normal");
    let nextEvent = null;

    if (rise && (!set || rise.ut < set.ut)) {
      nextEvent = { type: "rise", date: rise.date };
    } else if (set) {
      nextEvent = { type: "set", date: set.date };
    }

    return {
      body,
      rise: rise ? rise.date : null,
      set: set ? set.date : null,
      intervalRise: rise ? rise.date : null,
      intervalSet: setAfterRise ? setAfterRise.date : null,
      durationSeconds: rise && setAfterRise ? (setAfterRise.ut - rise.ut) * 86400 : null,
      nextEvent,
      currentlyUp: horizon.altitude > 0,
      altitude: horizon.altitude,
      azimuth: horizon.azimuth,
      limitDays,
    };
  }

  function getRiseSet(body, date, observer = createObserver(), limitDays = 30) {
    return getVisibilityPeriod(body, date, observer, limitDays);
  }

  function getLunarEclipse(date) {
    const eclipse = Astronomy.SearchLunarEclipse(asTime(date));
    return {
      kind: eclipse.kind,
      peak: eclipse.peak.date,
      obscuration: eclipse.obscuration,
      sdPenum: eclipse.sd_penum,
      sdPartial: eclipse.sd_partial,
      sdTotal: eclipse.sd_total,
    };
  }

  function getGlobalSolarEclipse(date) {
    const eclipse = Astronomy.SearchGlobalSolarEclipse(asTime(date));
    return {
      kind: eclipse.kind,
      peak: eclipse.peak.date,
      obscuration: eclipse.obscuration ?? null,
      distanceKm: eclipse.distance,
      latitude: eclipse.latitude ?? null,
      longitude: eclipse.longitude ?? null,
    };
  }

  function mapEclipseEvent(event) {
    return event ? { time: event.time.date, altitude: event.altitude } : null;
  }

  function getLocalSolarEclipse(date, observer = createObserver()) {
    const eclipse = Astronomy.SearchLocalSolarEclipse(asTime(date), observer);
    return {
      kind: eclipse.kind,
      obscuration: eclipse.obscuration,
      partialBegin: mapEclipseEvent(eclipse.partial_begin),
      totalBegin: mapEclipseEvent(eclipse.total_begin),
      peak: mapEclipseEvent(eclipse.peak),
      totalEnd: mapEclipseEvent(eclipse.total_end),
      partialEnd: mapEclipseEvent(eclipse.partial_end),
      visibleAtPeak: eclipse.peak ? eclipse.peak.altitude > 0 : null,
    };
  }

  function getNextRelativeLongitudeEvents(date) {
    const events = [];

    for (const body of RELATIVE_PLANETS) {
      for (const targetRelLon of [0, 180]) {
        events.push(getNextRelativeLongitudeEvent(body, targetRelLon, date));
      }
    }

    return events.sort((first, second) => first.time - second.time);
  }

  function getSolarData(date, observer = createObserver()) {
    const noon = getNextTransit(Astronomy.Body.Sun, date, observer);
    const visibility = getVisibilityPeriod(Astronomy.Body.Sun, date, observer, 30);

    return {
      noon,
      dayLengthSeconds: visibility.durationSeconds,
      rise: visibility.rise,
      set: visibility.set,
      nextEvent: visibility.nextEvent,
    };
  }

  function getAstronomySnapshot(date, observer = createObserver()) {
    const time = asTime(date);

    return {
      time: time.date,
      observer: {
        latitude: observer.latitude,
        longitude: observer.longitude,
        height: observer.height,
      },
      positions: BODIES.map((body) => getBodyPosition(body, time, observer)),
      aspects: PAIRS.map(([body1, body2]) => getPairAspect(body1, body2, time)),
      moon: getMoonData(time),
      riseSet: BODIES.map((body) => getRiseSet(body, time, observer)),
      solar: getSolarData(time, observer),
      relativeEvents: getNextRelativeLongitudeEvents(time),
      lunarEclipse: getLunarEclipse(time),
      globalSolarEclipse: getGlobalSolarEclipse(time),
      localSolarEclipse: getLocalSolarEclipse(time, observer),
    };
  }

  return {
    LOCATION,
    BODIES,
    PAIRS,
    RELATIVE_PLANETS,
    ACCURACY,
    getAstroDate,
    createObserver,
    getBodyPosition,
    getPairAspect,
    getNextRelativeLongitudeEvent,
    getNextRelativeLongitudeEvents,
    getNextTransit,
    getMoonQuarterCountdown,
    getMoonData,
    getVisibilityPeriod,
    getSolarData,
    getRiseSet,
    getLunarEclipse,
    getGlobalSolarEclipse,
    getLocalSolarEclipse,
    getAstronomySnapshot,
  };
});
