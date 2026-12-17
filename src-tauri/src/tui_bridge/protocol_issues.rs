//! 任务、问题表与派发白名单（支 7b）的线上常量：方法名、能力串、推送事件。经 `protocol::issues` 再导出。
//!
//! 和 `protocol.rs` 一样，`scripts/gen-bridge-protocol-doc.mjs` 扫描 `tui_bridge/protocol*.rs`
//! 生成 `docs/桥协议.md`：常量上的 `///` 注释就是文档里的说明。分派在 `tui_bridge/manage/issues/`。
//!
//! 共同约定：只做包装，每个方法调 `commands::*_core` 里从图形版命令拆出的核心函数，两边行为一致。写操作
//! 签当前账号的作用域令牌，签不出回 `TUI_BRIDGE_NOT_READY`；服务层错误原样透传（`ISSUE_*`、`QUESTION_*`、
//! `DISPATCH_ALLOWLIST_*`、`SCOPE_*`，见 `docs/error-codes.md` §89）。参数名 snake_case；应答的条目字段同
//! 图形版 DTO（任务、回写、执行封顶、派出记录、白名单为 camelCase，问题表为 snake_case），列表包成
//! `{items: [..]}`。破坏性操作要带 `confirm: true`，没带回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`、什么都不做。

/// 方法名。
pub(super) mod methods {
    /// 任务列表（能力 `issues.manage`）：`{open_only?: bool}`（默认 `false` 列全部），回 `{items: [IssueRecord]}`，按优先级、创建时间排。
    pub const ISSUES_LIST: &str = "issues.list";
    /// 收件箱：`{}`，回 `IssueInbox`（只含「需要我处理」的任务）。
    pub const ISSUES_INBOX: &str = "issues.inbox";
    /// 一条任务的详情：`{id}`，回 `IssueDetail`（`{issue, links, history, mandate, todo?}`）。
    pub const ISSUES_GET: &str = "issues.get";
    /// 执行进度摘要：`{issue_id}`，回 `IssueProgress`（`{done, total, steps, lastActivityAt}`）。
    pub const ISSUES_PROGRESS: &str = "issues.progress";
    /// 新建并派发（写）：`{input: IssueCreateInput}`（同图形版新建弹窗，camelCase），回 `IssueRecord`。
    pub const ISSUES_CREATE: &str = "issues.create";
    /// 本人补充说明或回答提问（写）：`{id, text}`，回 `IssueRecord`。
    pub const ISSUES_REPLY: &str = "issues.reply";
    /// 本人验收（写）：`{id, accept: bool, reason?}`（打回时写原因），回 `IssueRecord`。
    pub const ISSUES_REVIEW: &str = "issues.review";
    /// 停止（写，破坏性）：`{id, reason?, confirm: true}`，结束为 cancelled 并撤回授权，回 `IssueRecord`。
    pub const ISSUES_STOP: &str = "issues.stop";
    /// 驳回被拦下的越档动作（写）：`{id, approve: false}`，回 `IssueRecord`。终端只能驳回：`approve: true` 回
    /// [`super::codes::ESCALATION_APPROVE_HOST_ONLY`]、什么都不做；批准（补签授权或一次性放行，Q196）只能在图形版点。
    pub const ISSUES_ESCALATION_DECIDE: &str = "issues.escalation.decide";
    /// 删除本人的待办（写，破坏性）：`{id, confirm: true}`，软删，未结束的以 cancelled 结束，回 `IssueRecord`。
    pub const ISSUES_DELETE: &str = "issues.delete";
    /// 恢复已删除的待办（写）：`{id}`，回 `IssueRecord`。
    pub const ISSUES_RESTORE: &str = "issues.restore";
    /// 标 / 取消私密（写）：`{id, is_private: bool}`，回 `IssueRecord`。
    pub const ISSUES_SET_PRIVATE: &str = "issues.set_private";
    /// 一个任务的回写情况：`{issue_id}`，回 `IssueWritebackView`（发送身份只给账号名，不带令牌）。
    pub const ISSUES_WRITEBACK_GET: &str = "issues.writeback.get";
    /// 回写等本人处理（草稿未发、发送失败）的任务：`{}`，回 `{items: [IssueWritebackAttention]}`。
    pub const ISSUES_WRITEBACK_ATTENTION: &str = "issues.writeback.attention";
    /// 建（或复用）一条回写草稿（写）：`{issue_id}`，回 `IssueWritebackView`。
    pub const ISSUES_WRITEBACK_OPEN: &str = "issues.writeback.open";
    /// 确认发送（写）：`{effect_id, body}`（可改过正文），草稿转待发并立即唤醒轮询，回 `IssueWritebackView`。
    pub const ISSUES_WRITEBACK_SEND: &str = "issues.writeback.send";
    /// 不回写（写）：`{effect_id}`，回 `IssueWritebackView`。
    pub const ISSUES_WRITEBACK_SKIP: &str = "issues.writeback.skip";
    /// 重试发送失败的回写（写）：`{effect_id}`，回 `IssueWritebackView`。
    pub const ISSUES_WRITEBACK_RETRY: &str = "issues.writeback.retry";
    /// 派出记录：`{issue_id?}`（不给看全部），回 `{items: [IssueDispatchRecord]}`，新的在前。
    pub const ISSUES_DISPATCH_RECORDS: &str = "issues.dispatch_records";
    /// 外部操作审计待上传数：`{}`，回 `{audit, context, context_bytes, blocked_real_name}`。
    pub const ISSUES_EXT_AUDIT_PENDING_COUNT: &str = "issues.ext_audit.pending_count";
    /// 外部任务的执行封顶：`{issue_id}`，回 `IssueExecCapState`。同事派来的任务关系快照过期时先向 UB 补拉（最多等几秒）。
    pub const ISSUES_EXEC_CAP_GET: &str = "issues.exec_cap.get";
    /// 允许执行（写，破坏性）：`{issue_id, confirm: true}`，封顶放到 `local_edit`，回 `IssueExecCapState`。
    pub const ISSUES_EXEC_CAP_RELEASE: &str = "issues.exec_cap.release";
    /// 不允许执行（写）：`{issue_id}`，封顶回到 `no_exec`，回 `IssueExecCapState`。
    pub const ISSUES_EXEC_CAP_REVOKE: &str = "issues.exec_cap.revoke";
    /// 跟随默认（写）：`{issue_id}`，清除手动值，回 `IssueExecCapState`。
    pub const ISSUES_EXEC_CAP_CLEAR: &str = "issues.exec_cap.clear";
    /// 所有主对话里待回答的问题（能力 `questions.manage`）：`{}`，回 `ThreadQuestionPendingAll`（`{items: [{question, master_title, source_thread_title}], count}`），等得最久的在前。
    pub const QUESTIONS_PENDING_ALL: &str = "questions.pending_all";
    /// 一个主对话的问题：`{master_thread_id, status?}`，回 `ThreadQuestionList`（`{questions, pending_count}`）。
    pub const QUESTIONS_LIST: &str = "questions.list";
    /// 回答或改答（写）：`{id, answer_text, answer_option?, base_revision}`，回 `ThreadQuestion`。版本对不上回 `QUESTION_STATE_CONFLICT`，客户端重拉再答。
    pub const QUESTIONS_ANSWER: &str = "questions.answer";
    /// 批量回答（写，部分成功）：`{items: [{id, answer_text, answer_option?, base_revision}]}`，回 `BatchAnswerResult`（与入参同序）。
    pub const QUESTIONS_ANSWER_BATCH: &str = "questions.answer_batch";
    /// 作废一个未送达的问题（写，破坏性）：`{id, reason, base_revision, confirm: true}`，回 `ThreadQuestion`。
    pub const QUESTIONS_VOID: &str = "questions.void";
    /// 派发白名单（能力 `dispatch.allowlist`）：`{}`，回 `DispatchAllowlistView`（`{entries: [{userUuid, name, expiresAt?, expired, active, addedAt}], maxActive}`）。本机没有快照时先向 UB 拉一次。
    pub const DISPATCH_ALLOWLIST_LIST: &str = "dispatch_allowlist.list";
    /// 加入或续期（写，联网）：`{user_uuid, expires_at?, confirm: true}`（毫秒，不给 = 不限期），回写后的名单。名单放宽的是同事派来任务的执行权限，所以也要确认。
    pub const DISPATCH_ALLOWLIST_SET: &str = "dispatch_allowlist.set";
    /// 移出（写，联网，破坏性）：`{user_uuid, confirm: true}`，对方本来就不在名单也算成功，回写后的名单。
    pub const DISPATCH_ALLOWLIST_REMOVE: &str = "dispatch_allowlist.remove";
}

