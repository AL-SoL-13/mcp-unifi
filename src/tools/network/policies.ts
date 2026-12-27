import { z } from "zod";
import { UnifiClient } from "../../client/unifi.js";
import { buildPolicy, describePolicy, RuleEndpoint, RuleSpec, writableBody } from "../../lib/policy.js";
import { defineTool } from "../registry.js";
import { integrationList, integrationSite } from "./common.js";

// Zone-based firewall rules through the official integration API (needs UNIFI_API_KEY)

const endpointInput = z.object({
  zone: z.string().describe("Zone name or id: Internal, External, Gateway, Vpn, Dmz, Hotspot, or a custom zone (IoT, Cameras)"),
  networks: z.array(z.string()).optional().describe("Only these networks (names or ids)"),
  ips: z.array(z.string()).optional().describe("IPs, subnets or ranges: 10.113.1.20, 10.113.1.0/24, 10.113.1.20-10.113.1.30"),
  macs: z.array(z.string()).optional().describe("Source only: device MAC addresses"),
  ports: z.array(z.string()).optional().describe("Ports or ranges: 443, 8000-8100 (needs protocol tcp/udp/tcp_udp; defaults to tcp_udp)"),
  domains: z.array(z.string()).optional(),
  regions: z.array(z.string()).optional().describe("ISO country codes"),
  vpn_servers: z.array(z.string()).optional().describe("VPN server names or ids"),
  app_ids: z.array(z.number().int()).optional().describe("Destination only: DPI application ids"),
  app_category_ids: z.array(z.number().int()).optional().describe("Destination only: DPI category ids"),
  match_opposite: z.boolean().optional().describe("Match everything EXCEPT the listed networks/IPs/ports"),
});
type EndpointInput = z.infer<typeof endpointInput>;

const ruleFields = {
  description: z.string().optional(),
  enabled: z.boolean().optional(),
  allow_return: z.boolean().optional().describe("ALLOW only: also allow replies (default true)"),
  protocol: z.enum(["all", "tcp", "udp", "tcp_udp", "icmp"]).optional(),
  ip_version: z.enum(["ipv4", "ipv6", "both"]).optional(),
  connection_states: z.array(z.enum(["new", "established", "related", "invalid"])).optional().describe("Default: all states"),
  logging: z.boolean().optional(),
  schedule: z.object({
    mode: z.enum(["always", "daily", "weekly", "once"]),
    start: z.string().optional().describe("HH:MM"), stop: z.string().optional().describe("HH:MM"),
    days: z.array(z.enum(["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"])).optional(),
    date: z.string().optional().describe("YYYY-MM-DD"),
  }).optional(),
};

interface Lookups { site: string; zones: any[]; nets: any[]; vpns: any[] }

async function lookups(api: UnifiClient): Promise<Lookups> {
  const [site, zones, nets, vpns] = await Promise.all([integrationSite(api), integrationList(api, "/firewall/zones"), integrationList(api, "/networks"), integrationList(api, "/vpn/servers").catch(() => [])]);
  return { site, zones, nets, vpns };
}

function byRef(list: any[], ref: string, kind: string): any {
  const hit = list.find((x) => x.id === ref || x.name?.toLowerCase() === ref.toLowerCase());
  if (!hit) throw new Error(`${kind} not found: ${ref} (have: ${list.map((x) => x.name).join(", ")})`);
  return hit;
}

function resolveEndpoint(e: EndpointInput, l: Lookups): RuleEndpoint {
  return {
    zone_id: byRef(l.zones, e.zone, "Zone").id,
    network_ids: e.networks?.map((n) => byRef(l.nets, n, "Network").id),
    vpn_server_ids: e.vpn_servers?.map((v) => byRef(l.vpns, v, "VPN server").id),
    ips: e.ips, macs: e.macs?.map((m) => m.toLowerCase()), ports: e.ports, domains: e.domains, regions: e.regions,
    app_ids: e.app_ids, app_category_ids: e.app_category_ids, match_opposite: e.match_opposite,
  };
}

