import { z } from "zod";
import { findByMac, formatBytes, formatUptime } from "../../lib/format.js";
import { defineTool } from "../registry.js";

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
];
