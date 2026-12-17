//! 无界面前端的结果分类和 `stabledge exec` 的退出码（对齐稿 v1.1 §4.4，登记在 `docs/error-codes.md`
//! 「ACP 适配 / exec」）。宿主 / DAB 的原码先归成 [`Category`]，exec 按类给退出码，ACP 按类给 JSON-RPC 错误。
//! 只按码分类，不按供应商或模型分。

use crate::app_server::codes::{
    EXIT_HANDSHAKE_REJECTED, EXIT_HOST_LOST, EXIT_HOST_UNAVAILABLE, EXIT_OK,
};
use crate::protocol::codes;

/// 这一轮失败（其它）。
pub const EXIT_FAILED: i32 = 1;
/// 参数错误（本地解析，或宿主回参数类错误）。
pub const EXIT_USAGE: i32 = 2;
pub const EXIT_UNAVAILABLE: i32 = EXIT_HOST_UNAVAILABLE;
pub const EXIT_LOST: i32 = EXIT_HOST_LOST;
/// 握手被拒、版本或能力不够。
pub const EXIT_REJECTED: i32 = EXIT_HANDSHAKE_REJECTED;
pub const EXIT_SUCCESS: i32 = EXIT_OK;
/// 没登录 / 登录失效 / 要改密码。
pub const EXIT_AUTH: i32 = 10;
/// 额度或余额不足。
pub const EXIT_QUOTA: i32 = 11;
/// 被拒绝（账号、企业、策略、强制更新）。
pub const EXIT_DENIED: i32 = 12;
/// 对话正忙（什么都没做，可稍后重试）。
pub const EXIT_BUSY: i32 = 13;
/// `--timeout` 到了（同 `timeout(1)`）。
pub const EXIT_TIMEOUT: i32 = 124;
/// Ctrl+C 中止（128 + SIGINT）。
pub const EXIT_INTERRUPTED: i32 = 130;

/// 输出被截断的标记（流式终态契约 events.md §2.1.2 的稳定标记）：ACP 的 stopReason `max_tokens`，
/// exec 仍按结局给退出码。
pub const MAX_TOKENS_CODE: &str = "max_tokens_truncated";

/// 失败的这一轮是不是输出被截断：现在 DAB 只把标记写进错误原文（`turn_end.error`，`code` 为空），
/// 以后放进结构化的 `code` 也认；都不分大小写。
pub fn truncated(code: Option<&str>, message: Option<&str>) -> bool {
    code.is_some_and(|code| code.trim().eq_ignore_ascii_case(MAX_TOKENS_CODE))
        || message.is_some_and(|text| text.to_ascii_lowercase().contains(MAX_TOKENS_CODE))
}

/// 前端自己报的码（exec 的 json / jsonl `code`、ACP 错误的 `data.code`）。
/// 宿主应答缺必需字段（宿主的缺陷）。
pub const BAD_REPLY_CODE: &str = "CLI_BAD_REPLY";
/// 宿主太旧，缺这条路径要的能力位（`message` 写缺哪一项）。
pub const CAPABILITY_MISSING_CODE: &str = "CLI_CAPABILITY_MISSING";
/// 参数不对（本地解析）。
pub const USAGE_CODE: &str = "CLI_USAGE";
/// `--timeout` 到了，已中止这一轮。
pub const TIMEOUT_CODE: &str = "CLI_TIMEOUT";
/// Ctrl+C，已中止这一轮。
pub const INTERRUPTED_CODE: &str = "CLI_INTERRUPTED";
/// 连上的宿主是另一个形态（团队版 / Me，见 `handshake::flavor_mismatch`）。
pub const FLAVOR_MISMATCH_CODE: &str = "CLI_FLAVOR_MISMATCH";
/// 没登录（同宿主 `turn.send` 回的码）。
pub const NOT_LOGGED_IN_CODE: &str = "TUI_BRIDGE_NOT_READY";
/// 宿主中途断开（ACP `data.code`、exec `code`）。
pub const HOST_LOST_CODE: &str = "APP_SERVER_HOST_LOST";
/// 宿主起不来 / 连不上（同 GUI 壳转发器）。
pub use crate::app_server::codes::APP_SERVER_HOST_UNAVAILABLE as HOST_UNAVAILABLE_CODE;

/// 原码的类别。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Category {
    Auth,
    Quota,
    Denied,
    Busy,
    BadRequest,
    Other,
}

const AUTH_CODES: [&str; 2] = ["TUI_BRIDGE_NOT_READY", "DESKTOP_SESSION_REVOKED"];
const AUTH_PREFIXES: [&str; 1] = ["DESKTOP_TOKEN_"];
const AUTH_SUFFIXES: [&str; 1] = ["PASSWORD_CHANGE_REQUIRED"];
const QUOTA_CODES: [&str; 3] = [
    "PERSONAL_BALANCE_INSUFFICIENT",
    "QUOTA_EXHAUSTED",
    "PROVIDER_QUOTA_EXHAUSTED",
];
const DENIED_CODES: [&str; 10] = [
    "REAL_NAME_REQUIRED",
    "PERSONAL_CHAT_NOT_ENABLED",
    "NO_AVAILABLE_MODELS",
    "TUI_BRIDGE_NO_MODEL",
    "USER_NOT_USABLE",
    "USER_IDENTITY_REQUIRED",
    "AGENT_ACCESS_DENIED",
    "DESKTOP_PRODUCT_DISABLED",
    "BILLING_ENTERPRISE_CONTEXT_REQUIRED",
    codes::UPDATE_REQUIRED,
];
/// 各类策略拒绝（模型策略、企业策略……）码里都带这一段。
const POLICY_INFIX: &str = "_POLICY_";
const BAD_REQUEST_CODES: [&str; 4] = [
    "TUI_BRIDGE_BAD_REQUEST",
    "TUI_BRIDGE_TOO_MANY_ATTACHMENTS",
    "TUI_BRIDGE_ATTACHMENT_TOO_LARGE",
    codes::MODE_UNSUPPORTED,
];

/// 原码归类；不认识的归 [`Category::Other`]。
pub fn classify(code: &str) -> Category {
    let code = code.trim();
    if AUTH_CODES.contains(&code)
        || AUTH_PREFIXES.iter().any(|prefix| code.starts_with(prefix))
        || AUTH_SUFFIXES.iter().any(|suffix| code.ends_with(suffix))
    {
        return Category::Auth;
    }
    if QUOTA_CODES.contains(&code) {
        return Category::Quota;
    }
    if DENIED_CODES.contains(&code) || code.contains(POLICY_INFIX) {
        return Category::Denied;
    }
    if code == codes::TURN_BUSY {
        return Category::Busy;
    }
    if BAD_REQUEST_CODES.contains(&code) {
        return Category::BadRequest;
    }
    Category::Other
}

/// 失败的退出码（成功、超时、中止由调用方另判）。
pub fn exit_for(category: Category) -> i32 {
    match category {
        Category::Auth => EXIT_AUTH,
        Category::Quota => EXIT_QUOTA,
        Category::Denied => EXIT_DENIED,
        Category::Busy => EXIT_BUSY,
        Category::BadRequest => EXIT_USAGE,
        Category::Other => EXIT_FAILED,
    }
}

#[cfg(test)]
#[path = "codes_tests.rs"]
mod tests;
