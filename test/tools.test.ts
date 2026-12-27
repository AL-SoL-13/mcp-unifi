import os from "os";
import path from "path";
import { beforeEach, describe, expect, it } from "vitest";
import { config } from "../src/config.js";
import { findDrift } from "../src/lib/verify.js";
import { allTools } from "../src/tools/index.js";
import { makeContext } from "../src/tools/registry.js";
import { fakeClient } from "./fake-client.js";

const run = (api: any, name: string, args: Record<string, unknown>) => {
  const tool = allTools.find((t) => t.name === name);
  if (!tool) throw new Error(`no tool ${name}`);
  return tool.handler(args as any, makeContext(api, name, args)) as Promise<any>;
};

const defaultNet = () => ({ _id: "def", name: "Default", purpose: "corporate", ip_subnet: "10.113.1.1/24", dhcpd_leasetime: 86400, dhcpguard_enabled: true, dhcpd_ip_1: "10.113.1.1", attr_no_delete: true });

beforeEach(() => {
  config.confirmWrites = false;
  config.verifyDelayMs = 0;
  config.auditLog = path.join(os.tmpdir(), `unifi-mcp-test-${process.pid}.jsonl`);
});

describe("findDrift", () => {
  it("ignores extra fields and string/boolean echo", () => {
    expect(findDrift({ a: true, b: 5 }, { a: "true", b: "5", c: 1 })).toEqual({});
  });
  it("reports dropped and changed fields", () => {
    expect(findDrift({ a: true, b: [1, 2] }, { b: [1] })).toEqual({ a: { expected: true, actual: undefined }, b: { expected: [1, 2], actual: [1] } });
  });
});

describe("ctx.write", () => {
  it("returns a preview and changes nothing when confirmation is required", async () => {
    config.confirmWrites = true;
    const api = fakeClient({ networkconf: [defaultNet()] });
    const r = await run(api, "unifi_update_network", { network_id: "def", dhcp_lease_seconds: 300 });
    expect(r.preview).toBe(true);
    expect(r.proposed).toEqual({ dhcpd_leasetime: 300 });
    expect(api.calls.some((c) => c.method === "PUT")).toBe(false);
  });

  it("verifies a write the controller kept", async () => {
    const api = fakeClient({ networkconf: [defaultNet()] });
    const r = await run(api, "unifi_update_network", { network_id: "def", dhcp_lease_seconds: 300 });
    expect(r).toMatchObject({ success: true, verified: true });
  });

  it("flags a write the controller silently reverted", async () => {
    const api = fakeClient({ setting: [{ _id: "s1", key: "mdns", enabled_for_network_ids: ["def"] }] }, { revert: { setting: ["enabled_for_network_ids"] } });
    const r = await run(api, "unifi_update_setting", { key: "mdns", values: { enabled_for_network_ids: ["def", "iot"] } });
    expect(r.success).toBe(false);
    expect(r.verified).toBe(false);
    expect(r.drift.enabled_for_network_ids.actual).toEqual(["def"]);
  });
});

describe("unifi_update_network", () => {
  it("refuses a subnet change while DHCP guard is on", async () => {
    const api = fakeClient({ networkconf: [defaultNet()] });
    await expect(run(api, "unifi_update_network", { network_id: "def", subnet: "10.114.1.1/24" })).rejects.toThrow(/DHCP guard/);
  });

  it("trusts the gateway IP when enabling DHCP guard", async () => {
    const api = fakeClient({ networkconf: [{ ...defaultNet(), dhcpguard_enabled: false, dhcpd_ip_1: "" }] });
    const r = await run(api, "unifi_update_network", { network_id: "def", dhcp_guard: true });
    expect(r.applied).toEqual({ dhcpguard_enabled: true, dhcpd_ip_1: "10.113.1.1" });
  });

  it("refuses VLAN changes on protected networks", async () => {
    const api = fakeClient({ networkconf: [defaultNet()] });
    await expect(run(api, "unifi_update_network", { network_id: "def", vlan_id: 5 })).rejects.toThrow(/protected/);
  });
});

describe("DHCP reservations", () => {
  const nets = () => [defaultNet(), { _id: "iot", name: "IoT", purpose: "corporate", ip_subnet: "10.113.20.1/24" }];
  it("finds the network from the IP and verifies", async () => {
    const api = fakeClient({ networkconf: nets(), user: [{ _id: "u1", mac: "aa:bb:cc:dd:ee:ff", hostname: "nas" }], sta: [] } as any);
    const r = await run(api, "unifi_set_dhcp_reservation", { mac: "AA:BB:CC:DD:EE:FF", ip: "10.113.20.50", name: "NAS" });
    expect(r).toMatchObject({ success: true, verified: true, applied: { fixed_ip: "10.113.20.50", network_id: "iot", name: "NAS" } });
  });
  it("refuses an address outside every LAN, or one reserved for another client", async () => {
    const api = fakeClient({ networkconf: nets(), user: [{ _id: "u1", mac: "aa:aa:aa:aa:aa:aa", use_fixedip: true, fixed_ip: "10.113.1.50" }, { _id: "u2", mac: "bb:bb:bb:bb:bb:bb" }], sta: [] } as any);
    await expect(run(api, "unifi_set_dhcp_reservation", { mac: "bb:bb:bb:bb:bb:bb", ip: "192.168.1.5" })).rejects.toThrow(/not a usable address/);
    await expect(run(api, "unifi_set_dhcp_reservation", { mac: "bb:bb:bb:bb:bb:bb", ip: "10.113.1.50" })).rejects.toThrow(/already reserved/);
    await expect(run(api, "unifi_set_dhcp_reservation", { mac: "bb:bb:bb:bb:bb:bb", ip: "10.113.1.1" })).rejects.toThrow(/not a usable address/);
  });
});
