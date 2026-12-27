# unifi-mcp — maintainer guide

MCP server for UniFi consoles. Network app is covered today; other apps (Protect, Access, ...) are added as new tool domains.

## Layout

- `src/config.ts` — env (.env next to the package), paths for session cache and audit log
- `src/client/unifi.ts` — the only HTTP code: login, on-disk session cache, CSRF rotation, 401 re-login, API surfaces (`v1`, `v2`, `integration`, `network`, `os`)
- `src/lib/*` — pure logic (port override building, format migration, network payloads, formatting). Unit-tested in `test/`.
- `src/tools/registry.ts` — `defineTool`, and `ctx.write()`: the single path for every mutation (preview → confirm → apply → audit)
- `src/tools/network/*` — Network app tools by area; `src/tools/system/*` — controller-wide tools and `unifi_api_request`
- `src/tools/index.ts` — the tool list. New domains get a folder and a line here.

## Adding a tool

1. Pick the domain file (or create `src/tools/<app>/<area>.ts`).
2. `defineTool({ name: "unifi_<verb>_<noun>", title, description, domain, input: { zod shape }, handler })`.
3. Reads: return plain data (summarize large controller records). Writes: set `write: true` (and `destructive: true` if it reboots/deletes), compute `before` and `proposed`, and return `ctx.write({...})` — never call PUT/POST/DELETE outside `apply`. Give persistent changes a `verify` that re-reads the object (and `expected` if the stored fields differ from `proposed`) so silent controller reverts are caught.
4. Put non-trivial payload logic in `src/lib/` with a test, and cover handler guards in `test/tools.test.ts` with `fakeClient`.
5. `npm run build && npm test && npm run docs`, then `npm run smoke` against a live controller.

## Rules

- Login only through `UnifiClient`. Never re-login on 429 / `AUTHENTICATION_FAILED_LIMIT_REACHED` / `ACCOUNT_LOCKED` — retries extend the lock.
- Use a local-only admin account for the MCP (UI.com SSO accounts with 2FA can't log in headlessly).
- Port overrides: Network ≥ 8 writes `tagged_vlan_mgmt` + `setting_preference: manual` and keeps legacy `forward` in sync. Detection is by controller version (`getNetworkVersion`), not by what a device's old overrides contain.
- Never change a device's uplink VLANs without `allow_uplink` — it strands the device.
- Endpoints drift between Network versions (e.g. `/stat/event` → v2 `/system-log/*` in 9+). When the smoke test fails after an update, probe with `unifi_api_request` and fix the tool.

## Official integration API

- Needs `UNIFI_API_KEY`. Key requests carry **only** `X-API-KEY`: a session cookie alongside it gets a 401.
- Spec: `npm run fetch-spec` downloads it to `docs/integration-openapi.json` (gitignored: it is Ubiquiti's and is not redistributed). Re-fetch after updates. Its site UUIDs differ from v1 site names (`integrationSite()` maps them through `internalReference`).
- `PUT` replaces the whole object, and omitted optional features (e.g. `dhcpGuarding`) are turned **off**. Always read-modify-write, and verify against the full body.
- Firewall rules: `src/lib/policy.ts` maps the friendly spec to the API shape (one `trafficFilter` type per side, plus port/MAC refinements). The ordering API splits rules into `beforeSystemDefined` / `afterSystemDefined` per zone pair. `DERIVED` rules (auto return traffic) follow their parent.
- It doesn't cover: settings, IPS, WireGuard clients (v2 `/wireguard/{networkId}/users`, `/users/batch`, `/users/batch_delete`), or DHCP reservations (v1 `/rest/user`).

## Skills

`skills/unifi-change` (risky-change runbook) and `skills/unifi-audit` ship with the repo; they are symlinked into `~/.claude/skills/`. Update them when a live change teaches something new.

## Maintenance routine

After any UniFi OS / Network update: `npm run smoke`. Periodically: `npm outdated`, bump SDK/zod, rebuild, test, smoke.

## CLI

`node scripts/call.mjs <tool> '<json>'`, `--list`, or `--batch` (one `<tool> <json>` per line on stdin; one login for all calls).

## Lessons from live changes

- **Subnet changes:** first turn DHCP guard off and let devices provision, and shorten the lease (e.g. 300 s). Then change the subnet: devices re-address when their lease expires, with no power cycling. Re-enable the guard (trusting the new gateway) and restore the lease afterwards. `unifi_update_network` refuses a subnet change while the guard is on.
- **Settings that silently revert:** on Network 11, writes to the `ips` and `mdns` setting sections (and the per-network `mdns_enabled`) report success but are reset. Read back after every settings write. These need the UI until the real endpoint is captured. **Correction (2026-12-20):** the mDNS retries on 2026-12-17 went through `unifi_api_request` with `data` instead of `body`. The schema strips unknown keys, so those requests had **no body**, and the "revert" was simply the unchanged object coming back. The tool now accepts `data` as an alias. The IPS revert came from a properly formed `unifi_update_setting` call, so it still stands. mDNS per network is now `unifi_set_network_mdns` (integration API).
- **Keep Claude online:** before any change that drops the WAN or moves the gateway, give the Mac a second internet path (hotspot/tether first in service order) and keep the wired cable for the controller.
