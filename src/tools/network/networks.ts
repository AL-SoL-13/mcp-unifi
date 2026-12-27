import { z } from "zod";
import { buildNetworkPayload, findNetworkConflict } from "../../lib/networks.js";
import { defineTool } from "../registry.js";
import { getNetworks, getOne, integrationList, integrationSite, pick } from "./common.js";

export const networkTools = [
  defineTool({
    name: "unifi_list_networks", title: "List networks", domain: "network",
    description: "All networks: LAN/VLAN (purpose, VLAN ID, subnet, DHCP), WAN and VPN. Use the id with port and WLAN tools.",
    input: {},
    handler: async (_a, { api }) => (await getNetworks(api)).map((n) => ({
      id: n._id, name: n.name, purpose: n.purpose, enabled: n.enabled, vlan_enabled: n.vlan_enabled, vlan: n.vlan,
      subnet: n.ip_subnet, dhcp: n.dhcpd_enabled, wan_type: n.wan_type, wan_networkgroup: n.wan_networkgroup, protected: n.attr_no_delete || undefined,
    })),
  }),
  defineTool({
    name: "unifi_get_network", title: "Get network", domain: "network",
    description: "Full controller record for one network",
    input: { network_id: z.string() },
    handler: async ({ network_id }, { api }) => getOne(api, "networkconf", network_id),
  }),
  defineTool({
    name: "unifi_create_network", title: "Create network", domain: "network", write: true,
    description: "Create a network/VLAN. purpose=vlan-only makes a pure layer-2 VLAN (no gateway/subnet/DHCP), e.g. for WAN transit. Refuses if the VLAN ID or name is taken.",
    input: {
      name: z.string(),
      vlan_id: z.number().int().describe("VLAN ID 2-4009"),
      purpose: z.enum(["corporate", "guest", "vlan-only"]),
      subnet: z.string().optional().describe("Gateway IP/prefix, e.g. 192.168.40.1/24 (not for vlan-only)"),
      dhcp_enabled: z.boolean().optional(), dhcp_start: z.string().optional(), dhcp_stop: z.string().optional(),
    },
    handler: async (args, ctx) => {
      const payload = buildNetworkPayload(args);
      const clash = findNetworkConflict(await getNetworks(ctx.api), args.name, args.vlan_id);
      if (clash) throw new Error(`Conflicts with existing network "${clash.name}" (vlan ${clash.vlan ?? "none"}, id ${clash._id})`);
      return ctx.write({
        action: "create_network", target: { network: args.name }, before: null, proposed: payload,
        apply: async () => { const r = await ctx.api.post<any[]>("/rest/networkconf", payload); return { network_id: r?.[0]?._id }; },
      });
    },
  }),
  defineTool({
    name: "unifi_update_network", title: "Update network", domain: "network", write: true,
    description: "Change fields on an existing network. Only provided fields change.",
    input: {
      network_id: z.string(), name: z.string().optional(), vlan_id: z.number().int().optional(), subnet: z.string().optional(),
      dhcp_enabled: z.boolean().optional(), dhcp_start: z.string().optional(), dhcp_stop: z.string().optional(),
      dhcp_lease_seconds: z.number().int().min(60).max(31536000).optional().describe("DHCP lease time (default 86400). Shorten (e.g. 300) before a subnet change so clients re-address quickly."),
      purpose: z.enum(["corporate", "guest", "vlan-only"]).optional(), enabled: z.boolean().optional(),
      dhcp_guard: z.boolean().optional().describe("Only allow the gateway itself to hand out DHCP on this network (blocks rogue DHCP servers)"),
    },
    handler: async (a, ctx) => {
      const net = await getOne(ctx.api, "networkconf", a.network_id);
      const updates: Record<string, unknown> = {};
      if (a.name !== undefined) updates.name = a.name;
      if (a.vlan_id !== undefined) updates.vlan = a.vlan_id;
      if (a.subnet !== undefined) updates.ip_subnet = a.subnet;
      if (a.dhcp_enabled !== undefined) updates.dhcpd_enabled = a.dhcp_enabled;
      if (a.dhcp_start !== undefined) updates.dhcpd_start = a.dhcp_start;
      if (a.dhcp_stop !== undefined) updates.dhcpd_stop = a.dhcp_stop;
      if (a.dhcp_lease_seconds !== undefined) updates.dhcpd_leasetime = a.dhcp_lease_seconds;
      if (a.purpose !== undefined) updates.purpose = a.purpose;
      if (a.enabled !== undefined) updates.enabled = a.enabled;
      if (a.dhcp_guard !== undefined) {
        updates.dhcpguard_enabled = a.dhcp_guard;
        // Trusted DHCP server = this network gateway (IP part of ip_subnet)
        if (a.dhcp_guard) updates.dhcpd_ip_1 = String(updates.ip_subnet ?? net.ip_subnet).split("/")[0];
      }
      if (!Object.keys(updates).length) throw new Error("No network settings provided to change");
      // Switches enforce DHCP guard with the trusted server IP they were last provisioned with. Moving the
      // gateway while guard is on makes them drop the new gateway DHCP offers once they lose contact.
      if (updates.ip_subnet !== undefined && net.dhcpguard_enabled && updates.ip_subnet !== net.ip_subnet) {
        throw new Error("DHCP guard is enabled on this network. Disable it first (dhcp_guard: false), let devices provision, change the subnet, then re-enable it.");
      }
      if (net.attr_no_delete && (updates.vlan !== undefined || updates.purpose !== undefined)) throw new Error(`${net.name} is a protected system network; VLAN/purpose changes refused`);
      return ctx.write({ action: "update_network", target: { network: net.name, id: net._id }, before: pick(net, Object.keys(updates)), proposed: updates, apply: () => ctx.api.put(`/rest/networkconf/${net._id}`, { ...net, ...updates }), verify: () => getOne(ctx.api, "networkconf", net._id) });
    },
  }),
  defineTool({
    name: "unifi_delete_network", title: "Delete network", domain: "network", write: true, destructive: true,
    description: "Delete a network/VLAN (refuses protected system networks)",
    input: { network_id: z.string() },
    handler: async ({ network_id }, ctx) => {
      const net = await getOne(ctx.api, "networkconf", network_id);
      if (net.attr_no_delete) throw new Error(`${net.name} is a protected system network`);
      return ctx.write({ action: "delete_network", target: { network: net.name, id: net._id }, before: pick(net, ["name", "purpose", "vlan", "ip_subnet"]), proposed: { delete: true }, apply: () => ctx.api.del(`/rest/networkconf/${net._id}`) });
    },
  }),
  defineTool({
    name: "unifi_set_network_mdns", title: "Set mDNS forwarding", domain: "network", write: true,
    description: "Turn mDNS (Bonjour/AirPlay/HomeKit discovery) forwarding on or off for one network, via the official API (needs UNIFI_API_KEY). Every other network setting is written back unchanged and checked afterwards.",
    input: { network: z.string().describe("Network name or integration id"), enabled: z.boolean() },
    handler: async ({ network, enabled }, ctx) => {
      const nets = await integrationList(ctx.api, "/networks");
      const summary = nets.find((n) => n.id === network || n.name?.toLowerCase() === network.toLowerCase());
      if (!summary) throw new Error(`Network not found: ${network} (have: ${nets.map((n) => n.name).join(", ")})`);
      const site = await integrationSite(ctx.api);
      const url = `/sites/${site}/networks/${summary.id}`;
      const current = await ctx.api.get(url, { api: "integration" });
      // PUT replaces the whole network: omitted optional features (e.g. dhcpGuarding) are switched off
      const { id: _id, metadata: _m, default: _d, ...body } = current;
      const proposed = { ...body, mdnsForwardingEnabled: enabled };
      return ctx.write({
        action: "set_network_mdns", target: { network: current.name }, before: { mdnsForwardingEnabled: current.mdnsForwardingEnabled }, proposed: { mdnsForwardingEnabled: enabled },
        apply: () => ctx.api.put(url, proposed, { api: "integration" }),
        verify: () => ctx.api.get(url, { api: "integration" }),
        expected: proposed,
      });
    },
  }),
];
