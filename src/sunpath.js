/**
 * Pure-JS sun-path & shadow azimuth envelope calculator.
 * Default location: Alderwood Manor, WA (47.82°N, 122.28°W).
 * Uses NOAA solar geometry approximation for declination, equation of time,
 * altitude, clockwise-from-north azimuth, and shadow lengths/bearings.
 */

export const DEFAULT_LOCATION = {
  name: "Alderwood Manor, WA",
  latDeg: 47.82,
  lonDeg: -122.28,
  stdTzOffsetHours: -8,
};

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;

function dayOfYear(dateStr) {
  const m = String(dateStr).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) throw new Error(`Expected YYYY-MM-DD date string, got "${dateStr}"`);
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const utc = Date.UTC(year, month - 1, day);
  const start = Date.UTC(year, 0, 1);
  return Math.floor((utc - start) / 86400000) + 1;
}

/**
 * Compute solar position and shadow vector at a given local clock hour.
 */
export function computeSolarPosition({
  date,
  localHour = 12,
  latDeg = DEFAULT_LOCATION.latDeg,
  lonDeg = DEFAULT_LOCATION.lonDeg,
  tzOffsetHours = DEFAULT_LOCATION.stdTzOffsetHours,
  objectHeightM = 2.4384,
} = {}) {
  if (!Number.isFinite(latDeg) || latDeg < -90 || latDeg > 90) {
    throw new Error("latDeg must be between -90 and 90");
  }
  if (!Number.isFinite(lonDeg) || lonDeg < -180 || lonDeg > 180) {
    throw new Error("lonDeg must be between -180 and 180");
  }
  if (!Number.isFinite(objectHeightM) || objectHeightM < 0) {
    throw new Error("objectHeightM must be non-negative");
  }

  const doy = typeof date === "number" ? date : dayOfYear(date);
  const gamma = ((2 * Math.PI) / 365) * (doy - 1 + (localHour - 12) / 24);

  // Equation of time (minutes)
  const eqTimeMin =
    229.18 *
    (0.000075 +
      0.001868 * Math.cos(gamma) -
      0.032077 * Math.sin(gamma) -
      0.014615 * Math.cos(2 * gamma) -
      0.040849 * Math.sin(2 * gamma));

  // Solar declination (radians)
  const declRad =
    0.006918 -
    0.399912 * Math.cos(gamma) +
    0.070257 * Math.sin(gamma) -
    0.006758 * Math.cos(2 * gamma) +
    0.000907 * Math.sin(2 * gamma) -
    0.002697 * Math.cos(3 * gamma) +
    0.00148 * Math.sin(3 * gamma);

  const timeOffsetMin = eqTimeMin + 4 * lonDeg - 60 * tzOffsetHours;
  const trueSolarTimeMin = localHour * 60 + timeOffsetMin;
  const hourAngleDeg = trueSolarTimeMin / 4 - 180;
  const hourAngleRad = hourAngleDeg * DEG;
  const latRad = latDeg * DEG;

  const sinAlt = Math.sin(latRad) * Math.sin(declRad) + Math.cos(latRad) * Math.cos(declRad) * Math.cos(hourAngleRad);
  const altRad = Math.asin(Math.max(-1, Math.min(1, sinAlt)));
  const altDeg = altRad * RAD;

  const cosAz =
    (Math.sin(declRad) - Math.sin(latRad) * Math.sin(altRad)) /
    Math.max(1e-9, Math.cos(latRad) * Math.cos(altRad));
  let azDeg = Math.acos(Math.max(-1, Math.min(1, cosAz))) * RAD;
  if (Math.sin(hourAngleRad) > 0) {
    azDeg = 360 - azDeg;
  }

  const aboveHorizon = altDeg > 0;
  const shadowLengthM = aboveHorizon ? objectHeightM / Math.tan(altRad) : null;
  const shadowBearingDeg = aboveHorizon ? (azDeg + 180) % 360 : null;

  return {
    day_of_year: doy,
    local_hour: localHour,
    altitude_deg: Number(altDeg.toFixed(2)),
    azimuth_deg: Number(azDeg.toFixed(2)),
    declination_deg: Number((declRad * RAD).toFixed(2)),
    above_horizon: aboveHorizon,
    shadow_length_m: shadowLengthM !== null ? Number(shadowLengthM.toFixed(3)) : null,
    shadow_bearing_deg: shadowBearingDeg !== null ? Number(shadowBearingDeg.toFixed(2)) : null,
  };
}

