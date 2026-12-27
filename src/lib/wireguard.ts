import crypto from "crypto";

/** WireGuard keys are raw 32-byte X25519 keys, base64-encoded */
export function generateKeypair(): { privateKey: string; publicKey: string } {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("x25519");
  const b64 = (jwkField: string | undefined) => Buffer.from(jwkField!, "base64url").toString("base64");
  return { privateKey: b64(privateKey.export({ format: "jwk" }).d), publicKey: b64(publicKey.export({ format: "jwk" }).x) };
}

export interface ClientConfigInput {
  privateKey: string;
  address: string;
  dns?: string;
  serverPublicKey: string;
  endpoint: string;
  /** "full" routes everything through home; otherwise the given CIDRs (split tunnel) */
  allowedIps: string[] | "full";
}

export function buildClientConfig(c: ClientConfigInput): string {
  const allowed = c.allowedIps === "full" ? "0.0.0.0/0" : c.allowedIps.join(", ");
  return [
    "[Interface]",
    `PrivateKey = ${c.privateKey}`,
    `Address = ${c.address}/32`,
    ...(c.dns ? [`DNS = ${c.dns}`] : []),
    "",
    "[Peer]",
    `PublicKey = ${c.serverPublicKey}`,
    `AllowedIPs = ${allowed}`,
    `Endpoint = ${c.endpoint}`,
    "PersistentKeepalive = 25",
    "",
  ].join("\n");
}
