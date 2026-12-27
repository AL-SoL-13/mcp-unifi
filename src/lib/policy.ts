/**
 * Friendly firewall-rule spec ⇄ official integration API firewall policy (Network 9+ zone-based firewall).
 * Zones and networks are resolved to integration IDs by the caller; this module is pure.
 */

export type RuleAction = "allow" | "block" | "reject";
export type RuleProtocol = "all" | "tcp" | "udp" | "tcp_udp" | "icmp";

export interface RuleEndpoint {
  zone_id: string;
  network_ids?: string[];
  /** "10.0.0.5", "10.0.0.0/24" or "10.0.0.5-10.0.0.9" */
  ips?: string[];
  macs?: string[];
  /** "443", "8000-8100" */
  ports?: string[];
  domains?: string[];
  /** ISO country codes */
  regions?: string[];
  vpn_server_ids?: string[];
  /** Destination only: DPI application / category IDs */
  app_ids?: number[];
  app_category_ids?: number[];
  /** Match everything except the listed networks / IPs / ports */
  match_opposite?: boolean;
}

export interface RuleSchedule {
  mode: "always" | "daily" | "weekly" | "once";
  start?: string;
  stop?: string;
  days?: string[];
  date?: string;
}

export interface RuleSpec {
  name: string;
  description?: string;
  enabled?: boolean;
  action: RuleAction;
  /** ALLOW only: auto-create the mirrored return-traffic policy (default true) */
  allow_return?: boolean;
  from: RuleEndpoint;
  to: RuleEndpoint;
  protocol?: RuleProtocol;
  ip_version?: "ipv4" | "ipv6" | "both";
  connection_states?: ("new" | "established" | "related" | "invalid")[];
  logging?: boolean;
  schedule?: RuleSchedule;
}

export function parsePorts(ports: string[]): Record<string, unknown>[] {
  return ports.map((p) => {
    const m = String(p).trim().match(/^(\d{1,5})(?:-(\d{1,5}))?$/);
    if (!m) throw new Error(`Invalid port "${p}" (use 443 or 8000-8100)`);
    const [a, b] = [Number(m[1]), m[2] ? Number(m[2]) : undefined];
    if (a < 1 || a > 65535 || (b !== undefined && (b < a || b > 65535))) throw new Error(`Port out of range: ${p}`);
    return b === undefined ? { type: "PORT_NUMBER", value: a } : { type: "PORT_NUMBER_RANGE", start: a, stop: b };
  });
}

export function parseIps(ips: string[]): Record<string, unknown>[] {
  return ips.map((ip) => {
    const s = ip.trim();
    if (s.includes("/")) return { type: "SUBNET", value: s };
    if (s.includes("-")) { const [start, stop] = s.split("-").map((x) => x.trim()); return { type: "IP_ADDRESS_RANGE", start, stop }; }
    return { type: "IP_ADDRESS", value: s };
  });
}

function portFilter(e: RuleEndpoint) {
  return e.ports?.length ? { type: "PORTS", items: parsePorts(e.ports), matchOpposite: false } : undefined;
}

