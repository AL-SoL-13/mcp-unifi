import { deviceState, ipClass } from "../../lib/format.js";
import { defineTool } from "../registry.js";
import { getDevices } from "./common.js";

const GATEWAY_TYPES = new Set(["udm", "ugw", "uxg"]);

function wanView(w: any) {
  if (!w) return null;
  return { ifname: w.ifname, up: w.up, ip: w.ip, ip_class: ipClass(w.ip), netmask: w.netmask, gateway: w.gateway, dns: w.dns, mac: w.mac, speed: w.speed, full_duplex: w.full_duplex };
}

export const wanTools = [
  defineTool({
    name: "unifi_get_wan_status", title: "WAN status", domain: "network",
    description: "Gateway WAN interfaces (up, IP and whether it is public/private/CGNAT, gateway, link speed), the active uplink, and WAN health monitors",
    input: {},
    handler: async (_a, { api }) => {
      const [devices, health] = await Promise.all([getDevices(api), api.get<any[]>("/stat/health")]);
      const wan = (health ?? []).find((h) => h.subsystem === "wan");
      return {
        gateways: devices.filter((d) => GATEWAY_TYPES.has(d.type)).map((g) => ({
          name: g.name || g.mac, mac: g.mac, model: g.model, state: deviceState(g.state),
          wan1: wanView(g.wan1), wan2: wanView(g.wan2),
          active_uplink: g.uplink ? { ifname: g.uplink.name, ip: g.uplink.ip, ip_class: ipClass(g.uplink.ip), up: g.uplink.up } : null,
        })),
        wan_health: wan ? {
          status: wan.status, wan_ip: wan.wan_ip, isp: wan.isp_name,
          monitors: Object.fromEntries(Object.entries(wan.uptime_stats ?? {}).map(([k, v]: [string, any]) => [k, { availability: v.availability, latency_avg_ms: v.latency_average, downtime_s: v.downtime }])),
        } : null,
      };
    },
  }),
  defineTool({
    name: "unifi_run_speed_test", title: "Run speed test", domain: "network", write: true,
    description: "Start a gateway speed test (results appear in unifi_get_speed_test_status after ~1 minute)",
    input: {},
    handler: async (_a, ctx) => ctx.write({ action: "run_speed_test", target: { gateway: "default" }, before: null, proposed: { speedtest: true }, apply: () => ctx.api.post("/cmd/devmgr", { cmd: "speedtest" }) }),
  }),
  defineTool({
    name: "unifi_get_speed_test_status", title: "Speed test status", domain: "network",
    description: "Latest gateway speed test result",
    input: {},
    handler: async (_a, { api }) => api.post("/cmd/devmgr", { cmd: "speedtest-status" }),
  }),
];
