import { z } from "zod";
import { deviceState } from "../../lib/format.js";
import { buildPortChanges, effectiveTaggedMode, migrateOverride, usesModernPortFormat } from "../../lib/ports.js";
import { defineTool } from "../registry.js";
import { getDevice, getDevices, getNetworks, macField } from "./common.js";

const portIdx = z.number().int().min(1).describe("Port number (1-based)");

export const portTools = [
  defineTool({
    name: "unifi_list_port_profiles", title: "List port profiles", domain: "network",
    description: "Switch port profiles (portconf)",
    input: {},
    handler: async (_a, { api }) => api.get("/rest/portconf"),
  }),
  defineTool({
    name: "unifi_get_switch_ports", title: "Raw port table", domain: "network",
    description: "Raw port_table and port_overrides for a switch or gateway",
    input: { mac: macField },
    handler: async ({ mac }, { api }) => {
      const d = await getDevice(api, mac);
      return { port_table: d.port_table, port_overrides: d.port_overrides };
    },
  }),
  defineTool({
    name: "unifi_get_port_summary", title: "Port summary", domain: "network",
    description: "Compact per-port view: link/speed, PoE, native network name, tagged VLAN mode (normalized across legacy/modern formats), excluded networks, profile, LLDP neighbor, uplink flag, and the UniFi devices/clients on each port",
    input: { mac: macField },
    handler: async ({ mac }, { api }) => {
      const [devices, nets, clients, profiles] = await Promise.all([getDevices(api), getNetworks(api), api.get<any[]>("/stat/sta"), api.get<any[]>("/rest/portconf")]);
      const device = devices.find((d) => d.mac.toLowerCase() === mac.toLowerCase());
      if (!device) throw new Error(`Device not found: ${mac}`);
      const netName = (id?: string) => (id ? nets.find((n) => n._id === id)?.name ?? id : undefined);
      const profName = (id?: string) => (id ? profiles?.find((p) => p._id === id)?.name ?? id : undefined);
      const m = device.mac.toLowerCase();
      const ports = (device.port_table ?? []).map((p: any) => {
        const o = (device.port_overrides ?? []).find((x: any) => Number(x.port_idx) === Number(p.port_idx));
        const eff = { ...p, ...(o ?? {}) };
        return {
          port: p.port_idx, name: eff.name, up: p.up, speed: p.speed || undefined, is_uplink: p.is_uplink || undefined,
          poe_mode: eff.poe_mode, poe_power: p.poe_power && Number(p.poe_power) > 0 ? p.poe_power : undefined,
          profile: profName(eff.portconf_id),
          native_network: netName(eff.native_networkconf_id),
          tagged: effectiveTaggedMode(eff),
          excluded_networks: (eff.excluded_networkconf_ids ?? []).map(netName),
          format: o ? (o.tagged_vlan_mgmt ? "modern" : o.forward ? "legacy" : "other") : "default",
          lldp: (device.lldp_table ?? []).filter((l: any) => Number(l.local_port_idx) === Number(p.port_idx)).map((l: any) => l.system_name || l.chassis_id),
          unifi_devices: devices.filter((d) => d.uplink?.uplink_mac?.toLowerCase() === m && Number(d.uplink?.uplink_remote_port) === Number(p.port_idx)).map((d) => `${d.name || d.model} (${d.mac})`),
          clients: (clients ?? []).filter((c) => c.sw_mac?.toLowerCase() === m && Number(c.sw_port) === Number(p.port_idx)).map((c) => `${c.name || c.hostname || c.mac} ${c.ip ?? ""}`.trim()),
        };
      });
      return { device: device.name || device.mac, mac: device.mac, model: device.model, state: deviceState(device.state), ports };
    },
  }),
  defineTool({
    name: "unifi_set_port_config", title: "Configure switch port", domain: "network", write: true,
    description: "Configure a switch port override: native network, tagged VLANs (auto=Allow All, block_all=native only, custom=Allow All except excluded), PoE, name, speed, enable. Writes the format the controller version expects. Refuses to change VLANs on a device's own uplink unless allow_uplink.",
    input: {
      mac: macField, port_idx: portIdx,
      name: z.string().optional(),
      poe_mode: z.enum(["auto", "off", "pasv24", "passthrough"]).optional(),
      port_profile_id: z.string().optional().describe("Port profile (portconf) ID"),
      network_id: z.string().optional().describe("Native network ID"),
      tagged_vlan_mgmt: z.enum(["auto", "block_all", "custom"]).optional(),
      excluded_network_ids: z.array(z.string()).optional().describe("Replace exclusion list (implies custom)"),
      exclude_add_network_ids: z.array(z.string()).optional().describe("Add to existing exclusions (implies custom)"),
      speed: z.union([z.literal(10), z.literal(100), z.literal(1000), z.literal(2500), z.literal(10000)]).optional().describe("Force speed (disables autoneg)"),
      full_duplex: z.boolean().optional(),
      enabled: z.boolean().optional(),
      allow_uplink: z.boolean().optional().describe("Required to change VLANs on, or disable, the device's own uplink port"),
    },
    handler: async (a, ctx) => {
      const device = await getDevice(ctx.api, a.mac);
      const overrides: any[] = device.port_overrides ?? [];
      const existing = overrides.find((p) => Number(p.port_idx) === a.port_idx);
      const portInfo = (device.port_table ?? []).find((p: any) => Number(p.port_idx) === a.port_idx);
      if (!portInfo && !existing) throw new Error(`Port ${a.port_idx} not found on ${device.name || a.mac}`);

      const modern = usesModernPortFormat(await ctx.api.getNetworkVersion());
      const current = { ...(portInfo ?? {}), ...(existing ?? {}) };
      const { changes, vlanTouched, warnings } = buildPortChanges(a, current, modern);
      if (!Object.keys(changes).length) throw new Error("No port settings provided to change");
      if (portInfo?.is_uplink && (vlanTouched || changes.port_enabled === false) && !a.allow_uplink) {
        throw new Error(`Port ${a.port_idx} is ${device.name}'s uplink. Refusing VLAN/enable change without allow_uplink: true`);
      }

      const before: Record<string, unknown> = {};
      for (const k of Object.keys(changes)) before[k] = current[k];
      // Upgrade a legacy override to the modern format while we're rewriting it
      const base = existing ? (modern ? migrateOverride(existing) ?? existing : existing) : { port_idx: a.port_idx };
      const updated = existing
        ? overrides.map((p) => (Number(p.port_idx) === a.port_idx ? { ...base, ...changes } : p))
        : [...overrides, { ...base, ...changes }];

      return ctx.write({
        action: "set_port_config", target: { device: device.name || a.mac, mac: device.mac, port: a.port_idx }, before, proposed: changes, warnings,
        apply: async () => {
          await ctx.api.put(`/rest/device/${device._id}`, { port_overrides: updated });
          const after = await getDevice(ctx.api, a.mac);
          return { resulting_override: (after.port_overrides ?? []).find((p: any) => Number(p.port_idx) === a.port_idx) };
        },
      });
    },
  }),
  defineTool({
    name: "unifi_migrate_port_overrides", title: "Migrate port override format", domain: "network", write: true,
    description: "Convert a device's legacy port overrides (forward=all/native/customize) to the modern format (tagged_vlan_mgmt + setting_preference) with identical behavior. No-op on controllers older than Network 8.",
    input: { mac: macField },
    handler: async ({ mac }, ctx) => {
      if (!usesModernPortFormat(await ctx.api.getNetworkVersion())) throw new Error("Controller predates Network 8; legacy format is correct here");
      const device = await getDevice(ctx.api, mac);
      const overrides: any[] = device.port_overrides ?? [];
      const migrated = overrides.map((o) => migrateOverride(o) ?? o);
      const changed = overrides.filter((o) => migrateOverride(o));
      if (!changed.length) return { device: device.name, message: "All overrides already in modern format" };
      return ctx.write({
        action: "migrate_port_overrides", target: { device: device.name || mac, mac: device.mac },
        before: changed.map((o) => ({ port: o.port_idx, name: o.name, forward: o.forward })),
        proposed: changed.map((o) => ({ port: o.port_idx, tagged_vlan_mgmt: migrateOverride(o).tagged_vlan_mgmt, setting_preference: migrateOverride(o).setting_preference })),
        warnings: device.state !== 1 ? [`${device.name} is ${deviceState(device.state)}; it will pick up the change when it reconnects.`] : undefined,
        apply: () => ctx.api.put(`/rest/device/${device._id}`, { port_overrides: migrated }),
      });
    },
  }),
  defineTool({
    name: "unifi_power_cycle_port", title: "PoE power-cycle port", domain: "network", write: true, destructive: true,
    description: "Cut and restore PoE power on a switch port (reboots the powered device, e.g. a camera or AP)",
    input: { mac: macField, port_idx: portIdx },
    handler: async ({ mac, port_idx }, ctx) => {
      const d = await getDevice(ctx.api, mac);
      const p = (d.port_table ?? []).find((x: any) => Number(x.port_idx) === port_idx);
      if (!p?.port_poe) throw new Error(`Port ${port_idx} on ${d.name} is not a PoE port`);
      return ctx.write({ action: "power_cycle_port", target: { device: d.name, port: port_idx }, before: { poe_power: p.poe_power }, proposed: { power_cycle: true }, apply: () => ctx.api.post("/cmd/devmgr", { cmd: "power-cycle", mac: d.mac, port_idx }) });
    },
  }),
];
