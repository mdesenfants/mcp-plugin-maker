// ============================================================================
// Feature Worker: mcp-plugin-maker (v1.1.0)
// Pure-JS spatial, physical & maker engineering suite:
//   - maker_cutlist: Kerf-aware 1D & 2D cut-list optimizer + /maker/view SVG
//   - maker_circuit: Ohm's law, voltage divider, LED resistor, AWG drop, solar/battery
//                    (+ optional HTTPS/binding delegation to circuit-sim)
//   - maker_geo:     Haversine distance/bearing, destination, slope grade, GPX path
//   - maker_thermo:  Heatsink R_th, Peltier hot-side, BTU/sensible heat, pipe drop
// ============================================================================

import { computeSolarPosition, computeDailySunPath, computeSeasonalEnvelopes } from "./sunpath.js";
import { solveHomography4Point, measureDistanceMm, measurePolygonAreaMm2 } from "./homography.js";
import { computeSlopeAspect, computeD8Flow, summarizeDrainageRunoff } from "./dem.js";

const SERVICE_INFO = { name: "mcp-plugin-maker", version: "1.1.0" };
const r2 = (v) => (Number.isFinite(v) ? Number(v.toFixed(2)) : null);
const r4 = (v) => (Number.isFinite(v) ? Number(v.toFixed(4)) : null);

