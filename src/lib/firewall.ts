export type PolicyAction = "ALLOW" | "BLOCK" | "REJECT";

export interface PolicyInput {
  name: string;
  action: PolicyAction;
  src_zone_id: string;
  dst_zone_id: string;
  protocol?: "all" | "tcp" | "udp" | "tcp_udp" | "icmp";
  dst_port?: string;
  src_network_ids?: string[];
  dst_network_ids?: string[];
  logging?: boolean;
  enabled?: boolean;
}

function endpoint(zone_id: string, network_ids?: string[], port?: string) {
  const e: Record<string, unknown> = { zone_id, match_opposite_ports: false, port_matching_type: "ANY", matching_target: "ANY" };
  if (network_ids?.length) { e.matching_target = "NETWORK"; e.network_ids = network_ids; e.matching_target_type = "OBJECT"; }
  if (port) { e.port_matching_type = "SPECIFIC"; e.port = port; }
  return e;
}

/** Zone-based firewall policy payload (Network 9+, v2 /firewall-policies) */
export function buildPolicyPayload(p: PolicyInput): Record<string, unknown> {
  if (p.dst_port && (!p.protocol || p.protocol === "all" || p.protocol === "icmp")) throw new Error("dst_port requires protocol tcp, udp or tcp_udp");
  return {
    name: p.name,
    enabled: p.enabled ?? true,
    action: p.action,
    protocol: p.protocol ?? "all",
    ip_version: "BOTH",
    connection_state_type: "ALL",
    connection_states: [],
    // For ALLOW, auto-create the return-traffic rule so replies aren't blocked by the reverse direction
    create_allow_respond: p.action === "ALLOW",
    logging: p.logging ?? false,
    match_ip_sec: false,
    match_opposite_protocol: false,
    icmp_typename: "ANY",
    icmp_v6_typename: "ANY",
    schedule: { mode: "ALWAYS" },
    source: endpoint(p.src_zone_id, p.src_network_ids),
    destination: endpoint(p.dst_zone_id, p.dst_network_ids, p.dst_port),
  };
}

/**
 * Effective zone-to-zone action for whole-zone traffic: the lowest-index enabled policy that matches
 * ANY source/destination in that zone pair. Narrower policies (ports, networks, IPs) are listed separately.
 */
export function zoneMatrix(zones: any[], policies: any[]) {
  const name = (id: string) => zones.find((z) => z._id === id)?.name ?? id;
  const enabled = policies.filter((p) => p.enabled !== false).sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  const broad = (p: any) => p.source?.matching_target === "ANY" && p.destination?.matching_target === "ANY" && (p.protocol ?? "all") === "all" && p.destination?.port_matching_type !== "SPECIFIC" && (p.connection_state_type ?? "ALL") === "ALL";
  const matrix: Record<string, Record<string, string>> = {};
  for (const s of zones) {
    matrix[s.name] = {};
    for (const d of zones) {
      const hit = enabled.find((p) => p.source?.zone_id === s._id && p.destination?.zone_id === d._id && broad(p));
      matrix[s.name][d.name] = hit ? `${hit.action}${hit.predefined ? "" : ` (${hit.name})`}` : "none";
    }
  }
  const narrow = enabled.filter((p) => !p.predefined && !broad(p)).map((p) => ({ name: p.name, action: p.action, from: name(p.source?.zone_id), to: name(p.destination?.zone_id), protocol: p.protocol, port: p.destination?.port, index: p.index }));
  return { matrix, narrow_policies: narrow };
}
