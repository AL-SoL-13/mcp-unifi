# Changelog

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