function encodeSpecB64(obj) {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function decodeSpecB64(b64) {
  const pad = b64.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((b64.length + 3) % 4);
  const bin = atob(pad), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return JSON.parse(new TextDecoder().decode(bytes));
}
const esc = (s = "") => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function solveCutlist1D(args) {
  const stockLen = Number(args.stock_length);
  const kerf = Math.max(0, Number(args.kerf ?? 0.125));
  const units = String(args.units || "in");
  if (!(stockLen > 0)) throw new Error("stock_length must be > 0.");
  if (!Array.isArray(args.parts) || !args.parts.length) throw new Error("Provide a non-empty parts array.");

  const pieces = [];
  for (const p of args.parts) {
    const len = Number(p.length);
    const qty = Math.max(1, Math.floor(Number(p.qty ?? 1)));
    if (!(len > 0)) throw new Error("Part length must be > 0.");
    if (len > stockLen + 1e-9) throw new Error("Part '" + (p.label || len) + "' exceeds stock_length.");
    for (let k = 0; k < qty; k++) {
      pieces.push({ label: String(p.label || len + units), length: len });
      if (pieces.length > 200) throw new Error("Max 200 expanded 1D pieces supported.");
    }
  }
  pieces.sort((a, b) => b.length - a.length);

  const bins = [];
  for (const pc of pieces) {
    let placed = false;
    for (const bin of bins) {
      const needed = bin.cuts.length > 0 ? pc.length + kerf : pc.length;
      if (bin.remaining >= needed - 1e-9) {
        const start = bin.used + (bin.cuts.length > 0 ? kerf : 0);
        bin.cuts.push({ label: pc.label, length: r4(pc.length), start: r4(start), end: r4(start + pc.length) });
        bin.used = start + pc.length;
        bin.remaining = Math.max(0, stockLen - bin.used);
        placed = true;
        break;
      }
    }
    if (!placed) {
      bins.push({
        stock: bins.length + 1,
        used: pc.length,
        remaining: Math.max(0, stockLen - pc.length),
        cuts: [{ label: pc.label, length: r4(pc.length), start: 0, end: r4(pc.length) }],
      });
    }
  }

  const totalStock = bins.length * stockLen;
  const totalParts = pieces.reduce((s, p) => s + p.length, 0);
  const totalKerf = bins.reduce((s, b) => s + Math.max(0, b.cuts.length - 1) * kerf, 0);
  const totalOffcut = bins.reduce((s, b) => s + b.remaining, 0);

  return {
    mode: "1d",
    units,
    stock_length: stockLen,
    kerf,
    stocks_needed: bins.length,
    piece_count: pieces.length,
    total_part_length: r4(totalParts),
    total_kerf_loss: r4(totalKerf),
    total_offcut_waste: r4(totalOffcut),
    efficiency_pct: r2((totalParts / totalStock) * 100),
    layouts: bins.map((b) => ({ stock: b.stock, used: r4(b.used), offcut: r4(b.remaining), cuts: b.cuts })),
  };
}

function solveCutlist2D(args) {
  const W = Number(args.sheet_width), H = Number(args.sheet_height);
  const kerf = Math.max(0, Number(args.kerf ?? 0.125));
  const units = String(args.units || "in");
  const globalRot = args.allow_rotate !== false;
  if (!(W > 0 && H > 0)) throw new Error("sheet_width and sheet_height must be > 0.");
  if (!Array.isArray(args.parts) || !args.parts.length) throw new Error("Provide a non-empty parts array.");

  const pieces = [];
  for (const p of args.parts) {
    const pw = Number(p.width), ph = Number(p.height);
    const qty = Math.max(1, Math.floor(Number(p.qty ?? 1)));
    const canRot = p.can_rotate !== undefined ? Boolean(p.can_rotate) : globalRot;
    if (!(pw > 0 && ph > 0)) throw new Error("Part width and height must be > 0.");
    const fitsNormal = pw <= W + 1e-9 && ph <= H + 1e-9;
    const fitsRot = canRot && ph <= W + 1e-9 && pw <= H + 1e-9;
    if (!fitsNormal && !fitsRot) throw new Error("Part '" + (p.label || pw + "x" + ph) + "' exceeds sheet size.");
    for (let k = 0; k < qty; k++) {
      pieces.push({ label: String(p.label || pw + "x" + ph), w: pw, h: ph, canRot });
      if (pieces.length > 150) throw new Error("Max 150 expanded 2D pieces supported.");
    }
  }
  pieces.sort((a, b) => Math.max(b.w, b.h) - Math.max(a.w, a.h) || (b.w * b.h - a.w * a.h));

  const sheets = [];
  const newSheet = () => ({ sheet: sheets.length + 1, free: [{ x: 0, y: 0, w: W, h: H }], cuts: [] });

  function tryPlace(sheet, pc) {
    let best = null;
    for (let i = 0; i < sheet.free.length; i++) {
      const fr = sheet.free[i];
      const orients = [{ w: pc.w, h: pc.h, rot: false }];
      if (pc.canRot && Math.abs(pc.w - pc.h) > 1e-9) orients.push({ w: pc.h, h: pc.w, rot: true });
      for (const o of orients) {
        if (o.w <= fr.w + 1e-9 && o.h <= fr.h + 1e-9) {
          const shortSide = Math.min(fr.w - o.w, fr.h - o.h);
          const longSide = Math.max(fr.w - o.w, fr.h - o.h);
          if (!best || shortSide < best.shortSide || (shortSide === best.shortSide && longSide < best.longSide)) {
            best = { idx: i, fr, w: o.w, h: o.h, rot: o.rot, shortSide, longSide };
          }
        }
      }
    }
    if (!best) return false;
    const { idx, fr, w, h, rot } = best;
    sheet.cuts.push({ label: pc.label, x: r4(fr.x), y: r4(fr.y), width: r4(w), height: r4(h), rotated: rot });
    sheet.free.splice(idx, 1);

    const remRightW = fr.w - w - kerf;
    const remBotH = fr.h - h - kerf;
    if (remRightW > 1e-6 && remBotH > 1e-6) {
      if (fr.w * remBotH >= remRightW * fr.h) {
        sheet.free.push({ x: fr.x + w + kerf, y: fr.y, w: remRightW, h: h });
        sheet.free.push({ x: fr.x, y: fr.y + h + kerf, w: fr.w, h: remBotH });
      } else {
        sheet.free.push({ x: fr.x + w + kerf, y: fr.y, w: remRightW, h: fr.h });
        sheet.free.push({ x: fr.x, y: fr.y + h + kerf, w: w, h: remBotH });
      }
    } else if (remRightW > 1e-6) {
      sheet.free.push({ x: fr.x + w + kerf, y: fr.y, w: remRightW, h: fr.h });
    } else if (remBotH > 1e-6) {
      sheet.free.push({ x: fr.x, y: fr.y + h + kerf, w: fr.w, h: remBotH });
    }
    return true;
  }

  for (const pc of pieces) {
    let placed = false;
    for (const sh of sheets) if (tryPlace(sh, pc)) { placed = true; break; }
    if (!placed) {
      const sh = newSheet();
      sheets.push(sh);
      if (!tryPlace(sh, pc)) throw new Error("Failed to place part: " + pc.label);
    }
  }

  const totalArea = sheets.length * W * H;
  const usedArea = pieces.reduce((s, p) => s + p.w * p.h, 0);
  return {
    mode: "2d",
    units,
    sheet_width: W,
    sheet_height: H,
    kerf,
    sheets_needed: sheets.length,
    piece_count: pieces.length,
    total_part_area: r2(usedArea),
    total_sheet_area: r2(totalArea),
    total_waste_area: r2(totalArea - usedArea),
    efficiency_pct: r2((usedArea / totalArea) * 100),
    sheets: sheets.map((s) => ({ sheet: s.sheet, piece_count: s.cuts.length, cuts: s.cuts })),
  };
}

const PALETTE = ["#38bdf8", "#34d399", "#fbbf24", "#a78bfa", "#fb7185", "#2dd4bf", "#f97316", "#60a5fa"];

function renderCutlistSvg(result) {
  if (result.mode === "1d") {
    const pad = 24, barH = 44, gap = 28, svgW = 860, innerW = svgW - pad * 2;
    const svgH = pad * 2 + result.layouts.length * (barH + gap) + 12;
    const scale = innerW / result.stock_length;
    const parts = [
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + svgW + ' ' + svgH + '" width="' + svgW + '" height="' + svgH + '">',
      '<rect width="100%" height="100%" fill="#0f172a" rx="10"/>',
    ];
    result.layouts.forEach((b, bi) => {
      const y = pad + bi * (barH + gap);
      parts.push('<text x="' + pad + '" y="' + (y - 6) + '" fill="#cbd5e1" font-family="system-ui,sans-serif" font-size="12" font-weight="600">Stock #' + b.stock + ' (' + result.stock_length + ' ' + esc(result.units) + ' · offcut ' + b.offcut + ' ' + esc(result.units) + ')</text>');
      parts.push('<rect x="' + pad + '" y="' + y + '" width="' + innerW + '" height="' + barH + '" fill="#1e293b" stroke="#475569" stroke-width="1.5" rx="4"/>');
      b.cuts.forEach((c, ci) => {
        const cx = pad + c.start * scale, cw = Math.max(2, c.length * scale);
        const col = PALETTE[ci % PALETTE.length];
        parts.push('<rect x="' + cx.toFixed(1) + '" y="' + (y + 2) + '" width="' + cw.toFixed(1) + '" height="' + (barH - 4) + '" fill="' + col + '" fill-opacity="0.82" stroke="#0f172a" stroke-width="1" rx="2"/>');
        if (cw > 34) {
          parts.push('<text x="' + (cx + cw / 2).toFixed(1) + '" y="' + (y + barH / 2 + 4) + '" text-anchor="middle" fill="#0f172a" font-family="system-ui,sans-serif" font-size="11" font-weight="700">' + esc(c.label) + '</text>');
        }
      });
    });
    parts.push("</svg>");
    return parts.join("");
  }

  const pad = 28, svgW = 860, maxDrawW = svgW - pad * 2, maxDrawH = 420;
  const scale = Math.min(maxDrawW / result.sheet_width, maxDrawH / result.sheet_height);
  const drawW = result.sheet_width * scale, drawH = result.sheet_height * scale;
  const blockH = drawH + 46;
  const svgH = pad * 2 + result.sheets.length * blockH;
  const parts = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + svgW + ' ' + Math.ceil(svgH) + '" width="' + svgW + '" height="' + Math.ceil(svgH) + '">',
    '<rect width="100%" height="100%" fill="#0f172a" rx="10"/>',
  ];
  result.sheets.forEach((sh, si) => {
    const ox = pad, oy = pad + si * blockH + 18;
    parts.push('<text x="' + ox + '" y="' + (oy - 6) + '" fill="#cbd5e1" font-family="system-ui,sans-serif" font-size="13" font-weight="600">Sheet #' + sh.sheet + ' (' + result.sheet_width + ' × ' + result.sheet_height + ' ' + esc(result.units) + ' · ' + sh.piece_count + ' parts)</text>');
    parts.push('<rect x="' + ox + '" y="' + oy + '" width="' + drawW.toFixed(1) + '" height="' + drawH.toFixed(1) + '" fill="#1e293b" stroke="#64748b" stroke-width="2"/>');
    sh.cuts.forEach((c, ci) => {
      const cx = ox + c.x * scale, cy = oy + c.y * scale, cw = c.width * scale, ch = c.height * scale;
      const col = PALETTE[ci % PALETTE.length];
      parts.push('<rect x="' + cx.toFixed(1) + '" y="' + cy.toFixed(1) + '" width="' + cw.toFixed(1) + '" height="' + ch.toFixed(1) + '" fill="' + col + '" fill-opacity="0.82" stroke="#0f172a" stroke-width="1"/>');
      if (cw > 36 && ch > 18) {
        parts.push('<text x="' + (cx + cw / 2).toFixed(1) + '" y="' + (cy + ch / 2 + 4).toFixed(1) + '" text-anchor="middle" fill="#0f172a" font-family="system-ui,sans-serif" font-size="11" font-weight="700">' + esc(c.label) + (c.rotated ? " ↻" : "") + '</text>');
      }
    });
  });
  parts.push("</svg>");
  return parts.join("");
}

