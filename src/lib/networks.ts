export interface NetworkInput {
  name: string;
  vlan_id: number;
  purpose: "corporate" | "guest" | "vlan-only";
  subnet?: string;
  dhcp_enabled?: boolean;
  dhcp_start?: string;
  dhcp_stop?: string;
}

/** UniFi accepts VLAN IDs 2-4009; higher IDs are reserved by the gateway */
export const VLAN_MIN = 2;
export const VLAN_MAX = 4009;

export function findNetworkConflict(existing: any[], name: string, vlanId: number): any | undefined {
  return existing.find((n) => (n.vlan_enabled && Number(n.vlan) === vlanId) || n.name?.toLowerCase() === name.toLowerCase());
}

/** Build a networkconf payload. vlan-only networks are pure L2: no gateway, subnet or DHCP. */
export function buildNetworkPayload(input: NetworkInput): Record<string, unknown> {
  const vlan = Number(input.vlan_id);
  if (!Number.isInteger(vlan) || vlan < VLAN_MIN || vlan > VLAN_MAX) throw new Error(`vlan_id must be an integer ${VLAN_MIN}-${VLAN_MAX}`);
  if (input.purpose === "vlan-only") {
    if (input.subnet || input.dhcp_enabled) throw new Error("vlan-only networks have no subnet or DHCP");
    return { name: input.name, purpose: "vlan-only", vlan_enabled: true, vlan, enabled: true };
  }
  if (!input.subnet) throw new Error("subnet (gateway IP/prefix, e.g. 192.168.40.1/24) is required unless purpose=vlan-only");
  const payload: Record<string, unknown> = { name: input.name, purpose: input.purpose, networkgroup: "LAN", vlan_enabled: true, vlan, ip_subnet: input.subnet, enabled: true };
  if (input.dhcp_enabled !== undefined) payload.dhcpd_enabled = input.dhcp_enabled;
  if (input.dhcp_start) payload.dhcpd_start = input.dhcp_start;
  if (input.dhcp_stop) payload.dhcpd_stop = input.dhcp_stop;
  return payload;
}
