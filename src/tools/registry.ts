import fs from "fs";
import path from "path";
import { z } from "zod";
import { UnifiClient } from "../client/unifi.js";
import { config } from "../config.js";
import { redact } from "../lib/format.js";

export type Domain = "network" | "system";

export interface WriteSpec<R> {
  /** Short action label, e.g. "set_port_config" */
  action: string;
  /** What is being changed, e.g. { device: "House Switch", port: 8 } */
  target: Record<string, unknown>;
  before: unknown;
  proposed: unknown;
  warnings?: string[];
  apply: () => Promise<R>;
}

export interface ToolContext {
  api: UnifiClient;
  args: Record<string, unknown>;
  /**
   * The one path for every mutation: returns a preview when confirmation is required,
   * otherwise applies the change and appends it to the audit log.
   */
  write<R>(spec: WriteSpec<R>): Promise<unknown>;
}

export interface ToolDef<S extends z.ZodRawShape = z.ZodRawShape> {
  name: string;
  title: string;
  description: string;
  domain: Domain;
  input: S;
  /** Mutates controller state (adds `confirm` input, routes through ctx.write) */
  write?: boolean;
  /** Irreversible or service-affecting (delete, restart, upgrade) */
  destructive?: boolean;
  handler: (args: z.infer<z.ZodObject<S>>, ctx: ToolContext) => Promise<unknown>;
}

export function defineTool<S extends z.ZodRawShape>(def: ToolDef<S>): ToolDef<S> {
  return def;
}

export const confirmField = z.boolean().optional().describe("Apply the change. When UNIFI_CONFIRM_WRITES=true, calls without confirm: true only return a preview.");

function audit(entry: Record<string, unknown>): void {
  try {
    fs.mkdirSync(path.dirname(config.auditLog), { recursive: true, mode: 0o700 });
    fs.appendFileSync(config.auditLog, JSON.stringify(redact({ ts: new Date().toISOString(), site: config.site, ...entry })) + "\n", { mode: 0o600 });
  } catch (e: any) {
    console.error("audit log write failed:", e.message);
  }
}

export function makeContext(api: UnifiClient, tool: string, args: Record<string, unknown>): ToolContext {
  return {
    api,
    args,
    async write<R>(spec: WriteSpec<R>) {
      if (config.confirmWrites && args.confirm !== true) {
        return redact({ preview: true, action: spec.action, target: spec.target, before: spec.before, proposed: spec.proposed, warnings: spec.warnings?.length ? spec.warnings : undefined, message: "Nothing changed. Call again with confirm: true to apply." });
      }
      try {
        const result = await spec.apply();
        audit({ tool, action: spec.action, target: spec.target, before: spec.before, applied: spec.proposed, ok: true });
        return { success: true, action: spec.action, target: spec.target, before: redact(spec.before), applied: redact(spec.proposed), warnings: spec.warnings?.length ? spec.warnings : undefined, result };
      } catch (e: any) {
        audit({ tool, action: spec.action, target: spec.target, before: spec.before, attempted: spec.proposed, ok: false, error: e.message });
        throw e;
      }
    },
  };
}
