import dotenv from "dotenv";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

// Load .env next to the package, not from the caller's cwd (MCP clients spawn us from anywhere)
const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
dotenv.config({ path: path.join(pkgRoot, ".env"), quiet: true });

const stateDir = process.env.UNIFI_STATE_DIR || path.join(os.homedir(), ".local", "state", "unifi-mcp");

export const config = {
  url: (process.env.UNIFI_URL || "https://192.168.1.1").replace(/\/$/, ""),
  username: process.env.UNIFI_USERNAME || "admin",
  password: process.env.UNIFI_PASSWORD || "",
  // Console API key (UniFi OS: Settings → Control Plane → Integrations). Required by the official
  // integration API; used for every surface when no password is set.
  apiKey: process.env.UNIFI_API_KEY || "",
  // Wait before reading a write back (controller reverts land within seconds)
  verifyDelayMs: Number(process.env.UNIFI_VERIFY_DELAY_MS ?? 3000),
  // Fail fast when the console is unreachable instead of waiting for the 30 s request timeout
  connectTimeoutMs: Number(process.env.UNIFI_CONNECT_TIMEOUT_MS ?? 4000),
  site: process.env.UNIFI_SITE || "default",
  // When true, every write tool returns a preview until called again with confirm: true
  confirmWrites: process.env.UNIFI_CONFIRM_WRITES === "true",
  // UniFi consoles ship self-signed certs; set true if yours has a trusted cert
  verifyTls: process.env.UNIFI_VERIFY_TLS === "true",
  sessionFile: path.join(os.homedir(), ".cache", "unifi-mcp", "session.json"),
  auditLog: path.join(stateDir, "audit.jsonl"),
  pkgRoot,
};
