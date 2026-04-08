#!/usr/bin/env node
import "dotenv/config";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import axios, { AxiosInstance } from "axios";
import https from "https";
import crypto from "crypto";

// Configuration from environment
const UNIFI_URL = process.env.UNIFI_URL || "https://192.168.1.1";
const UNIFI_USERNAME = process.env.UNIFI_USERNAME || "admin";
const UNIFI_PASSWORD = process.env.UNIFI_PASSWORD || "";
const UNIFI_SITE = process.env.UNIFI_SITE || "default";
const CONFIRM_WRITES = process.env.UNIFI_CONFIRM_WRITES === "true";

// Create axios instance with cookie jar support
const httpsAgent = new https.Agent({ rejectUnauthorized: false });
let unifiClient: AxiosInstance;
let cookies: string[] = [];

// Authentication
async function login(): Promise<void> {
  const loginResponse = await axios.post(
    `${UNIFI_URL}/api/auth/login`,
    { username: UNIFI_USERNAME, password: UNIFI_PASSWORD },
    { httpsAgent, withCredentials: true }
  );
  const setCookies = loginResponse.headers["set-cookie"];
  if (setCookies) {
    cookies = setCookies.map((c: string) => c.split(";")[0]);
  }
  // Extract CSRF token from cookies (required for write operations on UniFi OS)
  let csrfToken = "";
  if (setCookies) {
    for (const c of setCookies) {
      const match = c.match(/csrf_token=([^;]+)/);
      if (match) { csrfToken = match[1]; break; }
    }
  }
  // Also try to get CSRF from response headers
  if (!csrfToken && loginResponse.headers["x-csrf-token"]) {
    csrfToken = loginResponse.headers["x-csrf-token"];
  }
  const headers: Record<string, string> = { Cookie: cookies.join("; "), "Content-Type": "application/json" };
  if (csrfToken) headers["X-CSRF-Token"] = csrfToken;
  unifiClient = axios.create({
    baseURL: `${UNIFI_URL}/proxy/network/api/s/${UNIFI_SITE}`,
    headers,
    httpsAgent,
    timeout: 30000,
  });
  console.error("UniFi login successful");
}

// Helper: retry on 401 (session expired)
async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error: any) {
    if (error.response?.status === 401 || (error.message && error.message.includes("401"))) {
      console.error("Session expired, re-authenticating...");
      await login();
      return await fn();
    }
    throw error;
  }
}

// Helper: get device by MAC address
async function getDeviceByMac(mac: string): Promise<any> {
  const r = await unifiClient.get("/stat/device");
  const device = r.data.data.find((d: any) => d.mac.toLowerCase() === mac.toLowerCase());
  if (!device) throw new Error(`Device not found: ${mac}`);
  return device;
}

// Helper: confirm guard for write operations
function confirmGuard(args: Record<string, unknown>, action: string, current: any, proposed: any): string | null {
  if (CONFIRM_WRITES && args.confirm !== true) {
    return JSON.stringify({ preview: true, action, current, proposed, message: "Set confirm: true to apply this change" }, null, 2);
  }
  return null;
}