function renderCutlistHtml(result, specB64) {
  const svg = renderCutlistSvg(result);
  const svgUrl = "/maker/svg?spec=" + encodeURIComponent(specB64);
  const title = result.mode === "1d" ? "1D Cut-List (" + result.stocks_needed + " stocks)" : "2D Sheet Cut-List (" + result.sheets_needed + " sheets)";
  return [
    '<!doctype html><html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" />',
    '<title>' + esc(title) + ' · Maker</title><style>',
    'body{margin:0;padding:1.5rem;font-family:system-ui,-apple-system,sans-serif;background:#0f172a;color:#f8fafc;max-width:960px;margin-inline:auto;}',
    'header{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:.75rem;margin-bottom:1rem;}',
    'h1{margin:0;font-size:1.25rem;}.meta{color:#94a3b8;font-size:.88rem;margin-bottom:1rem;}',
    '.btn{background:#38bdf8;color:#0f172a;font-weight:600;padding:.5rem 1rem;border-radius:8px;text-decoration:none;border:none;cursor:pointer;font-size:.86rem;}',
    '.btn.sec{background:#334155;color:#f8fafc;}.wrap{background:#1e293b;padding:1rem;border-radius:12px;overflow:auto;}',
    'svg{max-width:100%;height:auto;display:block;}',
    '</style></head><body>',
    '<header><h1>' + esc(title) + '</h1><div style="display:flex;gap:.5rem"><a class="btn" href="' + esc(svgUrl) + '" download="cutlist.svg">Download SVG</a><button class="btn sec" onclick="window.print()">Print</button></div></header>',
    '<div class="meta">Efficiency: <strong>' + result.efficiency_pct + '%</strong> · Kerf: <strong>' + result.kerf + ' ' + esc(result.units) + '</strong> · Pieces: <strong>' + result.piece_count + '</strong></div>',
    '<div class="wrap">' + svg + '</div></body></html>',
  ].join("\n");
}

const AWG_OHM_PER_1000FT_CU = {
  2: 0.1563, 4: 0.2485, 6: 0.3951, 8: 0.6282, 10: 0.9989, 12: 1.588,
  14: 2.525, 16: 4.016, 18: 6.385, 20: 10.15, 22: 16.14, 24: 25.67,
};
const E12_BASE = [1.0, 1.2, 1.5, 1.8, 2.2, 2.7, 3.3, 3.9, 4.7, 5.6, 6.8, 8.2];
function nextStandardResistor(r) {
  if (!(r > 0)) return 0;
  const exp = Math.floor(Math.log10(r));
  const norm = r / Math.pow(10, exp);
  for (const b of E12_BASE) if (b >= norm - 1e-9) return Number((b * Math.pow(10, exp)).toPrecision(3));
  return Number((1.0 * Math.pow(10, exp + 1)).toPrecision(3));
}

