import fs from "fs";
import path from "path";
import { z } from "zod";
import { config } from "../../config.js";
import { evaluateHealth, summarize } from "../../lib/health.js";
import { defineTool } from "../registry.js";

export const systemTools = [
  defineTool({
    name: "unifi_get_site_health", title: "Site health", domain: "system",
    description: "Health per subsystem (wan, lan, wlan, www, vpn): status, adopted/disconnected device counts, client counts",
    input: {},
    handler: async (_a, { api }) => api.get("/stat/health"),
  }),
  defineTool({
    name: "unifi_health_check", title: "Health check", domain: "system",
    description: "One-call pass/warn/fail checklist: internet, last speed test, device status, firmware, client addressing, DHCP guard, and Protect cameras (when installed). Run after any change.",
    input: {},
    handler: async (_a, { api }) => {
      const [health, devices, clients, networks, cameras] = await Promise.all([
        api.get<any[]>("/stat/health"), api.get<any[]>("/stat/device"), api.get<any[]>("/stat/sta"), api.get<any[]>("/rest/networkconf"),
        api.get<any[]>("/proxy/protect/api/cameras", { api: "os" }).catch(() => undefined),
      ]);
      const checks = evaluateHealth({ health: health ?? [], devices: devices ?? [], clients: clients ?? [], networks: networks ?? [], cameras });
      return { overall: summarize(checks), checks };
    },
  }),
  defineTool({
    name: "unifi_get_sysinfo", title: "Controller info", domain: "system",
    description: "UniFi Network application version, console hostname, timezone, update availability",
    input: {},
    handler: async (_a, { api }) => {
      const s = (await api.get<any[]>("/stat/sysinfo"))?.[0] ?? {};
      return { network_version: s.version, build: s.build, hostname: s.hostname, name: s.name, timezone: s.timezone, update_available: s.update_available, update_downloaded: s.update_downloaded, uptime: s.uptime, ubnt_device_type: s.ubnt_device_type, udm_version: s.udm_version, console_display_version: s.console_display_version };
    },
  }),
  defineTool({
    name: "unifi_create_backup", title: "Create backup", domain: "system", write: true,
    description: "Create a UniFi Network backup (.unf) and optionally download it locally. Do this before any significant change.",
    input: { download_path: z.string().optional().describe("Local file path for the .unf"), days: z.number().int().optional().describe("Days of stats to include: 0 = settings only (default), -1 = all") },
    handler: async ({ download_path, days }, ctx) => ctx.write({
      action: "create_backup", target: { site: config.site }, before: null, proposed: { days: days ?? 0, download_path },
      apply: async () => {
        const { api } = ctx;
        const info = (await api.post<any[]>("/cmd/backup", { cmd: "backup", days: days ?? 0 }, { timeout: 180000 }))?.[0] ?? {};
        const out: Record<string, unknown> = { controller_response: info };
        if (download_path && info.url) {
          const data = await api.get<ArrayBuffer>(info.url, { api: "network", responseType: "arraybuffer", timeout: 180000 });
          const file = path.resolve(download_path);
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(file, Buffer.from(data));
          out.saved_to = file;
          out.bytes = fs.statSync(file).size;
        }
        return out;
      },
    }),
  }),
  defineTool({
    name: "unifi_list_backups", title: "List backups", domain: "system",
    description: "Backups stored on the controller (autobackups and manual)",
    input: {},
    handler: async (_a, { api }) => api.post("/cmd/backup", { cmd: "list-backups" }),
  }),
  defineTool({
    name: "unifi_list_system_log", title: "System log", domain: "system",
    description: "Controller system log (Network 9+ replacement for events/alarms): device alerts (offline, adopted, WAN failover), client alerts, firmware updates, admin activity",
    input: {
      category: z.enum(["device-alert", "client-alert", "update-alert", "admin-activity"]).optional().describe("Default device-alert"),
      hours: z.number().optional().describe("Look back this many hours (default 24)"),
      limit: z.number().int().optional().describe("Page size (default 50)"),
    },
    handler: async ({ category, hours, limit }, { api }) => {
      const now = Date.now();
      const r = await api.post<any>(`/system-log/${category ?? "device-alert"}`, { timestampFrom: now - (hours ?? 24) * 3600_000, timestampTo: now, pageSize: limit ?? 50, pageNumber: 0 }, { api: "v2" });
      return { total: r?.total_element_count, entries: (r?.data ?? []).map((e: any) => ({ time: new Date(e.timestamp).toISOString(), key: e.key, message: e.message, ...Object.fromEntries(Object.entries(e).filter(([k]) => !["id", "timestamp", "key", "message"].includes(k))) })) };
    },
  }),
  defineTool({
    name: "unifi_get_traffic_stats", title: "Traffic report", domain: "system",
    description: "Site traffic report",
    input: { timeframe: z.enum(["5minutes", "hourly", "daily", "monthly"]).optional() },
    handler: async ({ timeframe }, { api }) => api.post(`/stat/report/${timeframe ?? "daily"}.site`, { attrs: ["bytes", "wan-tx_bytes", "wan-rx_bytes", "num_sta", "time"] }),
  }),
  defineTool({
    name: "unifi_get_dpi_stats", title: "DPI stats", domain: "system",
    description: "Deep packet inspection: traffic by application category",
    input: {},
    handler: async (_a, { api }) => api.get("/stat/sitedpi"),
  }),
  defineTool({
    name: "unifi_list_vouchers", title: "List vouchers", domain: "system",
    description: "Guest hotspot vouchers",
    input: {},
    handler: async (_a, { api }) => api.get("/stat/voucher"),
  }),
  defineTool({
    name: "unifi_create_voucher", title: "Create vouchers", domain: "system", write: true,
    description: "Create guest hotspot vouchers",
    input: { count: z.number().int().min(1), expire_minutes: z.number().int().min(1), note: z.string().optional() },
    handler: async (a, ctx) => ctx.write({ action: "create_voucher", target: { count: a.count }, before: null, proposed: a, apply: () => ctx.api.post("/cmd/hotspot", { cmd: "create-voucher", n: a.count, expire: a.expire_minutes, note: a.note ?? "" }) }),
  }),
  defineTool({
    name: "unifi_get_settings", title: "Site settings", domain: "system",
    description: "Site settings sections (key = mgmt, country, ntp, auto_speedtest, super_identity, ...). Pass key for one section.",
    input: { key: z.string().optional() },
    handler: async ({ key }, { api }) => {
      const all = (await api.get<any[]>("/rest/setting")) ?? [];
      return key ? all.filter((s) => s.key === key) : all.map((s) => s.key);
    },
  }),
  defineTool({
    name: "unifi_update_setting", title: "Update site setting", domain: "system", write: true,
    description: "Merge fields into one site settings section (see unifi_get_settings for keys and current values)",
    input: { key: z.string(), values: z.record(z.string(), z.unknown()) },
    handler: async ({ key, values }, ctx) => {
      const section = ((await ctx.api.get<any[]>("/rest/setting")) ?? []).find((s) => s.key === key);
      if (!section) throw new Error(`Setting section not found: ${key}`);
      const before = Object.fromEntries(Object.keys(values).map((k) => [k, section[k]]));
      return ctx.write({ action: "update_setting", target: { key }, before, proposed: values, apply: () => ctx.api.put(`/rest/setting/${key}/${section._id}`, { ...section, ...values }),
        verify: async () => ((await ctx.api.get<any[]>("/rest/setting")) ?? []).find((s) => s.key === key) });
    },
  }),
  defineTool({
    name: "unifi_get_audit_log", title: "MCP audit log", domain: "system",
    description: "Changes made through this MCP server (newest last), with before/after values for rollback",
    input: { limit: z.number().int().optional() },
    handler: async ({ limit }) => {
      if (!fs.existsSync(config.auditLog)) return [];
      const lines = fs.readFileSync(config.auditLog, "utf8").trim().split("\n").filter(Boolean);
      return lines.slice(-(limit ?? 50)).map((l) => JSON.parse(l));
    },
  }),
];
