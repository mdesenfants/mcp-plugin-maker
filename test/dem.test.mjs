import test from "node:test";
import assert from "node:assert/strict";
import { computeD8Flow, computeSlopeAspect, summarizeDrainageRunoff } from "../src/dem.js";

test("computeSlopeAspect calculates exact ramp slope and south-facing aspect", () => {
  const dem = Array.from({ length: 5 }, (_, r) => Array.from({ length: 5 }, () => 10 - r * 0.1));
  const res = computeSlopeAspect(dem, 1);
  assert.ok(Math.abs(res.slope_deg[2][2] - 5.71) < 0.05, `slope=${res.slope_deg[2][2]}`);
  assert.ok(Math.abs(res.slope_pct[2][2] - 10) < 0.1);
  assert.ok(Math.abs(res.aspect_deg[2][2] - 180) < 1.0, `aspect=${res.aspect_deg[2][2]}`);
});

test("computeD8Flow routes runoff to low corner outlet and accumulates cells", () => {
  const dem = Array.from({ length: 5 }, (_, r) =>
    Array.from({ length: 5 }, (_, c) => 100 - r * 0.2 - c * 0.2)
  );
  const flow = computeD8Flow(dem, 1);
  assert.equal(flow.primary_outlet.row, 4);
  assert.equal(flow.primary_outlet.col, 4);
  assert.equal(flow.flow_accumulation[4][4], 25);
  assert.equal(flow.sinks.length, 1);
});

test("summarizeDrainageRunoff calculates Alderwood Manor yard runoff and flags flat zones", () => {
  const dem = Array.from({ length: 4 }, (_, r) => Array.from({ length: 4 }, () => 10 - r * 0.01));
  const res = summarizeDrainageRunoff({ dem, cellSizeM: 2, rainfallMmPerHr: 12.7, runoffCoefficient: 0.35 });
  assert.equal(res.area_m2, 64);
  assert.ok(res.flat_area_fraction > 0.9);
  assert.ok(res.peak_runoff_lps > 0);
  assert.ok(res.peak_runoff_gpm > 0);
});

test("DEM helpers reject invalid grids", () => {
  assert.throws(() => computeSlopeAspect([[1, 2], [3, 4]]), /3x3/);
  assert.throws(() => computeD8Flow([[1, 2, 3], [4, 5], [7, 8, 9]]), /expected width/);
});
