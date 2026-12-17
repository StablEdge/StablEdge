//! 同事协作（支7a，C9-colleague）的线上常量：同事目录、同事消息（/inbox）、同事任务，以及转发卡与协作
//! 方法共用的门槛错误码（`docs/error-codes.md` §89）。经 `protocol::collab` 再导出。
//!
//! 和 `protocol.rs` 一样，`scripts/gen-bridge-protocol-doc.mjs` 扫描 `tui_bridge/protocol*.rs` 生成
//! `docs/桥协议.md`：常量上的 `///` 注释就是文档里的说明。分派在 `tui_bridge/manage/collab/`。
//!
//! 共同约定：每个方法都直接打 UB，要求当前是企业账号（企业上下文的三个 uuid 都在）且本人已实名；
//! 不满足时分别回 `TUI_BRIDGE_COLLAB_NOT_ENTERPRISE` / `TUI_BRIDGE_COLLAB_REAL_NAME_REQUIRED`，
//! 都不是登录失效。被 UB 限流回 `TUI_BRIDGE_COLLAB_RATE_LIMITED`，宿主不自动重试。写操作签当前账号的
//! 作用域令牌（签不出回 `TUI_BRIDGE_NOT_READY`）；其余服务层错误原样透传（`SHARE_*`、`ISSUE_*` 等）。
//! 应答字段同图形版 DTO（snake_case）。

/// 方法名。
#[cfg_attr(feature = "me", allow(dead_code))] // 分派在 manage/collab，Me 已剥；只留门槛码
pub(super) mod methods {
    /// 查同事目录（能力 `collab.colleagues`，联网）：`{keyword, limit?}`，回 `{items: [{user_uuid, company_user_uuid, username, real_name, nickname?, avatar_url?, department_name?}], truncated}`。`keyword` 按包含匹配 username / real_name / 企业昵称，去首尾空白后最多 50 个字符（多的截掉）；`limit` 夹到 1..=50，默认 20。结果已按 username、uuid 排好；同一账号同一查询 60 秒内走宿主缓存。客户端输入时要防抖。
    pub const COLLEAGUES_SEARCH: &str = "collab.colleagues.search";
    /// 转发卡的整段摘要（能力 `collab.colleagues`，联网）：`{question_id, sub_id?}`，回 `{summary_text, truncated}`。只认本连接这一轮登记过的转发卡（`TUI_BRIDGE_CONFIRM_NOT_FOUND` / `UNSUPPORTED_KIND`）；生成的摘要记进这张卡，之后 `question.confirm` 没改 `summary_text` 时就发它。范围为 `summary` 时 `question.confirm.prepare` 不等摘要，客户端打开卡后单独调它。
    pub const SHARE_SUMMARY: &str = "collab.share.summary";
    /// 同事消息列表（能力 `collab.inbox`）：`{box, page, page_size?, counterpart_uuid?}`，`box` 为 `inbox` / `sent`，`page` 从 1 起，`page_size` 不超过 50（超了回 `TUI_BRIDGE_BAD_REQUEST`），回 `SharePage`（`{items, page, page_size, total}`）。
    pub const SHARE_LIST: &str = "collab.share.list";
    /// 一条同事消息的详情：`{share_uuid}`，回 `ShareDetail`（含回复与收件人状态）。
    pub const SHARE_GET: &str = "collab.share.get";
    /// 回复（写）：`{share_uuid, body, to_user_uuid?}`，幂等键由宿主生成（客户端重发就是新的一条），回 `ShareReplyResult`。
    pub const SHARE_REPLY: &str = "collab.share.reply";
    /// 标记（写）：`{share_uuid, op, confirm?}`，`op` 为 `imported`（标为已导入）/ `revoke`（撤回本人发出的，破坏性，要带 `confirm: true`，否则回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`），回 `ShareMarkResult`。
    pub const SHARE_MARK: &str = "collab.share.mark";
    /// 加入待办（写）：`{share_uuid, notification_id?}`，内容由宿主从 UB 快照读，回 `IntakeOutcome`（`queued` / `duplicate` / `filtered`）。
    pub const SHARE_INTAKE: &str = "collab.share.intake";
    /// 同事任务的动作（写）：参数同图形版 `IssueColleagueTaskActionInput`（camelCase：`{shareUuid, action, text?, suggestUserUuid?}`），`action` 为 `accept` / `decline` / `submit` / `approve` / `return` / `cancel` / `nudge` / `repair` / `lookup` / `start` / `unstart` / `recall`；`recall` 与 `cancel` 是破坏性的，要带 `confirm: true`。回 `IssueColleagueActionResult`。
    pub const TASK_ACTION: &str = "collab.colleague_task.action";
    /// 同事任务回写本机（写）：`{share_uuid?}`（不给就同步全部在途的），回 `{items: [IssueRecord]}`。
    pub const TASK_SYNC: &str = "collab.colleague_task.sync";
}

/// 本族在 `hello.host.capabilities` 里声明的能力串（字面值与 tui `protocol/host_info.rs` 逐字一致）。
#[cfg_attr(feature = "me", allow(dead_code))]
pub(super) mod capabilities {
    /// 同事目录与转发卡摘要。
    pub const COLLEAGUES: &str = "collab.colleagues";
    /// 同事消息、同事任务与 `collab_inbox_changed`。
    pub const INBOX: &str = "collab.inbox";
}

/// 推送事件名。
#[cfg_attr(feature = "me", allow(dead_code))]
pub(super) mod events {
    /// 同事消息或同事任务变了（宿主收到协作域同步、待接入变化时推）：`{revision}`，`revision` 是宿主内单调递增的序号。
    /// 宿主内部事件落后丢了几条时也推一次（序号照样加一），客户端收到就整体重拉当前列表。
    pub const COLLAB_INBOX_CHANGED: &str = "collab_inbox_changed";
}

/// 桥自己的错误码（§89）。转发卡的另外三个在 `protocol_confirm.rs`（`TUI_BRIDGE_CONFIRM_SHARE_*`）。
pub(crate) mod codes {
    /// 当前不是企业账号，或企业上下文不全（UB 回 401 `ENTERPRISE_CONTEXT_REQUIRED`）。转发卡没有作答，卡留着。
    /// 处理：提示先切换到企业账号；不是登录失效，不要让用户重新登录。
    pub const NOT_ENTERPRISE: &str = "TUI_BRIDGE_COLLAB_NOT_ENTERPRISE";
    /// 本人还没完成实名（UB 403 / 4501）。转发卡没有作答，卡留着。
    /// 处理：提示先在图形版或网页完成实名；不是登录失效。
    pub const REAL_NAME_REQUIRED: &str = "TUI_BRIDGE_COLLAB_REAL_NAME_REQUIRED";
    /// 被 UB 限流（429：同事目录每人 60 秒 60 次；新建转发每分钟 20 次、回复每分钟 60 次）。宿主没有自动重试。
    /// 处理：提示稍后再试；不要自动重发。
    pub const RATE_LIMITED: &str = "TUI_BRIDGE_COLLAB_RATE_LIMITED";
}
