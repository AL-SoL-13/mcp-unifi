import { z } from "zod";
import { findByMac, formatBytes, formatUptime } from "../../lib/format.js";
import { isHostIn } from "../../lib/ipv4.js";
import { defineTool } from "../registry.js";
import { getNetworks } from "./common.js";

const clientMac = z.string().describe("Client MAC address");

async function getClients(api: any): Promise<any[]> {
  return (await api.get("/stat/sta")) ?? [];
}

function stamgr(name: string, title: string, cmd: string, description: string, destructive = false) {
  return defineTool({
    name, title, description, domain: "network", write: true, destructive,
    input: { mac: clientMac },
    handler: async ({ mac }, ctx) => ctx.write({ action: cmd, target: { client: mac }, before: {}, proposed: { cmd }, apply: () => ctx.api.post("/cmd/stamgr", { cmd, mac: mac.toLowerCase() }) }),
  });
}

/** Known-client records (connected or not); DHCP reservations live here */
async function getKnownClients(api: any): Promise<any[]> {
  return (await api.get("/rest/user")) ?? [];
}

export const clientTools = [
  defineTool({
    name: "unifi_list_clients", title: "List clients", domain: "network",
    description: "Connected clients with IP, network, wired switch/port or wireless AP/signal",
    input: { type: z.enum(["all", "wireless", "wired"]).optional() },
    handler: async ({ type }, { api }) => {
      let clients = await getClients(api);
      if (type === "wireless") clients = clients.filter((c) => !c.is_wired);
      else if (type === "wired") clients = clients.filter((c) => c.is_wired);
      return clients.map((c) => ({
        name: c.name || c.hostname || c.mac, mac: c.mac, ip: c.ip, network: c.network, vlan: c.vlan,
        type: c.is_wired ? "wired" : "wireless",
        sw_mac: c.sw_mac, sw_port: c.sw_port, ap_mac: c.ap_mac, essid: c.essid, signal: c.signal,
        uptime: formatUptime(c.uptime), tx: formatBytes(c.tx_bytes), rx: formatBytes(c.rx_bytes),
      }));
    },
  }),
  defineTool({
    name: "unifi_get_client", title: "Get client", domain: "network",
    description: "Full controller record for one connected client",
    input: { mac: clientMac },
    handler: async ({ mac }, { api }) => {
      const c = findByMac(await getClients(api), mac);
      if (!c) throw new Error(`Client not connected: ${mac}`);
      return c;
    },
  }),
  stamgr("unifi_block_client", "Block client", "block-sta", "Block a client from the network", true),
  stamgr("unifi_unblock_client", "Unblock client", "unblock-sta", "Unblock a previously blocked client"),
  stamgr("unifi_reconnect_client", "Reconnect client", "kick-sta", "Force a wireless client to reconnect"),
  defineTool({
    name: "unifi_list_dhcp_reservations", title: "List DHCP reservations", domain: "network",
    description: "Clients with a fixed IP (DHCP reservation): name, MAC, reserved IP, network",
    input: {},
    handler: async (_a, { api }) => {
      const [users, nets] = await Promise.all([getKnownClients(api), getNetworks(api)]);
      return users.filter((u) => u.use_fixedip).map((u) => ({ name: u.name || u.hostname || u.mac, mac: u.mac, ip: u.fixed_ip, network: nets.find((n) => n._id === u.network_id)?.name ?? u.network_id }));
    },
  }),
  defineTool({
    name: "unifi_set_dhcp_reservation", title: "Set DHCP reservation", domain: "network", write: true,
    description: "Give a client a fixed IP (DHCP reservation), optionally naming it. The network is found from the IP. The client picks up the address when it next renews (reconnect it to apply now).",
    input: { mac: clientMac, ip: z.string(), name: z.string().optional().describe("Friendly name shown in UniFi") },
    handler: async ({ mac, ip, name }, ctx) => {
      const m = mac.toLowerCase();
      const [users, nets] = await Promise.all([getKnownClients(ctx.api), getNetworks(ctx.api)]);
      const net = nets.find((n) => n.ip_subnet && (n.purpose === "corporate" || n.purpose === "guest") && isHostIn(ip, n.ip_subnet));
      if (!net) throw new Error(`${ip} is not a usable address in any LAN (${nets.filter((n) => n.ip_subnet && n.purpose === "corporate").map((n) => `${n.name} ${n.ip_subnet}`).join(", ")})`);
      const clash = users.find((u) => u.use_fixedip && u.fixed_ip === ip && u.mac !== m);
      if (clash) throw new Error(`${ip} is already reserved for ${clash.name || clash.hostname || clash.mac}`);
      const live = (await getClients(ctx.api)).find((c) => c.ip === ip && c.mac !== m);
      const warnings = live ? [`${ip} is currently in use by ${live.name || live.hostname || live.mac}; it keeps it until its lease ends.`] : [];
      const u = users.find((x) => x.mac === m);
      const changes: Record<string, unknown> = { use_fixedip: true, fixed_ip: ip, network_id: net._id, ...(name ? { name } : {}) };
      if (!u) {
        return ctx.write({ action: "set_dhcp_reservation", target: { client: m, network: net.name }, before: null, proposed: changes, warnings,
          apply: () => ctx.api.post("/rest/user", { mac: m, ...changes }),
          verify: async () => (await getKnownClients(ctx.api)).find((x) => x.mac === m) });
      }
      return ctx.write({
        action: "set_dhcp_reservation", target: { client: u.name || u.hostname || m, mac: m, network: net.name },
        before: { use_fixedip: u.use_fixedip ?? false, fixed_ip: u.fixed_ip, network_id: u.network_id, name: u.name }, proposed: changes, warnings,
        apply: () => ctx.api.put(`/rest/user/${u._id}`, changes),
        verify: async () => (await getKnownClients(ctx.api)).find((x) => x._id === u._id),
      });
    },
  }),
  defineTool({
    name: "unifi_remove_dhcp_reservation", title: "Remove DHCP reservation", domain: "network", write: true,
    description: "Remove a client's fixed IP; it gets a normal DHCP address at its next renewal",
    input: { mac: clientMac },
    handler: async ({ mac }, ctx) => {
      const u = (await getKnownClients(ctx.api)).find((x) => x.mac === mac.toLowerCase());
      if (!u?.use_fixedip) throw new Error(`${mac} has no DHCP reservation`);
      return ctx.write({
        action: "remove_dhcp_reservation", target: { client: u.name || u.hostname || u.mac }, before: { fixed_ip: u.fixed_ip }, proposed: { use_fixedip: false },
        apply: () => ctx.api.put(`/rest/user/${u._id}`, { use_fixedip: false }),
        verify: async () => (await getKnownClients(ctx.api)).find((x) => x._id === u._id),
      });
    },
  }),
];
