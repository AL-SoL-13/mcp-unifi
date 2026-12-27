import axios, { AxiosInstance, AxiosRequestConfig, Method } from "axios";
import fs from "fs";
import https from "https";
import net from "net";
import path from "path";
import { config } from "../config.js";

/**
 * API surfaces on a UniFi OS console:
 * - v1:          classic Network API, /proxy/network/api/s/{site}/...  (responses wrapped in {meta, data})
 * - v2:          newer Network API, /proxy/network/v2/api/site/{site}/...
 * - integration: official Network Integration API, /proxy/network/integration/v1/...
 * - network:     /proxy/network/... (e.g. backup downloads)
 * - os:          console root, /api/... (UniFi OS: users, system, updates)
 * Future apps (Protect, Access, Talk) live under /proxy/<app>/ and are reached with api: "os".
 */
export type ApiSurface = "v1" | "v2" | "integration" | "network" | "os";

export interface RequestOptions {
  api?: ApiSurface;
  data?: unknown;
  params?: Record<string, unknown>;
  timeout?: number;
  responseType?: AxiosRequestConfig["responseType"];
  /** Return the full response body instead of unwrapping v1 {meta, data} */
  raw?: boolean;
}

export class UnifiApiError extends Error {
  constructor(message: string, public status?: number, public code?: string, public body?: unknown) {
    super(message);
  }
}

const RATE_LIMIT_CODES = new Set(["AUTHENTICATION_FAILED_LIMIT_REACHED", "AUTHENTICATION_FAILED_ACCOUNT_LOCKED"]);

export class UnifiClient {
  private http: AxiosInstance;
  private headers: Record<string, string> = {};
  private loggedIn = false;
  private networkVersion?: string;
  private reachable?: Promise<void>;

  constructor() {
    this.http = axios.create({
      baseURL: config.url,
      httpsAgent: new https.Agent({ rejectUnauthorized: config.verifyTls }),
      timeout: 30000,
    });
  }

  basePath(api: ApiSurface): string {
    switch (api) {
      case "v1": return `/proxy/network/api/s/${config.site}`;
      case "v2": return `/proxy/network/v2/api/site/${config.site}`;
      case "integration": return "/proxy/network/integration/v1";
      case "network": return "/proxy/network";
      case "os": return "";
    }
  }

  async request<T = any>(method: Method, urlPath: string, opts: RequestOptions = {}): Promise<T> {
    await this.ensureReachable();
    if (opts.api === "integration" || this.keyOnly()) {
      if (!config.apiKey) throw new UnifiApiError("The integration API needs UNIFI_API_KEY (UniFi OS: Settings → Control Plane → Integrations)");
      return this.send<T>(method, urlPath, opts);
    }
    await this.ensureSession();
    try {
      return await this.send<T>(method, urlPath, opts);
    } catch (e) {
      // Session expired: re-login once. Never re-login on rate-limit/lockout, it only extends the lock.
      if (e instanceof UnifiApiError && e.status === 401) {
        await this.login();
        return await this.send<T>(method, urlPath, opts);
      }
      throw e;
    }
  }

  get<T = any>(p: string, opts?: RequestOptions) { return this.request<T>("GET", p, opts); }
  post<T = any>(p: string, data?: unknown, opts?: RequestOptions) { return this.request<T>("POST", p, { ...opts, data }); }
  put<T = any>(p: string, data?: unknown, opts?: RequestOptions) { return this.request<T>("PUT", p, { ...opts, data }); }
  del<T = any>(p: string, opts?: RequestOptions) { return this.request<T>("DELETE", p, opts); }

  /** UniFi Network application version (e.g. "9.0.114"), cached for the process lifetime */
  async getNetworkVersion(): Promise<string> {
    if (!this.networkVersion) {
      const info = await this.get<any[]>("/stat/sysinfo");
      this.networkVersion = info?.[0]?.version ?? "0";
    }
    return this.networkVersion!;
  }

  /** API key without a password: every surface authenticates with X-API-KEY */
  private keyOnly(): boolean {
    return !!config.apiKey && !config.password;
  }