const tools = [
  { name: "unifi_get_site_health", description: "Get overall site health and status", inputSchema: { type: "object", properties: {} } },
  { name: "unifi_list_devices", description: "List all UniFi devices (APs, switches, gateways)", inputSchema: { type: "object", properties: { type: { type: "string", enum: ["uap", "usw", "ugw", "udm"], description: "Filter by device type" } } } },
  { name: "unifi_get_device", description: "Get detailed info about a device", inputSchema: { type: "object", properties: { mac: { type: "string", description: "Device MAC" } }, required: ["mac"] } },
  { name: "unifi_restart_device", description: "Restart a UniFi device", inputSchema: { type: "object", properties: { mac: { type: "string" } }, required: ["mac"] } },
  { name: "unifi_list_clients", description: "List all connected clients", inputSchema: { type: "object", properties: { type: { type: "string", enum: ["all", "wireless", "wired"] } } } },
  { name: "unifi_get_client", description: "Get client details", inputSchema: { type: "object", properties: { mac: { type: "string" } }, required: ["mac"] } },
  { name: "unifi_block_client", description: "Block a client", inputSchema: { type: "object", properties: { mac: { type: "string" } }, required: ["mac"] } },
  { name: "unifi_unblock_client", description: "Unblock a client", inputSchema: { type: "object", properties: { mac: { type: "string" } }, required: ["mac"] } },
  { name: "unifi_reconnect_client", description: "Force client reconnect", inputSchema: { type: "object", properties: { mac: { type: "string" } }, required: ["mac"] } },
  { name: "unifi_list_networks", description: "List all networks", inputSchema: { type: "object", properties: {} } },
  { name: "unifi_list_wlans", description: "List wireless networks", inputSchema: { type: "object", properties: {} } },
  { name: "unifi_enable_wlan", description: "Enable a WLAN", inputSchema: { type: "object", properties: { wlan_id: { type: "string" } }, required: ["wlan_id"] } },
  { name: "unifi_disable_wlan", description: "Disable a WLAN", inputSchema: { type: "object", properties: { wlan_id: { type: "string" } }, required: ["wlan_id"] } },
  { name: "unifi_set_wlan_password", description: "Change WLAN password", inputSchema: { type: "object", properties: { wlan_id: { type: "string" }, password: { type: "string" } }, required: ["wlan_id", "password"] } },
  { name: "unifi_list_port_profiles", description: "List port profiles", inputSchema: { type: "object", properties: {} } },
  { name: "unifi_get_switch_ports", description: "Get switch port config", inputSchema: { type: "object", properties: { mac: { type: "string" } }, required: ["mac"] } },
  { name: "unifi_list_firewall_rules", description: "List firewall rules", inputSchema: { type: "object", properties: {} } },
  { name: "unifi_get_traffic_stats", description: "Get traffic statistics", inputSchema: { type: "object", properties: { timeframe: { type: "string", enum: ["hourly", "daily", "monthly"] } } } },
  { name: "unifi_get_dpi_stats", description: "Get DPI/app usage stats", inputSchema: { type: "object", properties: {} } },
  { name: "unifi_list_alerts", description: "List recent alerts", inputSchema: { type: "object", properties: { limit: { type: "number" } } } },
  { name: "unifi_list_events", description: "List recent events", inputSchema: { type: "object", properties: { limit: { type: "number" } } } },
  { name: "unifi_list_vouchers", description: "List guest vouchers", inputSchema: { type: "object", properties: {} } },
  { name: "unifi_create_voucher", description: "Create guest vouchers", inputSchema: { type: "object", properties: { count: { type: "number" }, expire_minutes: { type: "number" }, note: { type: "string" } }, required: ["count", "expire_minutes"] } },
  { name: "unifi_create_backup", description: "Create controller backup", inputSchema: { type: "object", properties: {} } },
  // Phase 1: Radio Config, WLAN Advanced, Port Config
  { name: "unifi_get_radio_config", description: "Get current radio settings for an AP", inputSchema: { type: "object", properties: { mac: { type: "string", description: "AP MAC address" } }, required: ["mac"] } },
  { name: "unifi_set_radio_config", description: "Set radio parameters for an AP. Only provided fields are changed.", inputSchema: { type: "object", properties: { mac: { type: "string", description: "AP MAC address" }, radio: { type: "string", enum: ["ng", "na"], description: "2.4GHz (ng) or 5GHz (na)" }, channel: { type: "number", description: "Channel number, 0 for auto" }, channel_width: { type: "string", enum: ["20", "40", "80", "160"], description: "HT channel width" }, tx_power_mode: { type: "string", enum: ["auto", "high", "medium", "low", "custom"], description: "TX power mode" }, tx_power: { type: "number", description: "Custom TX power in dBm" }, confirm: { type: "boolean", description: "Confirm write (required when UNIFI_CONFIRM_WRITES is enabled)" } }, required: ["mac", "radio"] } },
  { name: "unifi_set_min_rssi", description: "Enable/disable minimum RSSI threshold on an AP radio", inputSchema: { type: "object", properties: { mac: { type: "string", description: "AP MAC address" }, radio: { type: "string", enum: ["ng", "na"], description: "2.4GHz (ng) or 5GHz (na)" }, enabled: { type: "boolean", description: "Enable or disable min RSSI" }, min_rssi: { type: "number", description: "RSSI threshold in dBm (e.g. -75). Required when enabled=true" }, confirm: { type: "boolean", description: "Confirm write (required when UNIFI_CONFIRM_WRITES is enabled)" } }, required: ["mac", "radio", "enabled"] } },
  { name: "unifi_get_wlan_config", description: "Get full WLAN configuration including advanced settings", inputSchema: { type: "object", properties: { wlan_id: { type: "string", description: "Specific WLAN ID. If omitted, returns all." } } } },
  { name: "unifi_set_wlan_config", description: "Set advanced WLAN parameters. Only provided fields are changed.", inputSchema: { type: "object", properties: { wlan_id: { type: "string", description: "WLAN ID" }, band_steering: { type: "string", enum: ["off", "prefer_5g", "force_5g"], description: "Band steering mode" }, fast_roaming: { type: "boolean", description: "Enable 802.11r fast roaming" }, pmf_mode: { type: "string", enum: ["disabled", "optional", "required"], description: "Protected Management Frames mode" }, dtim_mode: { type: "string", enum: ["default", "custom"], description: "DTIM mode" }, dtim_ng: { type: "number", description: "2.4GHz DTIM period" }, dtim_na: { type: "number", description: "5GHz DTIM period" }, minimum_data_rate_ng: { type: "number", description: "Min data rate 2.4GHz in Kbps" }, minimum_data_rate_na: { type: "number", description: "Min data rate 5GHz in Kbps" }, network_id: { type: "string", description: "Network/VLAN ID to assign this WLAN to" }, confirm: { type: "boolean", description: "Confirm write (required when UNIFI_CONFIRM_WRITES is enabled)" } }, required: ["wlan_id"] } },
  { name: "unifi_set_wlan_mac_filter", description: "Configure MAC filtering on a WLAN", inputSchema: { type: "object", properties: { wlan_id: { type: "string", description: "WLAN ID" }, mac_filter_enabled: { type: "boolean", description: "Enable or disable MAC filtering" }, mac_filter_policy: { type: "string", enum: ["allow", "deny"], description: "Filter policy (default: deny)" }, mac_filter_list: { type: "array", items: { type: "string" }, description: "Array of MAC addresses" }, confirm: { type: "boolean", description: "Confirm write (required when UNIFI_CONFIRM_WRITES is enabled)" } }, required: ["wlan_id", "mac_filter_enabled"] } },
  { name: "unifi_set_port_config", description: "Configure a switch port", inputSchema: { type: "object", properties: { mac: { type: "string", description: "Switch MAC address" }, port_idx: { type: "number", description: "Port number (1-based)" }, name: { type: "string", description: "Port alias" }, poe_mode: { type: "string", enum: ["auto", "off"], description: "PoE mode" }, port_profile_id: { type: "string", description: "Port profile ID" }, network_id: { type: "string", description: "Network/VLAN ID to assign to port (native_networkconf_id)" }, speed: { type: "number", enum: [10, 100, 1000, 10000], description: "Port speed" }, full_duplex: { type: "boolean", description: "Full duplex mode" }, enabled: { type: "boolean", description: "Enable/disable port" }, confirm: { type: "boolean", description: "Confirm write (required when UNIFI_CONFIRM_WRITES is enabled)" } }, required: ["mac", "port_idx"] } },
  // Phase 2: Device Settings
  { name: "unifi_set_device_name", description: "Set the name/alias of a UniFi device", inputSchema: { type: "object", properties: { mac: { type: "string", description: "Device MAC address" }, name: { type: "string", description: "New device name" }, confirm: { type: "boolean", description: "Confirm write (required when UNIFI_CONFIRM_WRITES is enabled)" } }, required: ["mac", "name"] } },
  { name: "unifi_set_device_led", description: "Set LED override on a UniFi device", inputSchema: { type: "object", properties: { mac: { type: "string", description: "Device MAC address" }, led_override: { type: "string", enum: ["on", "off", "default"], description: "LED override mode" }, color: { type: "string", description: "LED color as hex (e.g. #0000ff)" }, confirm: { type: "boolean", description: "Confirm write (required when UNIFI_CONFIRM_WRITES is enabled)" } }, required: ["mac", "led_override"] } },
  // Phase 3: Network/VLAN Config
  { name: "unifi_create_network", description: "Create a new network/VLAN", inputSchema: { type: "object", properties: { name: { type: "string", description: "Network name" }, vlan_id: { type: "number", description: "VLAN ID" }, subnet: { type: "string", description: "Subnet in CIDR notation (e.g. 192.168.10.0/24)" }, dhcp_enabled: { type: "boolean", description: "Enable DHCP server" }, dhcp_start: { type: "string", description: "DHCP range start IP" }, dhcp_stop: { type: "string", description: "DHCP range end IP" }, purpose: { type: "string", enum: ["corporate", "guest", "vlan-only"], description: "Network purpose" }, confirm: { type: "boolean", description: "Confirm write (required when UNIFI_CONFIRM_WRITES is enabled)" } }, required: ["name", "vlan_id", "subnet", "purpose"] } },
  { name: "unifi_update_network", description: "Update an existing network/VLAN configuration", inputSchema: { type: "object", properties: { network_id: { type: "string", description: "Network ID" }, name: { type: "string", description: "Network name" }, vlan_id: { type: "number", description: "VLAN ID" }, subnet: { type: "string", description: "Subnet in CIDR notation" }, dhcp_enabled: { type: "boolean", description: "Enable DHCP server" }, dhcp_start: { type: "string", description: "DHCP range start IP" }, dhcp_stop: { type: "string", description: "DHCP range end IP" }, purpose: { type: "string", enum: ["corporate", "guest", "vlan-only"], description: "Network purpose" }, confirm: { type: "boolean", description: "Confirm write (required when UNIFI_CONFIRM_WRITES is enabled)" } }, required: ["network_id"] } },
  { name: "unifi_delete_network", description: "Delete a network/VLAN", inputSchema: { type: "object", properties: { network_id: { type: "string", description: "Network ID to delete" }, confirm: { type: "boolean", description: "Confirm write (required when UNIFI_CONFIRM_WRITES is enabled)" } }, required: ["network_id"] } },
  // Phase 4: Firewall Rules
  { name: "unifi_create_firewall_rule", description: "Create a new firewall rule", inputSchema: { type: "object", properties: { name: { type: "string", description: "Rule name" }, action: { type: "string", enum: ["accept", "drop", "reject"], description: "Rule action" }, ruleset: { type: "string", enum: ["WAN_IN", "WAN_OUT", "LAN_IN", "LAN_OUT", "GUEST_IN", "GUEST_OUT"], description: "Ruleset to add to" }, protocol: { type: "string", enum: ["all", "tcp", "udp", "icmp"], description: "Protocol to match" }, src_address: { type: "string", description: "Source IP/CIDR (optional)" }, dst_address: { type: "string", description: "Destination IP/CIDR (optional)" }, dst_port: { type: "string", description: "Destination port or range (optional)" }, enabled: { type: "boolean", description: "Enable rule (default: true)" }, confirm: { type: "boolean", description: "Confirm write (required when UNIFI_CONFIRM_WRITES is enabled)" } }, required: ["name", "action", "ruleset", "protocol"] } },
  { name: "unifi_update_firewall_rule", description: "Update an existing firewall rule", inputSchema: { type: "object", properties: { rule_id: { type: "string", description: "Firewall rule ID" }, name: { type: "string", description: "Rule name" }, action: { type: "string", enum: ["accept", "drop", "reject"], description: "Rule action" }, ruleset: { type: "string", enum: ["WAN_IN", "WAN_OUT", "LAN_IN", "LAN_OUT", "GUEST_IN", "GUEST_OUT"], description: "Ruleset" }, protocol: { type: "string", enum: ["all", "tcp", "udp", "icmp"], description: "Protocol to match" }, src_address: { type: "string", description: "Source IP/CIDR" }, dst_address: { type: "string", description: "Destination IP/CIDR" }, dst_port: { type: "string", description: "Destination port or range" }, enabled: { type: "boolean", description: "Enable/disable rule" }, confirm: { type: "boolean", description: "Confirm write (required when UNIFI_CONFIRM_WRITES is enabled)" } }, required: ["rule_id"] } },
  { name: "unifi_delete_firewall_rule", description: "Delete a firewall rule", inputSchema: { type: "object", properties: { rule_id: { type: "string", description: "Firewall rule ID to delete" }, confirm: { type: "boolean", description: "Confirm write (required when UNIFI_CONFIRM_WRITES is enabled)" } }, required: ["rule_id"] } },
  // Phase 5: Routing
  { name: "unifi_create_port_forward", description: "Create a port forwarding rule", inputSchema: { type: "object", properties: { name: { type: "string", description: "Port forward name" }, dst_port: { type: "string", description: "Destination port (external)" }, fwd_ip: { type: "string", description: "Forward-to IP address (internal)" }, fwd_port: { type: "string", description: "Forward-to port (internal)" }, protocol: { type: "string", enum: ["tcp", "udp", "tcp_udp"], description: "Protocol" }, enabled: { type: "boolean", description: "Enable rule (default: true)" }, confirm: { type: "boolean", description: "Confirm write (required when UNIFI_CONFIRM_WRITES is enabled)" } }, required: ["name", "dst_port", "fwd_ip", "fwd_port", "protocol"] } },
  { name: "unifi_create_static_route", description: "Create a static route", inputSchema: { type: "object", properties: { name: { type: "string", description: "Route name" }, type: { type: "string", enum: ["nexthop-route", "interface-route"], description: "Route type" }, network: { type: "string", description: "Destination network in CIDR notation" }, next_hop: { type: "string", description: "Next hop IP (required for nexthop-route)" }, interface: { type: "string", description: "Interface name (required for interface-route)" }, confirm: { type: "boolean", description: "Confirm write (required when UNIFI_CONFIRM_WRITES is enabled)" } }, required: ["name", "type", "network"] } },
  // Phase 6: Site Settings
  { name: "unifi_set_site_settings", description: "Update site settings (name, country, timezone, auto-optimize)", inputSchema: { type: "object", properties: { site_name: { type: "string", description: "Site name" }, country_code: { type: "number", description: "Country code (numeric)" }, timezone: { type: "string", description: "Timezone (e.g. America/Los_Angeles)" }, auto_optimize: { type: "boolean", description: "Enable auto speed test optimization" }, confirm: { type: "boolean", description: "Confirm write (required when UNIFI_CONFIRM_WRITES is enabled)" } } } },
  { name: "unifi_run_speed_test", description: "Initiate a speed test on the UniFi gateway (results appear async in controller)", inputSchema: { type: "object", properties: {} } },
];

