//! 中转推送常量（relay-service.md v2.2 §1.2、§2.2、§2.3、§2.6、§3.2–3.5）。
//!
//! 加密参数与 iOS NSE、`relay/tools/gen_vectors.py` 逐字节一致，改动前先对 vectors.json `b_notify*`。

// ── 接口（§2.2、§2.3）──────────────────────────────────────────
pub const PATH_PUSH_REVOKE: &str = "/v1/push/revoke";
/// `push_id` = `"p_"` + base64url(16 字节)，共 24 字符（§1.1）。
pub const PUSH_ID_PREFIX: &str = "p_";
pub const PUSH_ID_LEN: usize = 24;

// ── kind（§2.2 已知枚举；语法 `[a-z0-9_]{1,16}`）────────────────
/// kind 线上名的字节上限（中转超长回 `bad_kind`）；取值都是本文件的常量，只在用例里核对。
#[cfg(test)]
pub const KIND_MAX_LEN: usize = 16;
pub const KIND_APPROVAL: &str = "approval";
pub const KIND_QUESTION: &str = "question";
pub const KIND_DONE: &str = "done";
pub const KIND_FAILED: &str = "failed";
pub const KIND_TEST: &str = "test";
/// 收件类（系统通知方案 D9）：新待办、渠道名单外的会话等批准、渠道来信。
pub const KIND_TODO_NEW: &str = "todo_new";
pub const KIND_CHANNEL_PEER: &str = "channel_peer";
pub const KIND_CHANNEL_INBOUND: &str = "channel_inbound";
/// 收件类（Q-314）：企业通知待处理（关键词命中提醒），只带件数，不带条目 id。
pub const KIND_NOTICE: &str = "notice";
/// 收件类发给没声明 `inbox` 能力的旧 App 时的降级 kind（D9）：中转按通用文案兜底。
pub const KIND_OTHER: &str = "other";
/// send 的可选 `collapse`（D9，中转转成 `apns-collapse-id`）：base64url(HMAC-SHA256(notify_key, 合并组))
/// 的前这么多字符（中转校验 `^[A-Za-z0-9_-]{22}$`）。
pub const COLLAPSE_ID_LEN: usize = 22;

// ── 作废原因（§2.3，只做统计）───────────────────────────────────
pub const REVOKE_REASON_UNPAIR: &str = "unpair";
pub const REVOKE_REASON_TOKEN_CHANGED: &str = "token_changed";

// ── device.push_token 新格式（§5.3 第 3 步）─────────────────────
pub const FIELD_PUSH_ID: &str = "push_id";
pub const FIELD_PUSH_SECRET: &str = "push_secret";
pub const FIELD_RELAY_URL: &str = "relay_url";
pub const FIELD_ENV: &str = "env";
pub const FIELD_KV: &str = "kv";
pub const ENV_SANDBOX: &str = "sandbox";
pub const ENV_PRODUCTION: &str = "production";

// ── 通知加密（§3.2、§3.3）───────────────────────────────────────
pub const ENVELOPE_VERSION: u8 = 0x01;
pub const NOTIFY_NONCE_LEN: usize = 12;
pub const NOTIFY_AAD_PREFIX: &str = "stabledge-notify/v1\n";
pub const NOTIFY_AAD_SEPARATOR: &str = "\n";
pub const HKDF_SALT: &[u8] = b"stabledge-companion/v1";
pub const HKDF_INFO_PREFIX: &str = "stabledge notify key v1|";
/// 单块 HKDF-Expand 的计数字节：L = 32 = SHA-256 输出长度，只需 T(1)。
pub const HKDF_FIRST_BLOCK: u8 = 0x01;
/// 明文填充粒度与填充字节（ASCII 空格，JSON 解析器会忽略）。
pub const PLAINTEXT_PAD_BLOCK: usize = 128;
pub const PLAINTEXT_PAD_BYTE: u8 = b' ';
/// 协议上限 `NOTIFY_PLAINTEXT_MAX`（§3.5）：超了先截 `b` 再截 `t`。
pub const NOTIFY_PLAINTEXT_MAX: usize = 2048;
pub const PLAINTEXT_VERSION: u8 = 1;
/// 通知 id：base64url(16 字节)。
pub const NOTICE_ID_BYTES: usize = 16;

// ── send 结果处理（§2.6）────────────────────────────────────────
pub const ERROR_APNS_THROTTLED: &str = "apns_throttled";
pub const ERROR_MAINTENANCE: &str = "maintenance";
pub const ERROR_BAD_SIGNATURE: &str = "bad_signature";
/// 同一句柄连续这么多次 401 `bad_signature`（中间没有一次成功）就按推送不可用处理（§1.2）。
pub const PUSH_BAD_SIGNATURE_STREAK_MAX: u32 = 3;
pub const HTTP_INTERNAL: u16 = 500;
pub const HTTP_BAD_GATEWAY: u16 = 502;
/// 500 / 502 / 503 / 网络错误最多再发一次（§2.6「退避重试一次」）。
pub const PUSH_SEND_MAX_RETRIES: u32 = 1;
/// 500 / 502 / 网络错误没有 `Retry-After` 时的退避。
pub const PUSH_RETRY_BACKOFF_MS: u64 = 1_000;
/// `apns_throttled` 的 `Retry-After` 超过它就丢弃：届时通知已过时（§2.6 503 行）。
pub const PUSH_THROTTLED_WAIT_MAX_SECS: u64 = 60;
/// 429 与 `maintenance` 只在 `Retry-After` 很短时（如中转重启的 2 s）等一次，否则丢弃。
pub const PUSH_SHORT_WAIT_MAX_SECS: u64 = 5;
/// 作废句柄：含一次 stale 校时与一次 429/503 重试。
pub const PUSH_REVOKE_MAX_ATTEMPTS: u32 = 3;
