#!/usr/bin/env node
// Live read-only check: calls every read-only tool that needs no arguments, over one session.
// Run after UniFi updates to catch endpoint/field drift: npm run smoke
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import path from "path";
import { fileURLToPath } from "url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const client = new Client({ name: "unifi-smoke", version: "1.0.0" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(root, "dist/index.js")], env: { ...process.env }, stderr: "ignore" }));

const { tools } = await client.listTools();
const candidates = tools.filter((t) => t.annotations?.readOnlyHint && !(t.inputSchema.required?.length));
let failed = 0;
for (const t of candidates) {
  const started = Date.now();
  const res = await client.callTool({ name: t.name, arguments: {} });
  const text = res.content?.[0]?.text ?? "";
  const ms = Date.now() - started;
  if (res.isError) {
    failed++;
    console.log(`FAIL ${t.name} (${ms}ms): ${text.slice(0, 200)}`);
    // Stop early on auth problems instead of hammering the login endpoint
    if (/Login (failed|blocked)/.test(text)) break;
  } else {
    console.log(`ok   ${t.name} (${ms}ms, ${text.length} bytes)`);
  }
}
console.log(`\n${tools.length} tools registered, ${candidates.length} read-only checked, ${failed} failed`);
await client.close();
process.exitCode = failed ? 1 : 0;
