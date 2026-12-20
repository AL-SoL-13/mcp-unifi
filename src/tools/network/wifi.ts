import crypto from "crypto";
import { z } from "zod";
import { defineTool } from "../registry.js";
import { getDevice, getOne, macField, pick } from "./common.js";

const wlanId = z.string().describe("WLAN ID (from unifi_list_wlans)");
const radio = z.enum(["ng", "na", "6e"]).describe("ng = 2.4GHz, na = 5GHz, 6e = 6GHz");

async function updateRadio(ctx: any, mac: string, band: string, changes: Record<string, unknown>, action: string) {
  const d = await getDevice(ctx.api, mac);
  const table: any[] = d.radio_table ?? [];
  const existing = table.find((r) => r.radio === band);
  if (!existing) throw new Error(`Radio ${band} not found on ${d.name || mac}`);
  return ctx.write({
    action, target: { device: d.name || mac, radio: band }, before: pick(existing, Object.keys(changes)), proposed: changes,
    apply: () => ctx.api.put(`/rest/device/${d._id}`, { radio_table: table.map((r) => (r.radio === band ? { ...r, ...changes } : r)) }),
    verify: async () => ((await getDevice(ctx.api, d.mac)).radio_table ?? []).find((r: any) => r.radio === band),
  });
}

async function updateWlan(ctx: any, id: string, updates: Record<string, unknown>, action: string) {
  if (!Object.keys(updates).length) throw new Error("No WLAN settings provided to change");
  const w = await getOne(ctx.api, "wlanconf", id);
  return ctx.write({ action, target: { wlan: w.name, id }, before: pick(w, Object.keys(updates)), proposed: updates, apply: () => ctx.api.put(`/rest/wlanconf/${id}`, updates), verify: () => getOne(ctx.api, "wlanconf", id) });
}

