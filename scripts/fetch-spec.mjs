#!/usr/bin/env node
// Download the console's official integration API spec to docs/integration-openapi.json.
// The spec is Ubiquiti's, so it is fetched per install and not committed: npm run fetch-spec
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { UnifiClient } from "../dist/client/unifi.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "docs", "integration-openapi.json");
const spec = await new UnifiClient().get("/proxy/network/api-docs/integration.json", { api: "os" });
fs.writeFileSync(out, JSON.stringify(spec, null, 2) + "\n");
console.log(`Wrote ${out}: ${spec.info?.title} ${spec.info?.version}, ${Object.keys(spec.paths ?? {}).length} paths`);
