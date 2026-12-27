# UniFi MCP Server

[![CI](https://github.com/AL-SoL-13/mcp-unifi/actions/workflows/ci.yml/badge.svg)](https://github.com/AL-SoL-13/mcp-unifi/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![MCP](https://img.shields.io/badge/MCP-SDK%201.32-green.svg)](https://modelcontextprotocol.io)

Model Context Protocol server for managing UniFi consoles (UDM, UCG, UXG, self-hosted) from Claude Code or any MCP client.

It covers the **UniFi Network** app today:
- devices, switch ports and VLANs
- Wi-Fi and radios
- WAN
- zone-based firewall rules
- local DNS
- WireGuard VPN clients
- DHCP reservations
- routing, backups, firmware and logs

Other UniFi apps (Protect, Access) are planned as additional tool domains.

There are **79 tools**; see [docs/TOOLS.md](docs/TOOLS.md). `unifi_api_request` reaches any endpoint that doesn't have a dedicated tool yet.

## Setup

```bash
git clone https://github.com/AL-SoL-13/mcp-unifi.git && cd mcp-unifi
npm install && npm run build
cp .env.example .env   # then fill in
claude mcp add unifi -s user -e UNIFI_CONFIRM_WRITES=true -- node "$PWD/dist/index.js"
```

**Credentials:**
1. **Local admin (required).** In UniFi OS go to Admins & Users → Add Admin, and tick *Restrict to Local Access Only*. UI.com SSO accounts with 2FA can't log in headlessly, and repeated failed logins lock the account.
2. **API key (recommended).** In UniFi OS go to Settings → Control Plane → Integrations → Create API Key. The key unlocks Ubiquiti's official Network API, which these tools need: firewall rules, local DNS and per-network mDNS.

| Variable | Default | |
|---|---|---|
| `UNIFI_URL` | `https://192.168.1.1` | Console URL |
| `UNIFI_USERNAME` / `UNIFI_PASSWORD` | | Local admin credentials |
| `UNIFI_API_KEY` | | Official integration API key (used for everything if no password is set) |
| `UNIFI_SITE` | `default` | Site ID |
| `UNIFI_CONFIRM_WRITES` | `false` | `true` = every write returns a preview until called again with `confirm: true` (recommended) |
| `UNIFI_VERIFY_TLS` | `false` | `true` if the console has a trusted certificate |
| `UNIFI_CONNECT_TIMEOUT_MS` | `4000` | Fail fast when the console is unreachable |
| `UNIFI_VERIFY_DELAY_MS` | `3000` | Wait before reading a write back |

## What it can do

| Area | Highlights |
|---|---|
| Firewall | Create, edit, disable, re-order and delete zone-based rules. Rules can match networks, IPs/subnets/ranges, ports, MACs, domains, countries, VPN servers and apps, with optional schedules. Also a zone matrix and zone creation. |
| Network | Networks/VLANs (including VLAN-only transit networks), DHCP range, lease time and DHCP guard, mDNS per network, DHCP reservations, local DNS records |
| Switching | Port profiles, native/tagged VLANs (Allow All / Block All / custom), PoE, speed, power-cycling, legacy override migration |
| Wi-Fi | SSID security (WPA3 transition), 802.11r/v, radios (channel, width, power), min-RSSI |
| VPN | WireGuard clients with keys generated locally and a ready-to-import config file (split or full tunnel) |
| Operations | One-call health check, backups, firmware upgrades, speed tests, system log, DPI and traffic stats |

## Safety model

- **Preview, then confirm.** With `UNIFI_CONFIRM_WRITES=true`, write tools return `{preview, before, proposed, warnings}` and change nothing until called with `confirm: true`.
- **Verified writes.** After a change, the server reads the object back and reports `verified` or `drift`. Some controller settings accept a write and then silently revert it; those writes come back as `success: false`.
- **Audit log.** Every applied write is appended to `~/.local/state/unifi-mcp/audit.jsonl`, with before and after values and secrets redacted. Read it with `unifi_get_audit_log`.
- **Guards:**
  - VLAN changes on a device's own uplink are refused without `allow_uplink`.
  - Protected system networks can't be deleted or re-VLANed.
  - A subnet change is refused while DHCP guard is on.
  - System firewall rules can't be deleted or disabled.
  - DHCP reservations can't clash or use gateway/broadcast addresses.
- **Login hygiene.** Login is lazy and the session is cached (`~/.cache/unifi-mcp/session.json`, mode 0600). There's a quick reachability check before the first call, and the server never retries a login after a lockout response.

## Skills

`skills/unifi-change` is a runbook for risky changes: WAN cutovers, subnet moves, uplink VLANs. `skills/unifi-audit` is a read-only Wi-Fi and security audit. To use them with Claude Code, link them into `~/.claude/skills/`:

```bash
for s in skills/*/; do ln -sfn "$PWD/$s" ~/.claude/skills/$(basename "$s"); done
```

## Development

```bash
npm run build      # compile
npm test           # unit + tool tests against an in-memory fake controller (no console needed)
npm run smoke      # live read-only check of every no-arg read tool, one login
npm run docs       # regenerate docs/TOOLS.md
npm run fetch-spec # download your console's integration API spec to docs/ (not committed)
node scripts/call.mjs <tool> '<json>'      # call a tool from the shell
node scripts/call.mjs --batch < calls.txt  # many calls, one session
```

See [CLAUDE.md](CLAUDE.md) for the code layout and how to add tools, and [CHANGELOG.md](CHANGELOG.md) for history. Run `npm run smoke` after every UniFi update, because endpoints move between Network versions.

## License

MIT. See [LICENSE](LICENSE).

## Credits

By [AL SoL](https://github.com/AL-SoL-13), with Claude Code. It started from [Mark Restivo's mcp-unifi](https://github.com/mjrestivo16/mcp-unifi).

Not affiliated with Ubiquiti Inc. UniFi is a trademark of Ubiquiti Inc.
