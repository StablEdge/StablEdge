//! 主从对话的规则常量。

/// 每个主对话最多挂多少个从对话；左栏一组再多就难以浏览。
pub const THREAD_LINK_MAX_SLAVES: usize = 12;

/// 每轮下发给 sidecar 的对话标题、项目名字符上限（head `co_conversations` /
/// `lead_conversation`）；与左栏标题同阶，超出截断加省略号。
pub const TURN_CONTEXT_TEXT_MAX_CHARS: usize = 80;
/// 截断后补的省略号。
pub const TURN_CONTEXT_ELLIPSIS: char = '…';
