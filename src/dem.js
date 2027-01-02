/**
 * Pure-JS DEM elevation grid terrain & drainage runoff analyzer.
 * Implements Horn's 3x3 slope/aspect gradient, D8 steepest-descent flow direction,
 * flow accumulation, and outlet/drainage summary for residential yard grading.
 */

const MAX_DIM = 256;

// D8 neighbor offsets: [dr, dc, distanceMultiplier, code]
const D8_NEIGHBORS = [
  [0, 1, 1, 1],        // E
  [1, 1, Math.SQRT2, 2], // SE
  [1, 0, 1, 4],        // S
  [1, -1, Math.SQRT2, 8], // SW
  [0, -1, 1, 16],      // W
  [-1, -1, Math.SQRT2, 32], // NW
  [-1, 0, 1, 64],      // N
  [-1, 1, Math.SQRT2, 128], // NE
];

function validateGrid(dem) {
  if (!Array.isArray(dem) || dem.length < 3 || !Array.isArray(dem[0]) || dem[0].length < 3) {
    throw new Error("DEM must be at least a 3x3 2D numeric array");
  }
  const rows = dem.length;
  const cols = dem[0].length;
  if (rows > MAX_DIM || cols > MAX_DIM) {
    throw new Error(`DEM dimensions exceed ${MAX_DIM}x${MAX_DIM} limit`);
  }
  for (let r = 0; r < rows; r++) {
    if (!Array.isArray(dem[r]) || dem[r].length !== cols) {
      throw new Error(`DEM row ${r} does not match expected width ${cols}`);
    }
    for (let c = 0; c < cols; c++) {
      if (!Number.isFinite(Number(dem[r][c]))) {
        throw new Error(`Invalid elevation at (${r}, ${c})`);
      }
    }
  }
  return { rows, cols };
}

/**
 * Compute Horn's 3x3 slope (degrees & percent) and aspect (degrees clockwise from North).
 */
export function computeSlopeAspect(dem, cellSizeM = 1) {
  const { rows, cols } = validateGrid(dem);
  if (!Number.isFinite(cellSizeM) || cellSizeM <= 0) {
    throw new Error("cellSizeM must be a positive number");
  }

  const getZ = (r, c) => Number(dem[Math.max(0, Math.min(rows - 1, r))][Math.max(0, Math.min(cols - 1, c))]);
  const slopeDeg = [];
  const slopePct = [];
  const aspectDeg = [];
  let maxSlopeDeg = 0;
  let sumSlopeDeg = 0;

  for (let r = 0; r < rows; r++) {
    const sRow = [];
    const pRow = [];
    const aRow = [];
    for (let c = 0; c < cols; c++) {
      const a = getZ(r - 1, c - 1);
      const b = getZ(r - 1, c);
      const cv = getZ(r - 1, c + 1);
      const d = getZ(r, c - 1);
      const f = getZ(r, c + 1);
      const g = getZ(r + 1, c - 1);
      const h = getZ(r + 1, c);
      const i = getZ(r + 1, c + 1);

      const dzdx = (cv + 2 * f + i - (a + 2 * d + g)) / (8 * cellSizeM);
      const dzdy = (g + 2 * h + i - (a + 2 * b + cv)) / (8 * cellSizeM);
      const grad = Math.hypot(dzdx, dzdy);
      const deg = (Math.atan(grad) * 180) / Math.PI;
      const pct = grad * 100;

      // Compass aspect: downslope direction clockwise from North (0=N, 90=E, 180=S, 270=W)
      let asp = null;
      if (grad > 1e-9) {
        const downX = -dzdx;
        const downY = dzdy;
        asp = ((Math.atan2(downX, downY) * 180) / Math.PI + 360) % 360;
      }

      sRow.push(Number(deg.toFixed(2)));
      pRow.push(Number(pct.toFixed(2)));
      aRow.push(asp !== null ? Number(asp.toFixed(1)) : null);
      if (deg > maxSlopeDeg) maxSlopeDeg = deg;
      sumSlopeDeg += deg;
    }
    slopeDeg.push(sRow);
    slopePct.push(pRow);
    aspectDeg.push(aRow);
  }

  return {
    rows,
    cols,
    cell_size_m: cellSizeM,
    slope_deg: slopeDeg,
    slope_pct: slopePct,
    aspect_deg: aspectDeg,
    mean_slope_deg: Number((sumSlopeDeg / (rows * cols)).toFixed(2)),
    max_slope_deg: Number(maxSlopeDeg.toFixed(2)),
  };
}

