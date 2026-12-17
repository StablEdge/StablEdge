//! 回写来源（Q175-D4）的常量：正文上限与兜底文案、支持的来源、延后时长、种类字面值。
//!
//! 对面是同事或外部平台，文案不随本机界面语言变化（与拒绝通知、飞书回执同口径）。

use super::types::IntakeSource;

/// 回写正文的字数上限（本人可在确认弹窗里改，超出截断）。
pub const WRITEBACK_BODY_MAX_CHARS: usize = 4_000;
/// 完成回写的兜底正文：`「{任务名}」已完成。`
pub const WRITEBACK_DONE_OPEN: &str = "「";
pub const WRITEBACK_DONE_CLOSE: &str = "」已完成。";
/// 接入回执：有截止时间时写「已接入，{截止}前给你」，没有时只写「已接入」。
pub const INTAKE_RECEIPT_TEXT: &str = "已接入";
pub const INTAKE_RECEIPT_DUE_OPEN: &str = "已接入，";
pub const INTAKE_RECEIPT_DUE_CLOSE: &str = "前给你";
/// 截止时间在回执里的格式（本机时区）。
pub const INTAKE_RECEIPT_DUE_FORMAT: &str = "%m-%d";

/// 第一批支持回写的来源。同事、团队指派（及钉钉、Telegram、微信等渠道）是第二批，
/// 在 [`super::writeback::supported`] 里加上并在 `writeback_send` 接上发送出口即可。
pub const WRITEBACK_SOURCES: &[IntakeSource] = &[
    IntakeSource::Github,
    IntakeSource::Feishu,
    IntakeSource::FeishuProject,
    IntakeSource::Agent,
];
/// 接入回执经回复队列发的来源。飞书在认领入列时已由渠道钩子回过一句，不再重复。
pub const INTAKE_RECEIPT_SOURCES: &[IntakeSource] = &[
    IntakeSource::Github,
    IntakeSource::FeishuProject,
    IntakeSource::Agent,
];
// 只在团队版提供的来源（个人版下回写延后）不再单列：取准入表的 `team_only`
// （`gate::source_rule`，外部平台来自平台规格表），两处不会对不上。
/// 发送通道暂不可用（个人版、会话租约过期）时延后这么久再看，不计失败次数。
pub const WRITEBACK_DEFER_MS: i64 = 60_000;

/// 准入校验（`issue_intake_check`）探测 github.com 账号能否连通的总时限（含 forge 客户端内部重试）。
/// 超时只报「无法确认」，不当作没有账号。
pub const FORGE_CHECK_TIMEOUT_MS: u64 = 8_000;

/// HTTP 状态：5xx 是平台瞬时错误，自动重试；其余 4xx 重试也没用。
pub const HTTP_SERVER_ERROR_MIN: u16 = 500;
/// 回写评论正文与标记之间的分隔。
pub const WRITEBACK_MARKER_SEPARATOR: &str = "\n\n";

/// 回写发送失败、本人能看懂的原因（经 `ISSUE_WRITEBACK_FAILED` 包一层）。
pub const UNSUPPORTED_SOURCE: &str = "这个来源暂时不支持回复";
pub const NO_TARGET: &str = "这条任务没有可回复的来源";
pub const BAD_TARGET: &str = "回复目标格式不对";
pub const TEAM_ONLY_DEFERRED: &str = "这个来源只在团队版提供，切回团队版账号后会自动发出";
pub const PLATFORM_REJECTED: &str = "GitHub 拒绝了这条评论";
pub const PLATFORM_UNAVAILABLE: &str = "GitHub 暂时不可用";
