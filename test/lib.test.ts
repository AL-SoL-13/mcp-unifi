import { describe, expect, it } from "vitest";
import { compareVersions, ipClass, redact } from "../src/lib/format.js";
import { buildNetworkPayload, findNetworkConflict } from "../src/lib/networks.js";
import { buildPortChanges, effectiveTaggedMode, migrateOverride, usesModernPortFormat } from "../src/lib/ports.js";

describe("ipClass", () => {
  it.each([
    ["192.168.4.22", "private"], ["10.0.0.1", "private"], ["172.20.1.1", "private"],
    ["100.72.1.1", "cgnat"], ["169.254.1.1", "link-local"], ["47.150.10.2", "public"], [undefined, "none"],
  ])("%s -> %s", (ip, cls) => expect(ipClass(ip)).toBe(cls));
});

describe("compareVersions", () => {
  it("orders dotted versions", () => {
    expect(compareVersions("11.0.104", "8.0.0")).toBeGreaterThan(0);
    expect(compareVersions("7.5.187", "8.0.0")).toBeLessThan(0);
    expect(compareVersions("8.0", "8.0.0")).toBe(0);
  });
  it("gates the modern port format at Network 8", () => {
    expect(usesModernPortFormat("11.0.104")).toBe(true);
    expect(usesModernPortFormat("7.5.187")).toBe(false);
  });
});

describe("redact", () => {
  it("masks secrets deeply", () => {
    expect(redact({ name: "x", x_passphrase: "hunter22", nested: [{ password: "p" }] })).toEqual({ name: "x", x_passphrase: "***", nested: [{ password: "***" }] });
  });
});

describe("buildPortChanges", () => {
  it("WAN transit port: native VLAN, block all, PoE off (modern)", () => {
    const { changes, vlanTouched, warnings } = buildPortChanges({ network_id: "net4000", tagged_vlan_mgmt: "block_all", poe_mode: "off" }, {}, true);
    expect(changes).toEqual({ native_networkconf_id: "net4000", tagged_vlan_mgmt: "block_all", forward: "native", excluded_networkconf_ids: [], poe_mode: "off", setting_preference: "manual" });
    expect(vlanTouched).toBe(true);
    expect(warnings).toEqual([]);
  });
  it("legacy controller writes forward only", () => {
    const { changes } = buildPortChanges({ tagged_vlan_mgmt: "block_all" }, {}, false);
    expect(changes).toEqual({ forward: "native", excluded_networkconf_ids: [] });
  });
  it("exclude_add merges with existing exclusions and implies custom", () => {
    const { changes } = buildPortChanges({ exclude_add_network_ids: ["wan"] }, { excluded_networkconf_ids: ["iot"] }, true);
    expect(changes.tagged_vlan_mgmt).toBe("custom");
    expect(changes.excluded_networkconf_ids).toEqual(["iot", "wan"]);
  });
  it("rejects exclusions with a non-custom mode", () => {
    expect(() => buildPortChanges({ tagged_vlan_mgmt: "auto", excluded_network_ids: ["x"] }, {}, true)).toThrow();
  });
  it("warns when a port profile may override manual VLANs", () => {
    expect(buildPortChanges({ network_id: "n" }, { portconf_id: "p1" }, true).warnings).toHaveLength(1);
  });
  it("non-VLAN changes don't set setting_preference", () => {
    expect(buildPortChanges({ name: "Cam" }, {}, true).changes).toEqual({ name: "Cam" });
  });
});

describe("migrateOverride", () => {
  it("maps legacy forward to tagged_vlan_mgmt", () => {
    expect(migrateOverride({ port_idx: 4, forward: "customize", native_networkconf_id: "cams" })).toMatchObject({ tagged_vlan_mgmt: "custom", setting_preference: "manual", excluded_networkconf_ids: [], forward: "customize" });
    expect(migrateOverride({ port_idx: 2, forward: "all" })?.tagged_vlan_mgmt).toBe("auto");
  });
  it("leaves modern and disabled overrides alone", () => {
    expect(migrateOverride({ port_idx: 1, tagged_vlan_mgmt: "auto", forward: "all" })).toBeNull();
    expect(migrateOverride({ port_idx: 1, forward: "disabled" })).toBeNull();
  });
  it("effectiveTaggedMode reads either format", () => {
    expect(effectiveTaggedMode({ forward: "native" })).toBe("block_all");
    expect(effectiveTaggedMode({ tagged_vlan_mgmt: "custom", forward: "all" })).toBe("custom");
  });
});

describe("buildNetworkPayload", () => {
  it("vlan-only transit network has no subnet/DHCP", () => {
    expect(buildNetworkPayload({ name: "WAN-Transit", vlan_id: 4000, purpose: "vlan-only" })).toEqual({ name: "WAN-Transit", purpose: "vlan-only", vlan_enabled: true, vlan: 4000, enabled: true });
  });
  it("rejects out-of-range VLANs and missing subnets", () => {
    expect(() => buildNetworkPayload({ name: "x", vlan_id: 4090, purpose: "vlan-only" })).toThrow();
    expect(() => buildNetworkPayload({ name: "x", vlan_id: 40, purpose: "corporate" })).toThrow(/subnet/);
  });
  it("detects VLAN and name conflicts", () => {
    const nets = [{ name: "Cameras", vlan_enabled: true, vlan: 30 }, { name: "Default", vlan_enabled: false }];
    expect(findNetworkConflict(nets, "X", 30)?.name).toBe("Cameras");
    expect(findNetworkConflict(nets, "default", 4000)?.name).toBe("Default");
    expect(findNetworkConflict(nets, "WAN-Transit", 4000)).toBeUndefined();
  });
});
