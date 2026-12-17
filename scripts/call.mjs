#!/usr/bin/env node
// Minimal MCP stdio client: node scripts/call.mjs <tool> '<json args>'
// Use `node scripts/call.mjs --list` to list tools.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const [tool, rawArgs] = process.argv.slice(2);
if (!tool) {
  console.error("usage: call.mjs <tool|--list> ['{json args}']");
  process.exit(2);
}

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [path.join(root, "dist/index.js")],
  env: { ...process.env },
  stderr: "ignore",
});
const client = new Client({ name: "unifi-cli", version: "1.0.0" });
await client.connect(transport);
try {
  if (tool === "--list") {
    const { tools } = await client.listTools();
    for (const t of tools) console.log(`${t.name}\t${t.description}`);
  } else if (tool === "--batch") {
    // stdin: one call per line, `<tool> <json args>`; all calls share one server/session
    const lines = fs.readFileSync(0, "utf8").split("\n").map((l) => l.trim()).filter(Boolean);
    for (const line of lines) {
      const sp = line.indexOf(" ");
      const name = sp < 0 ? line : line.slice(0, sp);
      const args = sp < 0 ? {} : JSON.parse(line.slice(sp + 1));
      const res = await client.callTool({ name, arguments: args });
      console.log(`### ${line}`);
      for (const c of res.content) console.log(c.text);
      if (res.isError) process.exitCode = 1;
    }
  } else {
    const res = await client.callTool({ name: tool, arguments: rawArgs ? JSON.parse(rawArgs) : {} });
    for (const c of res.content) console.log(c.text);
    if (res.isError) process.exitCode = 1;
  }
} finally {
  await client.close();
}
