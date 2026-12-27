import fs from "fs";
import os from "os";
import path from "path";
import { z } from "zod";
import { intToIp, nextFreeIp, parseCidr } from "../../lib/ipv4.js";
import { buildClientConfig, generateKeypair } from "../../lib/wireguard.js";
import { defineTool } from "../registry.js";
import { getNetworks } from "./common.js";

const isWireguardServer = (n: any) => n.purpose === "remote-user-vpn" && n.vpn_type === "wireguard-server";

async function getWireguardServer(api: any, server?: string): Promise<any> {
  const servers = (await getNetworks(api)).filter(isWireguardServer);
  const s = server ? servers.find((n) => n._id === server || n.name.toLowerCase() === server.toLowerCase()) : servers.length === 1 ? servers[0] : undefined;
  if (!s) throw new Error(server ? `WireGuard server not found: ${server}` : `Specify server (one of: ${servers.map((n) => n.name).join(", ") || "none configured"})`);
  return s;
}

const usersPath = (serverId: string) => `/wireguard/${serverId}/users`;

export const vpnTools = [
  defineTool({
    name: "unifi_list_vpn_servers", title: "List VPN servers", domain: "network",
    description: "Remote-access VPN servers on the gateway (WireGuard, OpenVPN, L2TP) with subnet, port and WireGuard clients",
    input: {},
    handler: async (_a, { api }) => {
      const servers = (await getNetworks(api)).filter((n) => n.purpose === "remote-user-vpn");
      return Promise.all(servers.map(async (s) => ({
        id: s._id, name: s.name, type: s.vpn_type, enabled: s.enabled, subnet: s.ip_subnet, port: s.local_port,
        endpoint_override: s.vpn_client_configuration_remote_ip_override_enabled ? s.vpn_client_configuration_remote_ip_override : undefined,
        clients: isWireguardServer(s) ? ((await api.get(usersPath(s._id), { api: "v2" })) ?? []).map((u: any) => ({ id: u._id, name: u.name, ip: u.interface_ip })) : undefined,
      })));
    },
  }),
  defineTool({
    name: "unifi_create_wireguard_client", title: "Create WireGuard VPN client", domain: "network", write: true,
    description: "Add a device to a WireGuard VPN server. Generates the keypair locally (the private key never leaves this machine), registers the public key, and writes a ready-to-import .conf file (mode 600). Split tunnel by default: only the home networks go through the VPN.",
    input: {
      name: z.string().min(1).describe("Device name, e.g. iPhone"),
      server: z.string().optional().describe("Server name or id (optional when there is only one)"),
      ip: z.string().optional().describe("Tunnel address (default: next free in the server subnet)"),
      tunnel: z.enum(["split", "full"]).optional().describe("split (default): only home networks; full: all traffic via home"),
      endpoint: z.string().optional().describe("host:port clients connect to (default: the server's alternate address, else the WAN IP)"),
      output_dir: z.string().optional().describe("Where to write the .conf (default ~/Downloads)"),
    },
    handler: async (a, ctx) => {
      const server = await getWireguardServer(ctx.api, a.server);
      const users: any[] = (await ctx.api.get(usersPath(server._id), { api: "v2" })) ?? [];
      if (users.some((u) => u.name.toLowerCase() === a.name.toLowerCase())) throw new Error(`A client named ${a.name} already exists on ${server.name}`);
      const ip = a.ip ?? nextFreeIp(server.ip_subnet, users.map((u) => u.interface_ip));
      if (users.some((u) => u.interface_ip === ip)) throw new Error(`${ip} is already used by another client`);

      let endpoint = a.endpoint;
      if (!endpoint) {
        const host = server.vpn_client_configuration_remote_ip_override_enabled && server.vpn_client_configuration_remote_ip_override
          ? server.vpn_client_configuration_remote_ip_override
          : ((await ctx.api.get<any[]>("/stat/health")) ?? []).find((h) => h.subsystem === "wan")?.wan_ip;
        if (!host) throw new Error("Could not determine the WAN address; pass endpoint");
        endpoint = `${host}:${server.local_port ?? 51820}`;
      }
      const lans = (await getNetworks(ctx.api)).filter((n) => n.purpose === "corporate" && n.ip_subnet);
      const allowed = a.tunnel === "full" ? "full" as const
        : [...lans.map((n) => n.ip_subnet), server.ip_subnet].map((c: string) => { const s = parseCidr(c); return `${intToIp(s.network)}/${s.prefix}`; });

      const file = path.join(a.output_dir ?? path.join(os.homedir(), "Downloads"), `${server.name}-${a.name}.conf`.replace(/[^\w.-]+/g, "-"));
      if (fs.existsSync(file)) throw new Error(`${file} already exists; move it or pass output_dir`);
      const keys = generateKeypair();
      const user = { name: a.name, interface_ip: ip, public_key: keys.publicKey, allowed_ips: [] };

      return ctx.write({
        action: "create_wireguard_client", target: { server: server.name, client: a.name },
        before: null, proposed: { ...user, endpoint, tunnel: a.tunnel ?? "split", config_file: file },
        warnings: ["The private key is written only to the config file. Import it on the device, then delete the file."],
        apply: async () => {
          const [created] = await ctx.api.post(`${usersPath(server._id)}/batch`, [user], { api: "v2" });
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(file, buildClientConfig({ privateKey: keys.privateKey, address: ip, dns: parseCidr(server.ip_subnet).gateway, serverPublicKey: server.wireguard_public_key, endpoint: endpoint!, allowedIps: allowed }), { mode: 0o600 });
          return { client_id: created?._id, config_file: file };
        },
        verify: async () => ((await ctx.api.get(usersPath(server._id), { api: "v2" })) ?? []).find((u: any) => u.public_key === keys.publicKey),
        expected: user,
      });
    },
  }),
  defineTool({
    name: "unifi_delete_wireguard_client", title: "Delete WireGuard VPN client", domain: "network", write: true, destructive: true,
    description: "Revoke a WireGuard client (by name or id). The device can no longer connect.",
    input: { client: z.string().describe("Client name or id"), server: z.string().optional() },
    handler: async (a, ctx) => {
      const server = await getWireguardServer(ctx.api, a.server);
      const users: any[] = (await ctx.api.get(usersPath(server._id), { api: "v2" })) ?? [];
      const u = users.find((x) => x._id === a.client || x.name.toLowerCase() === a.client.toLowerCase());
      if (!u) throw new Error(`No client ${a.client} on ${server.name}`);
      return ctx.write({
        action: "delete_wireguard_client", target: { server: server.name, client: u.name }, before: { name: u.name, ip: u.interface_ip }, proposed: { deleted: true },
        apply: () => ctx.api.post(`${usersPath(server._id)}/batch_delete`, [u._id], { api: "v2" }),
      });
    },
  }),
];