const describer = (l: Lookups) => (p: any) => describePolicy(p, (id) => l.zones.find((z) => z.id === id)?.name ?? id, (id) => l.nets.find((n) => n.id === id)?.name ?? id);

async function findPolicy(api: UnifiClient, l: Lookups, ref: string): Promise<any> {
  const all = await integrationList(api, "/firewall/policies");
  const matches = all.filter((p) => p.id === ref || p.name?.toLowerCase() === ref.toLowerCase());
  if (!matches.length) throw new Error(`Firewall policy not found: ${ref}`);
  if (matches.length > 1) throw new Error(`Several policies are named "${ref}"; use the id (${matches.map((m) => m.id).join(", ")})`);
  return matches[0];
}

const policyUrl = (site: string, id?: string) => `/sites/${site}/firewall/policies${id ? `/${id}` : ""}`;

export const policyTools = [
  defineTool({
    name: "unifi_list_firewall_policies", title: "List firewall rules", domain: "network",
    description: "Zone-based firewall rules in readable form (from → to, filters, protocol, schedule), in evaluation order. User-defined only unless include_system. Needs UNIFI_API_KEY.",
    input: { include_system: z.boolean().optional(), zone: z.string().optional().describe("Only rules from or to this zone") },
    handler: async ({ include_system, zone }, { api }) => {
      const l = await lookups(api);
      let all = await integrationList(api, "/firewall/policies");
      if (!include_system) all = all.filter((p) => p.metadata?.origin === "USER_DEFINED");
      if (zone) { const z = byRef(l.zones, zone, "Zone").id; all = all.filter((p) => p.source?.zoneId === z || p.destination?.zoneId === z); }
      return all.sort((a, b) => (a.index ?? 0) - (b.index ?? 0)).map(describer(l));
    },
  }),
  defineTool({
    name: "unifi_get_firewall_policy", title: "Get firewall rule", domain: "network",
    description: "One firewall rule by name or id: readable summary plus the raw policy",
    input: { policy: z.string() },
    handler: async ({ policy }, { api }) => {
      const l = await lookups(api);
      const p = await findPolicy(api, l, policy);
      return { summary: describer(l)(p), raw: p };
    },
  }),
  defineTool({
    name: "unifi_create_firewall_policy", title: "Create firewall rule", domain: "network", write: true,
    description: "Create a zone-based firewall rule. Each side has a zone plus at most one of networks / ips / domains / regions / vpn_servers / apps, optionally narrowed by ports (and on the source, MACs). Example: block IoT → Internal ips [10.113.1.20] ports [22, 445]. New rules go above the system defaults. Needs UNIFI_API_KEY.",
    input: { name: z.string().min(1), action: z.enum(["allow", "block", "reject"]), from: endpointInput, to: endpointInput, ...ruleFields },
    handler: async (a, ctx) => {
      const l = await lookups(ctx.api);
      const existing = await integrationList(ctx.api, "/firewall/policies");
      if (existing.some((p) => p.name?.toLowerCase() === a.name.toLowerCase())) throw new Error(`A rule named "${a.name}" already exists; pick another name or use unifi_update_firewall_policy`);
      const spec: RuleSpec = { ...a, from: resolveEndpoint(a.from, l), to: resolveEndpoint(a.to, l) };
      const body = buildPolicy(spec);
      let created: any;
      return ctx.write({
        action: "create_firewall_policy", target: { rule: a.name, from: a.from.zone, to: a.to.zone }, before: null, proposed: body,
        apply: async () => (created = await ctx.api.post(policyUrl(l.site), body, { api: "integration" })),
        verify: () => ctx.api.get(policyUrl(l.site, created.id), { api: "integration" }),
      });
    },
  }),
  defineTool({
    name: "unifi_update_firewall_policy", title: "Edit firewall rule", domain: "network", write: true,
    description: "Edit a firewall rule by name or id. Only the given fields change; passing from/to/schedule replaces that whole part. Use enabled: false to switch a rule off without deleting it. System-defined rules only allow logging changes. Needs UNIFI_API_KEY.",
    input: { policy: z.string().describe("Rule name or id"), name: z.string().optional().describe("New name"), action: z.enum(["allow", "block", "reject"]).optional(), from: endpointInput.optional(), to: endpointInput.optional(), ...ruleFields },
    handler: async (a, ctx) => {
      const l = await lookups(ctx.api);
      const cur = await findPolicy(ctx.api, l, a.policy);
      const url = policyUrl(l.site, cur.id);
      const origin = cur.metadata?.origin;

      if (origin !== "USER_DEFINED") {
        const keys = Object.keys(a).filter((k) => !["policy", "confirm", "logging"].includes(k) && (a as any)[k] !== undefined);
        if (keys.length) throw new Error(`"${cur.name}" is ${origin}; only logging can be changed (via PATCH). Refused: ${keys.join(", ")}`);
        if (a.logging === undefined) throw new Error("Nothing to change");
        const patch = { loggingEnabled: a.logging };
        return ctx.write({ action: "update_firewall_policy", target: { rule: cur.name }, before: { loggingEnabled: cur.loggingEnabled }, proposed: patch,
          apply: () => ctx.api.request("PATCH", url, { api: "integration", data: patch }), verify: () => ctx.api.get(url, { api: "integration" }) });
      }

      // Rebuild the changed sections through the same builder as create, then merge onto the stored body
      const body: Record<string, any> = writableBody(cur);
      const changes: Record<string, unknown> = {};
      const set = (k: string, v: unknown) => { if (v !== undefined) { body[k] = v; changes[k] = v; } };
      set("name", a.name);
      set("description", a.description);
      set("enabled", a.enabled);
      set("loggingEnabled", a.logging);
      if (a.action || a.allow_return !== undefined) {
        const act = (a.action ?? cur.action.type).toUpperCase();
        set("action", act === "ALLOW" ? { type: "ALLOW", allowReturnTraffic: a.allow_return ?? cur.action.allowReturnTraffic ?? true } : { type: act });
      }
      if (a.from || a.to || a.protocol || a.ip_version || a.schedule || a.connection_states) {
        // Build a throwaway full spec so validation (ports need tcp/udp, one filter per side, ...) applies
        const keepSide = (s: any) => ({ zone_id: s.zoneId }) as RuleEndpoint;
        const from = a.from ? resolveEndpoint(a.from, l) : keepSide(cur.source);
        const to = a.to ? resolveEndpoint(a.to, l) : keepSide(cur.destination);
        const curProto = cur.ipProtocolScope?.protocolFilter;
        const protoNow = !curProto ? "all" : curProto.preset ? "tcp_udp" : (curProto.protocol?.name ?? "").toLowerCase().replace("icmpv6", "icmp");
        const verNow = ({ IPV4: "ipv4", IPV6: "ipv6", IPV4_AND_IPV6: "both" } as any)[cur.ipProtocolScope?.ipVersion] ?? "both";
        const rebuilt = buildPolicy({ name: body.name, action: "block", from, to, protocol: (a.protocol ?? protoNow) as any, ip_version: a.ip_version ?? verNow, connection_states: a.connection_states, schedule: a.schedule });
        if (a.from) set("source", rebuilt.source);
        if (a.to) set("destination", rebuilt.destination);
        if (a.protocol || a.ip_version || a.from?.ports || a.to?.ports) set("ipProtocolScope", rebuilt.ipProtocolScope);
        if (a.connection_states) set("connectionStateFilter", rebuilt.connectionStateFilter);
        if (a.schedule) { if (rebuilt.schedule) set("schedule", rebuilt.schedule); else { delete body.schedule; changes.schedule = "always"; } }
      }
      if (!Object.keys(changes).length) throw new Error("Nothing to change");
      const before = Object.fromEntries(Object.keys(changes).map((k) => [k, k === "schedule" ? cur.schedule ?? "always" : cur[k === "loggingEnabled" ? "loggingEnabled" : k]]));
      return ctx.write({
        action: "update_firewall_policy", target: { rule: cur.name, id: cur.id }, before, proposed: changes,
        apply: () => ctx.api.put(url, body, { api: "integration" }),
        verify: () => ctx.api.get(url, { api: "integration" }),
        expected: body,
      });
    },
  }),
  defineTool({
    name: "unifi_delete_firewall_policy", title: "Delete firewall rule", domain: "network", write: true, destructive: true,
    description: "Delete a user-defined firewall rule by name or id (system rules can't be deleted; disable or re-order instead). Its derived return-traffic rule goes with it. Needs UNIFI_API_KEY.",
    input: { policy: z.string() },
    handler: async ({ policy }, ctx) => {
      const l = await lookups(ctx.api);
      const p = await findPolicy(ctx.api, l, policy);
      if (p.metadata?.origin !== "USER_DEFINED") throw new Error(`"${p.name}" is ${p.metadata?.origin} and can't be deleted`);
      return ctx.write({ action: "delete_firewall_policy", target: { rule: p.name, id: p.id }, before: describer(l)(p), proposed: { deleted: true }, apply: () => ctx.api.del(policyUrl(l.site, p.id), { api: "integration" }) });
    },
  }),
  defineTool({
    name: "unifi_move_firewall_policy", title: "Re-order firewall rule", domain: "network", write: true,
    description: "Change where a user-defined rule sits among the rules for its zone pair (first match wins). position: top, bottom, or before/after another rule (name or id). Needs UNIFI_API_KEY.",
    input: { policy: z.string(), position: z.enum(["top", "bottom", "before", "after"]), relative_to: z.string().optional().describe("Rule name or id for before/after") },
    handler: async ({ policy, position, relative_to }, ctx) => {
      const l = await lookups(ctx.api);
      const p = await findPolicy(ctx.api, l, policy);
      if (p.metadata?.origin !== "USER_DEFINED") throw new Error("Only user-defined rules can be moved");
      const params = { sourceFirewallZoneId: p.source.zoneId, destinationFirewallZoneId: p.destination.zoneId };
      const url = `/sites/${l.site}/firewall/policies/ordering`;
      const cur = await ctx.api.get(url, { api: "integration", params });
      const ordered = cur.orderedFirewallPolicyIds ?? cur;
      const before: string[] = [...(ordered.beforeSystemDefined ?? [])], after: string[] = [...(ordered.afterSystemDefined ?? [])];
      const list = before.includes(p.id) ? before : after;
      list.splice(list.indexOf(p.id), 1);
      if (position === "top") list.unshift(p.id);
      else if (position === "bottom") list.push(p.id);
      else {
        if (!relative_to) throw new Error("relative_to is required for before/after");
        const ref = await findPolicy(ctx.api, l, relative_to);
        const i = list.indexOf(ref.id);
        if (i < 0) throw new Error(`"${ref.name}" isn't in the same zone pair / section as "${p.name}"`);
        list.splice(position === "before" ? i : i + 1, 0, p.id);
      }
      const proposed = { orderedFirewallPolicyIds: { beforeSystemDefined: before, afterSystemDefined: after } };
      const names = new Map((await integrationList(ctx.api, "/firewall/policies")).map((x) => [x.id, x.name]));
      const name = (id: string) => (id === p.id ? `${p.name} ←` : names.get(id) ?? id);
      return ctx.write({
        action: "move_firewall_policy", target: { rule: p.name, position, relative_to },
        before: ordered, proposed: { order: list.map(name) },
        apply: () => ctx.api.put(url, proposed, { api: "integration", params }),
        verify: async () => { const r = await ctx.api.get(url, { api: "integration", params }); return { order: (r.orderedFirewallPolicyIds ?? r) }; },
        expected: { order: proposed.orderedFirewallPolicyIds },
      });
    },
  }),
];
