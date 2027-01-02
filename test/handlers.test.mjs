import test from "node:test";
import assert from "node:assert/strict";
import plugin from "../src/index.js";

async function rpc(method, params = {}) {
  const req = new Request("https://maker.test/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const resp = await plugin.fetch(req, {});
  assert.equal(resp.status, 200);
  return resp.json();
}

test("manifest and tools/list expose maker_sunpath, maker_homography, and maker_dem", async () => {
  const list = await rpc("tools/list");
  const names = list.result.tools.map((t) => t.name);
  assert.ok(names.includes("maker_sunpath"));
  assert.ok(names.includes("maker_homography"));
  assert.ok(names.includes("maker_dem"));

  const mResp = await plugin.fetch(new Request("https://maker.test/.well-known/mcp-plugin.json"), {});
  assert.equal(mResp.status, 200);
  const manifest = await mResp.json();
  assert.ok(manifest.tools.some((t) => t.name === "maker_sunpath"));
  assert.ok(manifest.tools.some((t) => t.name === "maker_homography"));
  assert.ok(manifest.tools.some((t) => t.name === "maker_dem"));
});

test("tools/call dispatches maker_sunpath, maker_homography, and maker_dem", async () => {
  const sun = await rpc("tools/call", {
    name: "maker_sunpath",
    arguments: { mode: "seasonal", year: 2027, objectHeightM: 2.4384 },
  });
  assert.equal(sun.result.isError, undefined);
  const sunData = JSON.parse(sun.result.content[0].text);
  assert.ok(sunData.summer_solstice.solar_noon.altitude_deg > 60);

  const hom = await rpc("tools/call", {
    name: "maker_homography",
    arguments: {
      mode: "solve",
      srcPoints: [[0, 0], [300, 0], [300, 200], [0, 200]],
      dstPoints: [[0, 0], [300, 0], [300, 200], [0, 200]],
    },
  });
  assert.equal(hom.result.isError, undefined);
  assert.equal(JSON.parse(hom.result.content[0].text).rmse_mm, 0);

  const dem = Array.from({ length: 4 }, (_, r) => Array.from({ length: 4 }, () => 10 - r * 0.2));
  const runoff = await rpc("tools/call", {
    name: "maker_dem",
    arguments: { mode: "runoff", dem, cellSizeM: 1 },
  });
  assert.equal(runoff.result.isError, undefined);
  assert.equal(JSON.parse(runoff.result.content[0].text).area_m2, 16);
});

test("tools/call returns isError on invalid maker spatial args", async () => {
  const bad = await rpc("tools/call", {
    name: "maker_dem",
    arguments: { mode: "runoff", dem: [[1, 2]] },
  });
  assert.equal(bad.result.isError, true);
});
