/**
 * userbackend 响应体的字段读取（纯函数），从 `userBackend.ts` 拆出控制体积。
 *
 * 本文件不得 import `userBackend.ts`（避免循环依赖）。
 */
import { USER_BACKEND_FIELD } from "./constants";

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function str(record: Record<string, unknown>, key: string): string {
  const v = record[key];
  return typeof v === "string" ? v : "";
}

export function num(record: Record<string, unknown>, key: string): number | null {
  const v = record[key];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** 失败包络里的 `data.details`（限频剩余秒数等）；不是对象时为 `null`。 */
export function bodyErrorDetails(body: unknown): Record<string, unknown> | null {
  return asRecord(asRecord(asRecord(body)?.data)?.[USER_BACKEND_FIELD.DETAILS]);
}

/** `true` / `false` 原样返回，字段缺失或不是布尔时为 `null`（按未知处理）。 */
export function boolOrNull(record: Record<string, unknown>, key: string): boolean | null {
  const v = record[key];
  return typeof v === "boolean" ? v : null;
}

/** `op=change_password` 成功响应里桌面关心的部分（其余字段由 `features/auth/passwordChangeResult` 解析）。 */
export interface ChangePasswordResponse {
  /** UB 直接给出的强制改密标志；没有时为 `null`，调用方再以 `op=refresh` 判定。 */
  mustChangePassword: boolean | null;
  /** UB 若随改密下发新 token 就以它为准；没有时为 `null`。 */
  tokens: { accessToken: string; refreshToken: string; refreshExpiresAt: string } | null;
  /** 原始 `data`，供 `parseChangePasswordResult` 读 `current_session_kept` 等。 */
  data: unknown;
}

export function parseChangePasswordResponse(data: unknown): ChangePasswordResponse {
  const record = asRecord(data) ?? {};
  const accessToken = str(record, "access_token");
  const refreshToken = str(record, "refresh_token");
  return {
    mustChangePassword: boolOrNull(record, USER_BACKEND_FIELD.MUST_CHANGE_PASSWORD),
    tokens:
      accessToken && refreshToken
        ? { accessToken, refreshToken, refreshExpiresAt: str(record, "refresh_expires_at") }
        : null,
    data,
  };
}

/**
 * 从响应体里榨出一条能给人看的错误文案。
 *
 * 三种壳都要认：userbackend 包络的 `message`、FastAPI 的 `detail`（DAB 与
 * 422 校验错误都是这个）、以及旧网关的 `{error}`。都不匹配才回落状态码。
 */
export function errorMessageFrom(body: unknown, httpStatus: number): string {
  const record = asRecord(body);
  if (record) {
    const message = str(record, "message");
    if (message) return message;
    const detail = record.detail;
    if (typeof detail === "string" && detail) return detail;
    const error = record.error;
    if (typeof error === "string" && error) return error;
    const nestedError = asRecord(error);
    if (nestedError) {
      const nested = str(nestedError, "message");
      if (nested) return nested;
    }
  }
  return `HTTP ${httpStatus}`;
}