async function handleCircuit(args, env, publicOrigin) {
  const mode = String(args.mode || "ohms").toLowerCase();
  if (mode === "simulate") {
    const payload = JSON.stringify({ rails: args.rails || {}, components: args.components || [] });
    let resp;
    if (env?.CIRCUIT_SIM_SERVICE) {
      resp = await env.CIRCUIT_SIM_SERVICE.fetch("https://internal/internal/simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Forwarded-Origin": publicOrigin || "" },
        body: payload,
      });
    } else if (env?.CIRCUIT_SIM_URL) {
      const base = String(env.CIRCUIT_SIM_URL).replace(/\/+$/, "");
      resp = await fetch(base + "/circuit/simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Forwarded-Origin": publicOrigin || base },
        body: payload,
      });
    } else {
      throw new Error("Configure CIRCUIT_SIM_URL (pointing to mcp-plugin-circuit-sim) or call circuit_simulate directly.");
    }
    const data = await resp.json();
    if (!resp.ok) throw new Error(data?.error || "Circuit simulation failed.");
    return { mode: "simulate", ...data };
  }
  if (mode === "ohms") {
    let V = args.voltage !== undefined ? Number(args.voltage) : null;
    let I = args.current !== undefined ? Number(args.current) : null;
    let R = args.resistance !== undefined ? Number(args.resistance) : null;
    let P = args.power !== undefined ? Number(args.power) : null;
    const given = [V, I, R, P].filter((x) => x !== null && Number.isFinite(x)).length;
    if (given < 2) throw new Error("Provide at least 2 of voltage, current, resistance, power.");
    if (V !== null && I !== null) { R = I !== 0 ? V / I : Infinity; P = V * I; }
    else if (V !== null && R !== null) { I = V / R; P = (V * V) / R; }
    else if (V !== null && P !== null) { I = V !== 0 ? P / V : 0; R = I !== 0 ? V / I : Infinity; }
    else if (I !== null && R !== null) { V = I * R; P = I * I * R; }
    else if (I !== null && P !== null) { V = I !== 0 ? P / I : 0; R = I !== 0 ? V / I : Infinity; }
    else if (R !== null && P !== null) { V = Math.sqrt(P * R); I = Math.sqrt(P / R); }
    return { mode: "ohms", voltage_v: r4(V), current_a: r4(I), resistance_ohm: r4(R), power_w: r4(P) };
  }
  if (mode === "divider") {
    const vin = Number(args.vin), r1 = Number(args.r1), r2 = Number(args.r2);
    if (!(r1 > 0 && r2 > 0) || !Number.isFinite(vin)) throw new Error("Provide vin, r1 > 0, r2 > 0.");
    const vout = vin * (r2 / (r1 + r2));
    const iMa = (vin / (r1 + r2)) * 1000;
    const out = { mode: "divider", vin, r1, r2, vout_unloaded: r4(vout), current_ma: r4(iMa), power_r1_mw: r4((vin - vout) * iMa), power_r2_mw: r4(vout * iMa) };
    if (args.r_load && Number(args.r_load) > 0) {
      const rL = Number(args.r_load), rPar = (r2 * rL) / (r2 + rL);
      out.r_load = rL;
      out.vout_loaded = r4(vin * (rPar / (r1 + rPar)));
    }
    return out;
  }
  if (mode === "led") {
    const vs = Number(args.v_supply), vf = Number(args.v_forward ?? 2.0), iMa = Number(args.current_ma ?? 20), cnt = Math.max(1, Math.floor(Number(args.count_series ?? 1)));
    const vDrop = vs - vf * cnt;
    if (vDrop <= 0) throw new Error("v_supply (" + vs + "V) must exceed total forward voltage (" + (vf * cnt) + "V).");
    const rExact = vDrop / (iMa / 1000);
    const rStd = nextStandardResistor(rExact);
    const actualMa = (vDrop / rStd) * 1000;
    const pMw = vDrop * actualMa;
    return { mode: "led", v_supply: vs, total_v_forward: r2(vf * cnt), r_exact_ohm: r2(rExact), r_standard_e12_ohm: rStd, actual_current_ma: r2(actualMa), resistor_power_mw: r2(pMw), recommended_rating_w: pMw > 250 ? 1 : pMw > 125 ? 0.5 : 0.25 };
  }
  if (mode === "wire_drop") {
    const V = Number(args.voltage), I = Number(args.current), lenFt = Number(args.length_ft);
    const maxPct = Number(args.max_drop_pct ?? 3.0);
    const matFactor = String(args.material || "copper").toLowerCase() === "aluminum" ? 1.64 : 1.0;
    if (!(V > 0 && I > 0 && lenFt > 0)) throw new Error("Provide voltage > 0, current > 0, length_ft > 0.");
    const calcForAwg = (awg) => {
      const rPerK = AWG_OHM_PER_1000FT_CU[awg] * matFactor;
      const rTotal = (2 * lenFt / 1000) * rPerK;
      const vDrop = I * rTotal;
      return { awg, round_trip_ohm: r4(rTotal), voltage_drop_v: r4(vDrop), drop_pct: r2((vDrop / V) * 100), load_voltage_v: r4(V - vDrop), wire_loss_w: r2(I * vDrop) };
    };
    const awgs = Object.keys(AWG_OHM_PER_1000FT_CU).map(Number).sort((a, b) => b - a);
    let recAwg = null;
    for (const a of awgs) { const res = calcForAwg(a); if (res.drop_pct <= maxPct) { recAwg = res; break; } }
    const out = { mode: "wire_drop", voltage: V, current: I, one_way_ft: lenFt, material: matFactor > 1 ? "aluminum" : "copper", max_drop_pct: maxPct, recommended_min_awg: recAwg || { note: "Requires thicker than 2 AWG" } };
    if (args.awg !== undefined) {
      const a = Number(args.awg);
      if (!(a in AWG_OHM_PER_1000FT_CU)) throw new Error("Supported AWG sizes: " + awgs.join(", "));
      out.evaluated_awg = calcForAwg(a);
    }
    return out;
  }
  if (mode === "battery_solar") {
    const loadW = Number(args.load_watts), hrs = Number(args.hours_per_day ?? 24), sysV = Number(args.system_voltage ?? 12);
    const chem = String(args.battery_chemistry || "lifepo4").toLowerCase();
    const dod = Number(args.dod ?? (chem === "lifepo4" ? 0.85 : 0.5));
    const sunHrs = Number(args.sun_hours ?? 3.5), eff = Number(args.efficiency ?? 0.8);
    if (!(loadW > 0 && hrs > 0 && sysV > 0)) throw new Error("Provide load_watts > 0, hours_per_day > 0, system_voltage > 0.");
    const dailyWh = loadW * hrs, dailyAh = dailyWh / sysV;
    const reqPanelW = dailyWh / (sunHrs * eff);
    const out = { mode: "battery_solar", system_voltage: sysV, daily_wh: r2(dailyWh), daily_ah: r2(dailyAh), sun_hours: sunHrs, system_efficiency: eff, min_solar_panel_w: r2(reqPanelW) };
    if (args.battery_ah && Number(args.battery_ah) > 0) {
      const usableWh = Number(args.battery_ah) * sysV * dod;
      out.battery_ah = Number(args.battery_ah);
      out.usable_wh = r2(usableWh);
      out.autonomy_days = r2(usableWh / dailyWh);
    }
    if (args.panel_watts && Number(args.panel_watts) > 0) {
      const dailyHarvestWh = Number(args.panel_watts) * sunHrs * eff;
      out.panel_watts = Number(args.panel_watts);
      out.est_daily_harvest_wh = r2(dailyHarvestWh);
      out.net_daily_wh = r2(dailyHarvestWh - dailyWh);
      out.sustainable = dailyHarvestWh >= dailyWh;
    }
    return out;
  }
  throw new Error("Unknown circuit mode: " + mode);
}

