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

import { zoneMatrix } from "../src/lib/firewall.js";

describe("firewall policies", () => {
  it("matrix picks the lowest-index broad policy", () => {
    const zones = [{ _id: "i", name: "IoT" }, { _id: "n", name: "Internal" }];
    const pol = [
      { source: { zone_id: "i", matching_target: "ANY" }, destination: { zone_id: "n", matching_target: "ANY" }, action: "ALLOW", predefined: true, index: 2147483647 },
      { source: { zone_id: "i", matching_target: "ANY" }, destination: { zone_id: "n", matching_target: "ANY" }, action: "BLOCK", name: "Block IoT", index: 10000 },
    ];
    expect(zoneMatrix(zones, pol).matrix.IoT.Internal).toBe("BLOCK (Block IoT)");
  });
});

import { evaluateHealth, summarize } from "../src/lib/health.js";

describe("evaluateHealth", () => {
  const base = {
    health: [{ subsystem: "wan", status: "ok", wan_ip: "1.2.3.4" }, { subsystem: "www", xput_down: 509, xput_up: 526, latency: 12 }],
    devices: [{ name: "UDM", state: 1 }, { name: "AP", state: 1 }],
    clients: [{ ip: "10.0.0.2" }],
    networks: [{ name: "Default", purpose: "corporate", dhcpd_enabled: true, dhcpguard_enabled: true }],
  };
  it("passes a healthy site", () => {
    expect(summarize(evaluateHealth(base))).toBe("pass");
  });
  it("fails on offline devices and disconnected cameras, warns on firmware and guard", () => {
    const checks = evaluateHealth({
      ...base,
      devices: [{ name: "UDM", state: 1 }, { name: "AP", state: 0, upgradable: true, version: "6.7", upgrade_to_firmware: "6.8" }],
      networks: [...base.networks, { name: "IoT", purpose: "corporate", dhcpd_enabled: "true" }],
      cameras: [{ name: "Dome", state: "DISCONNECTED" }],
    });
    const by = Object.fromEntries(checks.map((c) => [c.area, c.status]));
    expect(by).toMatchObject({ devices: "fail", firmware: "warn", "dhcp guard": "warn", cameras: "fail" });
    expect(summarize(checks)).toBe("fail");
  });
});

import { buildDnsPolicy, describeDnsPolicy } from "../src/lib/dns.js";
import { isHostIn, nextFreeIp, parseCidr, intToIp } from "../src/lib/ipv4.js";
import { buildClientConfig, generateKeypair } from "../src/lib/wireguard.js";

describe("ipv4", () => {
  it("parses gateway-style subnets", () => {
    const s = parseCidr("10.113.9.1/24");
    expect(intToIp(s.network)).toBe("10.113.9.0");
    expect(intToIp(s.broadcast)).toBe("10.113.9.255");
  });
  it("excludes network, broadcast and gateway", () => {
    expect(isHostIn("10.113.1.50", "10.113.1.1/24")).toBe(true);
    expect(isHostIn("10.113.1.1", "10.113.1.1/24")).toBe(false);
    expect(isHostIn("10.113.1.255", "10.113.1.1/24")).toBe(false);
    expect(isHostIn("10.113.2.5", "10.113.1.1/24")).toBe(false);
  });
  it("finds the next free address", () => {
    expect(nextFreeIp("10.113.9.1/24", ["10.113.9.2"])).toBe("10.113.9.3");
  });
});

describe("wireguard", () => {
  it("generates 32-byte base64 keys", () => {
    const k = generateKeypair();
    expect(Buffer.from(k.privateKey, "base64")).toHaveLength(32);
    expect(Buffer.from(k.publicKey, "base64")).toHaveLength(32);
  });
  it("builds a split-tunnel config", () => {
    const conf = buildClientConfig({ privateKey: "PRIV", address: "10.113.9.3", dns: "10.113.9.1", serverPublicKey: "PUB", endpoint: "1.2.3.4:51820", allowedIps: ["10.113.1.0/24", "10.113.20.0/24"] });
    expect(conf).toContain("Address = 10.113.9.3/32");
    expect(conf).toContain("AllowedIPs = 10.113.1.0/24, 10.113.20.0/24");
    expect(conf).toContain("Endpoint = 1.2.3.4:51820");
  });
});

describe("dns records", () => {
  it("maps A records to the integration shape", () => {
    expect(buildDnsPolicy({ type: "A", domain: "nas.home", value: "10.113.1.20" })).toEqual({ type: "A_RECORD", enabled: true, domain: "nas.home", ipv4Address: "10.113.1.20", ttlSeconds: 3600 });
  });
  it("validates values", () => {
    expect(() => buildDnsPolicy({ type: "A", domain: "x", value: "nas" })).toThrow();
    expect(() => buildDnsPolicy({ type: "SRV", domain: "x", value: "y" })).toThrow(/SRV/);
  });
  it("describes stored policies", () => {
    expect(describeDnsPolicy({ id: "1", type: "CNAME_RECORD", domain: "a", targetDomain: "b", enabled: true })).toMatchObject({ type: "CNAME", value: "b" });
  });
});

