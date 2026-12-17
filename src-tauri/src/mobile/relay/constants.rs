//! 中转协议常量（中转协议 v2.2）。
//!
//! 与中转服务端、iOS 端、`relay/tools/mock_desktop.py` 必须逐字节一致，改动前先对向量。

/// 中转服务默认 HTTP 基础地址；WS 地址由它换 scheme 得到。设置项可覆盖。
/// 团队版这一行在前（`check-release-relay.mjs` 取第一处）；Me 固定连 relay.stabledge.com（跨设备对齐稿
/// r3 Q-511，和 README / PRIVACY 公开写的一致），导出 Me 开源仓库时要剥掉团队版这一行。
#[cfg(not(feature = "me"))]
pub const DEFAULT_RELAY_URL: &str = "https://relay.example.com";
#[cfg(feature = "me")]
pub const DEFAULT_RELAY_URL: &str = "https://relay.stabledge.com";
/// 二维码 `r` 字段上限（iOS 端同值校验）。
pub const RELAY_URL_MAX_CHARS: usize = 100;
pub const HTTPS_SCHEME: &str = "https";
pub const WSS_SCHEME: &str = "wss";

/// HMAC 签名规范串前缀（§1.2）。
pub const SIG_PREFIX: &str = "stabledge-relay/v1\n";
/// 入场票据 MAC 前缀（§1.1、§4.3）。
pub const JOIN_PREFIX: &str = "stabledge-relay/v1\njoin\n";
/// Noise prologue 前缀，后接 rv_id（§5.1）。
pub const PROLOGUE_PREFIX: &str = "stabledge-relay/v1|";
/// 签名值前缀。
pub const SIGNATURE_VERSION: &str = "v1=";

/// 恰好 32 字节，所以初始 h 直接取协议名，不做哈希。
pub const NOISE_PROTOCOL: &[u8] = b"Noise_IK_25519_ChaChaPoly_SHA256";
pub const NOISE_KEY_LEN: usize = 32;
pub const NOISE_DH_LEN: usize = 32;
pub const NOISE_HASH_LEN: usize = 32;
pub const NOISE_TAG_LEN: usize = 16;
pub const NOISE_NONCE_LEN: usize = 12;
/// ChaCha20-Poly1305 nonce 前 4 字节固定为 0，后 8 字节为小端计数。
pub const NOISE_NONCE_COUNTER_OFFSET: usize = 4;
pub const NOISE_MAX_MESSAGE: usize = 65535;
/// 握手 msg2 的载荷（§5.2）。
pub const NOISE_MSG2_PAYLOAD: &[u8] = br#"{"v":1}"#;

/// 记录头：1 字节 flags。
pub const RECORD_HEADER_LEN: usize = 1;
pub const RECORD_MAX_CHUNK: usize = NOISE_MAX_MESSAGE - NOISE_TAG_LEN - RECORD_HEADER_LEN;
/// 重组缓冲上限（§4.6），出站应用帧同样受限。
pub const MAX_APP_FRAME: usize = 64 * 1024;
pub const RECORD_FLAG_FIN: u8 = 0x01;

// ── 签名与票据（§1.1–1.2、§4.2–4.3）────────────────────────────
pub const METHOD_GET: &str = "GET";
pub const METHOD_POST: &str = "POST";
pub const RELAY_KEY_LEN: usize = 32;
/// 请求 nonce：base64url(16 字节)。
pub const REQUEST_NONCE_BYTES: usize = 16;
pub const PAIR_TAG: &str = "pair";
pub const DEVICE_TAG_PREFIX: &str = "d:";
/// 设备票据不过期（随 rv_id 作废）。
pub const DEVICE_TICKET_EXP: &str = "0";
pub const TICKET_SEPARATOR: char = '.';
/// 日志里秘密最多露出的前缀字符数。
pub const MASK_VISIBLE_CHARS: usize = 6;

// ── HTTP / WS 接口 ────────────────────────────────────────────
// http crate 的静态头名必须小写；HTTP 头不区分大小写。
pub const HEADER_TS: &str = "x-relay-ts";
pub const HEADER_NONCE: &str = "x-relay-nonce";
pub const HEADER_SIGNATURE: &str = "x-relay-signature";
pub const HEADER_SERVER_TIME: &str = "x-relay-server-time";
pub const CONTENT_TYPE_JSON: &str = "application/json; charset=utf-8";
pub const PATH_RV_REGISTER: &str = "/v1/rv/register";
pub const PATH_RV_HOST: &str = "/v1/rv/host";
pub const PATH_RV_ACCEPT: &str = "/v1/rv/accept";
pub const PATH_PUSH_SEND: &str = "/v1/push/send";
pub const PATH_RV_REVOKE: &str = "/v1/rv/revoke";
pub const PARAM_RV_ID: &str = "rv_id";
pub const PARAM_SID: &str = "sid";
pub const REGISTER_BODY: &str = "{}";
pub const RV_ID_PREFIX: &str = "r_";
pub const HTTP_TIMEOUT_SECS: u64 = 15;
/// 出码时最多等中转首次注册这么久；超时先出局域网码（不带 r/i/j），注册在后台继续。
pub const QR_RELAY_WAIT_MS: u64 = 3_000;
/// TCP + TLS + WS 升级整体时限。
pub const DIAL_TIMEOUT_SECS: u64 = 15;

