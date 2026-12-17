import { z } from "zod";
import { UnifiClient } from "../../client/unifi.js";
import { buildPolicyPayload, zoneMatrix } from "../../lib/firewall.js";
import { defineTool } from "../registry.js";
import { getNetworks } from "./common.js";

async function getZones(api: UnifiClient): Promise<any[]> {
  return (await api.get<any[]>("/firewall/zone", { api: "v2" })) ?? [];
}
async function getPolicies(api: UnifiClient): Promise<any[]> {
  return (await api.get<any[]>("/firewall-policies", { api: "v2" })) ?? [];
}

/** Accept a zone by id or (case-insensitive) name */
async function resolveZone(api: UnifiClient, ref: string): Promise<any> {
  const zones = await getZones(api);
  const zone = zones.find((z) => z._id === ref || z.name.toLowerCase() === ref.toLowerCase() || z.zone_key === ref.toLowerCase());
  if (!zone) throw new Error(`Zone not found: ${ref} (have: ${zones.map((z) => z.name).join(", ")})`);
  return zone;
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
  defineTool({
    name: "unifi_create_firewall_policy", title: "Create firewall policy", domain: "network", write: true,
    description: "Create a zone-based firewall policy (Network 9+). ALLOW policies auto-allow return traffic. Zones by name (Internal, External, Gateway, Vpn, Dmz, Hotspot, or custom) or ID; optionally narrow to specific networks, protocol and destination port.",
    input: {
      name: z.string(),
      action: z.enum(["ALLOW", "BLOCK", "REJECT"]),
      src_zone: z.string(), dst_zone: z.string(),
      protocol: z.enum(["all", "tcp", "udp", "tcp_udp", "icmp"]).optional(),
      dst_port: z.string().optional().describe("Port or range, e.g. 443 or 8000-8100 (needs tcp/udp)"),
      src_networks: z.array(z.string()).optional().describe("Limit source to these networks (names or IDs)"),
      dst_networks: z.array(z.string()).optional(),
      logging: z.boolean().optional(),
    },
    handler: async (a, ctx) => {
      const [src, dst] = await Promise.all([resolveZone(ctx.api, a.src_zone), resolveZone(ctx.api, a.dst_zone)]);
      const srcNets = a.src_networks ? (await resolveNetworks(ctx.api, a.src_networks)).map((n) => n._id) : undefined;
      const dstNets = a.dst_networks ? (await resolveNetworks(ctx.api, a.dst_networks)).map((n) => n._id) : undefined;
      const payload = buildPolicyPayload({ name: a.name, action: a.action, src_zone_id: src._id, dst_zone_id: dst._id, protocol: a.protocol, dst_port: a.dst_port, src_network_ids: srcNets, dst_network_ids: dstNets, logging: a.logging });
      return ctx.write({
        action: "create_firewall_policy", target: { policy: a.name, from: src.name, to: dst.name }, before: null,
        proposed: { action: a.action, from: src.name, to: dst.name, protocol: payload.protocol, dst_port: a.dst_port, src_networks: a.src_networks, dst_networks: a.dst_networks },
        apply: async () => { const r: any = await ctx.api.post("/firewall-policies", payload, { api: "v2" }); return { id: r?._id ?? r?.[0]?._id }; },
      });
    },
  }),
  defineTool({
    name: "unifi_delete_firewall_policy", title: "Delete firewall policy", domain: "network", write: true, destructive: true,
    description: "Delete a custom zone-based firewall policy (predefined policies can't be deleted)",
    input: { policy_id: z.string() },
    handler: async ({ policy_id }, ctx) => {
      const p = (await getPolicies(ctx.api)).find((x) => x._id === policy_id);
      if (!p) throw new Error(`Policy not found: ${policy_id}`);
      if (p.predefined) throw new Error("Predefined policies can't be deleted");
      return ctx.write({ action: "delete_firewall_policy", target: { policy: p.name, id: policy_id }, before: p, proposed: { delete: true }, apply: () => ctx.api.post("/firewall-policies/batch-delete", [policy_id], { api: "v2" }) });
    },
  }),
];