/** Pick the single trafficFilter type the API allows per side, plus its optional port/MAC refinements */
function trafficFilter(e: RuleEndpoint, side: "source" | "destination"): Record<string, unknown> | undefined {
  const opp = e.match_opposite ?? false;
  const kinds = [e.network_ids?.length && "networks", e.ips?.length && "ips", e.domains?.length && "domains", e.regions?.length && "regions",
    e.vpn_server_ids?.length && "vpn_servers", e.app_ids?.length && "apps", e.app_category_ids?.length && "app_categories"].filter(Boolean) as string[];
  if (kinds.length > 1) throw new Error(`${side}: pick one of networks / ips / domains / regions / vpn_servers / apps (got ${kinds.join(" + ")})`);
  if (side === "source" && (e.app_ids?.length || e.app_category_ids?.length)) throw new Error("apps can only be matched on the destination");
  const ports = portFilter(e);
  const macs = e.macs ?? [];
  // A single MAC can refine a network/IP match; several MACs need the MAC filter itself (source only)
  const macRefine = macs.length === 1 && side === "source" ? { macAddressFilter: macs[0] } : {};
  if (macs.length && side === "destination") throw new Error("MAC addresses can only be matched on the source");
  if (macs.length > 1 && kinds.length) throw new Error("source: several MACs can't be combined with networks/ips; use one MAC or MACs alone");
  const withPorts = (f: Record<string, unknown>) => (ports ? { ...f, portFilter: ports } : f);

  switch (kinds[0]) {
    case "networks": return withPorts({ type: "NETWORK", networkFilter: { networkIds: e.network_ids, matchOpposite: opp }, ...macRefine });
    case "ips": return withPorts({ type: "IP_ADDRESS", ipAddressFilter: { type: "IP_ADDRESSES", items: parseIps(e.ips!), matchOpposite: opp }, ...macRefine });
    case "domains": return withPorts({ type: "DOMAIN", domainFilter: { type: "DOMAINS", domains: e.domains } });
    case "regions": return withPorts({ type: "REGION", regionFilter: { regions: e.regions } });
    case "vpn_servers": return withPorts({ type: "VPN_SERVER", vpnServerFilter: { vpnServerIds: e.vpn_server_ids, matchOpposite: opp } });
    case "apps": return withPorts({ type: "APPLICATION", applicationFilter: { applicationIds: e.app_ids } });
    case "app_categories": return withPorts({ type: "APPLICATION_CATEGORY", applicationCategoryFilter: { applicationCategoryIds: e.app_category_ids } });
  }
  if (macs.length) return withPorts({ type: "MAC_ADDRESS", macAddressFilter: { macAddresses: macs } });
  if (ports) return { type: "PORT", portFilter: { ...ports, matchOpposite: opp } };
  return undefined;
}

function protocolScope(protocol: RuleProtocol, ipVersion: "ipv4" | "ipv6" | "both", hasPorts: boolean): Record<string, unknown> {
  const v = ({ ipv4: "IPV4", ipv6: "IPV6", both: "IPV4_AND_IPV6" } as const)[ipVersion];
  if (hasPorts && !["tcp", "udp", "tcp_udp"].includes(protocol)) throw new Error("ports need protocol tcp, udp or tcp_udp");
  switch (protocol) {
    case "all": return { ipVersion: v };
    case "tcp": case "udp": return { ipVersion: v, protocolFilter: { type: "NAMED_PROTOCOL", protocol: { name: protocol.toUpperCase() }, matchOpposite: false } };
    case "tcp_udp": return { ipVersion: v, protocolFilter: { type: "PRESET", preset: { name: "TCP_UDP" } } };
    case "icmp":
      if (v === "IPV4_AND_IPV6") throw new Error("icmp needs ip_version ipv4 (ICMPv6 is ipv6)");
      return { ipVersion: v, protocolFilter: { type: "NAMED_PROTOCOL", protocol: { name: v === "IPV4" ? "ICMP" : "ICMPV6" }, matchOpposite: false } };
  }
}

function schedule(s?: RuleSchedule): Record<string, unknown> | undefined {
  if (!s || s.mode === "always") return undefined;
  const time = s.start && s.stop ? { timeFilter: { startTime: s.start, stopTime: s.stop } } : {};
  const days = (s.days ?? []).map((d) => d.toUpperCase());
  switch (s.mode) {
    case "daily": if (!s.start || !s.stop) throw new Error("daily schedule needs start and stop (HH:MM)"); return { mode: "EVERY_DAY", ...time };
    case "weekly": if (!days.length) throw new Error("weekly schedule needs days"); return { mode: "EVERY_WEEK", repeatOnDays: days, ...time };
    case "once": if (!s.date || !s.start || !s.stop) throw new Error("once schedule needs date, start and stop"); return { mode: "ONE_TIME_ONLY", date: s.date, ...time };
  }
}

