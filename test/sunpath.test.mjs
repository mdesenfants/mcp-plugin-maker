import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_LOCATION,
  computeDailySunPath,
  computeSeasonalEnvelopes,
  computeSolarPosition,
} from "../src/sunpath.js";

test("DEFAULT_LOCATION matches Alderwood Manor coordinates", () => {
  assert.equal(DEFAULT_LOCATION.latDeg, 47.82);
  assert.equal(DEFAULT_LOCATION.lonDeg, -122.28);
});

test("summer vs winter solstice solar noon altitude and shadow lengths for 8ft pavilion", () => {
  const env = computeSeasonalEnvelopes({ year: 2027, objectHeightM: 2.4384 });

  const summerNoon = env.summer_solstice.solar_noon;
  const winterNoon = env.winter_solstice.solar_noon;
  const equinoxNoon = env.vernal_equinox.solar_noon;

  // At 47.82°N: summer noon ≈ 65.6°, equinox ≈ 42.2°, winter ≈ 18.7°
  assert.ok(summerNoon.altitude_deg > 63 && summerNoon.altitude_deg < 68, `summer alt=${summerNoon.altitude_deg}`);
  assert.ok(equinoxNoon.altitude_deg > 40 && equinoxNoon.altitude_deg < 45, `equinox alt=${equinoxNoon.altitude_deg}`);
  assert.ok(winterNoon.altitude_deg > 16 && winterNoon.altitude_deg < 21, `winter alt=${winterNoon.altitude_deg}`);

  // Northern hemisphere noon shadow points roughly due north (0° / 360°)
  assert.ok(summerNoon.shadow_bearing_deg < 10 || summerNoon.shadow_bearing_deg > 350);
  assert.ok(winterNoon.shadow_bearing_deg < 10 || winterNoon.shadow_bearing_deg > 350);

  // Winter shadow is dramatically longer than summer shadow
  assert.ok(winterNoon.shadow_length_m > 6.5, `winter shadow=${winterNoon.shadow_length_m}`);
  assert.ok(summerNoon.shadow_length_m < 1.3, `summer shadow=${summerNoon.shadow_length_m}`);
  assert.ok(env.summer_solstice.daylight_hours > 15.5);
  assert.ok(env.winter_solstice.daylight_hours < 9.0);
});

test("morning sun is east (azimuth < 180) casting westward shadow, afternoon west", () => {
  const morning = computeSolarPosition({ date: "2027-06-21", localHour: 9, tzOffsetHours: -7 });
  const afternoon = computeSolarPosition({ date: "2027-06-21", localHour: 17, tzOffsetHours: -7 });
  assert.equal(morning.above_horizon, true);
  assert.ok(morning.azimuth_deg < 180);
  assert.ok(morning.shadow_bearing_deg > 180);
  assert.ok(afternoon.azimuth_deg > 180);
  assert.ok(afternoon.shadow_bearing_deg < 180);
});

test("computeDailySunPath validates latitude and date", () => {
  assert.throws(() => computeDailySunPath({ date: "bad-date" }), /YYYY-MM-DD/);
  assert.throws(() => computeSolarPosition({ date: "2027-06-21", latDeg: 120 }), /latDeg/);
});
