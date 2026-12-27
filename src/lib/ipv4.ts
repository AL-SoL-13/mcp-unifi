/** IPv4 helpers for gateway-style subnets ("10.113.1.1/24" = gateway IP + prefix) */

export function ipToInt(ip: string): number {
  const p = ip.split(".").map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) throw new Error(`Invalid IPv4 address: ${ip}`);
  return ((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]) >>> 0;
}

export function intToIp(n: number): string {
  return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
}

export function parseCidr(cidr: string): { gateway: string; prefix: number; network: number; broadcast: number } {
  const [gateway, p] = cidr.split("/");
  const prefix = Number(p);
  if (!Number.isInteger(prefix) || prefix < 8 || prefix > 30) throw new Error(`Invalid subnet: ${cidr}`);
  const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
  const network = (ipToInt(gateway) & mask) >>> 0;
  return { gateway, prefix, network, broadcast: (network | (~mask >>> 0)) >>> 0 };
}

/** Usable host address inside the subnet (not network, broadcast or gateway) */
export function isHostIn(ip: string, cidr: string): boolean {
  const s = parseCidr(cidr), n = ipToInt(ip);
  return n > s.network && n < s.broadcast && ip !== s.gateway;
}

/** First usable host in the subnet that isn't in `used` */
export function nextFreeIp(cidr: string, used: string[]): string {
  const s = parseCidr(cidr);
  const taken = new Set([s.gateway, ...used]);
  for (let n = s.network + 1; n < s.broadcast; n++) {
    const ip = intToIp(n);
    if (!taken.has(ip)) return ip;
  }
  throw new Error(`No free addresses left in ${cidr}`);
}
