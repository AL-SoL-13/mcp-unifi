import { z } from "zod";
import { buildDnsPolicy, describeDnsPolicy } from "../../lib/dns.js";
import { defineTool } from "../registry.js";
import { integrationList, integrationSite } from "./common.js";

// Local DNS records live in the official integration API (needs UNIFI_API_KEY)
export const dnsTools = [
  defineTool({
    name: "unifi_list_dns_records", title: "List local DNS records", domain: "network",
    description: "Local DNS records and forward-domain rules served by the gateway (A, AAAA, CNAME, TXT, MX, SRV, FORWARD_DOMAIN). Needs UNIFI_API_KEY.",
    input: {},
    handler: async (_a, { api }) => (await integrationList(api, "/dns/policies")).map(describeDnsPolicy),
  }),
  defineTool({
    name: "unifi_create_dns_record", title: "Create local DNS record", domain: "network", write: true,
    description: "Add a local DNS record, e.g. nas.home → 10.113.1.20 (type A). FORWARD_DOMAIN sends queries for a domain to another DNS server (value = server IP). Needs UNIFI_API_KEY.",
    input: {
      type: z.enum(["A", "AAAA", "CNAME", "TXT", "MX", "SRV", "FORWARD_DOMAIN"]),
      domain: z.string().min(1).max(127).describe("Name to answer for, e.g. nas.home"),
      value: z.string().min(1).describe("A: IPv4, AAAA: IPv6, CNAME/MX/SRV: target host, TXT: text, FORWARD_DOMAIN: DNS server IP"),
      ttl_seconds: z.number().int().min(0).max(604800).optional(),
      priority: z.number().int().min(0).max(65535).optional().describe("MX/SRV"),
      port: z.number().int().min(0).max(65535).optional().describe("SRV"),
      weight: z.number().int().min(0).max(65535).optional().describe("SRV"),
      service: z.string().optional().describe("SRV, e.g. _ldap"),
      protocol: z.string().optional().describe("SRV, _tcp or _udp"),
    },
    handler: async (a, ctx) => {
      const policy = buildDnsPolicy(a);
      const existing = (await integrationList(ctx.api, "/dns/policies")).filter((p) => p.domain?.toLowerCase() === a.domain.toLowerCase() && p.type === policy.type);
      if (existing.length && a.type !== "TXT" && a.type !== "MX" && a.type !== "SRV") {
        throw new Error(`A ${a.type} record for ${a.domain} already exists (id ${existing[0].id}); delete it first`);
      }
      const site = await integrationSite(ctx.api);
      let created: any;
      return ctx.write({
        action: "create_dns_record", target: { domain: a.domain, type: a.type }, before: null, proposed: policy,
        apply: async () => (created = await ctx.api.post(`/sites/${site}/dns/policies`, policy, { api: "integration" })),
        verify: () => ctx.api.get(`/sites/${site}/dns/policies/${created.id}`, { api: "integration" }),
      });
    },
  }),
  defineTool({
    name: "unifi_delete_dns_record", title: "Delete local DNS record", domain: "network", write: true, destructive: true,
    description: "Delete a local DNS record by id (from unifi_list_dns_records). Needs UNIFI_API_KEY.",
    input: { id: z.string() },
    handler: async ({ id }, ctx) => {
      const site = await integrationSite(ctx.api);
      const rec = await ctx.api.get(`/sites/${site}/dns/policies/${id}`, { api: "integration" });
      return ctx.write({ action: "delete_dns_record", target: { id, domain: rec.domain }, before: describeDnsPolicy(rec), proposed: { deleted: true }, apply: () => ctx.api.del(`/sites/${site}/dns/policies/${id}`, { api: "integration" }) });
    },
  }),
];
