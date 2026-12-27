/** Local DNS records for the official integration API (/dns/policies) */

export type DnsRecordType = "A" | "AAAA" | "CNAME" | "TXT" | "MX" | "SRV" | "FORWARD_DOMAIN";

export interface DnsRecordInput {
  type: DnsRecordType;
  domain: string;
  /** A: IPv4, AAAA: IPv6, CNAME/MX/SRV: target host, TXT: text, FORWARD_DOMAIN: upstream DNS server IP */
  value: string;
  ttl_seconds?: number;
  priority?: number;
  port?: number;
  weight?: number;
  service?: string;
  protocol?: string;
  enabled?: boolean;
}

export function buildDnsPolicy(r: DnsRecordInput): Record<string, unknown> {
  const base = { enabled: r.enabled ?? true, domain: r.domain };
  const ttl = r.ttl_seconds ?? 3600;
  switch (r.type) {
    case "A":
      if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(r.value)) throw new Error(`A record needs an IPv4 address, got ${r.value}`);
      return { type: "A_RECORD", ...base, ipv4Address: r.value, ttlSeconds: Math.min(ttl, 86400) };
    case "AAAA":
      if (!r.value.includes(":")) throw new Error(`AAAA record needs an IPv6 address, got ${r.value}`);
      return { type: "AAAA_RECORD", ...base, ipv6Address: r.value, ttlSeconds: Math.min(ttl, 86400) };
    case "CNAME":
      return { type: "CNAME_RECORD", ...base, targetDomain: r.value, ttlSeconds: ttl };
    case "TXT":
      return { type: "TXT_RECORD", ...base, text: r.value };
    case "MX":
      return { type: "MX_RECORD", ...base, mailServerDomain: r.value, priority: r.priority ?? 10 };
    case "SRV":
      if (!r.service || !r.protocol || r.port === undefined) throw new Error("SRV record needs service (e.g. _ldap), protocol (_tcp/_udp) and port");
      return { type: "SRV_RECORD", ...base, serverDomain: r.value, service: r.service, protocol: r.protocol, port: r.port, priority: r.priority ?? 10, weight: r.weight ?? 0 };
    case "FORWARD_DOMAIN":
      return { type: "FORWARD_DOMAIN", ...base, ipAddress: r.value };
  }
}

/** One-line view of a stored policy */
export function describeDnsPolicy(p: any): Record<string, unknown> {
  const value = p.ipv4Address ?? p.ipv6Address ?? p.targetDomain ?? p.text ?? p.mailServerDomain ?? p.serverDomain ?? p.ipAddress;
  return { id: p.id, type: String(p.type).replace(/_RECORD$/, ""), domain: p.domain, value, ttl_seconds: p.ttlSeconds, enabled: p.enabled };
}
