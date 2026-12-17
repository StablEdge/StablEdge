//! 纯终端 git 面板与子代理分支（方案 C 支10a）的线上常量：字面值逐字照抄宿主
//! `tui_bridge/protocol_git.rs` / `protocol_subagent.rs`。能力串在 [`super::host_info`]
//! （`GIT_*`、`SUBAGENT_*`），宿主必须明确列出才算有（老宿主没有这些方法）。
//!
//! 每个 `git.*` 方法都带 `root`（仓库根的绝对路径），可选 `workspace`（项目 uuid）；图形版同名命令的
//! 请求体放在 `request` 里，字段名照图形版（camelCase）。`confirmed: true` 是「目录里有对话 / 子代理
//! 在跑，仍要继续」，`confirm: true` 是破坏性操作的二次确认。

/// git 方法名。
pub mod methods {
    pub const ROOTS: &str = "git.roots";
    pub const STATUS: &str = "git.status";
    pub const ENSURE_REPO: &str = "git.ensure_repo";
    pub const BRANCHES: &str = "git.branches";
    pub const SWITCH: &str = "git.switch";
    pub const STASH_RESTORE: &str = "git.stash.restore";
    pub const STASH_DROP: &str = "git.stash.drop";
    pub const FETCH: &str = "git.fetch";
    pub const PULL: &str = "git.pull";
    pub const COMMIT: &str = "git.commit";
    pub const CANCEL: &str = "git.cancel";
    pub const PUSH: &str = "git.push";
    pub const PUSH_ALL: &str = "git.push_all";
    pub const IDENTITY_SET: &str = "git.identity.set";
    pub const SUGGEST: &str = "git.suggest";
    pub const ASSIST_CONTEXT: &str = "git.assist.context";
    pub const REMOTE_ADD: &str = "git.remote.add";
    pub const PUSH_URL_ADD: &str = "git.push_url.add";
    pub const PUSH_URL_REMOVE: &str = "git.push_url.remove";
    pub const MERGE: &str = "git.merge";
    pub const MERGE_ABORT: &str = "git.merge.abort";
    pub const MARK_RESOLVED: &str = "git.mark_resolved";
    pub const WORKTREE_LIST: &str = "git.worktree.list";
    pub const WORKTREE_OPEN: &str = "git.worktree.open";
    pub const WORKTREE_CLOSE: &str = "git.worktree.close";
    pub const WORKTREE_BIND: &str = "git.worktree.bind";
    pub const WORKTREE_UNBIND: &str = "git.worktree.unbind";
}

/// 子代理分支与报告的方法名。
pub mod subagent_methods {
    pub const BRANCH_LIST: &str = "subagent.branch.list";
    pub const BRANCH_DIFF: &str = "subagent.branch.diff";
    pub const BRANCH_MERGE: &str = "subagent.branch.merge";
    pub const BRANCH_DELETE: &str = "subagent.branch.delete";
    pub const INTEGRATION_APPLY: &str = "subagent.integration.apply";
    pub const REPORT_SAVE: &str = "subagent.report.save";
}

/// 推送事件名。
pub mod events {
    /// `{root, reason}`：开着的面板看的是这个根就重拉。
    pub const REPO_CHANGED: &str = "git.repo_changed";
    /// `{thread_id}`：开着这条对话的分支视图就重拉。
    pub const BRANCHES_CHANGED: &str = "subagent.branches_changed";
}

/// 客户端要分支处理的错误码。
pub mod codes {
    /// 这个项目没有本机仓库根：提示到本地项目的对话里操作，不重试。
    pub const GIT_ROOT_UNRESOLVED: &str = "TUI_BRIDGE_GIT_ROOT_UNRESOLVED";
    /// 目录里有对话 / 子代理在跑：错误对象带 `units`，问过用户后带 `confirmed: true` 重发。
    pub const WORKSPACE_ACTIVE: &str = "GIT_OPS_WORKSPACE_ACTIVE";
}

/// 参数与应答字段名（`request` 里的子字段照图形版 camelCase，见 [`request`]）。
pub mod fields {
    pub const ROOT: &str = "root";
    pub const ROOTS: &str = "roots";
    pub const WORKSPACE: &str = "workspace";
    pub const REQUEST: &str = "request";
    pub const CONFIRMED: &str = "confirmed";
    pub const CONFIRM: &str = "confirm";
    pub const COMMIT: &str = "commit";
    pub const REMOTE: &str = "remote";
    pub const MODE: &str = "mode";
    pub const NAME: &str = "name";
    pub const URL: &str = "url";
    pub const PATHS: &str = "paths";
    pub const FORCE: &str = "force";
    pub const ID: &str = "id";
    pub const THREAD_ID: &str = "thread_id";
    pub const UNITS: &str = "units";
    pub const STRATEGY: &str = "strategy";
    pub const WORKER_ID: &str = "worker_id";
    pub const TITLE: &str = "title";
    pub const PATH: &str = "path";
    pub const REPO_KEY: &str = "repo_key";
}

