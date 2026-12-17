//! Agent 新建待办（Q98）的常量：来源准入、限速、授权依据、派发前缀与拒绝通知文案。

use super::constants::SourceRule;
use crate::issues::tier::Tier;

/// Agent 来源：不需要 @（是 Agent 自己提的），个人版也有；接入时最多授予到本地提交。
pub const AGENT_RULE: SourceRule = SourceRule {
    requires_directed: false,
    default_tier: Tier::Commit,
    team_only: false,
};

/// 同一来源对话在窗口内最多新建几条待办（不论之后接入还是拒绝）。无人值守时同样计数。
pub const AGENT_CREATE_WINDOW_MS: i64 = 10 * 60 * 1_000;
pub const AGENT_CREATE_MAX_PER_WINDOW: i64 = 5;
/// 新建回执与 list_mine 里带回的「近期被拒」条数上限（新的在前）。
pub const AGENT_REJECTED_LIST_MAX: i64 = 10;

/// 待接入记录 id 前缀（Agent 来源不是外部触发，没有确定性触发 id）。
pub const AGENT_INTAKE_ID_PREFIX: &str = "agt_";
/// `external_thread_id` 列：`agent:<来源对话 id>`。
pub const AGENT_THREAD_KEY_PREFIX: &str = "agent:";

/// 授权依据里的准入路径（规则名沿用 `BASIS_RULE_USER_ACCEPT`）。
pub const BASIS_PATH_AGENT_INTAKE: &str = "agent_intake";

/// 拒绝后发给来源对话的通知：发件人快照名与正文。
pub const AGENT_NOTICE_FROM_TITLE: &str = "StablEdge 待接受";
/// 通知的发件方不是任何对话：用一个不存在的 id，模型对它 reply 会因找不到对话而失败，
/// 不会把回复绕回来源对话自己。
pub const AGENT_NOTICE_FROM_THREAD: &str = "stabledge:issue-intake";
pub const AGENT_NOTICE_CHAIN_PREFIX: &str = "chain_";
pub const AGENT_REJECT_NOTICE_HEAD: &str = "用户拒绝了你新建的待办《";
pub const AGENT_REJECT_NOTICE_TITLE_CLOSE: &str = "》。";
pub const AGENT_REJECT_NOTICE_REASON_LABEL: &str = "原因：";
pub const AGENT_REJECT_NOTICE_TAIL: &str = "不要重复新建这条待办。";
/// 来源对话已被删除或隐藏，通知发不出去。
pub const AGENT_NOTICE_TARGET_GONE: &str = "来源对话已不存在";

/// 可见对话的项目（`user.db`）；查不到即不存在或已隐藏。
pub const VISIBLE_THREAD_WORKSPACE_SQL: &str =
    "SELECT workspace_uuid FROM thread WHERE id = ?1 AND is_hidden = 0";
