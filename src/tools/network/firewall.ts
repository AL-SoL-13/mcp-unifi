import { z } from "zod";
import { defineTool } from "../registry.js";
import { getOne, pick } from "./common.js";

const ruleset = z.enum(["WAN_IN", "WAN_OUT", "WAN_LOCAL", "LAN_IN", "LAN_OUT", "LAN_LOCAL", "GUEST_IN", "GUEST_OUT", "GUEST_LOCAL"]);
const protocol = z.enum(["all", "tcp", "udp", "tcp_udp", "icmp"]);

// Classic (pre zone-based) firewall rules: rule_index must be 2000-2999x or 4000-4999x
const RULE_INDEX_BASE = 20000;

export const firewallTools = [
  defineTool({
    name: "unifi_list_firewall_rules", title: "List firewall rules", domain: "network",
    description: "Classic firewall rules (rulesets WAN_IN, LAN_IN, ...). On zone-based firewall controllers use unifi_list_firewall_policies.",
    input: {},
    handler: async (_a, { api }) => api.get("/rest/firewallrule"),
  }),
  defineTool({
    name: "unifi_list_firewall_policies", title: "List zone firewall policies", domain: "network",
    description: "Zone-based firewall policies (Network 9+) and zones",
    input: {},
    handler: async (_a, { api }) => {
      const [policies, zones] = await Promise.all([api.get("/firewall-policies", { api: "v2" }), api.get("/firewall/zone", { api: "v2" }).catch(() => undefined)]);
      return { zones, policies };
    },
  }),
  defineTool({
    name: "unifi_list_firewall_groups", title: "List firewall groups", domain: "network",
    description: "Address/port groups referenced by firewall rules",
    input: {},
    handler: async (_a, { api }) => api.get("/rest/firewallgroup"),
  }),
  defineTool({
    name: "unifi_create_firewall_rule", title: "Create firewall rule", domain: "network", write: true,
    description: "Create a classic firewall rule appended to the end of its ruleset",
    input: {
      name: z.string(), action: z.enum(["accept", "drop", "reject"]), ruleset, protocol,
      src_address: z.string().optional(), dst_address: z.string().optional(), dst_port: z.string().optional(),
      src_network_id: z.string().optional().describe("Match a whole network as source"), dst_network_id: z.string().optional().describe("Match a whole network as destination"),
      enabled: z.boolean().optional(), logging: z.boolean().optional(),
    },
    handler: async (a, ctx) => {
      const rules = (await ctx.api.get<any[]>("/rest/firewallrule")) ?? [];
      const max = rules.filter((r) => r.ruleset === a.ruleset).reduce((m, r) => Math.max(m, r.rule_index || 0), 0);
      const payload: Record<string, unknown> = {
        name: a.name, action: a.action, ruleset: a.ruleset, rule_index: max >= RULE_INDEX_BASE ? max + 1 : RULE_INDEX_BASE,
        protocol: a.protocol, protocol_match_excepted: false, enabled: a.enabled ?? true, logging: a.logging ?? false,
        src_firewallgroup_ids: [], dst_firewallgroup_ids: [], src_mac_address: "",
        src_networkconf_type: a.src_network_id ? "NETv4" : "ADDRv4", dst_networkconf_type: a.dst_network_id ? "NETv4" : "ADDRv4",
        state_established: false, state_invalid: false, state_new: false, state_related: false, ipsec: "", setting_preference: "manual",
      };
      if (a.src_network_id) payload.src_networkconf_id = a.src_network_id;
      if (a.dst_network_id) payload.dst_networkconf_id = a.dst_network_id;
      if (a.src_address) payload.src_address = a.src_address;
      if (a.dst_address) payload.dst_address = a.dst_address;
      if (a.dst_port) payload.dst_port = a.dst_port;
      return ctx.write({ action: "create_firewall_rule", target: { rule: a.name, ruleset: a.ruleset }, before: null, proposed: payload, apply: async () => ({ rule_id: (await ctx.api.post<any[]>("/rest/firewallrule", payload))?.[0]?._id }) });
    },
  }),
  defineTool({
    name: "unifi_update_firewall_rule", title: "Update firewall rule", domain: "network", write: true,
    description: "Change fields on a classic firewall rule. Only provided fields change.",
    input: { rule_id: z.string(), name: z.string().optional(), action: z.enum(["accept", "drop", "reject"]).optional(), protocol: protocol.optional(), src_address: z.string().optional(), dst_address: z.string().optional(), dst_port: z.string().optional(), enabled: z.boolean().optional(), logging: z.boolean().optional() },
    handler: async ({ rule_id, ...a }, ctx) => {
      const rule = await getOne(ctx.api, "firewallrule", rule_id);
      const u = Object.fromEntries(Object.entries(a).filter(([k, v]) => v !== undefined && k !== "confirm"));
      if (!Object.keys(u).length) throw new Error("No firewall rule settings provided to change");
      return ctx.write({ action: "update_firewall_rule", target: { rule: rule.name, id: rule_id }, before: pick(rule, Object.keys(u)), proposed: u, apply: () => ctx.api.put(`/rest/firewallrule/${rule_id}`, { ...rule, ...u }) });
    },
  }),
  defineTool({
    name: "unifi_delete_firewall_rule", title: "Delete firewall rule", domain: "network", write: true, destructive: true,
    description: "Delete a classic firewall rule",
    input: { rule_id: z.string() },
    handler: async ({ rule_id }, ctx) => {
      const rule = await getOne(ctx.api, "firewallrule", rule_id);
      return ctx.write({ action: "delete_firewall_rule", target: { rule: rule.name, id: rule_id }, before: rule, proposed: { delete: true }, apply: () => ctx.api.del(`/rest/firewallrule/${rule_id}`) });
    },
  }),
];