const R_EARTH_KM = 6371.0088;
const toRad = (d) => (d * Math.PI) / 180;
const toDeg = (r) => (r * 180) / Math.PI;

function haversineKm(lat1, lon1, lat2, lon2) {
  const dLat = toRad(lat2 - lat1), dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R_EARTH_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}
function bearingDeg(lat1, lon1, lat2, lon2) {
  const p1 = toRad(lat1), p2 = toRad(lat2), dL = toRad(lon2 - lon1);
  const y = Math.sin(dL) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dL);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

function handleGeo(args) {
  const mode = String(args.mode || "distance").toLowerCase();
  if (mode === "distance") {
    const km = haversineKm(Number(args.lat1), Number(args.lon1), Number(args.lat2), Number(args.lon2));
    const brg = bearingDeg(Number(args.lat1), Number(args.lon1), Number(args.lat2), Number(args.lon2));
    return { mode: "distance", distance_km: r4(km), distance_mi: r4(km * 0.621371), distance_m: r2(km * 1000), distance_nm: r4(km * 0.539957), initial_bearing_deg: r2(brg), midpoint: { lat: r4((Number(args.lat1) + Number(args.lat2)) / 2), lon: r4((Number(args.lon1) + Number(args.lon2)) / 2) } };
  }
  if (mode === "destination") {
    const p1 = toRad(Number(args.lat)), l1 = toRad(Number(args.lon)), brg = toRad(Number(args.bearing_deg)), d = Number(args.distance_km) / R_EARTH_KM;
    const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(brg));
    const l2 = l1 + Math.atan2(Math.sin(brg) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
    return { mode: "destination", lat: r4(toDeg(p2)), lon: r4(((toDeg(l2) + 540) % 360) - 180) };
  }
  if (mode === "grade") {
    const rise = args.rise !== undefined ? Number(args.rise) : Number(args.elev2) - Number(args.elev1);
    const run = args.run !== undefined ? Number(args.run) : Number(args.distance);
    if (!(run > 0) || !Number.isFinite(rise)) throw new Error("Provide run/distance > 0 and rise (or elev1/elev2).");
    const gradePct = (rise / run) * 100;
    const angleDeg = toDeg(Math.atan(rise / run));
    return { mode: "grade", rise: r4(rise), run: r4(run), slope_pct: r2(gradePct), angle_deg: r2(angleDeg), hypotenuse: r4(Math.hypot(rise, run)), ratio_1_in: Math.abs(rise) > 1e-9 ? r2(run / Math.abs(rise)) : Infinity };
  }
  if (mode === "path") {
    const pts = args.points;
    if (!Array.isArray(pts) || pts.length < 2 || pts.length > 500) throw new Error("Provide 2-500 points [{lat, lon, elev_m?}].");
    let totalKm = 0, gainM = 0, lossM = 0, minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity, minEl = Infinity, maxEl = -Infinity;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (p.lat < minLat) minLat = p.lat; if (p.lat > maxLat) maxLat = p.lat;
      if (p.lon < minLon) minLon = p.lon; if (p.lon > maxLon) maxLon = p.lon;
      if (p.elev_m !== undefined) {
        const el = Number(p.elev_m);
        if (el < minEl) minEl = el; if (el > maxEl) maxEl = el;
        if (i > 0 && pts[i - 1].elev_m !== undefined) {
          const diff = el - Number(pts[i - 1].elev_m);
          if (diff > 0) gainM += diff; else lossM += -diff;
        }
      }
      if (i > 0) totalKm += haversineKm(pts[i - 1].lat, pts[i - 1].lon, p.lat, p.lon);
    }
    return {
      mode: "path", point_count: pts.length, total_km: r4(totalKm), total_mi: r4(totalKm * 0.621371),
      bbox: { min_lat: r4(minLat), max_lat: r4(maxLat), min_lon: r4(minLon), max_lon: r4(maxLon) },
      ...(Number.isFinite(minEl) ? { elevation_gain_m: r2(gainM), elevation_loss_m: r2(lossM), min_elev_m: r2(minEl), max_elev_m: r2(maxEl) } : {}),
    };
  }
  throw new Error("Unknown geo mode: " + mode);
}