/**
 * Compute daily sun-path envelope and solar noon / sunrise / sunset bounds.
 */
export function computeDailySunPath({
  date,
  latDeg = DEFAULT_LOCATION.latDeg,
  lonDeg = DEFAULT_LOCATION.lonDeg,
  tzOffsetHours = DEFAULT_LOCATION.stdTzOffsetHours,
  objectHeightM = 2.4384,
  stepHours = 1,
} = {}) {
  const step = Math.max(0.25, Math.min(3, Number(stepHours || 1)));
  const samples = [];
  for (let h = 0; h <= 24; h += step) {
    samples.push(computeSolarPosition({ date, localHour: h, latDeg, lonDeg, tzOffsetHours, objectHeightM }));
  }

  const noon = computeSolarPosition({
    date,
    localHour: 12 + (tzOffsetHours * 15 - lonDeg) / 15,
    latDeg,
    lonDeg,
    tzOffsetHours,
    objectHeightM,
  });

  // Sunrise / sunset hour angle at -0.833° geometric depression
  const declRad = noon.declination_deg * DEG;
  const latRad = latDeg * DEG;
  const cosHa = (Math.cos(90.833 * DEG) - Math.sin(latRad) * Math.sin(declRad)) / (Math.cos(latRad) * Math.cos(declRad));

  let sunriseHour = null;
  let sunsetHour = null;
  let daylightHours = 0;
  if (cosHa <= -1) {
    daylightHours = 24;
  } else if (cosHa >= 1) {
    daylightHours = 0;
  } else {
    const haDeg = Math.acos(cosHa) * RAD;
    daylightHours = (2 * haDeg) / 15;
    const noonLocal = 12 + (tzOffsetHours * 15 - lonDeg) / 15;
    sunriseHour = Number((noonLocal - haDeg / 15).toFixed(2));
    sunsetHour = Number((noonLocal + haDeg / 15).toFixed(2));
  }

  return {
    date,
    lat_deg: latDeg,
    lon_deg: lonDeg,
    tz_offset_hours: tzOffsetHours,
    object_height_m: objectHeightM,
    solar_noon: noon,
    sunrise_hour_local: sunriseHour,
    sunset_hour_local: sunsetHour,
    daylight_hours: Number(daylightHours.toFixed(2)),
    samples,
  };
}

/**
 * Compute solstice and equinox shadow envelopes for site/pavilion planning.
 */
export function computeSeasonalEnvelopes({
  year = 2027,
  latDeg = DEFAULT_LOCATION.latDeg,
  lonDeg = DEFAULT_LOCATION.lonDeg,
  objectHeightM = 2.4384,
} = {}) {
  return {
    location: { lat_deg: latDeg, lon_deg: lonDeg },
    object_height_m: objectHeightM,
    summer_solstice: computeDailySunPath({
      date: `${year}-06-21`,
      latDeg,
      lonDeg,
      tzOffsetHours: -7,
      objectHeightM,
    }),
    vernal_equinox: computeDailySunPath({
      date: `${year}-03-20`,
      latDeg,
      lonDeg,
      tzOffsetHours: -7,
      objectHeightM,
    }),
    autumnal_equinox: computeDailySunPath({
      date: `${year}-09-22`,
      latDeg,
      lonDeg,
      tzOffsetHours: -7,
      objectHeightM,
    }),
    winter_solstice: computeDailySunPath({
      date: `${year}-12-21`,
      latDeg,
      lonDeg,
      tzOffsetHours: -8,
      objectHeightM,
    }),
  };
}
