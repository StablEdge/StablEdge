/**
 * 「他处改密导致本机会话失效」的前端识别（内测问题 0077）。
 *
 * userbackend 在用户改密 / 管理员重置密码后撤销该账号的其他会话。到达本机时有四种形状，
 * 都只认 `PASSWORD_CHANGED` 这一个精确值：
 * - UB 直连 401：`{"code":401,"message":"token revoked","data":{"error":"PASSWORD_CHANGED"}}`；
 * - UB refresh：`{"code":4221,"data":{"error":"PASSWORD_CHANGED"}}`（宿主 broker 负责 refresh）；
 * - 经 DAB 401：`{"detail":{"code":401,"message":"token revoked","error":"PASSWORD_CHANGED"}}`；
 * - 宿主凭据错误 message 里的 `error=PASSWORD_CHANGED` 标记（`src-tauri/src/credentials/password_changed.rs`）。
 *
 * 本模块只做识别与上报；退出流程复用 4219 / 4220 的单飞登出
 * （`features/auth/credentialSessionLogout`），由 `authStore` 注册监听接上，避免 api → features 依赖。
 */
import { asRecord } from "./userBackendFields";

/** 响应体 `data.error` / `detail.error` 的取值；与宿主、Sidecar 同源，改动需同步三处。 */
export const PASSWORD_CHANGED_ERROR = "PASSWORD_CHANGED";

/** 宿主凭据错误 message 里的标记；`\b` 挡住 `PASSWORD_CHANGED_X` 这类更长的值。 */
export const PASSWORD_CHANGED_TAG_PATTERN = new RegExp(`\\berror=${PASSWORD_CHANGED_ERROR}\\b`);

/** 会话结束原因：决定登出后展示哪条提示。缺省（`undefined`）为原有的「登录已过期」。 */
export const SESSION_END_REASON = {
  /** 宿主事件 `auth_session_invalidated.reason` 与 UB `revoke_reason` 的取值。 */
  PASSWORD_CHANGED: "password_changed",
} as const;
export type SessionEndReason = (typeof SESSION_END_REASON)[keyof typeof SESSION_END_REASON];

const KNOWN_SESSION_END_REASONS: readonly string[] = Object.values(SESSION_END_REASON);

/** 把事件里的原始 `reason` 收敛成已登记的值；未登记 / 缺失时为 `undefined`（按原逻辑处理）。 */
export function parseSessionEndReason(value: unknown): SessionEndReason | undefined {
  return typeof value === "string" && KNOWN_SESSION_END_REASONS.includes(value)
    ? (value as SessionEndReason)
    : undefined;
}

/** 命中来源，只用于日志。 */
export const PASSWORD_CHANGED_SOURCE = {
  /** 宿主同步长连接收到 `bye{revoke_reason:"password_changed"}`。 */
  SYNC: "sync",
  /** 前端直连 UB / 经 DAB 的请求返回 401 + `PASSWORD_CHANGED`。 */
  HTTP: "http",
} as const;
export type PasswordChangedSource =
  (typeof PASSWORD_CHANGED_SOURCE)[keyof typeof PASSWORD_CHANGED_SOURCE];

const HTTP_UNAUTHORIZED = 401;
/** 携带原因的字段：UB 包络放在 `data`，DAB（FastAPI）放在 `detail`。 */
const REASON_CONTAINERS = ["data", "detail"] as const;
const REASON_FIELD = "error";

/** 响应体里的失败原因（`data.error` 或 `detail.error`），没有时为 `null`。 */
export function bodyErrorTag(body: unknown): string | null {
  const record = asRecord(body);
  if (!record) return null;
  for (const key of REASON_CONTAINERS) {
    const tag = asRecord(record[key])?.[REASON_FIELD];
    if (typeof tag === "string") return tag;
  }
  return null;
}

/** 响应体是否声明「密码已修改」（`data.error` / `detail.error` 精确等于 `PASSWORD_CHANGED`）。 */
export function isPasswordChangedBody(body: unknown): boolean {
  return bodyErrorTag(body) === PASSWORD_CHANGED_ERROR;
}

/** 401 且响应体声明「密码已修改」；其余 401 保持原逻辑。 */
export function isPasswordChangedResponse(httpStatus: number, body: unknown): boolean {
  return httpStatus === HTTP_UNAUTHORIZED && isPasswordChangedBody(body);
}

/** 带 `reason` 字段的错误（`UserBackendError`）是否为「密码已修改」。 */
export function isPasswordChangedError(error: unknown): boolean {
  return asRecord(error)?.reason === PASSWORD_CHANGED_ERROR;
}

type PasswordChangedListener = (source: PasswordChangedSource) => void;
let listener: PasswordChangedListener | null = null;

/** 注册「检测到密码已修改」的处理方（`authStore` 接到单飞登出）；返回注销函数。 */
export function onPasswordChangedDetected(next: PasswordChangedListener): () => void {
  listener = next;
  return () => {
    if (listener === next) listener = null;
  };
}

/** 上报一次「密码已修改」。去重与是否已登录的判断都在处理方。 */
export function reportPasswordChanged(source: PasswordChangedSource): void {
  listener?.(source);
}

/** 401 + `PASSWORD_CHANGED` 时上报并返回 `true`；调用方随后不再续期重试。 */
export function reportIfPasswordChanged(httpStatus: number, body: unknown): boolean {
  if (!isPasswordChangedResponse(httpStatus, body)) return false;
  reportPasswordChanged(PASSWORD_CHANGED_SOURCE.HTTP);
  return true;
}

/** 同 `reportIfPasswordChanged`，直接读 `Response`（克隆读取，不消耗原响应体）。 */
export async function reportIfPasswordChangedResponse(resp: Response): Promise<boolean> {
  if (resp.status !== HTTP_UNAUTHORIZED) return false;
  let body: unknown;
  try {
    body = await resp.clone().json();
  } catch {
    // 响应体不是 JSON（网关错误页等）：不是改密信号，按原 401 逻辑处理。
    return false;
  }
  return reportIfPasswordChanged(resp.status, body);
}
