import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { authManager, autoRoute, getActiveServer, type ActiveServer } from "./auth";
import { STORAGE_KEY } from "../platform/storage";
import { logger } from "../platform/log";
import { createDabErrorDetail, DabHttpError, parseDabDetailEnvelope } from "../entities/errors";
import { deriveAgentBaseUrl, normalizeAgentPath } from "./agentEndpoint";

function logDevRequest(scope: "api" | "desktop", method: string, url: string) {
  if (!import.meta.env.DEV) return;
  logger.info("[api:dev] request", { scope, method, url });
}

class ApiClient {
  private _activeServer: ActiveServer | null = null;
  private _ready = false;

  constructor() {
    try {
      this._activeServer = getActiveServer();
      if (this._activeServer) {
        authManager.setServerInfo(this._activeServer.baseUrl, this._activeServer.agentUrl || "");
      }
    } catch {
      /* noop */
    }
  }

  get activeServer(): ActiveServer | null {
    return this._activeServer;
  }

  get isReady(): boolean {
    return this._ready;
  }

  get baseUrl(): string {
    const url =
      this._activeServer?.baseUrl ?? localStorage.getItem(STORAGE_KEY.SE_ACTIVE_URL) ?? "";
    return `${url.replace(/\/$/, "")}/api/v1`;
  }

  /**
   * desktopAgentBackend 的 origin（不含 `/api/v1`），用于 getAgent / streamPostAgent。
   * 优先用服务器表的 `agentUrl`（经 authManager 注入），缺省时从主后端 origin 派生，
   * 推导口径见 `agentEndpoint.ts`。
   */
  get agentBaseUrl(): string {
    const origin =
      this._activeServer?.baseUrl ?? localStorage.getItem(STORAGE_KEY.SE_ACTIVE_URL) ?? "";
    return deriveAgentBaseUrl(authManager.agentUrl, origin);
  }

  setDeviceId(id: string) {
    authManager.setDeviceId(id);
  }

  async initialize(route = autoRoute): Promise<ActiveServer | null> {
    const server = await route();
    if (server) {
      this._activeServer = server;
      authManager.setServerInfo(server.baseUrl, server.agentUrl || "");
      try {
        localStorage.setItem(STORAGE_KEY.SE_ACTIVE_URL, server.baseUrl);
      } catch {
        /* noop */
      }
    }
    this._ready = true;
    return server;
  }

  setToken(token: string | null) {
    if (token) {
      authManager.setToken(token);
    } else {
      authManager.clearToken();
    }
  }

  getToken() {
    return authManager.getToken();
  }

  private isAuthPath(path: string): boolean {
    return path.startsWith("/auth/") || path === "/users" || path.startsWith("/users/");
  }

  async ensureFreshToken(): Promise<void> {
    return authManager.ensureFreshToken();
  }