  /**
   * One TCP connect per process before the first request. An unreachable console (laptop on another
   * network, adapter unplugged) otherwise surfaces as a 30 s timeout per call.
   */
  ensureReachable(): Promise<void> {
    this.reachable ??= new Promise<void>((resolve, reject) => {
      const u = new URL(config.url);
      const port = Number(u.port || (u.protocol === "http:" ? 80 : 443));
      const sock = net.connect({ host: u.hostname, port });
      const fail = (why: string) => {
        sock.destroy();
        this.reachable = undefined; // allow a later call to retry
        reject(new UnifiApiError(`UniFi console ${u.host} is unreachable from this machine (${why}). Check that this computer is on the home network (or VPN) and that UNIFI_URL is right.`, undefined, "UNREACHABLE"));
      };
      sock.setTimeout(config.connectTimeoutMs, () => fail(`no answer within ${config.connectTimeoutMs} ms`));
      sock.once("error", (e: any) => fail(e.code ?? e.message));
      sock.once("connect", () => { sock.destroy(); resolve(); });
    });
    return this.reachable;
  }

  private async send<T>(method: Method, urlPath: string, opts: RequestOptions): Promise<T> {
    const api = opts.api ?? "v1";
    // The integration API rejects a session cookie alongside the key, so key requests carry only the key
    const useKey = !!config.apiKey && (api === "integration" || this.keyOnly());
    const headers: Record<string, string> = useKey ? { "Content-Type": "application/json", "X-API-KEY": config.apiKey } : { ...this.headers };
    try {
      const res = await this.http.request({
        method,
        url: this.basePath(api) + urlPath,
        data: opts.data,
        params: opts.params,
        timeout: opts.timeout,
        responseType: opts.responseType,
        headers,
      });
      // UniFi OS rotates the CSRF token; keep the latest
      const rotated = res.headers["x-updated-csrf-token"];
      if (rotated && !useKey) { this.headers["X-CSRF-Token"] = rotated; this.saveSession(); }
      const body = res.data;
      if (api === "v1" && !opts.raw && body && typeof body === "object" && "meta" in body) {
        if (body.meta?.rc === "error") throw new UnifiApiError(`UniFi error: ${body.meta.msg}`, res.status, body.meta.msg, body);
        return body.data as T;
      }
      return body as T;
    } catch (e: any) {
      if (e instanceof UnifiApiError) throw e;
      if (e.response) {
        const body = e.response.data;
        const code = body?.code ?? body?.meta?.msg ?? body?.errorCode;
        const msg = body?.message ?? body?.meta?.msg ?? e.message;
        throw new UnifiApiError(`HTTP ${e.response.status} ${method} ${urlPath}: ${msg}${code && code !== msg ? ` (${code})` : ""}`, e.response.status, code, body);
      }
      throw new UnifiApiError(`${method} ${urlPath}: ${e.message}`);
    }
  }

  private async ensureSession(): Promise<void> {
    if (this.loggedIn) return;
    if (this.loadSession()) { this.loggedIn = true; return; }
    await this.login();
  }

  async login(): Promise<void> {
    if (!config.password) throw new UnifiApiError("UNIFI_PASSWORD is not set (.env next to the package)");
    try {
      const res = await this.http.post("/api/auth/login", { username: config.username, password: config.password, rememberMe: true });
      const setCookies: string[] = res.headers["set-cookie"] || [];
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      headers.Cookie = setCookies.map((c) => c.split(";")[0]).join("; ");
      const csrf = res.headers["x-csrf-token"] || res.headers["x-updated-csrf-token"];
      if (csrf) headers["X-CSRF-Token"] = csrf;
      this.headers = headers;
      this.loggedIn = true;
      this.saveSession();
    } catch (e: any) {
      const body = e.response?.data;
      const code = body?.code;
      if (RATE_LIMIT_CODES.has(code)) {
        throw new UnifiApiError(`Login blocked by controller (${code}). Wait for the lock to clear; do not retry repeatedly.`, e.response?.status, code, body);
      }
      throw new UnifiApiError(`Login failed: HTTP ${e.response?.status ?? "?"} ${body?.message ?? e.message}`, e.response?.status, code, body);
    }
  }

  private loadSession(): boolean {
    try {
      const s = JSON.parse(fs.readFileSync(config.sessionFile, "utf8"));
      if (s.url !== config.url || s.username !== config.username || !s.headers?.Cookie) return false;
      this.headers = s.headers;
      return true;
    } catch {
      return false;
    }
  }

  private saveSession(): void {
    try {
      fs.mkdirSync(path.dirname(config.sessionFile), { recursive: true, mode: 0o700 });
      fs.writeFileSync(config.sessionFile, JSON.stringify({ url: config.url, username: config.username, headers: this.headers }), { mode: 0o600 });
    } catch (e: any) {
      console.error("Could not cache session:", e.message);
    }
  }
}
