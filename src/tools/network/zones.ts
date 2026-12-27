import { z } from "zod";
import { UnifiClient } from "../../client/unifi.js";
import { zoneMatrix } from "../../lib/firewall.js";
import { defineTool } from "../registry.js";
import { getNetworks } from "./common.js";

async function getZones(api: UnifiClient): Promise<any[]> {
  return (await api.get<any[]>("/firewall/zone", { api: "v2" })) ?? [];
}
async function getPolicies(api: UnifiClient): Promise<any[]> {
  return (await api.get<any[]>("/firewall-policies", { api: "v2" })) ?? [];
}

/** Accept networks by id or name */
async function resolveNetworks(api: UnifiClient, refs: string[]): Promise<any[]> {
  const nets = await getNetworks(api);
  return refs.map((r) => {
    const n = nets.find((x) => x._id === r || x.name?.toLowerCase() === r.toLowerCase());
    if (!n) throw new Error(`Network not found: ${r}`);
    return n;
  });
}

export const zoneTools = [
  defineTool({
    name: "unifi_get_zone_matrix", title: "Firewall zone matrix", domain: "network",
    description: "Zone-based firewall summary: zones with their networks, the effective whole-zone action for every source→destination pair, and any narrower (port/network-specific) custom policies",
    input: {},
    handler: async (_a, { api }) => {
      const [zones, policies, nets] = await Promise.all([getZones(api), getPolicies(api), getNetworks(api)]);
      const netName = (id: string) => nets.find((n) => n._id === id)?.name ?? id;
      return { zones: zones.map((z) => ({ id: z._id, name: z.name, key: z.zone_key, networks: (z.network_ids ?? []).map(netName) })), ...zoneMatrix(zones, policies), custom_policy_count: policies.filter((p) => !p.predefined).length };
    },
  }),
  defineTool({
    name: "unifi_create_firewall_zone", title: "Create firewall zone", domain: "network", write: true,
    description: "Create a custom firewall zone and move the given networks into it (out of their current zone). The controller adds default policies for the new zone; inspect with unifi_get_zone_matrix.",
    input: { name: z.string(), networks: z.array(z.string()).min(1).describe("Network names or IDs") },
    handler: async ({ name, networks }, ctx) => {
      const nets = await resolveNetworks(ctx.api, networks);
      const zones = await getZones(ctx.api);
      if (zones.some((z) => z.name.toLowerCase() === name.toLowerCase())) throw new Error(`Zone ${name} already exists`);
      const before = nets.map((n) => ({ network: n.name, zone: zones.find((z) => (z.network_ids ?? []).includes(n._id))?.name ?? "none" }));
      const payload = { name, network_ids: nets.map((n) => n._id) };
      return ctx.write({ action: "create_firewall_zone", target: { zone: name }, before, proposed: { zone: name, networks: nets.map((n) => n.name) }, apply: () => ctx.api.post("/firewall/zone", payload, { api: "v2" }) });
    },
  }),
];