function handleThermo(args) {
  const mode = String(args.mode || "heatsink").toLowerCase();
  if (mode === "heatsink") {
    const P = Number(args.power_w), tAmb = Number(args.t_ambient_c ?? 25), tJMax = Number(args.t_junction_max_c ?? 125);
    const rJC = Number(args.r_jc ?? 1.5), rCS = Number(args.r_cs ?? 0.5);
    if (!(P > 0)) throw new Error("power_w must be > 0.");
    const maxTotalR = (tJMax - tAmb) / P;
    const maxRsa = maxTotalR - rJC - rCS;
    const out = { mode: "heatsink", power_w: P, t_ambient_c: tAmb, t_junction_max_c: tJMax, max_total_r_c_per_w: r4(maxTotalR), max_heatsink_r_sa_c_per_w: r4(maxRsa), feasible: maxRsa > 0 };
    if (args.r_sa !== undefined) {
      const rSA = Number(args.r_sa);
      const tSink = tAmb + P * rSA, tCase = tSink + P * rCS, tJunc = tCase + P * rJC;
      Object.assign(out, { r_sa: rSA, t_heatsink_c: r2(tSink), t_case_c: r2(tCase), t_junction_c: r2(tJunc), thermal_margin_c: r2(tJMax - tJunc), safe: tJunc <= tJMax });
    }
    return out;
  }
  if (mode === "peltier") {
    const V = Number(args.v_supply), I = Number(args.i_amps), qCold = Number(args.q_cold_w ?? 0);
    const tAmb = Number(args.t_ambient_c ?? 25), rHS = Number(args.r_heatsink_c_per_w ?? 0.5);
    if (!(V > 0 && I > 0)) throw new Error("Provide v_supply > 0 and i_amps > 0.");
    const pElec = V * I, qHot = pElec + qCold, tHot = tAmb + qHot * rHS;
    return {
      mode: "peltier", electrical_power_w: r2(pElec), q_cold_w: r2(qCold), q_hot_total_w: r2(qHot),
      cop_cooling: r4(qCold / pElec), est_hot_side_c: r2(tHot), hot_side_rise_c: r2(tHot - tAmb),
      warning: tHot > 70 ? "Hot side exceeds 70°C; upgrade heatsink/airflow or lower current to avoid thermal runaway." : null,
    };
  }
  if (mode === "btu") {
    if (args.mass_kg !== undefined) {
      const m = Number(args.mass_kg), cp = Number(args.specific_heat_j_kgk ?? 4186), dT = Number(args.delta_t_c);
      const energyJ = m * cp * dT, energyWh = energyJ / 3600, energyBtu = energyJ / 1055.056;
      const out = { mode: "btu_sensible", mass_kg: m, specific_heat_j_kgk: cp, delta_t_c: dT, energy_kj: r2(energyJ / 1000), energy_wh: r2(energyWh), energy_btu: r2(energyBtu) };
      if (args.time_sec && Number(args.time_sec) > 0) out.required_power_w = r2(energyJ / Number(args.time_sec));
      return out;
    }
    const area = Number(args.area_ft2 || 0), ceil = Number(args.ceiling_ft ?? 8);
    const vol = args.volume_ft3 ? Number(args.volume_ft3) : area * ceil;
    const dTf = Number(args.delta_t_f ?? 30);
    const insMap = { poor: 0.22, average: 0.14, good: 0.09 };
    const factor = insMap[String(args.insulation || "average").toLowerCase()] ?? 0.14;
    if (!(vol > 0)) throw new Error("Provide area_ft2 or volume_ft3 > 0 (or mass_kg for sensible heat).");
    const btuHr = vol * dTf * factor;
    return { mode: "btu_space", volume_ft3: r2(vol), delta_t_f: dTf, insulation: args.insulation || "average", est_btu_per_hr: r2(btuHr), est_kw: r4(btuHr / 3412.14), est_tons_cooling: r4(btuHr / 12000) };
  }
  if (mode === "pipe_drop") {
    const qM3s = args.flow_lpm ? Number(args.flow_lpm) / 60000 : (Number(args.flow_gpm) * 3.78541) / 60000;
    const dM = args.diameter_mm ? Number(args.diameter_mm) / 1000 : Number(args.diameter_in) * 0.0254;
    const lM = args.length_m ? Number(args.length_m) : Number(args.length_ft) * 0.3048;
    const epsM = (Number(args.roughness_mm ?? 0.0015)) / 1000;
    if (!(qM3s > 0 && dM > 0 && lM > 0)) throw new Error("Provide positive flow (flow_gpm or flow_lpm), diameter (diameter_in or diameter_mm), and length.");
    const isAir = String(args.fluid || "water").toLowerCase() === "air";
    const rho = isAir ? 1.204 : 998.2, mu = isAir ? 1.81e-5 : 1.002e-3;
    const area = Math.PI * (dM / 2) ** 2, v = qM3s / area;
    const re = (rho * v * dM) / mu;
    const f = re < 2300 ? 64 / Math.max(1, re) : 0.25 / Math.pow(Math.log10(epsM / (3.7 * dM) + 5.74 / Math.pow(re, 0.9)), 2);
    const dPa = f * (lM / dM) * 0.5 * rho * v * v;
    const headM = dPa / (rho * 9.80665);
    return {
      mode: "pipe_drop", fluid: isAir ? "air" : "water", velocity_m_s: r4(v), velocity_ft_s: r4(v * 3.28084),
      reynolds: Math.round(re), regime: re < 2300 ? "laminar" : re < 4000 ? "transitional" : "turbulent",
      friction_factor: r4(f), head_loss_m: r4(headM), head_loss_ft: r4(headM * 3.28084),
      pressure_drop_kpa: r4(dPa / 1000), pressure_drop_psi: r4(dPa / 6894.757),
    };
  }
  throw new Error("Unknown thermo mode: " + mode);
}

