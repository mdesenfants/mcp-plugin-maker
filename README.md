# mcp-plugin-maker

1-click Cloudflare Workers plugin for [mcp-core](https://github.com/mdesenfants/mcp-core): zero-dependency pure-JS physical & workshop engineering suite with kerf-aware 1D/2D cut-list optimization (+ hosted SVG viewer), Ohm's/divider/LED/AWG/solar electrical sizing, Haversine geospatial & slope grade math, and heatsink/Peltier/BTU/pipe-drop thermo-fluid calculations.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/mdesenfants/mcp-plugin-maker)

## Why It Exists (LLM Guardrail)

Models ignore saw kerfs, round-trip wire resistance, and thermal limits. This plugin solves cut layouts, voltage drops, grades, and heat loads deterministically.

## MCP Tools & Examples

- `maker_cutlist` — `{"mode":"2d","sheet_width":48,"sheet_height":96,"kerf":0.125,"parts":[{"label":"shelf","width":12,"height":36,"qty":4}]}`
- `maker_circuit` — `{"mode":"wire_drop","voltage":12,"current":10,"length_ft":25,"awg":12}`
- `maker_geo` — `{"mode":"grade","rise":12,"run":100}`
- `maker_thermo` — `{"mode":"heatsink","power_w":35,"t_ambient_c":25,"t_junction_max_c":105,"r_sa":1.2}`

## Endpoints

| Endpoint | Purpose |
| :--- | :--- |
| `POST /mcp` | MCP JSON-RPC 2.0 endpoint |
| `GET /maker/view?spec=...` | Printable HTML cut-list layout viewer |
| `GET /maker/svg?spec=...` | Direct SVG cut-list diagram |
| `GET /maker/health` | Service health & tool inventory |
| `GET /.well-known/mcp-plugin.json` | Auto-discovery manifest for `mcp-core` |
| `POST /register` | Explicitly register with `CORE_ROUTER_URL` |
