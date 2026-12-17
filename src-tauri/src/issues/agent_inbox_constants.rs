//! Agent 读待办与查人的常量（0.4.7 P7 / P4）。从 `constants.rs` 拆出，经 `constants` 原名转出，
//! 调用方照常用 `crate::issues::constants::…`。

/// Agent 待办计数（0.4.7 P7，head `inbox` 键）：本人逾期的任务数（进行中、截止时间早于现在）。
pub const OVERDUE_COUNT_SQL: &str =
    "SELECT COUNT(*) FROM issue WHERE phase = 'open' AND due_at IS NOT NULL AND due_at < ?1";
/// 外部任务的会话读本人待办（列表、计数）被拒时的说明。
pub const AGENT_INBOX_DENIED_MESSAGE: &str = "外部任务的会话不能读本人的待办";
/// 外部任务的会话查人被拒时的说明。
#[cfg_attr(feature = "me", allow(dead_code))]
pub const PERSON_LOOKUP_DENIED_MESSAGE: &str = "外部任务的会话不能查人";
/// 来源没有查人能力（或适配器还没落地）时的说明。
#[cfg_attr(feature = "me", allow(dead_code))]
pub const PERSON_LOOKUP_UNSUPPORTED_MESSAGE: &str = "这个来源暂不支持查人";
/// 查人（`issue action=lookup_person`）最多返回的条数。
#[cfg_attr(feature = "me", allow(dead_code))]
pub const PERSON_LOOKUP_MAX: usize = 10;
/// 查人关键词的最大字符数。
#[cfg_attr(feature = "me", allow(dead_code))]
pub const PERSON_LOOKUP_QUERY_MAX_CHARS: usize = 100;
/// 查人关键词为空或过长时的说明。
#[cfg_attr(feature = "me", allow(dead_code))]
pub const PERSON_LOOKUP_QUERY_INVALID_MESSAGE: &str = "查人关键词不能为空，也不能超过 100 个字";
