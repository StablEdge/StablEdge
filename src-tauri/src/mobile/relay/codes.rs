//! `mobile_relay_*` 域集中错误码（对应《工程化强制性要求》§九 E1）。
//!
//! 命令层与 `mobile_relay_state` 事件里的 `code` 只取本文件常量；
//! 前端 `src/platform/errorCodes.ts` 与 `docs/error-codes.md` 同步登记。

/// 中转地址不是合法的 https 基础地址（或超过二维码 `r` 字段上限）。
pub const MOBILE_RELAY_URL_INVALID: &str = "MOBILE_RELAY_URL_INVALID";
/// `mobile_relay_url_set` 收到非空地址：用户 11-09 定不再支持自定义中转，只走内置地址。
pub const MOBILE_RELAY_URL_FIXED: &str = "MOBILE_RELAY_URL_FIXED";
/// 中转地址校验通过但写账本失败。
pub const MOBILE_RELAY_URL_SAVE_FAILED: &str = "MOBILE_RELAY_URL_SAVE_FAILED";
/// 中转开关（`mobile_relay_set_enabled`）写账本失败。
pub const MOBILE_RELAY_ENABLED_SAVE_FAILED: &str = "MOBILE_RELAY_ENABLED_SAVE_FAILED";
/// `POST /v1/rv/register` 失败：网络错误、非 2xx、响应缺字段或 `rv_secret` 非法。
pub const MOBILE_RELAY_REGISTER_FAILED: &str = "MOBILE_RELAY_REGISTER_FAILED";
/// 控制连接暂时连不上中转，正在按退避重连。
pub const MOBILE_RELAY_UNREACHABLE: &str = "MOBILE_RELAY_UNREACHABLE";
/// 中转作废了本机的 `rv_id`（`{"t":"revoked"}` 或关闭码 4003），已停止重连。
pub const MOBILE_RELAY_REVOKED: &str = "MOBILE_RELAY_REVOKED";
/// 另一个进程用同一 `rv_id` 登记了控制连接（关闭码 4009），已停止重连。
pub const MOBILE_RELAY_REPLACED: &str = "MOBILE_RELAY_REPLACED";
/// 中转封禁了本机（HTTP 403 `banned` 或关闭码 4013）：已停止重连，凭据保留。
pub const MOBILE_RELAY_BANNED: &str = "MOBILE_RELAY_BANNED";
/// 校时后仍连续 3 次 401 `bad_signature`：`rv_secret` 可能失配，已停止重连。
pub const MOBILE_RELAY_BAD_SIGNATURE: &str = "MOBILE_RELAY_BAD_SIGNATURE";
/// 重新注册前作废旧 `rv_id`（`POST /v1/rv/revoke`）没成功：保留旧凭据，按退避重试。
pub const MOBILE_RELAY_REVOKE_FAILED: &str = "MOBILE_RELAY_REVOKE_FAILED";
/// 读不到钥匙串里的中转凭据 / Noise 私钥：本轮不起中转，下次启用再试。
pub const MOBILE_RELAY_VAULT_UNAVAILABLE: &str = "MOBILE_RELAY_VAULT_UNAVAILABLE";
/// `POST /v1/push/send` 回 410 `handle_gone`：本地句柄已删，该设备推送不可用，等手机重报。
pub const MOBILE_RELAY_PUSH_GONE: &str = "MOBILE_RELAY_PUSH_GONE";
/// 中转推送这一条已放弃（429 / maintenance / 重试一次后仍 5xx / 网络错误 / 加密失败）。
pub const MOBILE_RELAY_PUSH_FAILED: &str = "MOBILE_RELAY_PUSH_FAILED";
