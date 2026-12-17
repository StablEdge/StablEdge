//! 支 7b 应答里的字段名与取值（同图形版 DTO）：任务、回写、执行封顶、进度、派出记录、白名单是
//! camelCase，问题表是 snake_case。经 [`super`] 再导出。

/// 任务（`IssueRecord`、`IssueDetail`、`IssueTodoInfo`）的字段，和新建任务的入参。
pub mod issue {
    pub const ISSUE: &str = "issue";
    pub const TODO: &str = "todo";
    pub const ID: &str = "id";
    pub const TITLE: &str = "title";
    pub const DESCRIPTION: &str = "description";
    pub const STATUS: &str = "status";
    pub const QUESTION: &str = "question";
    pub const ESCALATION_TIER: &str = "escalationTier";
    /// 同事任务（`issues_panel::colleague`，只有团队版有）。
    #[cfg(not(feature = "me"))]
    pub const COLLEAGUE: &str = "colleague";
    #[cfg(not(feature = "me"))]
    pub const SHARE_UUID: &str = "shareUuid";
    #[cfg(not(feature = "me"))]
    pub const ROLE: &str = "role";
    pub const DELETED: &str = "deleted";
    pub const DELETABLE: &str = "deletable";
    pub const RESTORABLE: &str = "restorable";
    pub const PRIVATE: &str = "private";
    pub const READ_ONLY: &str = "readOnly";
    pub const UPDATED_AT: &str = "updatedAt";
    pub const HISTORY: &str = "history";
    pub const ACCEPTANCE: &str = "acceptance";
    pub const PRIORITY: &str = "priority";
    pub const ASSIGNEE_KIND: &str = "assigneeKind";
    pub const MERGE_ON_ACCEPT: &str = "mergeOnAccept";
    pub const LINKS: &str = "links";
    /// 负责人是本人（终端只建本人的待办，派给 Agent / 同事走对话里的派发卡）。
    pub const ASSIGNEE_SELF: &str = "self";
    /// 新建时的默认优先级（同图形版 `DEFAULT_PRIORITY`）。
    pub const DEFAULT_PRIORITY: i64 = 0;
    /// 同事任务里本人是接收方。
    #[cfg(not(feature = "me"))]
    pub const ROLE_ASSIGNEE: &str = "assignee";
    /// 历史条目（`IssueHistoryEntry`）的时刻与正文。
    pub const AT: &str = "at";
    pub const TEXT: &str = "text";
}

/// 任务的派生状态 `status`。
pub mod status {
    pub const DELIVERY_FAILED: &str = "delivery_failed";
    pub const AWAITING_ANSWER: &str = "awaiting_answer";
    pub const AWAITING_REVIEW: &str = "awaiting_review";
    pub const STUCK: &str = "stuck";
    pub const AWAITING_AGENT_REVIEW: &str = "awaiting_agent_review";
    pub const QUEUED: &str = "queued";
    pub const RUNNING: &str = "running";
    pub const ENDED: &str = "ended";
}

/// 回写、执行封顶、进度、派出记录、审计待上传数的字段与取值。
pub mod detail {
    pub const SUPPORTED: &str = "supported";
    pub const TARGET: &str = "target";
    pub const STATE: &str = "state";
    pub const EFFECT_ID: &str = "effectId";
    pub const BODY: &str = "body";
    pub const LAST_ERROR: &str = "lastError";
    pub const APPLICABLE: &str = "applicable";
    pub const EFFECTIVE: &str = "effective";
    pub const MANUAL: &str = "manual";
    pub const DONE: &str = "done";
    pub const TOTAL: &str = "total";
    pub const ASSIGNEE_DISPLAY: &str = "assigneeDisplay";
    pub const DISPATCHED_AT: &str = "dispatchedAt";
    pub const OUTCOME: &str = "outcome";
    pub const AUDIT: &str = "audit";
    pub const CONTEXT: &str = "context";
    /// 回写 `state`：草稿待发、发送失败。
    pub const STATE_DRAFT: &str = "draft";
    pub const STATE_FAILED: &str = "failed";
    /// 执行封顶 `effective` / `manual`：允许、不允许。
    pub const ALLOW: &str = "allow";
    pub const DENY: &str = "deny";
}

/// 问题表（`ThreadQuestionPendingAll` 的条目与 `ThreadQuestion`）的字段。
pub mod question {
    pub const QUESTION: &str = "question";
    pub const MASTER_TITLE: &str = "master_title";
    pub const SOURCE_THREAD_TITLE: &str = "source_thread_title";
    pub const ID: &str = "id";
    pub const TITLE: &str = "title";
    pub const BODY: &str = "body";
    pub const OPTIONS: &str = "options";
    pub const REVISION: &str = "revision";
    pub const CARD_KIND: &str = "card_kind";
}

/// 白名单（`DispatchAllowlistView`）的字段。只有团队版用（StablEdge Me 不编）。
#[cfg(not(feature = "me"))]
pub mod allowlist {
    pub const ENTRIES: &str = "entries";
    pub const USER_UUID: &str = "userUuid";
    pub const NAME: &str = "name";
    pub const EXPIRES_AT: &str = "expiresAt";
    pub const EXPIRED: &str = "expired";
    pub const ACTIVE: &str = "active";
    pub const MAX_ACTIVE: &str = "maxActive";
}
