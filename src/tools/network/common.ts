import { z } from "zod";
import { UnifiClient } from "../../client/unifi.js";
import { config } from "../../config.js";
import { findByMac } from "../../lib/format.js";

export const macField = z.string().describe("Device MAC address (aa:bb:cc:dd:ee:ff)");

export async function getDevices(api: UnifiClient): Promise<any[]> {
  return (await api.get<any[]>("/stat/device")) ?? [];
}

export async function getDevice(api: UnifiClient, mac: string): Promise<any> {
  const d = findByMac(await getDevices(api), mac);
  if (!d) throw new Error(`Device not found: ${mac}`);
  return d;
}

export async function getNetworks(api: UnifiClient): Promise<any[]> {
  return (await api.get<any[]>("/rest/networkconf")) ?? [];
}

/** v1 REST GET of a single object, which comes back as a one-element array */
export async function getOne(api: UnifiClient, collection: string, id: string): Promise<any> {
  const r = await api.get<any[]>(`/rest/${collection}/${id}`);
  const obj = Array.isArray(r) ? r[0] : r;
  if (!obj) throw new Error(`${collection} not found: ${id}`);
  return obj;
}

export function pick<T extends object>(obj: T, keys: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of keys) out[k] = (obj as any)?.[k];
  return out;
}

const siteIds = new WeakMap<UnifiClient, string>();

/** Integration API site UUID for the configured site (its internalReference is the v1 site name) */
export async function integrationSite(api: UnifiClient): Promise<string> {
  const cached = siteIds.get(api);
  if (cached) return cached;
  const { data } = await api.get<{ data: any[] }>("/sites", { api: "integration" });
  const site = data.find((s) => s.internalReference === config.site) ?? (data.length === 1 ? data[0] : undefined);
  if (!site) throw new Error(`Site "${config.site}" not found in the integration API`);
  siteIds.set(api, site.id);
  return site.id;
}

/** All pages of an integration API list endpoint under the site */
export async function integrationList(api: UnifiClient, subPath: string): Promise<any[]> {
  const site = await integrationSite(api);
  const out: any[] = [];
  for (let offset = 0; ; offset += 200) {
    const page = await api.get<any>(`/sites/${site}${subPath}`, { api: "integration", params: { offset, limit: 200 } });
    out.push(...(page.data ?? []));
    if (out.length >= (page.totalCount ?? 0) || !page.data?.length) return out;
  }
}