/// `request` 里的字段名（图形版 DTO，camelCase）。
pub mod request {
    pub const BRANCH: &str = "branch";
    pub const CREATE: &str = "create";
    pub const TRACK: &str = "track";
    pub const DIRTY_STRATEGY: &str = "dirtyStrategy";
    pub const PATHS: &str = "paths";
    pub const MESSAGE: &str = "message";
    pub const MODE: &str = "mode";
    pub const REMOTE: &str = "remote";
    pub const SET_UPSTREAM: &str = "setUpstream";
    pub const URL: &str = "url";
    pub const STASH_FIRST: &str = "stashFirst";
    pub const KIND: &str = "kind";
    pub const TARGET: &str = "target";
    pub const MODEL_KEY: &str = "modelKey";
    pub const UI_LOCALE: &str = "uiLocale";
    pub const NAME: &str = "name";
    pub const EMAIL: &str = "email";
    pub const SCOPE: &str = "scope";
    pub const SCENARIO: &str = "scenario";
    pub const DETAIL: &str = "detail";
    pub const FILES: &str = "files";
    pub const EXTRA: &str = "extra";
}

/// 应答里用到的字段名：`git.status` 是 snake_case（同图形版文件域 DTO），其余 git 应答是 camelCase，
/// 子代理分支是 snake_case（宿主 serde 名照抄）。
pub mod reply {
    // git.status
    pub const IS_REPO: &str = "is_repo";
    pub const BRANCH: &str = "branch";
    pub const TRACKING: &str = "tracking";
    pub const UPSTREAM: &str = "upstream";
    pub const AHEAD: &str = "ahead";
    pub const BEHIND: &str = "behind";
    pub const CHANGES: &str = "changes";
    pub const PATH: &str = "path";
    pub const STATUS: &str = "status";
    pub const OPERATION: &str = "operation";
    pub const CONFLICTS: &str = "conflicts";
    pub const REMOTES: &str = "remotes";
    pub const NAME: &str = "name";
    pub const DISPLAY_URL: &str = "display_url";
    pub const PUSH_URLS: &str = "push_urls";
    pub const NESTED_REPO_ROOTS: &str = "nested_repo_roots";
    pub const UNAVAILABLE_REASON: &str = "unavailable_reason";
    // git.branches / git.worktree.list
    pub const LOCAL: &str = "local";
    pub const REMOTE: &str = "remote";
    pub const DIRTY: &str = "dirty";
    pub const IS_CURRENT: &str = "isCurrent";
    pub const CHECKED_OUT_AT: &str = "checkedOutAt";
    pub const WORKTREES: &str = "worktrees";
    pub const ID: &str = "id";
    pub const KIND: &str = "kind";
    pub const DIR: &str = "dir";
    pub const BOUND_THREADS: &str = "boundThreads";
    // 写操作的应答
    pub const RESTORABLE_STASH: &str = "restorableStash";
    pub const COMMIT: &str = "commit";
    pub const OUTCOME: &str = "outcome";
    pub const WITH_MARKERS: &str = "withMarkers";
    pub const SHORT: &str = "short";
    pub const COMMITS: &str = "commits";
    pub const MESSAGE: &str = "message";
    // 占用条目、Agent 背景
    pub const THREAD_ID: &str = "threadId";
    pub const SCENARIO: &str = "scenario";
    pub const ROOT: &str = "root";
    pub const MERGE_TITLE: &str = "mergeTitle";
    pub const FILES: &str = "files";
    // 子代理分支（snake_case）
    pub const BRANCHES: &str = "branches";
    pub const REPO_KEY: &str = "repo_key";
    pub const STATE: &str = "state";
    pub const DIFF_STAT: &str = "diff_stat";
    pub const CONFLICT_FILES: &str = "conflict_files";
    pub const PATCH: &str = "patch";
    pub const TRUNCATED: &str = "truncated";
}

/// 枚举取值（宿主 serde 名）。
pub mod values {
    pub const PULL_FF_ONLY: &str = "ff_only";
    pub const PULL_MERGE: &str = "merge";
    pub const DIRTY_CARRY: &str = "carry";
    pub const DIRTY_STASH: &str = "stash";
    pub const COMMIT_NORMAL: &str = "normal";
    pub const COMMIT_MERGE: &str = "merge";
    pub const SUGGEST_COMMIT: &str = "commit";
    pub const IDENTITY_LOCAL: &str = "local";
    pub const ASSIST_COMMIT: &str = "commit";
    pub const ASSIST_MERGE_CONFLICT: &str = "merge_conflict";
    /// `git.status.operation`（没有进行中的操作时是 `none`，客户端不用分支处理）。
    pub const OP_MERGING: &str = "merging";
    pub const OP_CONFLICTED: &str = "conflicted";
    /// `GitWorktreeInfo.kind`：只有分支工作树能关。
    pub const WORKTREE_USER_BRANCH: &str = "user_branch";
    /// `WorkspaceActivityItem.kind`。
    pub const ACTIVITY_SUBAGENT: &str = "subagent";
    /// 子代理分支 `kind`：集成分支。
    pub const BRANCH_INTEGRATION: &str = "integration";
    /// 合并 / 拉取 / 子代理合并与应用的「有冲突」结果。
    pub const OUTCOME_CONFLICT: &str = "conflict";
    /// 推送：部分地址失败。
    pub const PUSH_PARTIAL: &str = "partial";
    /// 子代理分支合并方式。
    pub const STRATEGY_MERGE: &str = "merge";
    pub const STRATEGY_SQUASH: &str = "squash";
}
