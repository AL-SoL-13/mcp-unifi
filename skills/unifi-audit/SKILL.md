---
name: unifi-audit
description: Read-only audit of a UniFi site's Wi-Fi, security and hygiene with prioritized fixes. Use when the user asks to audit, review, or "check over" their UniFi network or Wi-Fi, or complains about roaming drops, slow Wi-Fi, or security.
---

# UniFi audit

Everything here is read-only. Propose the fixes; apply them only after the user agrees, following the `unifi-change` skill for anything risky. Batch the reads in a single login: `node scripts/call.mjs --batch` from the MCP repo, or the native `unifi_*` tools.

## Collect
`unifi_health_check`, `unifi_list_devices`, `unifi_list_clients`, `unifi_list_networks`, `unifi_list_wlans`, `unifi_get_wlan_config` (each SSID), `unifi_get_radio_config` (each AP), `unifi_get_zone_matrix`, `unifi_list_port_forwards`, `unifi_get_settings` (mgmt, ips, mdns), `unifi_list_firmware`, `unifi_get_wan_status`.

## Wi-Fi checklist
- **2.4 GHz:** use only channels 1, 6 and 11, with neighbouring APs on different channels, 20 MHz wide, and power medium or low. High 2.4 GHz power makes phones cling to a far AP.
- **5 GHz:** non-overlapping channels between APs. 80 MHz width is fine for a home.
- **Roaming:**
  - 802.11r (`fast_roaming_enabled`) and 802.11v (`bss_transition`) on;
  - minimum-signal (min-RSSI) cutoff off, unless it's tuned per AP.
  
  Calls dropping while walking between APs points here first.
- **Security:** WPA2/WPA3 transition (`wpa3_support` + `wpa3_transition`) where the clients can handle it. IoT gets its own 2.4 GHz SSID on the IoT VLAN.
- **Clients:** look for weak signal (worse than about -75 dBm), 2.4 GHz devices that could use 5 GHz, and printers broadcasting Wi-Fi Direct.

## Security checklist
- The zone matrix should show IoT→Internal BLOCK, Cameras→External BLOCK (if the cameras are local-only), and Internal→IoT ALLOW.
- DHCP guard on every DHCP network.
- Device SSH off, or key-only.
- No stale port forwards.
- Intrusion Prevention on. The API can't set it yet, so the user does it in the UI.
- Firmware current. Upgrade switches and APs one at a time, never during a cutover.
- Recent backups exist and auto-backup is on.

## Report
Rank findings by impact. For each one: what's wrong, why it matters to *this* user, the exact fix (tool and arguments, or the UI click path), and the risk. Put quick wins first and anything needing a cable move or a re-address last.
