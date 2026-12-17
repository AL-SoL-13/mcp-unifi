export const DEVICE_STATES: Record<number, string> = {
  0: "disconnected", 1: "connected", 2: "pending_adoption", 4: "upgrading", 5: "provisioning",
  6: "heartbeat_missed", 7: "adopting", 9: "adoption_error", 10: "adoption_failed", 11: "isolated",
};

export function deviceState(state: number | undefined): string {
  return state === undefined ? "unknown" : DEVICE_STATES[state] ?? `unknown(${state})`;
}

export function formatBytes(bytes: number | undefined): string {
  if (!bytes) return "0 B";
  const k = 1024, sizes = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(sizes.length - 1, Math.floor(Math.log(bytes) / Math.log(k)));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + " " + sizes[i];
}

export function formatUptime(seconds: number | undefined): string {
  if (!seconds) return "N/A";
  const d = Math.floor(seconds / 86400), h = Math.floor((seconds % 86400) / 3600), m = Math.floor((seconds % 3600) / 60);
  return `${d}d ${h}h ${m}m`;
}

/** Classify an IPv4 address: public, private (RFC1918), cgnat, link-local or none */
export function ipClass(ip: string | undefined): "public" | "private" | "cgnat" | "link-local" | "none" {
  if (!ip) return "none";
  const [a, b] = ip.split(".").map(Number);
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return "private";
  if (a === 100 && b >= 64 && b <= 127) return "cgnat";
  if (a === 169 && b === 254) return "link-local";
  return "public";
}

/** Compare dotted versions: returns <0, 0, >0 */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

const SECRET_KEY = /pass|secret|psk|x_iapp_key|token|private/i;

/** Deep-copy with secret-looking keys masked, for previews and the audit log */
export function redact<T>(value: T): T {
  if (Array.isArray(value)) return value.map(redact) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = SECRET_KEY.test(k) && v ? "***" : redact(v);
    return out as T;
  }
  return value;
}

export function findByMac<T extends { mac?: string }>(items: T[], mac: string): T | undefined {
  const m = mac.toLowerCase();
  return items.find((x) => x.mac?.toLowerCase() === m);
}