/// 本族在 `hello.host.capabilities` 里声明的能力串（字面值与 tui `protocol/host_info.rs` 逐字一致）。
pub(super) mod capabilities {
    pub const ISSUES: &str = "issues.manage";
    pub const QUESTIONS: &str = "questions.manage";
    pub const DISPATCH_ALLOWLIST: &str = "dispatch.allowlist";
}

/// 推送事件名。宿主事件在 [`COALESCE_WINDOW_MS`] 内合并、同一键只推一次；桥落后丢了事件时推一次键为
/// `null` 的，表示整体重拉。
pub(super) mod events {
    /// 任务有变化：`{issue_id}`（`null` = 整体重拉）。来自宿主的 `issue_changed`；投递变化不推。
    pub const ISSUES_CHANGED: &str = "issues_changed";
    /// 主对话的问题表有变化：`{master_thread_id}`（`null` = 整体重拉）。来自宿主的 `thread_question_changed`。
    pub const QUESTIONS_CHANGED: &str = "questions_changed";
    /// 派发白名单有新版本：`{revision}`（`null` = 整体重拉）。来自宿主的 `sync_domain_updated`（`domain = dispatch_prefs`）。
    pub const DISPATCH_ALLOWLIST_CHANGED: &str = "dispatch_allowlist_changed";
}

/// 推送合并窗口（毫秒）：第一条宿主事件到了之后等这么久，把期间同类事件去重后一起推。
pub(super) const COALESCE_WINDOW_MS: u64 = 200;

/// 桥自己的错误码（§89.2）；确认类复用 §74 的 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`。
pub(super) mod codes {
    /// 终端要批准越档（`issues.escalation.decide` 带 `approve: true`）：桥只能驳回，宿主什么都没做。
    /// 回环口令谁都能读，不算本人亲手操作；批准只能在图形版点（Q196）。不要重试。
    pub const ESCALATION_APPROVE_HOST_ONLY: &str = "TUI_BRIDGE_ESCALATION_APPROVE_HOST_ONLY";
}

/// 桥自己错误的文案键（客户端按自己的语言渲染）。
pub(super) mod keys {
    pub const ESCALATION_APPROVE_HOST_ONLY: &str = "tui:bridge.escalationApproveHostOnly";
}