const TOOLS = {
  maker_cutlist: {
    definition: {
      name: "maker_cutlist",
      description: "Kerf-aware 1D (lumber/pipe/bar) and 2D (plywood/sheet goods) cut-list optimizer. Returns bin/sheet counts, efficiency %, waste, exact cut coordinates, and hosted /maker/view & /maker/svg diagram URLs.",
      inputSchema: {
        type: "object",
        properties: {
          mode: { type: "string", enum: ["1d", "2d"], default: "1d" },
          units: { type: "string", default: "in" },
          kerf: { type: "number", default: 0.125, description: "Blade kerf width in same units." },
          stock_length: { type: "number", description: "Stock length for mode='1d'." },
          sheet_width: { type: "number", description: "Sheet width for mode='2d'." },
          sheet_height: { type: "number", description: "Sheet height for mode='2d'." },
          allow_rotate: { type: "boolean", default: true, description: "Allow 90-degree rotation for mode='2d'." },
          parts: {
            type: "array",
            items: {
              type: "object",
              properties: {
                label: { type: "string" },
                length: { type: "number" },
                width: { type: "number" },
                height: { type: "number" },
                qty: { type: "number", default: 1 },
                can_rotate: { type: "boolean" },
              },
            },
          },
        },
        required: ["parts"],
      },
    },
    handler: async (args, originUrl) => {
      const mode = String(args.mode || "1d").toLowerCase();
      const res = mode === "2d" ? solveCutlist2D(args) : solveCutlist1D(args);
      const specB64 = encodeSpecB64(args);
      return {
        ...res,
        view_url: originUrl + "/maker/view?spec=" + encodeURIComponent(specB64),
        svg_url: originUrl + "/maker/svg?spec=" + encodeURIComponent(specB64),
      };
    },
  },
  maker_circuit: {
    definition: {
      name: "maker_circuit",
      description: "Electrical & off-grid solar calculator: Ohm's law (ohms), voltage divider (divider), LED current-limiting resistor with E12 values (led), AWG wire voltage drop & sizing (wire_drop), battery/solar autonomy (battery_solar), and optional DC MNA simulation (simulate via CIRCUIT_SIM_URL).",
      inputSchema: {
        type: "object",
        properties: {
          mode: { type: "string", enum: ["ohms", "divider", "led", "wire_drop", "battery_solar", "simulate"], default: "ohms" },
          voltage: { type: "number" }, current: { type: "number" }, resistance: { type: "number" }, power: { type: "number" },
          vin: { type: "number" }, r1: { type: "number" }, r2: { type: "number" }, r_load: { type: "number" },
          v_supply: { type: "number" }, v_forward: { type: "number" }, current_ma: { type: "number" }, count_series: { type: "number" },
          length_ft: { type: "number" }, awg: { type: "number" }, max_drop_pct: { type: "number" }, material: { type: "string" },
          load_watts: { type: "number" }, hours_per_day: { type: "number" }, system_voltage: { type: "number" },
          battery_ah: { type: "number" }, battery_chemistry: { type: "string" }, dod: { type: "number" },
          sun_hours: { type: "number" }, panel_watts: { type: "number" }, efficiency: { type: "number" },
          rails: { type: "object" }, components: { type: "array" },
        },
      },
    },
    handler: async (args, publicOrigin, env) => handleCircuit(args, env, publicOrigin),
  },
  maker_geo: {
    definition: {
      name: "maker_geo",
      description: "Geospatial & terrain calculator: Haversine distance/bearing/midpoint (distance), destination coordinate (destination), slope grade % & angle (grade), and multi-point path/elevation stats (path).",
      inputSchema: {
        type: "object",
        properties: {
          mode: { type: "string", enum: ["distance", "destination", "grade", "path"], default: "distance" },
          lat1: { type: "number" }, lon1: { type: "number" }, lat2: { type: "number" }, lon2: { type: "number" },
          lat: { type: "number" }, lon: { type: "number" }, bearing_deg: { type: "number" }, distance_km: { type: "number" },
          rise: { type: "number" }, run: { type: "number" }, elev1: { type: "number" }, elev2: { type: "number" }, distance: { type: "number" },
          points: { type: "array", items: { type: "object", properties: { lat: { type: "number" }, lon: { type: "number" }, elev_m: { type: "number" } }, required: ["lat", "lon"] } },
        },
      },
    },
    handler: async (args) => handleGeo(args),
  },
  maker_thermo: {
    definition: {
      name: "maker_thermo",
      description: "Thermal & fluid dynamics calculator: heatsink thermal resistance & junction temp (heatsink), Peltier TEC hot-side load & COP (peltier), space HVAC BTU or sensible heat (btu), and Darcy-Weisbach pipe/duct pressure drop (pipe_drop).",
      inputSchema: {
        type: "object",
        properties: {
          mode: { type: "string", enum: ["heatsink", "peltier", "btu", "pipe_drop"], default: "heatsink" },
          power_w: { type: "number" }, t_ambient_c: { type: "number" }, t_junction_max_c: { type: "number" },
          r_jc: { type: "number" }, r_cs: { type: "number" }, r_sa: { type: "number" },
          v_supply: { type: "number" }, i_amps: { type: "number" }, q_cold_w: { type: "number" }, r_heatsink_c_per_w: { type: "number" },
          area_ft2: { type: "number" }, ceiling_ft: { type: "number" }, volume_ft3: { type: "number" }, delta_t_f: { type: "number" }, insulation: { type: "string" },
          mass_kg: { type: "number" }, specific_heat_j_kgk: { type: "number" }, delta_t_c: { type: "number" }, time_sec: { type: "number" },
          flow_gpm: { type: "number" }, flow_lpm: { type: "number" }, diameter_in: { type: "number" }, diameter_mm: { type: "number" },
          length_ft: { type: "number" }, length_m: { type: "number" }, fluid: { type: "string" }, roughness_mm: { type: "number" },
        },
      },
    },
    handler: async (args) => handleThermo(args),
  },
  maker_sunpath: {
    definition: {
      name: "maker_sunpath",
      description: "Sun-path & shadow azimuth envelopes (position, daily curve, or seasonal solstice/equinox). Defaults to Alderwood Manor, WA (47.82N, 122.28W).",
      inputSchema: {
        type: "object",
        properties: {
          mode: { type: "string", enum: ["position", "daily", "seasonal"], default: "seasonal" },
          date: { type: "string" },
          year: { type: "number", default: 2027 },
          localHour: { type: "number", default: 12 },
          latDeg: { type: "number" },
          lonDeg: { type: "number" },
          tzOffsetHours: { type: "number" },
          objectHeightM: { type: "number", default: 2.4384 },
          stepHours: { type: "number", default: 1 },
        },
      },
    },
    handler: async (args = {}) => {
      const mode = String(args.mode || "seasonal").toLowerCase();
      if (mode === "position") return computeSolarPosition(args);
      if (mode === "daily") return computeDailySunPath(args);
      if (mode === "seasonal") return computeSeasonalEnvelopes(args);
      throw new Error("Unsupported maker_sunpath mode: " + mode);
    },
  },
  maker_homography: {
    definition: {
      name: "maker_homography",
      description: "4-point planar homography solver (mode='solve'), calibrated distance in mm/in (mode='distance'), and planar polygon area in mm^2/cm^2 (mode='area').",
      inputSchema: {
        type: "object",
        properties: {
          mode: { type: "string", enum: ["solve", "distance", "area"], default: "solve" },
          srcPoints: { type: "array" },
          dstPoints: { type: "array" },
          H: { type: "array", items: { type: "number" } },
          pxA: { type: "array", items: { type: "number" } },
          pxB: { type: "array", items: { type: "number" } },
          pixelVertices: { type: "array" },
        },
      },
    },
    handler: async (args = {}) => {
      const mode = String(args.mode || "solve").toLowerCase();
      if (mode === "solve") return solveHomography4Point(args.srcPoints, args.dstPoints);
      if (mode === "distance") return measureDistanceMm(args.H, args.pxA, args.pxB);
      if (mode === "area") return measurePolygonAreaMm2(args.H, args.pixelVertices);
      throw new Error("Unsupported maker_homography mode: " + mode);
    },
  },
  maker_dem: {
    definition: {
      name: "maker_dem",
      description: "DEM elevation grid terrain & drainage analyzer: Horn 3x3 slope/aspect (mode='slope'), D8 flow direction/accumulation (mode='flow'), and rational-method runoff summary (mode='runoff').",
      inputSchema: {
        type: "object",
        properties: {
          mode: { type: "string", enum: ["slope", "flow", "runoff"], default: "runoff" },
          dem: { type: "array" },
          cellSizeM: { type: "number", default: 1 },
          rainfallMmPerHr: { type: "number", default: 12.7 },
          runoffCoefficient: { type: "number", default: 0.35 },
        },
        required: ["dem"],
      },
    },
    handler: async (args = {}) => {
      const mode = String(args.mode || "runoff").toLowerCase();
      if (mode === "slope") return computeSlopeAspect(args.dem, args.cellSizeM);
      if (mode === "flow") return computeD8Flow(args.dem, args.cellSizeM);
      if (mode === "runoff") return summarizeDrainageRunoff(args);
      throw new Error("Unsupported maker_dem mode: " + mode);
    },
  },
};

