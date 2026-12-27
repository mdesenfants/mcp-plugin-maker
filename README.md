# mcp-plugin-maker

1-click Cloudflare Workers plugin for [mcp-core](https://github.com/mdesenfants/mcp-core): zero-dependency pure-JS physical & workshop engineering suite with kerf-aware 1D/2D cut-list optimization (+ hosted SVG viewer), Ohm's/divider/LED/AWG/solar electrical sizing, Haversine geospatial & slope grade math, and heatsink/Peltier/BTU/pipe-drop thermo-fluid calculations.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/mdesenfants/mcp-plugin-maker)

## MCP Tools

- `maker_cutlist` — Kerf-aware 1D lumber/bar and 2D sheet-goods optimizer with `/maker/view` and `/maker/svg` diagrams
- `maker_circuit` — Ohm's law, voltage dividers, E12 LED resistors, round-trip AWG wire drop, battery/solar sizing, plus optional `mode="simulate"` delegation to [mcp-plugin-circuit-sim](https://github.com/mdesenfants/mcp-plugin-circuit-sim) via `CIRCUIT_SIM_URL`
- `maker_geo` — Haversine distance/bearing, destination coordinates, slope grade, and multi-point elevation path stats
- `maker_thermo` — Heatsink $R_{th}$ & junction temp, Peltier TEC hot-side & COP, space/sensible BTU, and Darcy-Weisbach pipe pressure drop

## Endpoints

| Endpoint | Purpose |
| :--- | :--- |
| `POST /mcp` | MCP JSON-RPC 2.0 endpoint |
| `GET /maker/view?spec=...` | Printable HTML cut-list layout viewer |
| `GET /maker/svg?spec=...` | Direct SVG cut-list diagram |
| `GET /maker/health` | Service health & tool inventory |
| `GET /.well-known/mcp-plugin.json` | Auto-discovery manifest for `mcp-core` |
| `POST /register` | Explicitly register with `CORE_ROUTER_URL` |