  async get<T = any>(path: string): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const doReq = () => {
      logDevRequest("api", "GET", url);
      return tauriFetch(url, { headers: authManager.headers() });
    };
    return authManager.requestWithRetry<T>(doReq, this.isAuthPath(path));
  }

  /**
   * User Backend 上**要求企业上下文**的读接口（如 `/desktop-entitlement`）。
   *
   * 生产环境对这类路径用 user-first token 会直接 401 `enterprise context required`，
   * 而 `get()` 固定带 user-first token；这里改带 enterprise access（尚未切企业时回落
   * user-first），401 仍走宿主续期后单次重试。
   */
  async getEnterprise<T = any>(path: string): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const doReq = () => {
      logDevRequest("api", "GET", url);
      return tauriFetch(url, { headers: authManager.agentHeaders() });
    };
    return authManager.requestWithRetry<T>(doReq, this.isAuthPath(path));
  }

  /**
   * 企业会话提交前使用指定 token 请求 User Backend。
   *
   * 调用方需要同时消费 HTTP 状态码与 UB 的 `{code,message,data}` 包络，因此这里
   * 不经过统一响应解包，也不触发基于当前全局会话的 401-refresh。
   */
  async getWithToken(path: string, token: string): Promise<{ httpStatus: number; body: unknown }> {
    const url = `${this.baseUrl}${path}`;
    logDevRequest("api", "GET", url);
    const response = await tauriFetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "X-Client-Platform": "stabledge-desktop",
      },
    });
    return {
      httpStatus: response.status,
      body: await response.json().catch(() => null),
    };
  }

  /**
   * 带当前会话令牌发请求，原样返回 HTTP 状态与响应体（不解包、不续期）。
   * 供需要按 UB 业务码分流的调用方使用；连不上时照常抛错，由调用方区分。
   */
  async requestRaw(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ httpStatus: number; body: unknown }> {
    const url = `${this.baseUrl}${path}`;
    logDevRequest("api", method, url);
    const response = await tauriFetch(url, {
      method,
      headers: authManager.headers(),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { httpStatus: response.status, body: await response.json().catch(() => null) };
  }

  async post<T = any>(path: string, body?: unknown): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const doReq = () => {
      logDevRequest("api", "POST", url);
      return tauriFetch(url, {
        method: "POST",
        headers: authManager.headers(),
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    };
    return authManager.requestWithRetry<T>(doReq, this.isAuthPath(path));
  }

  async patch<T = any>(path: string, body?: unknown): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const doReq = () => {
      logDevRequest("api", "PATCH", url);
      return tauriFetch(url, {
        method: "PATCH",
        headers: authManager.headers(),
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    };
    return authManager.requestWithRetry<T>(doReq, this.isAuthPath(path));
  }

  async del(path: string): Promise<void> {
    const url = `${this.baseUrl}${path}`;
    const doReq = () => {
      logDevRequest("api", "DELETE", url);
      return tauriFetch(url, { method: "DELETE", headers: authManager.headers() });
    };
    return authManager.voidRequestWithRetry(doReq, this.isAuthPath(path));
  }

  async upload<T = any>(path: string, formData: FormData): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const doReq = () => {
      const h: Record<string, string> = {};
      const token = authManager.getToken();
      if (token) h["Authorization"] = `Bearer ${token}`;
      logDevRequest("api", "POST", url);
      return tauriFetch(url, { method: "POST", headers: h, body: formData });
    };
    return authManager.requestWithRetry<T>(doReq, this.isAuthPath(path));
  }

  async streamPost(path: string, body: unknown, signal?: AbortSignal) {
    const url = `${this.baseUrl}${path}`;
    const doReq = () => {
      logDevRequest("api", "POST", url);
      return tauriFetch(url, {
        method: "POST",
        headers: authManager.headers(),
        signal,
        body: JSON.stringify(body),
      });
    };
    return authManager.responseWithRetry(doReq, this.isAuthPath(path));
  }

  // --- desktopAgentBackend (model-hub 网关) ---
  // 与上面 get/post/streamPost 一致，仅把 base 换成 agentBaseUrl；agent backend 无
  // /auth/* 路径，故 isAuthPath 恒为 false。path 需带完整前缀，如
  // "/api/v1/desktop/models"。

  async getAgent<T = any>(path: string): Promise<T> {
    const baseUrl = this.agentBaseUrl;
    const url = `${baseUrl}${normalizeAgentPath(baseUrl, path)}`;
    const doReq = () => {
      logDevRequest("desktop", "GET", url);
      const p = tauriFetch(url, { headers: authManager.agentHeaders() });
      if (import.meta.env.DEV) {
        p.then(
          (r) => logger.info("[api:dev] response", { url, status: r.status }),
          (e) => logger.info("[api:dev] error", { url, err: String(e) }),
        );
      }
      return p;
    };
    return authManager.requestWithRetry<T>(doReq, false, "dab");
  }

  /**
   * 企业会话提交前的准入探测。此时 enterprise token 尚未写入 authManager，不能走
   * 常规 401-refresh 链路，更不能提前把凭据推给 Sidecar。
   */
  async getAgentWithToken<T = unknown>(path: string, enterpriseToken: string): Promise<T> {
    const baseUrl = this.agentBaseUrl;
    const url = `${baseUrl}${normalizeAgentPath(baseUrl, path)}`;
    logDevRequest("desktop", "GET", url);
    const response = await tauriFetch(url, {
      headers: {
        Authorization: `Bearer ${enterpriseToken}`,
        "Content-Type": "application/json",
        "X-Client-Platform": "stabledge-desktop",
      },
    });
    if (!response.ok) {
      let body: unknown = null;
      try {
        body = await response.json();
      } catch {
        /* use stable HTTP fallback below */
      }
      const detail =
        parseDabDetailEnvelope(body) ??
        createDabErrorDetail("", `HTTP ${response.status}`, { retryable: false });
      throw new DabHttpError(response.status, detail);
    }
    return response.json() as Promise<T>;
  }

  /** 构建期固定服务端点的只读请求（如测试 updater policy），仍复用统一鉴权重试。 */
  async getAgentAbsolute<T = any>(url: string): Promise<T> {
    const doReq = () => {
      logDevRequest("desktop", "GET", url);
      return tauriFetch(url, { headers: authManager.agentHeaders() });
    };
    return authManager.requestWithRetry<T>(doReq, false, "dab");
  }

  async postAgent<T = any>(path: string, body?: unknown): Promise<T> {
    const baseUrl = this.agentBaseUrl;
    const url = `${baseUrl}${normalizeAgentPath(baseUrl, path)}`;
    const doReq = () => {
      logDevRequest("desktop", "POST", url);
      return tauriFetch(url, {
        method: "POST",
        headers: authManager.agentHeaders(),
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    };
    const resp = await authManager.responseWithRetry(doReq, false, false, "dab");
    const text = await resp.text();
    if (!text.trim()) return undefined as T;
    return JSON.parse(text) as T;
  }

  async streamPostAgent(path: string, body: unknown, signal?: AbortSignal) {
    const baseUrl = this.agentBaseUrl;
    const url = `${baseUrl}${normalizeAgentPath(baseUrl, path)}`;
    const doReq = () => {
      logDevRequest("desktop", "POST", url);
      return tauriFetch(url, {
        method: "POST",
        headers: authManager.agentHeaders(),
        signal,
        body: JSON.stringify(body),
      });
    };
    return authManager.responseWithRetry(doReq, false, false, "dab");
  }
}

export const apiClient = new ApiClient();
