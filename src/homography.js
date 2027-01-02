/**
 * Pure-JS 4-point planar homography solver & pixel-to-mm measurement utility.
 * Suitable for AprilTag corner or ruler-calibrated planar photo measurements.
 */

function solveLinearSystem(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxAbs = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const a = Math.abs(M[r][col]);
      if (a > maxAbs) {
        maxAbs = a;
        pivotRow = r;
      }
    }
    if (maxAbs < 1e-12) {
      throw new Error("Degenerate or collinear correspondence points; cannot solve homography");
    }
    if (pivotRow !== col) {
      [M[col], M[pivotRow]] = [M[pivotRow], M[col]];
    }
    const pivot = M[col][col];
    for (let j = col; j <= n; j++) M[col][j] /= pivot;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      for (let j = col; j <= n; j++) M[r][j] -= factor * M[col][j];
    }
  }
  return M.map((row) => row[n]);
}

function invert3x3(H) {
  const [a, b, c, d, e, f, g, h, i] = H;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const D = -(b * i - c * h);
  const E = a * i - c * g;
  const F = -(a * h - b * g);
  const G = b * f - c * e;
  const Hc = -(a * f - c * d);
  const I = a * e - b * d;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-12) throw new Error("Homography matrix is singular");
  return [A / det, D / det, G / det, B / det, E / det, Hc / det, C / det, F / det, I / det];
}

/**
 * Project a 2D point [x, y] through a row-major 3x3 homography matrix.
 */
export function applyHomography(H, pt) {
  const [x, y] = pt;
  const w = H[6] * x + H[7] * y + H[8];
  if (Math.abs(w) < 1e-12) throw new Error("Point projects to infinity");
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
}

/**
 * Solve the 3x3 planar homography mapping 4 source pixel points to 4 destination mm points.
 */
export function solveHomography4Point(srcPoints, dstPoints) {
  if (!Array.isArray(srcPoints) || !Array.isArray(dstPoints) || srcPoints.length !== 4 || dstPoints.length !== 4) {
    throw new Error("Exactly 4 source and 4 destination points are required");
  }

  const A = [];
  const b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = srcPoints[i];
    const [u, v] = dstPoints[i];
    if (![x, y, u, v].every(Number.isFinite)) {
      throw new Error(`Invalid coordinate at correspondence ${i}`);
    }
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }

  const h = solveLinearSystem(A, b);
  const H = [...h, 1];
  const HInv = invert3x3(H);

  let sqErrSum = 0;
  for (let i = 0; i < 4; i++) {
    const projected = applyHomography(H, srcPoints[i]);
    const dx = projected[0] - dstPoints[i][0];
    const dy = projected[1] - dstPoints[i][1];
    sqErrSum += dx * dx + dy * dy;
  }

  return {
    H,
    HInv,
    rmse_mm: Number(Math.sqrt(sqErrSum / 4).toFixed(6)),
  };
}

/**
 * Measure Euclidean distance between two pixel coordinates in calibrated mm and in.
 */
export function measureDistanceMm(H, pxA, pxB) {
  const a = applyHomography(H, pxA);
  const b = applyHomography(H, pxB);
  const mm = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return {
    a_mm: a,
    b_mm: b,
    distance_mm: Number(mm.toFixed(3)),
    distance_in: Number((mm / 25.4).toFixed(4)),
  };
}

/**
 * Measure planar polygon area in calibrated mm^2 and cm^2 using the shoelace formula.
 */
export function measurePolygonAreaMm2(H, pixelVertices) {
  if (!Array.isArray(pixelVertices) || pixelVertices.length < 3) {
    throw new Error("At least 3 polygon vertices are required");
  }
  const pts = pixelVertices.map((p) => applyHomography(H, p));
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    sum += x1 * y2 - x2 * y1;
  }
  const areaMm2 = Math.abs(sum) / 2;
  return {
    vertices_mm: pts,
    area_mm2: Number(areaMm2.toFixed(2)),
    area_cm2: Number((areaMm2 / 100).toFixed(3)),
  };
}
