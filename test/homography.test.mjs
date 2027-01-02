import test from "node:test";
import assert from "node:assert/strict";
import {
  applyHomography,
  measureDistanceMm,
  measurePolygonAreaMm2,
  solveHomography4Point,
} from "../src/homography.js";

test("solveHomography4Point recovers exact mm coordinates under perspective warp", () => {
  // Known physical ruler/AprilTag square: 300 mm × 200 mm
  const worldMm = [
    [0, 0],
    [300, 0],
    [300, 200],
    [0, 200],
  ];

  // Ground-truth projective camera matrix (mm -> tilted pixels)
  const trueMmToPx = [2.4, 0.35, 120, -0.18, 2.1, 90, 0.0005, 0.0009, 1];
  const imgPx = worldMm.map((pt) => applyHomography(trueMmToPx, pt));

  const { H, HInv, rmse_mm } = solveHomography4Point(imgPx, worldMm);
  assert.ok(rmse_mm < 1e-4, `expected near-zero RMSE, got ${rmse_mm}`);

  // Verify interior test point (e.g., workpiece hole at 150 mm, 100 mm)
  const probePx = applyHomography(trueMmToPx, [150, 100]);
  const recovered = applyHomography(H, probePx);
  assert.ok(Math.abs(recovered[0] - 150) < 0.01);
  assert.ok(Math.abs(recovered[1] - 100) < 0.01);

  // Inverse round-trip check
  const roundTripPx = applyHomography(HInv, recovered);
  assert.ok(Math.abs(roundTripPx[0] - probePx[0]) < 0.05);
  assert.ok(Math.abs(roundTripPx[1] - probePx[1]) < 0.05);

  // Distance along ruler diagonal (sqrt(300^2 + 200^2) ≈ 360.555 mm)
  const dist = measureDistanceMm(H, imgPx[0], imgPx[2]);
  assert.ok(Math.abs(dist.distance_mm - Math.hypot(300, 200)) < 0.01);

  // Polygon area of full rectangle = 60,000 mm^2 (600 cm^2)
  const area = measurePolygonAreaMm2(H, imgPx);
  assert.ok(Math.abs(area.area_mm2 - 60000) < 0.5);
  assert.ok(Math.abs(area.area_cm2 - 600) < 0.01);
});

test("solveHomography4Point rejects collinear or wrong-length points", () => {
  assert.throws(() => solveHomography4Point([[0, 0]], [[0, 0]]), /Exactly 4/);
  assert.throws(
    () =>
      solveHomography4Point(
        [
          [0, 0],
          [10, 0],
          [20, 0],
          [30, 0],
        ],
        [
          [0, 0],
          [100, 0],
          [200, 0],
          [300, 0],
        ]
      ),
    /collinear|Degenerate/i
  );
});
