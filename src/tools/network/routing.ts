import { z } from "zod";
import { defineTool } from "../registry.js";
import { getOne } from "./common.js";

export const routingTools = [
  defineTool({
    name: "unifi_list_port_forwards", title: "List port forwards", domain: "network",
    description: "Port forwarding rules",
    input: {},
    handler: async (_a, { api }) => api.get("/rest/portforward"),
  }),
  defineTool({
    name: "unifi_create_port_forward", title: "Create port forward", domain: "network", write: true,
    description: "Forward an external port to an internal host",
    input: { name: z.string(), dst_port: z.string().describe("External port or range"), fwd_ip: z.string(), fwd_port: z.string(), protocol: z.enum(["tcp", "udp", "tcp_udp"]), src: z.string().optional().describe("Restrict source IP/CIDR (default any)"), enabled: z.boolean().optional() },
    handler: async (a, ctx) => {
      const payload = { name: a.name, dst_port: a.dst_port, fwd: a.fwd_ip, fwd_port: a.fwd_port, proto: a.protocol, src: a.src ?? "any", enabled: a.enabled ?? true, pfwd_interface: "wan", log: false };
      return ctx.write({ action: "create_port_forward", target: { name: a.name }, before: null, proposed: payload, apply: async () => ({ id: (await ctx.api.post<any[]>("/rest/portforward", payload))?.[0]?._id }) });
    },
  }),
  defineTool({
    name: "unifi_delete_port_forward", title: "Delete port forward", domain: "network", write: true, destructive: true,
    description: "Delete a port forwarding rule",
    input: { id: z.string() },
    handler: async ({ id }, ctx) => {
      const pf = await getOne(ctx.api, "portforward", id);
      return ctx.write({ action: "delete_port_forward", target: { name: pf.name, id }, before: pf, proposed: { delete: true }, apply: () => ctx.api.del(`/rest/portforward/${id}`) });
    },
  }),
  defineTool({
    name: "unifi_list_static_routes", title: "List static routes", domain: "network",
    description: "User-defined static routes",
    input: {},
    handler: async (_a, { api }) => api.get("/rest/routing"),
  }),
  defineTool({
    name: "unifi_create_static_route", title: "Create static route", domain: "network", write: true,
    description: "Create a static route via a next-hop IP, or blackhole a destination",
    input: { name: z.string(), network: z.string().describe("Destination CIDR"), type: z.enum(["nexthop-route", "blackhole"]), next_hop: z.string().optional(), distance: z.number().int().optional() },
    handler: async (a, ctx) => {
      if (a.type === "nexthop-route" && !a.next_hop) throw new Error("next_hop is required for nexthop-route");
      const payload: Record<string, unknown> = { name: a.name, enabled: true, type: "static-route", static_route_type: a.type, static_route_network: a.network, static_route_distance: a.distance ?? 1 };
      if (a.next_hop) payload.static_route_nexthop = a.next_hop;
      return ctx.write({ action: "create_static_route", target: { name: a.name }, before: null, proposed: payload, apply: async () => ({ id: (await ctx.api.post<any[]>("/rest/routing", payload))?.[0]?._id }) });
    },
  }),
  defineTool({
    name: "unifi_delete_static_route", title: "Delete static route", domain: "network", write: true, destructive: true,
    description: "Delete a static route",
    input: { id: z.string() },
    handler: async ({ id }, ctx) => {
      const r = await getOne(ctx.api, "routing", id);
      return ctx.write({ action: "delete_static_route", target: { name: r.name, id }, before: r, proposed: { delete: true }, apply: () => ctx.api.del(`/rest/routing/${id}`) });
    },
  }),
];
