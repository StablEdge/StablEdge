import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { authManager } from "./auth";
import { reportIfPasswordChangedResponse } from "./auth/passwordChanged";
import { reportIfPasswordChangeRequiredResponse } from "./auth/passwordChangeRequired";
import { logger } from "../platform/log";
import { STORAGE_CODE_OK } from "./storageConstants";
import { StorageApiError } from "./storageErrors";

/** Storage 网关的统一响应包络（Storage API §3）。 */
export interface StorageEnvelope<T> {
  code: number;
  message: string;
  data: T;
}

function requestHeaders(extra?: Record<string, string>, multipart = false): Record<string, string> {
  const headers =
    authManager.getActiveCompany() && authManager.getEnterpriseToken()
      ? authManager.agentHeaders(extra)
      : authManager.headers(extra);
  if (multipart) delete headers["Content-Type"];
  return headers;
}

export async function fetchStorage(
  path: string,
  init: {
    method?: string;
    body?: BodyInit;
    headers?: Record<string, string>;
    multipart?: boolean;
    signal?: AbortSignal;
  } = {},
): Promise<Response> {
  if (!authManager.baseUrl) {
    throw new StorageApiError(0, 0, "storage route unavailable", "route_unavailable");
  }
  await authManager.ensureFreshToken();
  if (authManager.getActiveCompany() && !authManager.getEnterpriseToken()) {
    await authManager.establishEnterprise();
  }

  const request = () =>
    tauriFetch(`${authManager.baseUrl}${path}`, {
      method: init.method ?? "GET",
      headers: requestHeaders(init.headers, init.multipart),
      body: init.body,
      signal: init.signal,
    });

  let response: Response;
  try {
    response = await request();
    // 401 + PASSWORD_CHANGED：会话已被他处改密撤销，上报单飞登出、不再续期重试（内测问题 0077）。
    const passwordChanged = await reportIfPasswordChangedResponse(response);
    // 403 + 4223（Q-91 强制改密）：上报转去改密页；会话仍有效，不续期、不重试。
    await reportIfPasswordChangeRequiredResponse(response);
    if (!passwordChanged && response.status === 401 && (await authManager.renewForRetry())) {
      response = await request();
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn(`[storage] request failed before response: ${message}`);
    throw error;
  }
  if (import.meta.env.DEV) {
    logger.info(`[api:dev] storage ${init.method ?? "GET"} ${path} -> HTTP ${response.status}`);
  }
  return response;
}

/** 错误信封里 `data.error` 的机器可读标签；`data` 形状不对时返回 undefined。 */
function errorTagOf(data: unknown): string | undefined {
  if (typeof data !== "object" || data === null || !("error" in data)) return undefined;
  const tag: unknown = data.error;
  return typeof tag === "string" ? tag : undefined;
}

export async function readEnvelope<T>(response: Response): Promise<T> {
  const body = (await response.json().catch(() => null)) as StorageEnvelope<T> | null;
  if (!body || typeof body.code !== "number") {
    logger.warn(`[storage] invalid response envelope: HTTP ${response.status}`);
    throw new StorageApiError(
      -response.status,
      response.status,
      response.ok ? "invalid storage response envelope" : `HTTP ${response.status}`,
      "invalid_envelope",
    );
  }
  if (!response.ok || body.code !== STORAGE_CODE_OK) {
    logger.warn(
      `[storage] request failed: HTTP ${response.status}, code=${body.code}, message=${body.message || "-"}`,
    );
    throw new StorageApiError(
      body.code,
      response.status,
      body.message || `HTTP ${response.status}`,
      undefined,
      errorTagOf(body.data),
    );
  }
  return body.data;
}

export async function storageJson<T>(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const response = await fetchStorage(path, {
    method: init.method,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  return readEnvelope<T>(response);
}
