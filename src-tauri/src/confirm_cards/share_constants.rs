//! 转发卡（`share_confirm`）的字段名、取值与上限。题面字段同 sidecar `share_context/constants.py`
//! 与图形版 `entities/chat/shareConfirmKind.ts`；发 UB 的取值同 `colleague-share/protocol.ts`；
//! 上限同 `colleague-share/constants.ts` 的 `SHARE_LIMITS`。

/// 题面：`questions[i].share`。
pub(crate) const SPEC_FIELD: &str = "share";
pub(crate) const FIELD_RECIPIENTS: &str = "recipients";
pub(crate) const FIELD_SCOPE: &str = "content_scope";
pub(crate) const FIELD_NOTE: &str = "note";
pub(crate) const FIELD_THREAD_ID: &str = "thread_id";
pub(crate) const FIELD_SOURCE: &str = "source";
pub(crate) const FIELD_BEFORE_TURN_ID: &str = "before_turn_id";

/// 本人在终端里改的字段（`question.confirm` 的 `edits`）。
pub(crate) mod edit {
    pub const RECIPIENTS: &str = "recipients";
    pub const USER_UUID: &str = "user_uuid";
    pub const NAME: &str = "name";
    pub const NOTE: &str = "note";
    pub const MESSAGE: &str = "message";
    pub const SELECTED_KEYS: &str = "selected_keys";
    pub const KEEP_IDS: &str = "keep_ids";
    pub const SUMMARY_TEXT: &str = "summary_text";
    pub const REPLY_MODE: &str = "reply_mode";
}

/// Agent 选的内容范围。
pub(crate) const SCOPE_LAST_TURN: &str = "last_turn";
pub(crate) const SCOPE_SELECTED: &str = "selected";
pub(crate) const SCOPE_SUMMARY: &str = "summary";
pub(crate) const SCOPE_MESSAGE: &str = "message";

/// 发给 UB 的 `kind` / `via` / `origin` / `source.client` / `reply_mode`。
pub(crate) const KIND_MESSAGE: &str = "message";
pub(crate) const KIND_SELECTION: &str = "selection";
pub(crate) const KIND_THREAD_SUMMARY: &str = "thread_summary";
pub(crate) const VIA_AGENT_CARD: &str = "agent_card";
pub(crate) const SOURCE_CLIENT: &str = "desktop";
pub(crate) const REPLY_MODE_GROUP: &str = "group";
pub(crate) const REPLY_MODES: &[&str] = &[REPLY_MODE_GROUP, "private"];
/// create 回执里收件人被拒收的状态。
pub(crate) const RECIPIENT_REJECTED: &str = "rejected";
/// 摘要的来源。
pub(crate) const GENERATED_BY_SIDECAR: &str = "sidecar";
pub(crate) const GENERATED_BY_USER: &str = "user";

/// 消息角色。
pub(crate) const ROLE_USER: &str = "user";
pub(crate) const ROLE_ASSISTANT: &str = "assistant";

/// 上限（`SHARE_LIMITS`）。
pub(crate) const RECIPIENTS_MAX: usize = 20;
pub(crate) const TEXT_MAX_BYTES: usize = 65_536;
pub(crate) const SELECTION_MAX: usize = 50;
/// 留言按 UTF-16 码元截断（同图形版 `slice`）。
pub(crate) const NOTE_MAX_UTF16: usize = 500;
pub(crate) const SUMMARY_MAX_BYTES: usize = 8_192;
/// 摘要请求带的历史条数。
pub(crate) const SUMMARY_HISTORY_MAX: usize = 200;
/// 收件人匹配：同名候选最多列几位。
pub(crate) const CANDIDATES_MAX: usize = 5;
/// 勾选候选在卡上的摘录长度（字符）。
pub(crate) const EXCERPT_MAX_CHARS: usize = 80;

/// 收件人匹配结果。
pub(crate) const MATCH_EXACT: &str = "exact";
pub(crate) const MATCH_AMBIGUOUS: &str = "ambiguous";
pub(crate) const MATCH_MISSING: &str = "missing";

/// 卡上提示「管理员可见」的语言键（客户端按自己的语言渲染）。
pub(crate) const NOTICE_KEY: &str = "common.adminVisibleNotice";

/// 回执（给模型看的协议文本，同图形版 `shareReceipt.ts`，不走多语言）。
pub(crate) const RECEIPT_NAME_SEPARATOR: &str = ", ";
pub(crate) const RECEIPT_PART_SEPARATOR: &str = " ";

/// `Delivered to {names} (share {share_uuid}).`
pub(crate) fn receipt_delivered(names: &str, share_uuid: &str) -> String {
    format!("Delivered to {names} (share {share_uuid}).")
}

/// `Not delivered to {names}.`
pub(crate) fn receipt_rejected(names: &str) -> String {
    format!("Not delivered to {names}.")
}

/// 摘要历史里要剥掉的续接前缀（同图形版 `stores/historyAssembly.ts` 的 `SUMMARY_HANDOFF_PREFIX`）。
pub(crate) const SUMMARY_HANDOFF_PREFIX: &str = "This conversation was compacted from an earlier, longer exchange. Below is the handoff state capturing everything needed to continue. Large tool outputs were intentionally omitted — re-run the referenced tools/paths if full detail is required. Continue the work naturally based on this context.\n\n";

/// 进程里最多给几张转发卡记备忘（幂等键、摘要、执行状态）。
pub(crate) const MEMO_MAX: usize = 64;
