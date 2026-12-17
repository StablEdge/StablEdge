/**
 * 首次登录强制改密门禁（Q-91，4223）的前端识别与上报。
 *
 * UB 打开门禁且账号需要改密时，除改密 / refresh / logout / me / send_phone_code 外的请求一律返回
 * HTTP 403（**不是 401**，会话仍然有效）。两种信封都要认：
 * - UB 直连：`{"code":4223,"message":…,"data":{"error":"PASSWORD_CHANGE_REQUIRED",…}}`；
 * - 经 DAB 转发：`{"detail":{"code":4223[,"error":"PASSWORD_CHANGE_REQUIRED"],"dab_code":…}}`，
 *   生产 DAB 可能只带 `code`；`dab_code` 固定为 `ENTITLEMENT_UNAVAILABLE`，**不参与判定**。
 *
 * - DAB 对个人对话的预检（Q-305）：`{"detail":{"code":"PASSWORD_CHANGE_REQUIRED"…}}` 里的 `code` 是字符串。
 *
 * 判定以 403 为前提，`code == 4223` 为主、`error` 为辅（与 Rust `credentials/password_change_required.rs`、
 * Sidecar `credentials/password_change_required.py` 同口径）。命中后不清会话、不 refresh、不登出、
 * 不清 keyring，只上报给 `authStore` 注册的处理方转去改密页（避免 api → stores 依赖）。
 */
import {
  AUTH_HTTP_STATUS,
  PASSWORD_CHANGE_REQUIRED_CODE,
  PASSWORD_CHANGE_REQUIRED_ERROR,
  USER_BACKEND_CODE,
} from "./constants";
import { asRecord } from "./userBackendFields";

/** UB 包络把原因放在 `data`，DAB（FastAPI）放在 `detail`。 */
const ENVELOPE_UB_CONTAINER = "data";
const ENVELOPE_DAB_CONTAINER = "detail";
const ENVELOPE_CODE_FIELD = "code";
const ENVELOPE_ERROR_FIELD = "error";

function codeMatches(container: unknown): boolean {
  const code = asRecord(container)?.[ENVELOPE_CODE_FIELD];
  return (
    code === USER_BACKEND_CODE.PASSWORD_CHANGE_REQUIRED || code === PASSWORD_CHANGE_REQUIRED_ERROR
  );
}

function errorMatches(container: unknown): boolean {
  return asRecord(container)?.[ENVELOPE_ERROR_FIELD] === PASSWORD_CHANGE_REQUIRED_ERROR;
}

/** 响应体是否声明强制改密：UB 顶层 `code` / `data.error`，或 DAB `detail.code` / `detail.error`。 */
export function isPasswordChangeRequiredBody(body: unknown): boolean {
  const record = asRecord(body);
  if (!record) return false;
  if (codeMatches(record) || errorMatches(record[ENVELOPE_UB_CONTAINER])) return true;
  const detail = record[ENVELOPE_DAB_CONTAINER];
  return codeMatches(detail) || errorMatches(detail);
}

/** HTTP 403 且响应体声明强制改密。 */
export function isPasswordChangeRequiredResponse(httpStatus: number, body: unknown): boolean {
  return httpStatus === AUTH_HTTP_STATUS.FORBIDDEN && isPasswordChangeRequiredBody(body);
}

const PASSWORD_CHANGE_REQUIRED_CODES: readonly string[] = Object.values(
  PASSWORD_CHANGE_REQUIRED_CODE,
);

/** 宿主 / Sidecar 报出的错误码是否为强制改密（`CREDENTIAL_*` / `KNOWLEDGE_*` / DAB 原码）。 */
export function isPasswordChangeRequiredCode(code: unknown): boolean {
  return typeof code === "string" && PASSWORD_CHANGE_REQUIRED_CODES.includes(code);
}

/** 命中来源：决定处理方是否要先请宿主强制 refresh。 */
export const PASSWORD_CHANGE_REQUIRED_SOURCE = {
  /** 前端自己的请求收到 403 + 4223：直接转去改密页，不 refresh。 */
  HTTP: "http",
  /** 宿主事件 `auth_password_change_required`：宿主已持有标志。 */
  HOST_EVENT: "host_event",
  /**
   * 宿主 / Sidecar 错误码：Sidecar 直连 DAB 收到 403 时不会通知宿主，处理方先调
   * `credential_session_refresh` 让宿主按 refresh 响应重判标志，再转去改密页。
   */
  ERROR_CODE: "error_code",
} as const;
export type PasswordChangeRequiredSource =
  (typeof PASSWORD_CHANGE_REQUIRED_SOURCE)[keyof typeof PASSWORD_CHANGE_REQUIRED_SOURCE];

type RequiredListener = (source: PasswordChangeRequiredSource) => void;
type ClearedListener = () => void;
let requiredListener: RequiredListener | null = null;
let clearedListener: ClearedListener | null = null;

/** 注册「检测到需要改密」的处理方（`authStore`）；返回注销函数。 */
export function onPasswordChangeRequiredDetected(next: RequiredListener): () => void {
  requiredListener = next;
  return () => {
    if (requiredListener === next) requiredListener = null;
  };
}

/** 注册「宿主标志已清除」的处理方（`authStore`）；返回注销函数。 */
export function onPasswordChangeCleared(next: ClearedListener): () => void {
  clearedListener = next;
  return () => {
    if (clearedListener === next) clearedListener = null;
  };
}

/** 上报一次「需要改密」。去重与是否已登录的判断都在处理方。 */
export function reportPasswordChangeRequired(source: PasswordChangeRequiredSource): void {
  requiredListener?.(source);
}

/**
 * 宿主 / Sidecar 错误码命中强制改密时按 `ERROR_CODE` 上报并返回 `true`。
 * 凭据错误收敛点（`takeOverCredentialError`）与 sidecar HTTP 错误观察器共用这一判定。
 */
export function reportIfPasswordChangeRequiredCode(code: unknown): boolean {
  if (!isPasswordChangeRequiredCode(code)) return false;
  reportPasswordChangeRequired(PASSWORD_CHANGE_REQUIRED_SOURCE.ERROR_CODE);
  return true;
}

/** 上报宿主标志已清除（`auth_password_change_cleared`）。 */
export function reportPasswordChangeCleared(): void {
  clearedListener?.();
}

/** 403 + 4223 时上报并返回 `true`；调用方随后照常抛错，不 refresh、不重试。 */
export function reportIfPasswordChangeRequired(httpStatus: number, body: unknown): boolean {
  if (!isPasswordChangeRequiredResponse(httpStatus, body)) return false;
  reportPasswordChangeRequired(PASSWORD_CHANGE_REQUIRED_SOURCE.HTTP);
  return true;
}

/** 同 `reportIfPasswordChangeRequired`，直接读 `Response`（克隆读取，不消耗原响应体）。 */
export async function reportIfPasswordChangeRequiredResponse(resp: Response): Promise<boolean> {
  if (resp.status !== AUTH_HTTP_STATUS.FORBIDDEN) return false;
  let body: unknown;
  try {
    body = await resp.clone().json();
  } catch {
    // 响应体不是 JSON（网关错误页等）：不是改密信号，按原 403 逻辑处理。
    return false;
  }
  return reportIfPasswordChangeRequired(resp.status, body);
}
