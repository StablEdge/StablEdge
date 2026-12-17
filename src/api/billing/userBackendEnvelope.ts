/**
 * 需要按 UB 业务码分流的请求（个人充值）。
 *
 * `apiClient.get/post` 失败时只留下一句文案，业务码（如实名门禁 4501）丢了；这里拿到 HTTP 状态和
 * 原始包络后交给 `unwrapEnvelope`，失败抛 `UserBackendError`（带 `code` / `httpStatus`）。
 * 请求经已登记的网络边界 `apiClient.requestRaw` 发出（不直引 plugin-http）；
 * 令牌照旧取自 `authManager`，401 时向宿主续期后重试一次，不另外处理凭据。
 * 连不上（请求本身抛错）时抛 `UserBackendNetworkError`，调用方据此区分「没发出去」和「被拒了」。
 */
import { authManager } from "../auth";
import { AUTH_HTTP_STATUS } from "../auth/constants";
import { UserBackendError } from "../auth/userBackendError";
import { unwrapEnvelope } from "../auth/userBackendParse";
import { apiClient } from "../client";

export type UserBackendMethod = "GET" | "POST" | "PATCH";

/** 请求没能到达服务端（断网、DNS、TLS、超时）。 */
export class UserBackendNetworkError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = "UserBackendNetworkError";
  }
}

export function isUserBackendNetworkError(error: unknown): error is UserBackendNetworkError {
  return error instanceof UserBackendNetworkError;
}

export function isUserBackendError(error: unknown): error is UserBackendError {
  return error instanceof UserBackendError;
}

interface RawResponse {
  httpStatus: number;
  body: unknown;
}

async function send(method: UserBackendMethod, path: string, body: unknown): Promise<RawResponse> {
  try {
    return await apiClient.requestRaw(method, path, body);
  } catch (error) {
    throw new UserBackendNetworkError(error);
  }
}

/** `path` 相对 `/api/v1`，如 `/payment`。成功返回包络里的 `data`。 */
export async function requestUserBackend<T>(
  method: UserBackendMethod,
  path: string,
  body?: unknown,
): Promise<T> {
  let response = await send(method, path, body);
  if (
    response.httpStatus === AUTH_HTTP_STATUS.UNAUTHORIZED &&
    (await authManager.renewForRetry())
  ) {
    response = await send(method, path, body);
  }
  return unwrapEnvelope<T>(response.httpStatus, response.body);
}
