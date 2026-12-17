#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import fs from "fs";
import path from "path";
import { UnifiClient } from "./client/unifi.js";
import { config } from "./config.js";
import { allTools } from "./tools/index.js";
import { confirmField, makeContext } from "./tools/registry.js";

const pkg = JSON.parse(fs.readFileSync(path.join(config.pkgRoot, "package.json"), "utf8"));
const server = new McpServer({ name: "unifi", version: pkg.version });
// One client per process; login is lazy (first tool call) and the session is cached on disk
const api = new UnifiClient();

const names = new Set<string>();
for (const tool of allTools) {
  if (names.has(tool.name)) throw new Error(`Duplicate tool name: ${tool.name}`);
  names.add(tool.name);
  const inputSchema = tool.write ? { ...tool.input, confirm: confirmField } : tool.input;
  server.registerTool(
    tool.name,
    {
      title: tool.title,
      description: tool.description,
      inputSchema,
      annotations: { readOnlyHint: !tool.write, destructiveHint: !!tool.destructive, openWorldHint: false },
    },
    async (args: Record<string, unknown>) => {
      try {
        const result = await tool.handler(args, makeContext(api, tool.name, args));
        return { content: [{ type: "text" as const, text: typeof result === "string" ? result : JSON.stringify(result, null, 2) }] };
      } catch (e: any) {
        return { content: [{ type: "text" as const, text: `Error: ${e.message}` }], isError: true };
      }
    },
  );
}

await server.connect(new StdioServerTransport());
console.error(`unifi-mcp ${pkg.version}: ${allTools.length} tools, controller ${config.url}, site ${config.site}, confirmWrites=${config.confirmWrites}`);