// ── 控制连接（§4.2、§4.2.1、§4.7）──────────────────────────────
pub const CONTROL_MAX_MESSAGE: usize = 4096;
pub const CONTROL_PING_TEXT: &str = r#"{"t":"ping"}"#;
pub const CONTROL_PING_SECS: u64 = 25;
pub const CONTROL_IDLE_SECS: u64 = 75;
pub const BACKOFF_START_MS: u64 = 1_000;
pub const BACKOFF_MAX_MS: u64 = 60_000;
/// 抖动区间 [1-J, 1+J]。
pub const BACKOFF_JITTER: f64 = 0.2;
/// 连上超过这么久再断，退避从头算。
pub const STABLE_CONNECTION_SECS: u64 = 30;
/// 1012 service_restart：随机 0.5～5 s 后重连。
pub const RESTART_DELAY_MIN_MS: u64 = 500;
pub const RESTART_DELAY_MAX_MS: u64 = 5_000;
/// 校时后连续 3 次 401 即停（§1.2）。
pub const MAX_BAD_SIGNATURE_STREAK: u32 = 3;
pub const HTTP_UNAUTHORIZED: u16 = 401;
pub const HTTP_GONE: u16 = 410;
/// 中转手动封禁（`403 banned`，总对齐稿 v0.3 §14.3）：桌面走的接口只会因封禁回 403。
pub const HTTP_FORBIDDEN: u16 = 403;
pub const CLOSE_GOING_AWAY: u16 = 1001;
pub const CLOSE_SERVICE_RESTART: u16 = 1012;
pub const CLOSE_REVOKED: u16 = 4003;
pub const CLOSE_REPLACED: u16 = 4009;
/// 控制连接被封禁关闭：不重连、不清凭据（解封后用户重开手机连接即可）。
pub const CLOSE_BANNED: u16 = 4013;
pub const MSG_INCOMING: &str = "incoming";
pub const MSG_REVOKED: &str = "revoked";
pub const MSG_REJECT: &str = "reject";
pub const MSG_READY: &str = "ready";
/// 配对票据 exp 的上限（秒，2100-01-01）：中转拒收更远的 exp。出码取「十年后」远小于它，
/// 只在测试里断言这一点（`token.rs`），生产代码不需要再夹一次。
#[cfg(test)]
pub const PAIR_EXP_MAX_SECS: i64 = 4_102_444_800;
/// incoming 帧的 `exp` 是毫秒（票据 exp 秒 × 1000），比对配对码时换算。
pub const MS_PER_SEC: u64 = 1_000;

// ── 作废 rv（§6.1、§2.6）── 缺 Content-Type 中转回 400；不带 ts / nonce 头。
pub const REVOKE_CONTENT_TYPE: &str = "application/json";
pub const HEADER_RETRY_AFTER: &str = "retry-after";
/// 单次 revoke 最多发几次（含 429/503 按 Retry-After 重试与 stale 校时重签）。
pub const REVOKE_MAX_ATTEMPTS: u32 = 3;
/// 退役旧 rv 时最多试几轮 revoke（每轮间按退避等待，约 30 s）：旧中转可能永远连不上，
/// 超过就放弃作废、丢弃旧凭据，去新地址注册。
pub const RETIRE_MAX_ATTEMPTS: u32 = 6;
pub const REVOKE_RETRY_DEFAULT_SECS: u64 = 2;
pub const REVOKE_RETRY_AFTER_MAX_SECS: u64 = 30;
pub const HTTP_BAD_REQUEST: u16 = 400;
pub const HTTP_TOO_MANY_REQUESTS: u16 = 429;
pub const HTTP_UNAVAILABLE: u16 = 503;
pub const ERROR_STALE_TIMESTAMP: &str = "stale_timestamp";

// ── 数据会话（§4.5）───────────────────────────────────────────
pub const READY_TIMEOUT_SECS: u64 = 15;
pub const HANDSHAKE_TIMEOUT_SECS: u64 = 10;
/// 鉴权 MAC 的通道绑定串：`"noise:" ‖ b64u(h)`（与 iOS RelaySocket 一致）。
pub const NOISE_BINDING_PREFIX: &str = "noise:";
