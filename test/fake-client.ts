import type { UnifiClient } from "../src/client/unifi.js";

/**
 * In-memory stand-in for UnifiClient covering the v1 REST shapes the tools use.
 * `revert` lists collection/field pairs the fake controller silently drops on write,
 * mimicking Network 11's behaviour with mdns/ips.
 */
export function fakeClient(state: { networkconf?: any[]; setting?: any[]; wlanconf?: any[]; device?: any[] }, opts: { version?: string; revert?: Record<string, string[]> } = {}) {
  const calls: { method: string; path: string; data?: any }[] = [];
  const coll = (name: string) => ((state as any)[name] ??= []);
  const strip = (name: string, obj: any) => {
    for (const f of opts.revert?.[name] ?? []) delete obj[f];
    return obj;
  };

  const api = {
    calls,
    async getNetworkVersion() { return opts.version ?? "11.1.61"; },
    async get(path: string) {
      calls.push({ method: "GET", path });
      if (path === "/stat/device") return coll("device");
      if (path === "/stat/sta") return coll("sta");
      const m = path.match(/^\/rest\/(\w+)(?:\/([^/]+))?$/);
      if (!m) throw new Error(`fake: unhandled GET ${path}`);
      const rows = coll(m[1]);
      return m[2] ? rows.filter((r: any) => r._id === m[2]) : rows;
    },
    async put(path: string, data: any) {
      calls.push({ method: "PUT", path, data });
      const m = path.match(/^\/rest\/(\w+)\/(?:\w+\/)?([^/]+)$/);
      if (!m) throw new Error(`fake: unhandled PUT ${path}`);
      const rows = coll(m[1]);
      const i = rows.findIndex((r: any) => r._id === m[2]);
      if (i < 0) throw new Error(`fake: ${m[1]} ${m[2]} not found`);
      const prev = rows[i];
      const kept = strip(m[1], { ...data });
      rows[i] = { ...prev, ...kept };
      return [rows[i]];
    },
    async post(path: string, data?: any) { calls.push({ method: "POST", path, data }); return []; },
    async del(path: string) { calls.push({ method: "DELETE", path }); return []; },
  };
  return api as unknown as UnifiClient & { calls: typeof calls };
}