export function buildPolicy(r: RuleSpec): Record<string, unknown> {
  const action = r.action.toUpperCase();
  const hasPorts = !!(r.from.ports?.length || r.to.ports?.length);
  const body: Record<string, unknown> = {
    enabled: r.enabled ?? true,
    name: r.name,
    ...(r.description ? { description: r.description } : {}),
    action: action === "ALLOW" ? { type: "ALLOW", allowReturnTraffic: r.allow_return ?? true } : { type: action },
    source: { zoneId: r.from.zone_id, ...(trafficFilter(r.from, "source") ? { trafficFilter: trafficFilter(r.from, "source") } : {}) },
    destination: { zoneId: r.to.zone_id, ...(trafficFilter(r.to, "destination") ? { trafficFilter: trafficFilter(r.to, "destination") } : {}) },
    ipProtocolScope: protocolScope(r.protocol ?? (hasPorts ? "tcp_udp" : "all"), r.ip_version ?? "both", hasPorts),
    loggingEnabled: r.logging ?? false,
  };
  if (r.connection_states?.length) body.connectionStateFilter = r.connection_states.map((s) => s.toUpperCase());
  const sch = schedule(r.schedule);
  if (sch) body.schedule = sch;
  return body;
}

/** Writable body of a stored policy (drops read-only fields) for read-modify-write updates */
export function writableBody(p: any): Record<string, unknown> {
  const { id: _i, index: _x, metadata: _m, ...rest } = p;
  return rest;
}

/** Human-readable one-line summary of a stored policy */
export function describePolicy(p: any, zoneName: (id: string) => string, netName: (id: string) => string): Record<string, unknown> {
  const side = (s: any) => {
    const f = s?.trafficFilter;
    const parts: string[] = [zoneName(s?.zoneId)];
    if (f?.networkFilter) parts.push(`${f.networkFilter.matchOpposite ? "not " : ""}networks ${f.networkFilter.networkIds.map(netName).join(", ")}`);
    if (f?.ipAddressFilter?.items) parts.push(`${f.ipAddressFilter.matchOpposite ? "not " : ""}ips ${f.ipAddressFilter.items.map((i: any) => i.value ?? `${i.start}-${i.stop}`).join(", ")}`);
    if (f?.macAddressFilter) parts.push(`mac ${typeof f.macAddressFilter === "string" ? f.macAddressFilter : f.macAddressFilter.macAddresses.join(", ")}`);
    if (f?.domainFilter) parts.push(`domains ${f.domainFilter.domains?.join(", ")}`);
    if (f?.regionFilter) parts.push(`regions ${f.regionFilter.regions.join(", ")}`);
    if (f?.applicationFilter) parts.push(`apps ${f.applicationFilter.applicationIds.join(", ")}`);
    if (f?.applicationCategoryFilter) parts.push(`app categories ${f.applicationCategoryFilter.applicationCategoryIds.join(", ")}`);
    if (f?.portFilter?.items) parts.push(`${f.portFilter.matchOpposite ? "not " : ""}ports ${f.portFilter.items.map((i: any) => i.value ?? `${i.start}-${i.stop}`).join(", ")}`);
    return parts.join(" · ");
  };
  const pf = p.ipProtocolScope?.protocolFilter;
  const protocol = pf ? (pf.protocol?.name ?? pf.preset?.name ?? pf.protocolNumber)?.toString().toLowerCase() : "all";
  return {
    id: p.id, name: p.name, enabled: p.enabled, action: p.action?.type, from: side(p.source), to: side(p.destination),
    protocol, ip_version: p.ipProtocolScope?.ipVersion, states: p.connectionStateFilter, schedule: p.schedule?.mode,
    logging: p.loggingEnabled || undefined, index: p.index, origin: p.metadata?.origin,
  };
}