export const wifiTools = [
  defineTool({
    name: "unifi_list_wlans", title: "List WLANs", domain: "network",
    description: "Wireless networks (SSIDs) with security, network binding and enabled state",
    input: {},
    handler: async (_a, { api }) => ((await api.get<any[]>("/rest/wlanconf")) ?? []).map((w) => ({ id: w._id, name: w.name, enabled: w.enabled, security: w.security, wpa_mode: w.wpa_mode, network_id: w.networkconf_id, hidden: w.hide_ssid, bands: w.wlan_bands })),
  }),
  defineTool({
    name: "unifi_get_wlan_config", title: "Get WLAN config", domain: "network",
    description: "Full WLAN configuration (all, or one by ID). Passphrases are included as stored.",
    input: { wlan_id: wlanId.optional() },
    handler: async ({ wlan_id }, { api }) => (wlan_id ? getOne(api, "wlanconf", wlan_id) : api.get("/rest/wlanconf")),
  }),
  defineTool({
    name: "unifi_set_wlan_enabled", title: "Enable/disable WLAN", domain: "network", write: true,
    description: "Turn an SSID on or off",
    input: { wlan_id: wlanId, enabled: z.boolean() },
    handler: async ({ wlan_id, enabled }, ctx) => updateWlan(ctx, wlan_id, { enabled }, "set_wlan_enabled"),
  }),
  defineTool({
    name: "unifi_set_wlan_password", title: "Change WLAN password", domain: "network", write: true,
    description: "Change an SSID's WPA passphrase (connected clients must rejoin)",
    input: { wlan_id: wlanId, password: z.string().min(8).max(63) },
    handler: async ({ wlan_id, password }, ctx) => updateWlan(ctx, wlan_id, { x_passphrase: password }, "set_wlan_password"),
  }),
  defineTool({
    name: "unifi_set_wlan_config", title: "Configure WLAN", domain: "network", write: true,
    description: "Advanced WLAN settings. Only provided fields change.",
    input: {
      wlan_id: wlanId,
      band_steering: z.enum(["off", "prefer_5g", "force_5g"]).optional(),
      fast_roaming: z.boolean().optional().describe("802.11r"),
      pmf_mode: z.enum(["disabled", "optional", "required"]).optional(),
      wpa_mode: z.enum(["wpa2", "wpa3"]).optional(),
      wpa3_transition: z.boolean().optional().describe("WPA2/WPA3 mixed mode"),
      dtim_mode: z.enum(["default", "custom"]).optional(), dtim_ng: z.number().optional(), dtim_na: z.number().optional(),
      minimum_data_rate_ng: z.number().optional().describe("Kbps"), minimum_data_rate_na: z.number().optional().describe("Kbps"),
      network_id: z.string().optional().describe("Network to bind the SSID to"),
      hide_ssid: z.boolean().optional(),
      bss_transition: z.boolean().optional().describe("802.11v: AP can steer clients to a better AP/band"),
      multicast_enhance: z.boolean().optional().describe("Convert multicast to unicast per client"),
    },
    handler: async (a, ctx) => {
      const u: Record<string, unknown> = {};
      if (a.band_steering !== undefined) u.bandsteering_mode = a.band_steering;
      if (a.fast_roaming !== undefined) { u.fast_roaming_enabled = a.fast_roaming; if (a.fast_roaming) u.x_iapp_key = crypto.randomBytes(16).toString("hex"); }
      if (a.pmf_mode !== undefined) u.pmf_mode = a.pmf_mode;
      if (a.wpa_mode !== undefined) u.wpa_mode = a.wpa_mode;
      if (a.wpa3_transition !== undefined) { u.wpa3_transition = a.wpa3_transition; u.wpa3_support = true; }
      if (a.dtim_mode !== undefined) u.dtim_mode = a.dtim_mode;
      if (a.dtim_ng !== undefined) u.dtim_ng = a.dtim_ng;
      if (a.dtim_na !== undefined) u.dtim_na = a.dtim_na;
      if (a.minimum_data_rate_ng !== undefined) { u.minrate_ng_enabled = true; u.minrate_ng_data_rate_kbps = a.minimum_data_rate_ng; }
      if (a.minimum_data_rate_na !== undefined) { u.minrate_na_enabled = true; u.minrate_na_data_rate_kbps = a.minimum_data_rate_na; }
      if (a.network_id !== undefined) u.networkconf_id = a.network_id;
      if (a.hide_ssid !== undefined) u.hide_ssid = a.hide_ssid;
      if (a.bss_transition !== undefined) u.bss_transition = a.bss_transition;
      if (a.multicast_enhance !== undefined) u.mcastenhance_enabled = a.multicast_enhance;
      return updateWlan(ctx, a.wlan_id, u, "set_wlan_config");
    },
  }),
  defineTool({
    name: "unifi_set_wlan_mac_filter", title: "WLAN MAC filter", domain: "network", write: true,
    description: "Configure MAC filtering on an SSID",
    input: { wlan_id: wlanId, mac_filter_enabled: z.boolean(), mac_filter_policy: z.enum(["allow", "deny"]).optional(), mac_filter_list: z.array(z.string()).optional() },
    handler: async (a, ctx) => {
      const u: Record<string, unknown> = { mac_filter_enabled: a.mac_filter_enabled };
      if (a.mac_filter_policy) u.mac_filter_policy = a.mac_filter_policy;
      else if (a.mac_filter_enabled) u.mac_filter_policy = "deny";
      if (a.mac_filter_list) u.mac_filter_list = a.mac_filter_list.map((m) => m.toLowerCase());
      return updateWlan(ctx, a.wlan_id, u, "set_wlan_mac_filter");
    },
  }),
  defineTool({
    name: "unifi_get_radio_config", title: "Get AP radios", domain: "network",
    description: "Radio settings for an AP: channel, width, TX power, min RSSI",
    input: { mac: macField },
    handler: async ({ mac }, { api }) => {
      const d = await getDevice(api, mac);
      return (d.radio_table ?? []).map((r: any) => {
        const s = (d.radio_table_stats ?? []).find((x: any) => x.radio === r.radio);
        return { radio: r.radio, channel: r.channel, current_channel: s?.channel, channel_width: r.ht, tx_power_mode: r.tx_power_mode, tx_power: r.tx_power, min_rssi_enabled: !!r.min_rssi_enabled, min_rssi: r.min_rssi, utilization: s?.cu_total, satisfaction: s?.satisfaction };
      });
    },
  }),
  defineTool({
    name: "unifi_set_radio_config", title: "Configure AP radio", domain: "network", write: true,
    description: "Set channel/width/TX power on one AP radio. Only provided fields change.",
    input: { mac: macField, radio, channel: z.union([z.number(), z.literal("auto")]).optional().describe("Channel number or auto"), channel_width: z.enum(["20", "40", "80", "160", "320"]).optional(), tx_power_mode: z.enum(["auto", "high", "medium", "low", "custom"]).optional(), tx_power: z.number().optional().describe("dBm, with tx_power_mode=custom") },
    handler: async (a, ctx) => {
      const c: Record<string, unknown> = {};
      if (a.channel !== undefined) c.channel = a.channel === 0 ? "auto" : a.channel;
      if (a.channel_width !== undefined) c.ht = Number(a.channel_width);
      if (a.tx_power_mode !== undefined) c.tx_power_mode = a.tx_power_mode;
      if (a.tx_power !== undefined) c.tx_power = a.tx_power;
      if (!Object.keys(c).length) throw new Error("No radio settings provided to change");
      return updateRadio(ctx, a.mac, a.radio, c, "set_radio_config");
    },
  }),
  defineTool({
    name: "unifi_set_min_rssi", title: "AP minimum RSSI", domain: "network", write: true,
    description: "Enable/disable the minimum RSSI threshold on an AP radio",
    input: { mac: macField, radio, enabled: z.boolean(), min_rssi: z.number().optional().describe("dBm, e.g. -75; required when enabling") },
    handler: async (a, ctx) => {
      if (a.enabled && a.min_rssi === undefined) throw new Error("min_rssi is required when enabling");
      const c: Record<string, unknown> = { min_rssi_enabled: a.enabled };
      if (a.enabled) c.min_rssi = a.min_rssi;
      return updateRadio(ctx, a.mac, a.radio, c, "set_min_rssi");
    },
  }),
];
