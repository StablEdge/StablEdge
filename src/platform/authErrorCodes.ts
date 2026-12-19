/**
 * auth 域错误码的前端镜像，经 `errorCodes.ts` 展开进 `ERROR_CODE`。
 * 与宿主 `src-tauri/src/commands/auth/codes.rs` 的字符串值必须一一对齐。
 */
export const AUTH_ERROR = {
  /**
   * 登录会话 keyring 操作失败。覆盖 `auth_save_session` / `auth_load_session` /
   * `auth_clear_session` 三条命令，底层通常是 OS keyring 不可用或权限问题。
   */
  AUTH_SESSION_OP_FAILED: "AUTH_SESSION_OP_FAILED",
  /**
   * Linux：系统钥匙串没有存处，宿主不会改存到别处。`details.key` 是
   * `no_service`（没有钥匙串服务）、`no_default_keyring`（还没建默认钥匙串）或
   * `not_persisted`（会话写进去读不回来）。上面三条命令、`auth_keyring_prepare`
   * 和 `credential_session_install` 都可能报。
   */
  AUTH_KEYRING_UNAVAILABLE: "AUTH_KEYRING_UNAVAILABLE",
  /**
   * Linux：默认钥匙串锁着。`details.key` 是 `locked`（后台路径不弹框，直接报）、
   * `unlock_not_completed`（点了登录、弹了解锁框但没解开）或 `call_timed_out`
   * （钥匙串调用超时没回来）。来源同上。
   */
  AUTH_KEYRING_LOCKED: "AUTH_KEYRING_LOCKED",
  /** 后端账号身份字段非法或无法写入 system.db。 */
  AUTH_IDENTITY_OP_FAILED: "AUTH_IDENTITY_OP_FAILED",
  /** Host 运行期账号作用域 teardown / rebind / sidecar 重启失败。 */
  AUTH_SCOPE_SWITCH_FAILED: "AUTH_SCOPE_SWITCH_FAILED",
} as const;

/** `AUTH_KEYRING_*` 的 `details.key` 取值，与宿主 `security/error.rs` 的 `as_str` 一致。 */
export const KEYRING_REASON = {
  NO_SERVICE: "no_service",
  NO_DEFAULT_KEYRING: "no_default_keyring",
  NOT_PERSISTED: "not_persisted",
  LOCKED: "locked",
  UNLOCK_NOT_COMPLETED: "unlock_not_completed",
  CALL_TIMED_OUT: "call_timed_out",
} as const;
