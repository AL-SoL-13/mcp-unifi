import { z } from "zod";
import { UnifiClient } from "../../client/unifi.js";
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
