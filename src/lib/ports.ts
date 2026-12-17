import { compareVersions } from "./format.js";

export type TaggedMode = "auto" | "block_all" | "custom";

/** Legacy `forward` values (pre Network 8) <-> modern `tagged_vlan_mgmt` */
export const LEGACY_TO_TAGGED: Record<string, TaggedMode | undefined> = { all: "auto", native: "block_all", customize: "custom" };
export const TAGGED_TO_LEGACY: Record<TaggedMode, string> = { auto: "all", block_all: "native", custom: "customize" };

/** Network 8.0 introduced tagged_vlan_mgmt + setting_preference on port overrides */
export function usesModernPortFormat(networkVersion: string): boolean {
  return compareVersions(networkVersion, "8.0.0") >= 0;
}

export interface PortChangeInput {
  name?: string;
  poe_mode?: string;
  port_profile_id?: string;
  network_id?: string;
  tagged_vlan_mgmt?: TaggedMode;
  excluded_network_ids?: string[];
  exclude_add_network_ids?: string[];
  speed?: number;
  full_duplex?: boolean;
  enabled?: boolean;
}

export interface PortChangePlan {
  changes: Record<string, unknown>;
  vlanTouched: boolean;
  warnings: string[];
}

/** Effective tagged mode of a port from its override/port_table entry, whichever format it uses */
export function effectiveTaggedMode(entry: any): TaggedMode | undefined {
  if (!entry) return undefined;
  if (entry.tagged_vlan_mgmt) return entry.tagged_vlan_mgmt;
  return entry.forward ? LEGACY_TO_TAGGED[entry.forward] : undefined;
}

/**
 * Build the override fields for a port change. Modern controllers get tagged_vlan_mgmt +
 * setting_preference=manual, with `forward` kept in sync because Network 10+ still reports it.
 */
export function buildPortChanges(input: PortChangeInput, current: any, modern: boolean): PortChangePlan {
  const changes: Record<string, unknown> = {};
  const warnings: string[] = [];
  if (input.name !== undefined) changes.name = input.name;
  if (input.poe_mode !== undefined) changes.poe_mode = input.poe_mode;
  if (input.port_profile_id !== undefined) changes.portconf_id = input.port_profile_id;
  if (input.network_id !== undefined) changes.native_networkconf_id = input.network_id;
  if (input.speed !== undefined) { changes.speed = input.speed; changes.autoneg = false; }
  if (input.full_duplex !== undefined) changes.full_duplex = input.full_duplex;
  if (input.enabled !== undefined) changes.port_enabled = input.enabled;

  let mode = input.tagged_vlan_mgmt;
  if (input.excluded_network_ids !== undefined || input.exclude_add_network_ids !== undefined) {
    if (mode && mode !== "custom") throw new Error("excluded network IDs require tagged_vlan_mgmt=custom");
    mode = "custom";
  }
  if (mode !== undefined) {
    if (modern) changes.tagged_vlan_mgmt = mode;
    changes.forward = TAGGED_TO_LEGACY[mode];
    if (mode === "custom") {
      const existing: string[] = current?.excluded_networkconf_ids ?? [];
      changes.excluded_networkconf_ids = input.excluded_network_ids ?? Array.from(new Set([...existing, ...(input.exclude_add_network_ids ?? [])]));
    } else {
      changes.excluded_networkconf_ids = [];
    }
  }

  const vlanTouched = changes.native_networkconf_id !== undefined || mode !== undefined;
  if (vlanTouched && modern) changes.setting_preference = "manual";
  if (vlanTouched && current?.portconf_id && input.port_profile_id === undefined) {
    warnings.push(`Port has port profile ${current.portconf_id} assigned; it may take precedence over manual VLAN settings.`);
  }
  if (mode === "custom" && Array.isArray(changes.excluded_networkconf_ids) && changes.excluded_networkconf_ids.length === 0) {
    warnings.push("custom tagged mode with no exclusions behaves like Allow All.");
  }
  return { changes, vlanTouched, warnings };
}

/** Convert a legacy-format override to the modern format, or return null if nothing to do */
export function migrateOverride(o: any): any | null {
  if (o.tagged_vlan_mgmt || !o.forward) return null;
  if (o.forward === "disabled") return null; // port-disable semantics; leave for manual review
  const mode = LEGACY_TO_TAGGED[o.forward];
  if (!mode) return null;
  return { ...o, tagged_vlan_mgmt: mode, setting_preference: o.setting_preference ?? "manual", excluded_networkconf_ids: o.excluded_networkconf_ids ?? [] };
}
