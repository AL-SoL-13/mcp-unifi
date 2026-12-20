/** Turns raw controller reads into a pass/warn/fail checklist (pure, unit-tested) */

export type CheckStatus = "pass" | "warn" | "fail";
export interface Check { area: string; status: CheckStatus; detail: string }

export interface HealthInput {
  health: any[];
  devices: any[];
  clients: any[];
  networks: any[];
  /** Protect cameras, or undefined when Protect isn't installed/reachable */
  cameras?: any[];
}

const check = (area: string, status: CheckStatus, detail: string): Check => ({ area, status, detail });

export function evaluateHealth({ health, devices, clients, networks, cameras }: HealthInput): Check[] {
  const checks: Check[] = [];
  const sub = (name: string) => health.find((h) => h.subsystem === name) ?? {};

  const wan = sub("wan"), www = sub("www");
  checks.push(wan.status === "ok"
    ? check("internet", "pass", `WAN up, public IP ${wan.wan_ip ?? "?"}`)
    : check("internet", "fail", `WAN status ${wan.status ?? "unknown"}`));
  if (www.xput_down !== undefined) {
    checks.push(check("speed", "pass", `last speed test ${Math.round(www.xput_down)} down / ${Math.round(www.xput_up)} up Mbps, ${www.latency ?? "?"} ms`));
  }

  const offline = devices.filter((d) => d.state !== 1 && d.state !== "connected");
  checks.push(offline.length
    ? check("devices", "fail", `offline: ${offline.map((d) => d.name || d.mac).join(", ")}`)
    : check("devices", "pass", `all ${devices.length} UniFi devices connected`));

  const upgradable = devices.filter((d) => d.upgradable);
  checks.push(upgradable.length
    ? check("firmware", "warn", `updates available: ${upgradable.map((d) => `${d.name || d.mac} ${d.version}→${d.upgrade_to_firmware ?? "?"}`).join(", ")}`)
    : check("firmware", "pass", "all devices on current firmware"));

  const lans = networks.filter((n) => n.purpose === "corporate" || n.purpose === "guest");
  const noIp = clients.filter((c) => !c.ip);
  checks.push(noIp.length
    ? check("clients", "warn", `${clients.length} clients; ${noIp.length} without an IP: ${noIp.map((c) => c.name || c.hostname || c.mac).join(", ")}`)
    : check("clients", "pass", `${clients.length} clients, all addressed`));

  const unguarded = lans.filter((n) => n.dhcpd_enabled && n.dhcpd_enabled !== "false" && !n.dhcpguard_enabled);
  checks.push(unguarded.length
    ? check("dhcp guard", "warn", `off on: ${unguarded.map((n) => n.name).join(", ")}`)
    : check("dhcp guard", "pass", "on for every DHCP network"));

  if (cameras) {
    const down = cameras.filter((c) => c.state !== "CONNECTED");
    const notRec = cameras.filter((c) => c.state === "CONNECTED" && c.isRecording === false);
    checks.push(down.length || notRec.length
      ? check("cameras", down.length ? "fail" : "warn", [down.length && `disconnected: ${down.map((c) => c.name).join(", ")}`, notRec.length && `not recording: ${notRec.map((c) => c.name).join(", ")}`].filter(Boolean).join("; "))
      : check("cameras", "pass", `all ${cameras.length} Protect cameras connected and recording`));
  }
  return checks;
}

export function summarize(checks: Check[]): CheckStatus {
  return checks.some((c) => c.status === "fail") ? "fail" : checks.some((c) => c.status === "warn") ? "warn" : "pass";
}