/**
 * Compute D8 steepest-descent flow direction codes and upstream flow accumulation.
 */
export function computeD8Flow(dem, cellSizeM = 1) {
  const { rows, cols } = validateGrid(dem);
  const flowDir = Array.from({ length: rows }, () => Array(cols).fill(0));
  const receiver = Array.from({ length: rows }, () => Array(cols).fill(null));
  const inDegree = Array.from({ length: rows }, () => Array(cols).fill(0));

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const z0 = Number(dem[r][c]);
      let bestDrop = 0;
      let bestCode = 0;
      let bestTarget = null;
      for (const [dr, dc, distMult, code] of D8_NEIGHBORS) {
        const nr = r + dr;
        const nc = c + dc;
        if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) continue;
        const drop = (z0 - Number(dem[nr][nc])) / (cellSizeM * distMult);
        if (drop > bestDrop) {
          bestDrop = drop;
          bestCode = code;
          bestTarget = [nr, nc];
        }
      }
      flowDir[r][c] = bestCode;
      receiver[r][c] = bestTarget;
      if (bestTarget) inDegree[bestTarget[0]][bestTarget[1]]++;
    }
  }

  const accum = Array.from({ length: rows }, () => Array(cols).fill(1));
  const queue = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (inDegree[r][c] === 0) queue.push([r, c]);
    }
  }

  const sinks = [];
  let maxAccum = 1;
  let primaryOutlet = { row: 0, col: 0, accumulation_cells: 1 };

  while (queue.length > 0) {
    const [r, c] = queue.shift();
    const target = receiver[r][c];
    if (!target) {
      sinks.push({ row: r, col: c, elevation_m: Number(dem[r][c]), accumulation_cells: accum[r][c] });
    } else {
      const [tr, tc] = target;
      accum[tr][tc] += accum[r][c];
      inDegree[tr][tc]--;
      if (inDegree[tr][tc] === 0) queue.push([tr, tc]);
    }
    if (accum[r][c] > maxAccum) {
      maxAccum = accum[r][c];
      primaryOutlet = { row: r, col: c, accumulation_cells: accum[r][c] };
    }
  }

  return {
    rows,
    cols,
    flow_direction: flowDir,
    flow_accumulation: accum,
    sinks,
    primary_outlet: primaryOutlet,
  };
}

/**
 * Rational-method residential runoff summary: Q = C * i * A.
 * Default rainfall intensity ~12.7 mm/hr (0.5 in/hr Pacific NW steady design storm).
 */
export function summarizeDrainageRunoff({
  dem,
  cellSizeM = 1,
  rainfallMmPerHr = 12.7,
  runoffCoefficient = 0.35,
} = {}) {
  const terrain = computeSlopeAspect(dem, cellSizeM);
  const flow = computeD8Flow(dem, cellSizeM);
  const totalAreaM2 = terrain.rows * terrain.cols * cellSizeM * cellSizeM;
  const peakRunoffLps = (runoffCoefficient * rainfallMmPerHr * totalAreaM2) / 3600;
  const peakRunoffGpm = peakRunoffLps * 15.850323;

  let flatCells = 0;
  for (const row of terrain.slope_pct) {
    for (const pct of row) {
      if (pct < 2.0) flatCells++;
    }
  }

  return {
    area_m2: Number(totalAreaM2.toFixed(2)),
    mean_slope_deg: terrain.mean_slope_deg,
    max_slope_deg: terrain.max_slope_deg,
    flat_cell_count: flatCells,
    flat_area_fraction: Number((flatCells / (terrain.rows * terrain.cols)).toFixed(4)),
    rainfall_mm_per_hr: rainfallMmPerHr,
    runoff_coefficient: runoffCoefficient,
    peak_runoff_lps: Number(peakRunoffLps.toFixed(4)),
    peak_runoff_gpm: Number(peakRunoffGpm.toFixed(3)),
    primary_outlet: flow.primary_outlet,
    sink_count: flow.sinks.length,
    sinks: flow.sinks,
  };
}
