import { z } from "zod";
import { deviceState, formatUptime } from "../../lib/format.js";
import { defineTool } from "../registry.js";
import { getDevice, getDevices, macField } from "./common.js";

const deviceSummary = (d: any) => ({
  name: d.name || d.mac, mac: d.mac, type: d.type, model: d.model, ip: d.ip,
  adopted: d.adopted, state: deviceState(d.state), version: d.version,
  upgradable: d.upgradable || undefined, upgrade_to_firmware: d.upgrade_to_firmware || undefined,
  uptime: formatUptime(d.uptime), clients: d.num_sta,
  uplink: d.uplink ? { type: d.uplink.type, uplink_mac: d.uplink.uplink_mac, uplink_remote_port: d.uplink.uplink_remote_port, port_idx: d.uplink.port_idx, speed: d.uplink.speed } : undefined,
});

export const deviceTools = [
  defineTool({
    name: "unifi_list_devices", title: "List devices", domain: "network",
    description: "List UniFi devices (gateways, switches, APs) with adoption state, firmware, uplink (which device/port each hangs off) and client count",
    input: { type: z.enum(["uap", "usw", "ugw", "udm", "uxg"]).optional().describe("Filter by device type") },
    handler: async ({ type }, { api }) => (await getDevices(api)).filter((d) => !type || d.type === type).map(deviceSummary),
  }),
  defineTool({
    name: "unifi_get_device", title: "Get device", domain: "network",
    description: "Full raw controller record for one device (large: port_table, radio_table, port_overrides, wan1/wan2, lldp_table, ...)",
    input: { mac: macField },
    handler: async ({ mac }, { api }) => getDevice(api, mac),
  }),
  defineTool({
    name: "unifi_list_firmware", title: "Firmware status", domain: "network",
    description: "Firmware status for every device: current version, whether an upgrade is available and to which version",
    input: {},
    handler: async (_a, { api }) => (await getDevices(api)).map((d) => ({ name: d.name || d.mac, mac: d.mac, model: d.model, state: deviceState(d.state), version: d.version, upgradable: !!d.upgradable, upgrade_to_firmware: d.upgrade_to_firmware ?? null })),
  }),
  defineTool({
    name: "unifi_upgrade_device", title: "Upgrade device firmware", domain: "network", write: true, destructive: true,
    description: "Upgrade a device to the controller's recommended firmware (device reboots; clients behind it drop for a few minutes)",
    input: { mac: macField },
    handler: async ({ mac }, ctx) => {
      const d = await getDevice(ctx.api, mac);
      if (!d.upgradable) throw new Error(`${d.name || mac} has no upgrade available (version ${d.version})`);
      return ctx.write({ action: "upgrade_device", target: { device: d.name || mac, mac }, before: { version: d.version }, proposed: { version: d.upgrade_to_firmware }, warnings: ["Device will reboot during upgrade."], apply: () => ctx.api.post("/cmd/devmgr", { cmd: "upgrade", mac }) });
    },
  }),
  defineTool({
    name: "unifi_restart_device", title: "Restart device", domain: "network", write: true, destructive: true,
    description: "Reboot a UniFi device",
    input: { mac: macField },
    handler: async ({ mac }, ctx) => {
      const d = await getDevice(ctx.api, mac);
      return ctx.write({ action: "restart_device", target: { device: d.name || mac, mac }, before: { state: deviceState(d.state), uptime: formatUptime(d.uptime) }, proposed: { restart: true }, apply: () => ctx.api.post("/cmd/devmgr", { cmd: "restart", mac }) });
    },
  }),
  defineTool({
    name: "unifi_locate_device", title: "Locate device", domain: "network", write: true,
    description: "Blink a device's LED so it can be found physically",
    input: { mac: macField, enabled: z.boolean().describe("true to start blinking, false to stop") },
    handler: async ({ mac, enabled }, ctx) => {
      const d = await getDevice(ctx.api, mac);
      return ctx.write({ action: "locate_device", target: { device: d.name || mac, mac }, before: {}, proposed: { locate: enabled }, apply: () => ctx.api.post("/cmd/devmgr", { cmd: enabled ? "set-locate" : "unset-locate", mac }) });
    },
  }),
  defineTool({
    name: "unifi_set_device_name", title: "Rename device", domain: "network", write: true,
    description: "Set a device's name",
    input: { mac: macField, name: z.string() },
    handler: async ({ mac, name }, ctx) => {
      const d = await getDevice(ctx.api, mac);
      return ctx.write({ action: "set_device_name", target: { mac }, before: { name: d.name ?? "" }, proposed: { name }, apply: () => ctx.api.put(`/rest/device/${d._id}`, { name }) });
    },
  }),
  defineTool({
    name: "unifi_set_device_led", title: "Device LED", domain: "network", write: true,
    description: "Set LED override on a device",
    input: { mac: macField, led_override: z.enum(["on", "off", "default"]), color: z.string().optional().describe("Hex color, e.g. #0000ff (supported models only)") },
    handler: async ({ mac, led_override, color }, ctx) => {
      const d = await getDevice(ctx.api, mac);
      const updates: Record<string, unknown> = { led_override };
      if (color) updates.led_override_color = color.startsWith("#") ? color : `#${color}`;
      return ctx.write({ action: "set_device_led", target: { device: d.name || mac }, before: { led_override: d.led_override ?? "default", led_override_color: d.led_override_color }, proposed: updates, apply: () => ctx.api.put(`/rest/device/${d._id}`, updates) });
    },
  }),
];
