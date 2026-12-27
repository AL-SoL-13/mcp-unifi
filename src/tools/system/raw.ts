import { z } from "zod";
import { defineTool } from "../registry.js";

export const rawTools = [
  defineTool({
    name: "unifi_api_request", title: "Raw UniFi API request", domain: "system", write: true,
    description:
      "Call any UniFi endpoint not covered by a dedicated tool. api: v1 (/proxy/network/api/s/{site}, e.g. /rest/networkconf, /stat/device, /cmd/devmgr), v2 (/proxy/network/v2/api/site/{site}), integration (/proxy/network/integration/v1), network (/proxy/network), os (console root: /api/..., /proxy/protect/api/...). GET runs immediately; other methods go through preview/confirm and the audit log. Prefer dedicated tools when one exists.",
    input: {
      method: z.enum(["GET", "POST", "PUT", "DELETE", "PATCH"]),
      path: z.string().describe("Path relative to the API base, starting with /"),
      api: z.enum(["v1", "v2", "integration", "network", "os"]).optional().describe("Default v1"),
      body: z.unknown().optional().describe("JSON request body"),
      data: z.unknown().optional().describe("Alias for body"),
      params: z.record(z.string(), z.unknown()).optional(),
    },
    handler: async ({ method, path, api, body: b, data, params }, ctx) => {
      if (!path.startsWith("/")) throw new Error("path must start with /");
      // Unknown input keys are stripped by the schema, so a misnamed body would silently send nothing
      const body = b ?? data;
      const opts = { api: api ?? "v1", params, data: body } as const;
      if (method === "GET") return ctx.api.request("GET", path, opts);
      return ctx.write({ action: `${method} ${path}`, target: { api: opts.api, path }, before: null, proposed: body ?? null, apply: () => ctx.api.request(method, path, opts) });
    },
  }),
];
