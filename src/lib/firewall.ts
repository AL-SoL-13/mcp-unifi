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
