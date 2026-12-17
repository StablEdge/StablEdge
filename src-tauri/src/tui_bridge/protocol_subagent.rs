//! 纯终端子代理分支与报告存入项目（方案 C 支10a）的线上常量：方法名、推送事件、能力串。
//! 经 `protocol::subagent` 再导出；分派在 `tui_bridge/subagent_branches.rs`。错误码照搬宿主的
//! （沙箱的 `SerializableError.code`、`SUBAGENT_REPORT_*`），没有桥自己的码。
//!
//! 和 `protocol.rs` 一样，`scripts/gen-bridge-protocol-doc.mjs` 扫描 `tui_bridge/protocol*.rs`
//! 生成 `docs/桥协议.md`：常量上的 `///` 注释就是文档里的说明。应答和图形版同名命令的 IPC 同形。

/// 方法名。
pub(super) mod methods {
    /// 本对话的子代理分支与集成分支（能力 `subagent.branches`）：`{thread_id}` → `BranchList`（同图形版 `subagent_branch_list`）。
    pub const BRANCH_LIST: &str = "subagent.branch.list";
    /// 分支相对起点的补丁：`{thread_id, name}` → `BranchDiff`。
    pub const BRANCH_DIFF: &str = "subagent.branch.diff";
    /// 合进本对话的集成分支（写）：`{thread_id, name, strategy?, confirm: true}` → `BranchMergeOutcome`。没带 `confirm` 回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`。
    pub const BRANCH_MERGE: &str = "subagent.branch.merge";
    /// 丢弃分支、归还槽位（写）：`{thread_id, name, confirm: true}` → `BranchDeleted`。
    pub const BRANCH_DELETE: &str = "subagent.branch.delete";
    /// 集成分支的改动写进执行根目录、不提交（写）：`{thread_id, target_branch_override?, target_root?, repo_key?, confirm: true}` → `ApplyOutcome`。`target_root` 须在本对话可写范围内。
    pub const INTEGRATION_APPLY: &str = "subagent.integration.apply";
    /// 把研究子代理的报告存到项目根下 `docs/subagent-reports/<标题>.md`（能力 `subagent.report_save`，写）：`{thread_id, worker_id, title}` → `{path}`；同名追加 `-2`、`-3`…，记入「本对话改动」。
    pub const REPORT_SAVE: &str = "subagent.report.save";
}

/// 推送事件名。
pub(super) mod events {
    /// 某个对话的子代理分支变了（建、删、合并、应用、子代理归还时提交）：`{thread_id}`，广播。客户端开着这条对话的分支视图时重拉 `subagent.branch.list`。
    pub const BRANCHES_CHANGED: &str = "subagent.branches_changed";
}

/// `hello.host.capabilities` 里追加的能力串（字面值与 tui `protocol/host_info.rs` 逐字一致，只增不改）。
pub(super) mod capabilities {
    /// `subagent.branch.*` 与 `subagent.integration.apply`。
    pub const BRANCHES: &str = "subagent.branches";
    /// `subagent.report.save`。
    pub const REPORT_SAVE: &str = "subagent.report_save";
    /// 两种宿主都列。
    pub const ALL: [&str; 2] = [BRANCHES, REPORT_SAVE];
}

/// 参数名。
pub(super) mod fields {
    pub const THREAD_ID: &str = "thread_id";
    pub const NAME: &str = "name";
    pub const STRATEGY: &str = "strategy";
    pub const TARGET_BRANCH_OVERRIDE: &str = "target_branch_override";
    pub const TARGET_ROOT: &str = "target_root";
    pub const REPO_KEY: &str = "repo_key";
    pub const WORKER_ID: &str = "worker_id";
    pub const TITLE: &str = "title";
}
