//! 前端 `logger.warn` / `logger.error`（以及链路取证 `logger.hostTrace`）的落盘入口。
//!
//! 前端日志原本只进 devtools console（dev 下才桥到宿主），用户反馈问题时 host.log 里
//! 查不到前端发生了什么。这里把前端批量转发来的条目写进 host.log：复用同一个 tracing
//! subscriber，因而与宿主日志同一份文件、同一套非阻塞队列与 5MB 轮转，不另起存储域。
//!
//! 前端已经脱敏、截断并合并重复；宿主侧仍按"不信任入参"再脱敏、再截断、限制批大小，
//! 防止异常前端把巨量内容灌进日志。写入只是投递到有界队列，不会失败回传前端，
//! 也就不会触发前端"转发失败 → 再记一条错误"的循环。

#[cfg(feature = "gui")]
use serde::Deserialize;
#[cfg(feature = "gui")]
use specta::Type;

#[cfg(feature = "gui")]
use crate::security::redaction::redact_and_truncate;

/// tracing target；host.log 每行的 `frontend:` 段即来自这里。
pub const FRONTEND_LOG_TARGET: &str = "frontend";
/// 前端链路取证（info / debug，如 `[ime-anchor]`）的 tracing target。
///
/// 与 [`FRONTEND_LOG_TARGET`] 分开：后者在过滤器里被显式限定为 `warn`。这里不加显式指令，
/// 走默认 INFO（info 落盘、debug 丢弃），这样 `RUST_LOG=renderer_trace=debug` 才能放开 debug——
/// 同 target 的 `add_directive` 会覆盖环境变量里的同名指令。
///
/// **不能以 [`FRONTEND_LOG_TARGET`] 开头**：`EnvFilter` 的 target 指令按字符串前缀匹配，
/// 叫 `frontend_trace` 时会命中 `frontend=warn`，info 在发布版里全被丢掉。
#[cfg(feature = "gui")]
pub const FRONTEND_TRACE_TARGET: &str = "renderer_trace";
/// 行首来源标记，便于 `grep "[frontend]"` 直接筛出前端日志。
#[cfg(feature = "gui")]
pub const FRONTEND_LOG_SOURCE_TAG: &str = "[frontend]";
/// 单条最大字符数；与前端 `FRONTEND_LOG_MAX_MESSAGE_CHARS` 保持一致。
#[cfg(feature = "gui")]
pub const FRONTEND_LOG_MAX_MESSAGE_CHARS: usize = 2_000;
/// 单批最多落盘条数；超出的条目合并成一行丢弃计数。前端单批不会超过该值。
#[cfg(feature = "gui")]
pub const FRONTEND_LOG_MAX_BATCH_ENTRIES: usize = 50;

/// 前端转发的级别。`logger.warn` / `logger.error` 发 warn / error；info / debug 只来自
/// `logger.hostTrace`（普通 `logger.info` / `logger.debug` 仍不进入本通道），写在
/// [`FRONTEND_TRACE_TARGET`] 上。
#[cfg(feature = "gui")]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum FrontendLogLevel {
    Warn,
    Error,
    Info,
    Debug,
}

/// 一条前端日志（已在前端合并重复：`count` 为合并的次数，至少为 1）。
#[cfg(feature = "gui")]
#[derive(Debug, Clone, Deserialize, Type)]
pub struct FrontendLogEntry {
    pub level: FrontendLogLevel,
    pub message: String,
    pub count: u32,
}

/// 把一条前端日志格式化成 host.log 的消息正文：来源标记 + 脱敏截断后的正文 + 重复计数。
#[cfg(feature = "gui")]
pub fn format_entry(entry: &FrontendLogEntry) -> String {
    let body = redact_and_truncate(&entry.message, FRONTEND_LOG_MAX_MESSAGE_CHARS);
    if entry.count > 1 {
        format!("{FRONTEND_LOG_SOURCE_TAG} {body} (x{})", entry.count)
    } else {
        format!("{FRONTEND_LOG_SOURCE_TAG} {body}")
    }
}

/// 逐条写入 host.log；超出批上限的部分只记一行丢弃数。
#[cfg(feature = "gui")]
pub fn write_batch(entries: &[FrontendLogEntry]) {
    for entry in entries.iter().take(FRONTEND_LOG_MAX_BATCH_ENTRIES) {
        let line = format_entry(entry);
        match entry.level {
            FrontendLogLevel::Warn => tracing::warn!(target: FRONTEND_LOG_TARGET, "{line}"),
            FrontendLogLevel::Error => tracing::error!(target: FRONTEND_LOG_TARGET, "{line}"),
            FrontendLogLevel::Info => tracing::info!(target: FRONTEND_TRACE_TARGET, "{line}"),
            FrontendLogLevel::Debug => tracing::debug!(target: FRONTEND_TRACE_TARGET, "{line}"),
        }
    }
    let overflow = entries.len().saturating_sub(FRONTEND_LOG_MAX_BATCH_ENTRIES);
    if overflow > 0 {
        tracing::warn!(
            target: FRONTEND_LOG_TARGET,
            "{FRONTEND_LOG_SOURCE_TAG} batch over limit, dropped {overflow} entries"
        );
    }
}

#[cfg(all(test, feature = "gui"))]
mod tests;
