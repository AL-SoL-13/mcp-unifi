# Changelog

## 2.3.1 — 2026-12-27

### Project
- README rewritten for the current feature set (79 tools, API key, firewall, VPN, DNS, skills). Credit is "By AL SoL", noting that the project started from Mark Restivo's mcp-unifi.
- CI added (GitHub Actions: build and test on every push).
- Ubiquiti's integration API spec is no longer committed. `npm run fetch-spec` downloads it from your own console.
- Removed the original author's GitHub setup files. `package.json` now has repository, author and keywords.

## 2.3.0 — 2026-12-27

### Firewall rules (zone-based, official integration API)
- `unifi_create_firewall_policy`, rebuilt. Each side takes a zone plus networks / IPs (address, subnet or range) / ports / domains / countries / VPN servers / apps, and source MACs. Also supports protocol, IP version, connection states, logging, and daily/weekly/one-time schedules. Invalid combinations are rejected before anything is sent.
- New `unifi_update_firewall_policy`: edit any field of a user rule, or disable it with `enabled: false`. Read-modify-write, verified against the full body. System rules only accept logging changes.
- New `unifi_move_firewall_policy`: move a rule to the top, the bottom, or before/after another rule within its zone pair.
- New `unifi_get_firewall_policy`. `unifi_list_firewall_policies` now returns readable one-line rules in evaluation order, filterable by zone.
- `unifi_delete_firewall_policy` takes a name or id and refuses system/derived rules.
- Removed the v2 `buildPolicyPayload` path.

## 2.2.0 — 2026-12-27

### New tools
- **Local DNS:** `unifi_list_dns_records`, `unifi_create_dns_record` (A/AAAA/CNAME/TXT/MX/SRV/forward-domain), `unifi_delete_dns_record`.
- **WireGuard VPN:** `unifi_list_vpn_servers`, `unifi_create_wireguard_client` (keypair generated locally; writes a mode-600 split- or full-tunnel `.conf`), `unifi_delete_wireguard_client`.
- **DHCP reservations:** `unifi_list_dhcp_reservations`, `unifi_set_dhcp_reservation` (network found from the IP; refuses clashes and gateway/broadcast addresses), `unifi_remove_dhcp_reservation`.
- **mDNS per network:** `unifi_set_network_mdns` (integration API, read-modify-write, verified against the full body).

### Fixes
- Integration API requests send only the API key. A session cookie alongside it caused 401s.
- `unifi_api_request` accepts `data` as an alias for `body`. A misnamed body used to be silently dropped.
- Saved the controller's integration OpenAPI spec at `docs/integration-openapi.json`.

## 2.1.0 — 2026-12-20

### Infrastructure
- **Write verification:** `ctx.write` re-reads the object after applying (`verify`) and reports `verified` / `drift`. A silently reverted write returns `success: false` with a warning, and the audit log records it. Wired into network, setting, WLAN, radio and port writes.
- **Fast unreachable errors:** one TCP check (4 s) before the first request replaces a 30 s timeout per call, and no login is attempted when the console can't be reached.
- **API key:** `UNIFI_API_KEY` is sent as `X-API-KEY` to the official integration API, and used for every surface when no password is set.
- **Tool tests:** the tool handlers now have tests against an in-memory fake controller (`test/fake-client.ts`), which can also simulate silent reverts.

### Network
- `unifi_update_network`: `dhcp_lease_seconds`.
- New `unifi_health_check`: a pass/warn/fail checklist covering internet, speed, devices, firmware, clients, DHCP guard and Protect cameras.

### Skills
- `skills/unifi-change` (runbook for risky changes) and `skills/unifi-audit` (Wi-Fi and security audit). Link them into `~/.claude/skills/`.

## 2.0.0 — 2026-12-16

Restructured for long-term maintenance and growth beyond the Network app.

### Architecture
- Modular source: `client/`, `lib/` (pure, tested), `tools/network/*`, `tools/system/*`.
- `McpServer.registerTool` with zod schemas, titles, and read-only/destructive annotations.
- Single write path (`ctx.write`): preview/confirm when `UNIFI_CONFIRM_WRITES=true`, audit log at `~/.local/state/unifi-mcp/audit.jsonl` (secrets redacted).
- Lazy login + on-disk session cache (`~/.cache/unifi-mcp/session.json`, 0600): server starts without the controller, restarts don't trip the login rate limit. CSRF token rotation handled. No re-login on lockout responses.
- `.env` loaded from the package directory regardless of cwd.
- SDK 1.32, zod 4, TypeScript NodeNext; removed bogus `https` npm dependency.
- Unit tests (vitest), live read-only `npm run smoke`, generated `docs/TOOLS.md`.

### Network
- Port overrides write the modern format (`tagged_vlan_mgmt`, `setting_preference`) on Network ≥ 8, keeping `forward` in sync; tagged VLAN Allow All / Block All / Custom exclusions; uplink guard; result read back after write.
- New: `unifi_migrate_port_overrides`, `unifi_get_port_summary`, `unifi_power_cycle_port`, `unifi_get_wan_status`, `unifi_list_firmware`, `unifi_upgrade_device`, `unifi_locate_device`, `unifi_get_network`, `unifi_list_firewall_policies` (zone-based), `unifi_list_firewall_groups`, `unifi_list_port_forwards`, `unifi_delete_port_forward`, `unifi_list_static_routes`, `unifi_delete_static_route`, `unifi_get_speed_test_status`.
- `unifi_create_network` supports `vlan-only` (no subnet/DHCP) and refuses VLAN/name conflicts; protected system networks can't be deleted or re-VLANed.

### System
- New: `unifi_get_sysinfo`, `unifi_list_backups`, `unifi_list_system_log` (v2), `unifi_get_settings`, `unifi_update_setting`, `unifi_get_audit_log`, `unifi_api_request` (any endpoint, writes gated + audited).
- `unifi_create_backup` can download the `.unf` locally.

### Breaking
- `unifi_enable_wlan` / `unifi_disable_wlan` → `unifi_set_wlan_enabled`.
- `unifi_list_alerts` / `unifi_list_events` → `unifi_list_system_log` (old endpoints removed in Network 9+).
- `unifi_set_site_settings` → `unifi_get_settings` + `unifi_update_setting`.
- `unifi_create_static_route` takes `type: nexthop-route | blackhole`.
- WLAN fast roaming now sets `fast_roaming_enabled` (the old `is_11r` field was not honored).
