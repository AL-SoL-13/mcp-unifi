import { clientTools } from "./network/clients.js";
import { deviceTools } from "./network/devices.js";
import { dnsTools } from "./network/dns.js";
import { firewallTools } from "./network/firewall.js";
import { networkTools } from "./network/networks.js";
import { policyTools } from "./network/policies.js";
import { portTools } from "./network/ports.js";
import { routingTools } from "./network/routing.js";
import { vpnTools } from "./network/vpn.js";
import { wanTools } from "./network/wan.js";
import { wifiTools } from "./network/wifi.js";
import { zoneTools } from "./network/zones.js";
import { ToolDef } from "./registry.js";
import { rawTools } from "./system/raw.js";
import { systemTools } from "./system/system.js";

// Add new UniFi apps (protect, access, ...) as tools/<app>/*.ts and list them here
export const allTools: ToolDef<any>[] = [
  ...systemTools,
  ...deviceTools,
  ...clientTools,
  ...networkTools,
  ...portTools,
  ...wifiTools,
  ...wanTools,
  ...firewallTools,
  ...zoneTools,
  ...policyTools,
  ...routingTools,
  ...dnsTools,
  ...vpnTools,
  ...rawTools,
];
