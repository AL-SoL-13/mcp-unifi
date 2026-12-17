# UniFi MCP Server

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![MCP](https://img.shields.io/badge/MCP-SDK%201.32-green.svg)](https://modelcontextprotocol.io)

Model Context Protocol server for managing UniFi consoles (UDM, UCG, UXG, self-hosted) from Claude Code or any MCP client. It covers the **UniFi Network** app today: devices, switch ports and VLANs, Wi-Fi, WAN, firewall, routing, backups, firmware and logs. Other UniFi apps (Protect, Access) are planned as additional tool domains.

**61 tools**: see [docs/TOOLS.md](docs/TOOLS.md). `unifi_api_request` reaches any endpoint that doesn't have a dedicated tool yet.

## Setup

```bash
git clone https://github.com/alexsollars/mcp-unifi.git && cd mcp-unifi
npm install && npm run build
cp .env.example .env   # then fill in
claude mcp add unifi -s user -e UNIFI_CONFIRM_WRITES=true -- node "$PWD/dist/index.js"
```

Create a **local-only admin** for the MCP (UniFi OS → Admins & Users → Add Admin → *Restrict to Local Access Only*). UI.com SSO accounts with 2FA can't log in headlessly, and repeated failed logins lock the account.

| Variable | Default | |
|---|---|---|
| `UNIFI_URL` | `https://192.168.1.1` | Console URL |
| `UNIFI_USERNAME` / `UNIFI_PASSWORD` | | Local admin credentials |
| `UNIFI_SITE` | `default` | Site ID |
| `UNIFI_CONFIRM_WRITES` | `false` | `true` = every write returns a preview until called again with `confirm: true` (recommended) |
| `UNIFI_VERIFY_TLS` | `false` | `true` if the console has a trusted certificate |

## Safety model

- **Preview, then confirm.** With `UNIFI_CONFIRM_WRITES=true`, write tools return `{preview, before, proposed, warnings}` and change nothing until called with `confirm: true`.
- **Audit log.** Every applied write is appended to `~/.local/state/unifi-mcp/audit.jsonl` with before and after values, secrets redacted. Read it with `unifi_get_audit_log`.
- **Guards.** The MCP refuses VLAN changes on a device's own uplink unless you pass `allow_uplink`. It won't delete or re-VLAN protected system networks, and it rejects duplicate VLAN IDs and names.
- **Login hygiene.** Login is lazy and the session is cached (`~/.cache/unifi-mcp/session.json`, mode 0600). The server never retries a login after a lockout response.

## Version awareness

The server reads the Network app version and writes what that version expects. For example, Network 8+ uses `tagged_vlan_mgmt` port overrides. `unifi_migrate_port_overrides` converts old-format switch overrides in place without changing behavior.

## Development

```bash
npm run build      # compile
npm test           # unit tests (no controller needed)
npm run smoke      # live read-only check of every no-arg read tool, one login
npm run docs       # regenerate docs/TOOLS.md
node scripts/call.mjs <tool> '<json>'      # call a tool from the shell
node scripts/call.mjs --batch < calls.txt  # many calls, one session
```

See [CLAUDE.md](CLAUDE.md) for the code layout and how to add tools, and [CHANGELOG.md](CHANGELOG.md) for history. Run `npm run smoke` after every UniFi update; endpoints move between Network versions.

## License

MIT

## Credits

Built by [Alexander Sollars](https://github.com/alexsollars) at [Beautiful Networks, LLC](https://beautifulnetworks.com) with Claude Code.