const jsonRpc = (id, body) => new Response(JSON.stringify({ jsonrpc: "2.0", id, ...body }), {
  headers: { "Content-Type": "application/json", "X-MCP-Route": "mcp-plugin-maker" },
});

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname, searchParams } = url;
    const publicOrigin = request.headers.get("X-Forwarded-Origin") || url.origin;

    if (pathname === "/health" || pathname === "/maker/health") {
      return new Response(JSON.stringify({ status: "ok", service: SERVICE_INFO, tools: Object.keys(TOOLS), circuit_sim_configured: Boolean(env?.CIRCUIT_SIM_SERVICE || env?.CIRCUIT_SIM_URL) }, null, 2), {
        headers: { "Content-Type": "application/json" },
      });
    }

    if ((pathname === "/maker/view" || pathname === "/maker/svg") && request.method === "GET") {
      const b64 = searchParams.get("spec");
      if (!b64) return new Response("Missing ?spec= parameter", { status: 400 });
      try {
        const spec = decodeSpecB64(b64);
        const res = String(spec.mode || "1d").toLowerCase() === "2d" ? solveCutlist2D(spec) : solveCutlist1D(spec);
        if (pathname === "/maker/svg") {
          return new Response(renderCutlistSvg(res), {
            headers: { "Content-Type": "image/svg+xml; charset=utf-8", "Cache-Control": "private, max-age=3600" },
          });
        }
        return new Response(renderCutlistHtml(res, b64), {
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      } catch (e) {
        return new Response("Cutlist render error: " + e.message, { status: 400 });
      }
    }

    if (pathname === "/mcp" && request.method === "POST") {
      let rpc;
      try { rpc = await request.json(); } catch { return jsonRpc(null, { error: { code: -32700, message: "Invalid JSON" } }); }
      const { id, method, params } = rpc;
      if (method === "ping") return jsonRpc(id, { result: {} });
      if (method === "initialize") {
        return jsonRpc(id, { result: { protocolVersion: params?.protocolVersion || "2025-03-26", capabilities: { tools: {} }, serverInfo: SERVICE_INFO } });
      }
      if (method === "tools/list") return jsonRpc(id, { result: { tools: Object.values(TOOLS).map((t) => t.definition) } });
      if (method === "tools/call") {
        const tool = TOOLS[params?.name];
        if (!tool) return jsonRpc(id, { error: { code: -32601, message: "Unknown maker tool: " + params?.name } });
        try {
          const data = await tool.handler(params?.arguments || {}, publicOrigin, env);
          return jsonRpc(id, { result: { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] } });
        } catch (err) {
          return jsonRpc(id, { result: { isError: true, content: [{ type: "text", text: err.message }] } });
        }
      }
      return jsonRpc(id, { error: { code: -32601, message: "Unsupported method: " + method } });
    }
    return new Response("Not Found", { status: 404 });
  },
};
