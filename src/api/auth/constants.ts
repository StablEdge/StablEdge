/**
 * userbackend / DAB 认证相关的业务码与信封常量（纯常量，不 import 任何模块）。
 *
 * 从 `userBackend.ts` 拆出：`userBackendError.ts`、`passwordChangeRequired.ts` 与 stores 都要用，
 * 放在这里避免循环依赖。值与 Rust `src-tauri/src/credentials/userbackend.rs` 的 `code` 模块、
 * Sidecar `python/app/credentials/password_change_required.py` 同源，改动需三处同改。
 */

/**
 * userbackend 业务码。`0` 为成功，其余按契约文档分流。
 *
 * 这些码与 HTTP 状态码是两套：`4506` 伴随 HTTP 403、`4219` / `4220` 伴随 401、`4223` 伴随 403、
 * `4222` / `4610` / `4611` 伴随 429。判定一律以业务码为准，HTTP 状态码只在拿不到包络时兜底。
 */
export const USER_BACKEND_CODE = {
  OK: 0,
  /** 用户名或密码错误；`op=change_password` 的旧密码不对也是它。 */
  INVALID_CREDENTIALS: 4201,
  /** `op=change_password` 缺字段。 */
  CHANGE_PASSWORD_FIELDS_REQUIRED: 4209,
  /** 旧版服务端可能仍返回；0.4.0 客户端不再主动触发实名门禁。 */
  REAL_NAME_REQUIRED: 4506,
  /** Storage / 企业能力 Router 的实名门禁（`require_real_person_verified`，HTTP 403）。 */
  REAL_PERSON_REQUIRED: 4501,
  /** `refresh_ttl_days` 不是 7 或 30。 */
  BAD_REFRESH_TTL: 4218,
  /** refresh token 无效 / 过期 / 已注销 / 用户已停用。 */
  REFRESH_INVALID: 4219,
  /** refresh token 重放（已轮换过）；服务端撤销整条 family，视为会话被盗用。 */
  REFRESH_REPLAYED: 4220,
  /** 他处改密 / 管理员重置密码，会话已被撤销（`data.error=PASSWORD_CHANGED`）。 */
  REFRESH_PASSWORD_CHANGED: 4221,
  /** 登录限频锁定（Q-92，HTTP 429）：`data.details.retry_after_seconds` 给出剩余秒数。 */
  LOGIN_LOCKED: 4222,
  /** 首次登录强制改密门禁（Q-91，HTTP 403）：会话仍有效，只能先改密。 */
  PASSWORD_CHANGE_REQUIRED: 4223,
  /** 短信验证码：该手机号当日次数用完（HTTP 429，`details={limit, retry_after_seconds}`）。 */
  SMS_DAILY_LIMIT_PHONE: 4610,
  /** 短信验证码：当前 IP 当日次数用完（HTTP 429，`details={limit, retry_after_seconds}`）。 */
  SMS_DAILY_LIMIT_IP: 4611,
} as const;

/** 认证分流用到的 HTTP 状态码。 */
export const AUTH_HTTP_STATUS = {
  UNAUTHORIZED: 401,
  /** 强制改密门禁只以 403 出现；同码出现在其他状态上不算命中。 */
  FORBIDDEN: 403,
} as const;

/** UB `data.error` / DAB `detail.error` 的强制改密原因标记（精确匹配，只作 `code` 缺失时的辅助）。 */
export const PASSWORD_CHANGE_REQUIRED_ERROR = "PASSWORD_CHANGE_REQUIRED";

/** 登录锁定（4222）时 UB `data.error` 的原因标记；只作辅助，判定以业务码为主。 */
export const LOGIN_LOCKED_ERROR = "LOGIN_TOO_MANY_ATTEMPTS";

/**
 * 宿主 / Sidecar 对外报出的强制改密错误码。前端拿到任一个都要先调 `credential_session_refresh`
 * （Sidecar 直连 DAB 收到 403 时不会通知宿主），再转去改密页。
 */
export const PASSWORD_CHANGE_REQUIRED_CODE = {
  /** 宿主 `LeaseError::PasswordChangeRequired`；Sidecar 推理流遇 DAB 403 + 4223 也报它。 */
  CREDENTIAL: "CREDENTIAL_PASSWORD_CHANGE_REQUIRED",
  /** Sidecar `knowledge` 工具被租约拒签或 403 + 4223。 */
  KNOWLEDGE: "KNOWLEDGE_PASSWORD_CHANGE_REQUIRED",
  /** DAB 个人对话预检原码（Q-305），Sidecar 原样放进对话流错误帧的 `code`。 */
  DAB: "PASSWORD_CHANGE_REQUIRED",
} as const;

/** UB 响应 `data` 里的字段名。 */
export const USER_BACKEND_FIELD = {
  /** `op=login` / `op=refresh` / `op=change_password` 的强制改密标志（库内标志 AND 服务端开关）。 */
  MUST_CHANGE_PASSWORD: "must_change_password",
  /** 失败包络 `data.details`（限频的 `retry_after_seconds` / `limit` 在这里）。 */
  DETAILS: "details",
  RETRY_AFTER_SECONDS: "retry_after_seconds",
} as const;

/** 限频响应头（秒数或 HTTP 日期）。 */
export const RETRY_AFTER_HEADER = "retry-after";

/**
 * 登录页「保持登录」的档位（天），即登录请求的 `refresh_ttl_days`；UB 只接受这两档（否则 `4218`）。
 * 与 `RefreshTtlDays` 同形。终端版宿主编译期读本文件（`src-tauri/src/tui_bridge/session_days.rs`），
 * 改名或改写法要同步那边的解析。
 */
export const SESSION_DURATION_OPTIONS = [7, 30] as const;

/** 「保持登录」默认档（天），必须是 `SESSION_DURATION_OPTIONS` 之一。 */
export const DEFAULT_SESSION_DURATION_DAYS = 30 satisfies (typeof SESSION_DURATION_OPTIONS)[number];