function formatBytes(bytes: number): string {
  if (!bytes) return "0 B";
  const k = 1024, sizes = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + " " + sizes[i];
}

function formatUptime(seconds: number): string {
  if (!seconds) return "N/A";
  const d = Math.floor(seconds / 86400), h = Math.floor((seconds % 86400) / 3600), m = Math.floor((seconds % 3600) / 60);
  return `${d}d ${h}h ${m}m`;
}

async function handleTool(name: string, args: Record<string, unknown>): Promise<string> {
  try {
    switch (name) {
      case "unifi_get_site_health": { const r = await unifiClient.get("/stat/health"); return JSON.stringify(r.data.data, null, 2); }
      case "unifi_list_devices": {
        const r = await unifiClient.get("/stat/device");
        let devices = r.data.data;
        if (args.type) devices = devices.filter((d: any) => d.type === args.type);
        return JSON.stringify(devices.map((d: any) => ({ name: d.name || d.mac, mac: d.mac, type: d.type, model: d.model, ip: d.ip, state: d.state === 1 ? "connected" : "disconnected", uptime: formatUptime(d.uptime), clients: d.num_sta })), null, 2);
      }
      case "unifi_get_device": { const r = await unifiClient.get("/stat/device"); const d = r.data.data.find((x: any) => x.mac.toLowerCase() === (args.mac as string).toLowerCase()); if (!d) throw new Error("Device not found"); return JSON.stringify(d, null, 2); }
      case "unifi_restart_device": { await unifiClient.post("/cmd/devmgr", { cmd: "restart", mac: args.mac }); return `Device ${args.mac} restart initiated`; }
      case "unifi_list_clients": {
        const r = await unifiClient.get("/stat/sta");
        let clients = r.data.data;
        if (args.type === "wireless") clients = clients.filter((c: any) => !c.is_wired);
        else if (args.type === "wired") clients = clients.filter((c: any) => c.is_wired);
        return JSON.stringify(clients.map((c: any) => ({ name: c.name || c.hostname || c.mac, mac: c.mac, ip: c.ip, type: c.is_wired ? "wired" : "wireless", signal: c.signal, uptime: formatUptime(c.uptime), tx_bytes: formatBytes(c.tx_bytes), rx_bytes: formatBytes(c.rx_bytes) })), null, 2);
      }
      case "unifi_get_client": { const r = await unifiClient.get("/stat/sta"); const c = r.data.data.find((x: any) => x.mac.toLowerCase() === (args.mac as string).toLowerCase()); if (!c) throw new Error("Client not found"); return JSON.stringify(c, null, 2); }
      case "unifi_block_client": { await unifiClient.post("/cmd/stamgr", { cmd: "block-sta", mac: args.mac }); return `Client ${args.mac} blocked`; }
      case "unifi_unblock_client": { await unifiClient.post("/cmd/stamgr", { cmd: "unblock-sta", mac: args.mac }); return `Client ${args.mac} unblocked`; }
      case "unifi_reconnect_client": { await unifiClient.post("/cmd/stamgr", { cmd: "kick-sta", mac: args.mac }); return `Client ${args.mac} kicked`; }
      case "unifi_list_networks": { const r = await unifiClient.get("/rest/networkconf"); return JSON.stringify(r.data.data.map((n: any) => ({ id: n._id, name: n.name, purpose: n.purpose, vlan: n.vlan, subnet: n.ip_subnet })), null, 2); }
      case "unifi_list_wlans": { const r = await unifiClient.get("/rest/wlanconf"); return JSON.stringify(r.data.data.map((w: any) => ({ id: w._id, name: w.name, enabled: w.enabled, security: w.security })), null, 2); }
      case "unifi_enable_wlan": { await unifiClient.put(`/rest/wlanconf/${args.wlan_id}`, { enabled: true }); return `WLAN enabled`; }
      case "unifi_disable_wlan": { await unifiClient.put(`/rest/wlanconf/${args.wlan_id}`, { enabled: false }); return `WLAN disabled`; }
      case "unifi_set_wlan_password": { await unifiClient.put(`/rest/wlanconf/${args.wlan_id}`, { x_passphrase: args.password }); return `WLAN password updated`; }
      case "unifi_list_port_profiles": { const r = await unifiClient.get("/rest/portconf"); return JSON.stringify(r.data.data, null, 2); }
      case "unifi_get_switch_ports": { const r = await unifiClient.get("/stat/device"); const d = r.data.data.find((x: any) => x.mac.toLowerCase() === (args.mac as string).toLowerCase()); if (!d) throw new Error("Switch not found"); return JSON.stringify(d.port_table, null, 2); }
      case "unifi_list_firewall_rules": { const r = await unifiClient.get("/rest/firewallrule"); return JSON.stringify(r.data.data, null, 2); }
      case "unifi_get_traffic_stats": { const r = await unifiClient.get(`/stat/report/${args.timeframe || "daily"}.site`); return JSON.stringify(r.data.data, null, 2); }
      case "unifi_get_dpi_stats": { const r = await unifiClient.get("/stat/dpi"); return JSON.stringify(r.data.data, null, 2); }
      case "unifi_list_alerts": { const r = await unifiClient.get("/stat/alarm", { params: { _limit: args.limit || 50 } }); return JSON.stringify(r.data.data, null, 2); }
      case "unifi_list_events": { const r = await unifiClient.get("/stat/event", { params: { _limit: args.limit || 50 } }); return JSON.stringify(r.data.data, null, 2); }
      case "unifi_list_vouchers": { const r = await unifiClient.get("/stat/voucher"); return JSON.stringify(r.data.data, null, 2); }
      case "unifi_create_voucher": { const r = await unifiClient.post("/cmd/hotspot", { cmd: "create-voucher", n: args.count, expire: args.expire_minutes, note: args.note || "" }); return JSON.stringify(r.data.data, null, 2); }
      case "unifi_create_backup": { await unifiClient.post("/cmd/backup", { cmd: "backup" }); return "Backup initiated"; }

      // Phase 1: Radio Config, WLAN Advanced, Port Config

      case "unifi_get_radio_config": {
        const device = await getDeviceByMac(args.mac as string);
        const radios = (device.radio_table || []).map((r: any) => {
          const radioState = (device.radio_table_stats || []).find((s: any) => s.radio === r.radio);
          return {
            radio: r.radio,
            name: r.radio === "ng" ? "2.4GHz" : r.radio === "na" ? "5GHz" : r.radio,
            channel: radioState?.channel || r.channel,
            channel_width: r.ht,
            tx_power_mode: r.tx_power_mode,
            tx_power: r.tx_power,
            min_rssi_enabled: r.min_rssi_enabled || false,
            min_rssi: r.min_rssi,
          };
        });
        return JSON.stringify(radios, null, 2);
      }

      case "unifi_set_radio_config": {
        const mac = args.mac as string;
        const targetRadio = args.radio as string;
        const device = await getDeviceByMac(mac);
        const radioTable = device.radio_table || [];
        const existingRadio = radioTable.find((r: any) => r.radio === targetRadio);
        if (!existingRadio) throw new Error(`Radio ${targetRadio} not found on device ${mac}`);

        const changes: Record<string, any> = {};
        if (args.channel !== undefined) changes.channel = args.channel;
        if (args.channel_width !== undefined) changes.ht = args.channel_width;
        if (args.tx_power_mode !== undefined) changes.tx_power_mode = args.tx_power_mode;
        if (args.tx_power !== undefined) changes.tx_power = args.tx_power;

        if (Object.keys(changes).length === 0) throw new Error("No radio settings provided to change");

        const currentValues: Record<string, any> = {};
        for (const key of Object.keys(changes)) currentValues[key] = existingRadio[key];
        const preview = confirmGuard(args, "set_radio_config", currentValues, changes);
        if (preview) return preview;

        const updatedRadioTable = radioTable.map((r: any) => {
          if (r.radio !== targetRadio) return r;
          return { ...r, ...changes };
        });
        await unifiClient.put(`/rest/device/${device._id}`, { radio_table: updatedRadioTable });
        return JSON.stringify({ success: true, device: device.name || mac, radio: targetRadio, applied: changes }, null, 2);
      }

      case "unifi_set_min_rssi": {
        const mac = args.mac as string;
        const targetRadio = args.radio as string;
        const enabled = args.enabled as boolean;
        const device = await getDeviceByMac(mac);
        const radioTable = device.radio_table || [];
        const existingRadio = radioTable.find((r: any) => r.radio === targetRadio);
        if (!existingRadio) throw new Error(`Radio ${targetRadio} not found on device ${mac}`);

        if (enabled && args.min_rssi === undefined) throw new Error("min_rssi is required when enabling min RSSI");

        const changes: Record<string, any> = { min_rssi_enabled: enabled };
        if (enabled) changes.min_rssi = args.min_rssi;

        const currentValues = { min_rssi_enabled: existingRadio.min_rssi_enabled || false, min_rssi: existingRadio.min_rssi };
        const preview = confirmGuard(args, "set_min_rssi", currentValues, changes);
        if (preview) return preview;

        const updatedRadioTable = radioTable.map((r: any) => {
          if (r.radio !== targetRadio) return r;
          return { ...r, ...changes };
        });
        await unifiClient.put(`/rest/device/${device._id}`, { radio_table: updatedRadioTable });
        return JSON.stringify({ success: true, device: device.name || mac, radio: targetRadio, applied: changes }, null, 2);
      }

      case "unifi_get_wlan_config": {
        const wlanId = args.wlan_id as string | undefined;
        if (wlanId) {
          const r = await unifiClient.get(`/rest/wlanconf/${wlanId}`);
          const w = r.data.data?.[0] || r.data.data;
          if (!w) throw new Error(`WLAN not found: ${wlanId}`);
          return JSON.stringify(w, null, 2);
        }
        const r = await unifiClient.get("/rest/wlanconf");
        return JSON.stringify(r.data.data, null, 2);
      }

      case "unifi_set_wlan_config": {
        const wlanId = args.wlan_id as string;
        const wlanResp = await unifiClient.get(`/rest/wlanconf/${wlanId}`);
        const wlan = wlanResp.data.data?.[0] || wlanResp.data.data;
        if (!wlan) throw new Error(`WLAN not found: ${wlanId}`);

        const updates: Record<string, any> = {};
        if (args.band_steering !== undefined) updates.bandsteering_mode = args.band_steering;
        if (args.fast_roaming !== undefined) {
          if (args.fast_roaming) {
            updates.x_iapp_key = crypto.randomBytes(16).toString("hex");
            updates.is_11r = true;
          } else {
            updates.x_iapp_key = "";
            updates.is_11r = false;
          }
        }
        if (args.pmf_mode !== undefined) updates.pmf_mode = args.pmf_mode;
        if (args.dtim_mode !== undefined) updates.dtim_mode = args.dtim_mode;
        if (args.dtim_ng !== undefined) updates.dtim_ng = args.dtim_ng;
        if (args.dtim_na !== undefined) updates.dtim_na = args.dtim_na;
        if (args.minimum_data_rate_ng !== undefined) updates.minrate_ng_data_rate_kbps = args.minimum_data_rate_ng;
        if (args.minimum_data_rate_na !== undefined) updates.minrate_na_data_rate_kbps = args.minimum_data_rate_na;
        if (args.network_id !== undefined) updates.networkconf_id = args.network_id;

        if (Object.keys(updates).length === 0) throw new Error("No WLAN settings provided to change");

        const currentValues: Record<string, any> = {};
        for (const key of Object.keys(updates)) currentValues[key] = wlan[key];
        const preview = confirmGuard(args, "set_wlan_config", currentValues, updates);
        if (preview) return preview;

        await unifiClient.put(`/rest/wlanconf/${wlanId}`, updates);
        return JSON.stringify({ success: true, wlan: wlan.name || wlanId, applied: updates }, null, 2);
      }

      case "unifi_set_wlan_mac_filter": {
        const wlanId = args.wlan_id as string;
        const wlanResp = await unifiClient.get(`/rest/wlanconf/${wlanId}`);
        const wlan = wlanResp.data.data?.[0] || wlanResp.data.data;
        if (!wlan) throw new Error(`WLAN not found: ${wlanId}`);

        const updates: Record<string, any> = {
          mac_filter_enabled: args.mac_filter_enabled,
        };
        if (args.mac_filter_policy !== undefined) updates.mac_filter_policy = args.mac_filter_policy;
        else if (args.mac_filter_enabled) updates.mac_filter_policy = "deny";
        if (args.mac_filter_list !== undefined) {
          const list = Array.isArray(args.mac_filter_list) ? args.mac_filter_list : [];
          updates.mac_filter_list = list.map((m: string) => String(m).toLowerCase());
        }

        const currentValues = {
          mac_filter_enabled: wlan.mac_filter_enabled || false,
          mac_filter_policy: wlan.mac_filter_policy || "deny",
          mac_filter_list: wlan.mac_filter_list || [],
        };
        const preview = confirmGuard(args, "set_wlan_mac_filter", currentValues, updates);
        if (preview) return preview;

        await unifiClient.put(`/rest/wlanconf/${wlanId}`, updates);
        return JSON.stringify({ success: true, wlan: wlan.name || wlanId, applied: updates }, null, 2);
      }

      case "unifi_set_port_config": {
        const mac = args.mac as string;
        const portIdx = Number(args.port_idx);
        const device = await getDeviceByMac(mac);

        const portOverrides: any[] = device.port_overrides || [];
        let existingOverride = portOverrides.find((p: any) => Number(p.port_idx) === portIdx);
        const portInfo = (device.port_table || []).find((p: any) => Number(p.port_idx) === portIdx);
        if (!portInfo && !existingOverride) throw new Error(`Port ${portIdx} not found on device ${mac}`);

        const changes: Record<string, any> = {};
        if (args.name !== undefined) changes.name = args.name;
        if (args.poe_mode !== undefined) changes.poe_mode = args.poe_mode;
        if (args.port_profile_id !== undefined) changes.portconf_id = args.port_profile_id;
        if (args.network_id !== undefined) changes.native_networkconf_id = args.network_id;
        if (args.speed !== undefined) changes.speed = args.speed;
        if (args.full_duplex !== undefined) changes.full_duplex = args.full_duplex;
        if (args.enabled !== undefined) changes.port_enabled = args.enabled;

        if (Object.keys(changes).length === 0) throw new Error("No port settings provided to change");

        const currentValues: Record<string, any> = {};
        for (const key of Object.keys(changes)) currentValues[key] = existingOverride?.[key] ?? portInfo?.[key];
        const preview = confirmGuard(args, "set_port_config", currentValues, changes);
        if (preview) return preview;

        let updatedOverrides: any[];
        if (existingOverride) {
          updatedOverrides = portOverrides.map((p: any) => {
            if (Number(p.port_idx) !== portIdx) return p;
            return { ...p, ...changes };
          });
        } else {
          updatedOverrides = [...portOverrides, { port_idx: portIdx, ...changes }];
        }
        await unifiClient.put(`/rest/device/${device._id}`, { port_overrides: updatedOverrides });
        return JSON.stringify({ success: true, device: device.name || mac, port: portIdx, applied: changes }, null, 2);
      }

      // Phase 2: Device Settings

      case "unifi_set_device_name": {
        const mac = args.mac as string;
        const name = args.name as string;
        const device = await getDeviceByMac(mac);

        const currentValues = { name: device.name || "" };
        const proposed = { name };
        const preview = confirmGuard(args, "set_device_name", currentValues, proposed);
        if (preview) return preview;

        await unifiClient.put(`/rest/device/${device._id}`, { name });
        return JSON.stringify({ success: true, device: mac, applied: { name } }, null, 2);
      }

      case "unifi_set_device_led": {
        const mac = args.mac as string;
        const ledOverride = args.led_override as string;
        const device = await getDeviceByMac(mac);

        const updates: Record<string, any> = { led_override: ledOverride };
        if (args.color !== undefined) updates.led_override_color = (args.color as string).replace("#", "");
        if (ledOverride === "default") updates.led_override_color_brightness = undefined;

        const currentValues = { led_override: device.led_override || "default", led_override_color: device.led_override_color || "" };
        const preview = confirmGuard(args, "set_device_led", currentValues, updates);
        if (preview) return preview;

        await unifiClient.put(`/rest/device/${device._id}`, updates);
        return JSON.stringify({ success: true, device: device.name || mac, applied: updates }, null, 2);
      }

      // Phase 3: Network/VLAN Config

      case "unifi_create_network": {
        const payload: Record<string, any> = {
          name: args.name as string,
          vlan_enabled: true,
          vlan: String(args.vlan_id),
          ip_subnet: args.subnet as string,
          purpose: (args.purpose as string) || "corporate",
          networkgroup: "LAN",
        };
        if (args.dhcp_enabled !== undefined) payload.dhcpd_enabled = args.dhcp_enabled;
        if (args.dhcp_start !== undefined) payload.dhcpd_start = args.dhcp_start;
        if (args.dhcp_stop !== undefined) payload.dhcpd_stop = args.dhcp_stop;

        const preview = confirmGuard(args, "create_network", {}, payload);
        if (preview) return preview;

        const r = await unifiClient.post("/rest/networkconf", payload);
        const created = r.data.data?.[0] || r.data.data;
        return JSON.stringify({ success: true, network_id: created?._id, applied: payload }, null, 2);
      }

      case "unifi_update_network": {
        const networkId = args.network_id as string;
        const netResp = await unifiClient.get(`/rest/networkconf/${networkId}`);
        const network = netResp.data.data?.[0] || netResp.data.data;
        if (!network) throw new Error(`Network not found: ${networkId}`);

        const updates: Record<string, any> = {};
        if (args.name !== undefined) updates.name = args.name;
        if (args.vlan_id !== undefined) updates.vlan = args.vlan_id;
        if (args.subnet !== undefined) updates.ip_subnet = args.subnet;
        if (args.dhcp_enabled !== undefined) updates.dhcpd_enabled = args.dhcp_enabled;
        if (args.dhcp_start !== undefined) updates.dhcpd_start = args.dhcp_start;
        if (args.dhcp_stop !== undefined) updates.dhcpd_stop = args.dhcp_stop;
        if (args.purpose !== undefined) updates.purpose = args.purpose;

        if (Object.keys(updates).length === 0) throw new Error("No network settings provided to change");

        const currentValues: Record<string, any> = {};
        for (const key of Object.keys(updates)) currentValues[key] = network[key];
        const preview = confirmGuard(args, "update_network", currentValues, updates);
        if (preview) return preview;

        await unifiClient.put(`/rest/networkconf/${networkId}`, updates);
        return JSON.stringify({ success: true, network: network.name || networkId, applied: updates }, null, 2);
      }

      case "unifi_delete_network": {
        const networkId = args.network_id as string;
        const netResp = await unifiClient.get(`/rest/networkconf/${networkId}`);
        const network = netResp.data.data?.[0] || netResp.data.data;
        if (!network) throw new Error(`Network not found: ${networkId}`);

        const preview = confirmGuard(args, "delete_network", { id: networkId, name: network.name }, { action: "delete" });
        if (preview) return preview;

        await unifiClient.delete(`/rest/networkconf/${networkId}`);
        return JSON.stringify({ success: true, deleted: networkId, name: network.name }, null, 2);
      }

      // Phase 4: Firewall Rules

      case "unifi_create_firewall_rule": {
        // Get existing rules to determine next rule_index
        const existingRules = await unifiClient.get("/rest/firewallrule");
        const rulesetRules = (existingRules.data.data || []).filter((r: any) => r.ruleset === args.ruleset);
        const maxIndex = rulesetRules.reduce((max: number, r: any) => Math.max(max, r.rule_index || 0), 0);
        // UniFi requires specific rule_index ranges per ruleset
        // UniFi rule_index must match pattern 2[0-9]{3,4}|4[0-9]{3,4} (e.g. 20000-29999 or 40000-49999)
        const base = 20000;
        const nextIndex = maxIndex > 0 ? maxIndex + 1 : base;

        const payload: Record<string, any> = {
          name: args.name as string,
          action: args.action as string,
          ruleset: args.ruleset as string,
          rule_index: nextIndex,
          protocol: args.protocol as string,
          protocol_match_excepted: false,
          enabled: args.enabled !== undefined ? args.enabled : true,
          src_firewallgroup_ids: [],
          dst_firewallgroup_ids: [],
          src_mac_address: "",
          src_networkconf_type: "NETv4",
          dst_networkconf_type: "NETv4",
          state_established: false,
          state_invalid: false,
          state_new: false,
          state_related: false,
          ipsec: "",
          logging: false,
          setting_preference: "manual",
        };
        if (args.src_address !== undefined) {
          payload.src_address = args.src_address;
          payload.src_networkconf_type = "NETv4";
        }
        if (args.dst_address !== undefined) {
          payload.dst_address = args.dst_address;
          payload.dst_networkconf_type = "NETv4";
        }
        if (args.dst_port !== undefined) payload.dst_port = String(args.dst_port);

        const preview = confirmGuard(args, "create_firewall_rule", {}, payload);
        if (preview) return preview;

        const r = await unifiClient.post("/rest/firewallrule", payload);
        const created = r.data.data?.[0] || r.data.data;
        return JSON.stringify({ success: true, rule_id: created?._id, applied: payload }, null, 2);
      }

      case "unifi_update_firewall_rule": {
        const ruleId = args.rule_id as string;
        const ruleResp = await unifiClient.get(`/rest/firewallrule/${ruleId}`);
        const rule = ruleResp.data.data?.[0] || ruleResp.data.data;
        if (!rule) throw new Error(`Firewall rule not found: ${ruleId}`);

        const updates: Record<string, any> = {};
        if (args.name !== undefined) updates.name = args.name;
        if (args.action !== undefined) updates.action = args.action;
        if (args.ruleset !== undefined) updates.ruleset = args.ruleset;
        if (args.protocol !== undefined) {
          updates.protocol = args.protocol;
          updates.protocol_match_excepted = false;
        }
        if (args.src_address !== undefined) updates.src_address = args.src_address;
        if (args.dst_address !== undefined) updates.dst_address = args.dst_address;
        if (args.dst_port !== undefined) updates.dst_port = args.dst_port;
        if (args.enabled !== undefined) updates.enabled = args.enabled;

        if (Object.keys(updates).length === 0) throw new Error("No firewall rule settings provided to change");

        const currentValues: Record<string, any> = {};
        for (const key of Object.keys(updates)) currentValues[key] = rule[key];
        const preview = confirmGuard(args, "update_firewall_rule", currentValues, updates);
        if (preview) return preview;

        await unifiClient.put(`/rest/firewallrule/${ruleId}`, updates);
        return JSON.stringify({ success: true, rule: rule.name || ruleId, applied: updates }, null, 2);
      }

      case "unifi_delete_firewall_rule": {
        const ruleId = args.rule_id as string;
        const ruleResp = await unifiClient.get(`/rest/firewallrule/${ruleId}`);
        const rule = ruleResp.data.data?.[0] || ruleResp.data.data;
        if (!rule) throw new Error(`Firewall rule not found: ${ruleId}`);

        const preview = confirmGuard(args, "delete_firewall_rule", { id: ruleId, name: rule.name }, { action: "delete" });
        if (preview) return preview;

        await unifiClient.delete(`/rest/firewallrule/${ruleId}`);
        return JSON.stringify({ success: true, deleted: ruleId, name: rule.name }, null, 2);
      }

      // Phase 5: Routing

      case "unifi_create_port_forward": {
        const payload: Record<string, any> = {
          name: args.name as string,
          dst_port: args.dst_port as string,
          fwd: args.fwd_ip as string,
          fwd_port: args.fwd_port as string,
          proto: args.protocol as string,
          enabled: args.enabled !== undefined ? args.enabled : true,
        };

        const preview = confirmGuard(args, "create_port_forward", {}, payload);
        if (preview) return preview;

        const r = await unifiClient.post("/rest/portforward", payload);
        const created = r.data.data?.[0] || r.data.data;
        return JSON.stringify({ success: true, portforward_id: created?._id, applied: payload }, null, 2);
      }

      case "unifi_create_static_route": {
        const routeType = args.type as string;
        const payload: Record<string, any> = {
          name: args.name as string,
          type: routeType,
          network: args.network as string,
        };
        if (routeType === "nexthop-route" || routeType === "static-route") {
          payload.type = "static-route";
          if (!args.next_hop) throw new Error("next_hop is required for static routes");
          payload.gateway = args.next_hop as string;
        }
        if (routeType === "interface-route") {
          if (!args.interface) throw new Error("interface is required for interface-route");
          payload.interface = args.interface as string;
        }

        const preview = confirmGuard(args, "create_static_route", {}, payload);
        if (preview) return preview;

        const r = await unifiClient.post("/rest/routing", payload);
        const created = r.data.data?.[0] || r.data.data;
        return JSON.stringify({ success: true, route_id: created?._id, applied: payload }, null, 2);
      }

      // Phase 6: Site Settings

      case "unifi_set_site_settings": {
        if (args.site_name === undefined && args.country_code === undefined && args.timezone === undefined && args.auto_optimize === undefined) {
          throw new Error("No site settings provided to change");
        }

        const settingsResp = await unifiClient.get("/rest/setting");
        const settings: any[] = settingsResp.data.data || [];

        const proposed: Record<string, any> = {};
        if (args.site_name !== undefined) proposed.site_name = args.site_name;
        if (args.country_code !== undefined) proposed.country_code = args.country_code;
        if (args.timezone !== undefined) proposed.timezone = args.timezone;
        if (args.auto_optimize !== undefined) proposed.auto_optimize = args.auto_optimize;

        const preview = confirmGuard(args, "set_site_settings", {}, proposed);
        if (preview) return preview;

        const results: string[] = [];

        if (args.site_name !== undefined || args.timezone !== undefined) {
          const superIdentity = settings.find((s: any) => s.key === "super_identity");
          if (superIdentity) {
            const updates: Record<string, any> = {};
            if (args.site_name !== undefined) updates.name = args.site_name;
            if (args.timezone !== undefined) updates.timezone = args.timezone;
            await unifiClient.put(`/rest/setting/super_identity/${superIdentity._id}`, updates);
            results.push(`super_identity updated: ${JSON.stringify(updates)}`);
          } else {
            results.push("Warning: super_identity setting not found");
          }
        }

        if (args.country_code !== undefined) {
          const countrySetting = settings.find((s: any) => s.key === "country");
          if (countrySetting) {
            await unifiClient.put(`/rest/setting/country/${countrySetting._id}`, { code: args.country_code });
            results.push(`country updated: code=${args.country_code}`);
          } else {
            results.push("Warning: country setting not found");
          }
        }

        if (args.auto_optimize !== undefined) {
          const speedtestSetting = settings.find((s: any) => s.key === "auto_speedtest");
          if (speedtestSetting) {
            await unifiClient.put(`/rest/setting/auto_speedtest/${speedtestSetting._id}`, { enabled: args.auto_optimize });
            results.push(`auto_speedtest updated: enabled=${args.auto_optimize}`);
          } else {
            results.push("Warning: auto_speedtest setting not found");
          }
        }

        return JSON.stringify({ success: true, applied: proposed, details: results }, null, 2);
      }

      case "unifi_run_speed_test": {
        await unifiClient.post("/cmd/devmgr", { cmd: "speedtest" });
        return JSON.stringify({ success: true, message: "Speed test initiated. Results will appear asynchronously in the UniFi controller." }, null, 2);
      }

      default: throw new Error(`Unknown tool: ${name}`);
    }
  } catch (error: any) {
    if (error.response) throw new Error(`UniFi API error: ${error.response.status} - ${JSON.stringify(error.response.data)}`);
    throw error;
  }
}

const server = new Server({ name: "unifi-mcp", version: "1.0.0" }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;
  try {
    const result = await withRetry(() => handleTool(name, args as Record<string, unknown>));
    return { content: [{ type: "text", text: result }] };
  } catch (error: any) {
    return { content: [{ type: "text", text: `Error: ${error.message}` }], isError: true };
  }
});

async function main() {
  try {
    await login();
    const transport = new StdioServerTransport();
    await server.connect(transport);
    console.error("UniFi MCP server running");
  } catch (error: any) {
    console.error("Failed to start:", error.message);
    process.exit(1);
  }
}
main().catch(console.error);