import { buildPolicy, describePolicy, parsePorts } from "../src/lib/policy.js";

describe("firewall rule builder", () => {
  const base = { name: "r", from: { zone_id: "iot" }, to: { zone_id: "int" } };
  it("whole-zone block", () => {
    expect(buildPolicy({ ...base, action: "block" })).toEqual({ enabled: true, name: "r", action: { type: "BLOCK" }, source: { zoneId: "iot" }, destination: { zoneId: "int" }, ipProtocolScope: { ipVersion: "IPV4_AND_IPV6" }, loggingEnabled: false });
  });
  it("allow defaults to return traffic", () => {
    expect(buildPolicy({ ...base, action: "allow" }).action).toEqual({ type: "ALLOW", allowReturnTraffic: true });
  });
  it("IPs + ports on the destination, tcp_udp by default", () => {
    const p: any = buildPolicy({ ...base, action: "block", to: { zone_id: "int", ips: ["10.113.1.20", "10.113.1.0/28", "10.113.1.40-10.113.1.45"], ports: ["22", "8000-8100"] } });
    expect(p.destination.trafficFilter).toEqual({
      type: "IP_ADDRESS",
      ipAddressFilter: { type: "IP_ADDRESSES", matchOpposite: false, items: [{ type: "IP_ADDRESS", value: "10.113.1.20" }, { type: "SUBNET", value: "10.113.1.0/28" }, { type: "IP_ADDRESS_RANGE", start: "10.113.1.40", stop: "10.113.1.45" }] },
      portFilter: { type: "PORTS", matchOpposite: false, items: [{ type: "PORT_NUMBER", value: 22 }, { type: "PORT_NUMBER_RANGE", start: 8000, stop: 8100 }] },
    });
    expect(p.ipProtocolScope.protocolFilter).toEqual({ type: "PRESET", preset: { name: "TCP_UDP" } });
  });
  it("ports only uses the PORT filter", () => {
    const p: any = buildPolicy({ ...base, action: "allow", protocol: "tcp", to: { zone_id: "int", ports: ["443"] } });
    expect(p.destination.trafficFilter.type).toBe("PORT");
    expect(p.ipProtocolScope.protocolFilter.protocol).toEqual({ name: "TCP" });
  });
  it("one MAC refines a network match; several MACs stand alone", () => {
    const one: any = buildPolicy({ ...base, action: "block", from: { zone_id: "iot", network_ids: ["n1"], macs: ["aa:bb:cc:dd:ee:ff"] } });
    expect(one.source.trafficFilter).toMatchObject({ type: "NETWORK", macAddressFilter: "aa:bb:cc:dd:ee:ff" });
    const many: any = buildPolicy({ ...base, action: "block", from: { zone_id: "iot", macs: ["a", "b"] } });
    expect(many.source.trafficFilter).toEqual({ type: "MAC_ADDRESS", macAddressFilter: { macAddresses: ["a", "b"] } });
  });
  it("schedules", () => {
    expect(buildPolicy({ ...base, action: "block", schedule: { mode: "weekly", days: ["monday", "friday"], start: "22:00", stop: "06:00" } }).schedule)
      .toEqual({ mode: "EVERY_WEEK", repeatOnDays: ["MONDAY", "FRIDAY"], timeFilter: { startTime: "22:00", stopTime: "06:00" } });
  });
  it("rejects invalid combinations", () => {
    expect(() => buildPolicy({ ...base, action: "block", to: { zone_id: "int", networks: undefined, network_ids: ["n"], ips: ["1.2.3.4"] } as any })).toThrow(/pick one/);
    expect(() => buildPolicy({ ...base, action: "block", protocol: "icmp", to: { zone_id: "int", ports: ["80"] } })).toThrow(/tcp/);
    expect(() => buildPolicy({ ...base, action: "block", to: { zone_id: "int", macs: ["a"] } })).toThrow(/source/);
    expect(() => buildPolicy({ ...base, action: "block", from: { zone_id: "iot", app_ids: [1] } })).toThrow(/destination/);
    expect(() => parsePorts(["70000"])).toThrow();
  });
  it("describes a stored policy", () => {
    const d = describePolicy({ id: "1", name: "x", enabled: true, action: { type: "BLOCK" }, source: { zoneId: "iot" }, destination: { zoneId: "int", trafficFilter: { type: "PORT", portFilter: { items: [{ value: 22 }], matchOpposite: false } } }, ipProtocolScope: { ipVersion: "IPV4", protocolFilter: { protocol: { name: "TCP" } } } }, (z) => z.toUpperCase(), (n) => n);
    expect(d).toMatchObject({ action: "BLOCK", from: "IOT", to: "INT · ports 22", protocol: "tcp" });
  });
});
