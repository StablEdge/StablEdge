//! 纯终端 git 面板（方案 C 支10a）的线上常量：方法名、推送事件、能力串、桥自己的错误码
//! （`docs/error-codes.md` §92.1）。经 `protocol::git` 再导出；分派在 `tui_bridge/git/`。
//!
//! 和 `protocol.rs` 一样，`scripts/gen-bridge-protocol-doc.mjs` 扫描 `tui_bridge/protocol*.rs`
//! 生成 `docs/桥协议.md`：常量上的 `///` 注释就是文档里的说明，错误码注释里以「处理：」开头的
//! 一行进「客户端怎么处理」一栏。
//!
//! 公共参数：每个方法都带 `root`（仓库根的绝对路径；`git.roots` / `git.file_baseline` 除外），
//! 可选 `workspace`（项目 uuid，不给 = 宿主记住的当前项目）。允许操作的根按这个项目的运行时算
//! （同图形版按窗口算的规则：本地项目、联调组成员、全局的项目主目录，加上被 Fork 进的对话工作树
//! 和子仓库），`root` 不在里面时回 git 自己的越界码。`request` 是图形版同名命令的请求体，字段名
//! 照图形版（camelCase）；应答也和图形版 IPC 同形。`confirmed: true` 是「目录里有对话 / 子代理
//! 在跑，仍要继续」；`confirm: true` 是破坏性操作的二次确认。

/// 方法名。
pub(super) mod methods {
    /// 这个项目允许 git 操作的根（能力 `git.write`）：`{workspace?}` → `{roots: [绝对路径]}`（不含子仓库；子仓库见 `git.status` 的 `nested_repo_roots`）。没有本地根时回 `TUI_BRIDGE_GIT_ROOT_UNRESOLVED`。
    pub const ROOTS: &str = "git.roots";
    /// 仓库改动状态：`{root, workspace?}` → `GitStatusResponse`（同图形版 `git_status`）。
    pub const STATUS: &str = "git.status";
    /// 文件在 HEAD 的基线内容：`{path, workspace?}` → `GitBaselineResponse`。
    pub const FILE_BASELINE: &str = "git.file_baseline";
    /// 启用版本管理（init + 首提，已是仓库则幂等，写）：`{root, workspace?, identity?: GitIdentityInput}` → `EnsureRepoResponse`。
    pub const ENSURE_REPO: &str = "git.ensure_repo";
    /// 本地 / 远程分支：`{root, workspace?}` → `GitBranchesResponse`。
    pub const BRANCHES: &str = "git.branches";
    /// 切换或新建分支（写）：`{root, workspace?, request: SwitchBranchRequest, confirmed?}` → `SwitchBranchResponse`。
    pub const SWITCH: &str = "git.switch";
    /// 恢复一条自动暂存（写）：`{root, workspace?, commit, confirmed?}` → `StashRestoreResponse`。
    pub const STASH_RESTORE: &str = "git.stash.restore";
    /// 删除一条暂存（写）：`{root, workspace?, commit, confirm: true}` → `StashDropResponse`。
    pub const STASH_DROP: &str = "git.stash.drop";
    /// 获取远端（写）：`{root, workspace?, remote?}` → `GitFetchResponse`。
    pub const FETCH: &str = "git.fetch";
    /// 拉取上游（写）：`{root, workspace?, mode: "ff_only"|"merge", confirmed?}` → `GitPullResponse`。
    pub const PULL: &str = "git.pull";
    /// 提交（写）：`{root, workspace?, request: GitCommitRequest}` → `GitCommitResponse`。
    pub const COMMIT: &str = "git.commit";
    /// 取消这个仓库正在跑的提交钩子 / fetch / pull / push：`{root, workspace?}` → `GitCancelResponse`。
    pub const CANCEL: &str = "git.cancel";
    /// 推送当前分支（写）：`{root, workspace?, request: GitPushRequest}` → `GitPushResponse`。
    pub const PUSH: &str = "git.push";
    /// 推送到所有远端（写）：`{root, workspace?}` → `GitPushAllResponse`。
    pub const PUSH_ALL: &str = "git.push_all";
    /// 当前生效的提交身份：`{root, workspace?}` → `GitIdentityResponse`。
    pub const IDENTITY_GET: &str = "git.identity.get";
    /// 写入提交身份（写）：`{root, workspace?, request: GitIdentityInput}` → `GitIdentityResponse`。
    pub const IDENTITY_SET: &str = "git.identity.set";
    /// 模型起草提交说明 / 合并请求描述：`{root, workspace?, request: GitSuggestRequest}` → `GitSuggestResponse`（同图形版，用模型）。
    pub const SUGGEST: &str = "git.suggest";
    /// 「让 Agent 处理」的背景：`{root, workspace?, request: GitAssistRequest}` → `GitAssistContext`；客户端拼成消息填进输入框，不自动发送。
    pub const ASSIST_CONTEXT: &str = "git.assist.context";
    /// 添加远端（写）：`{root, workspace?, name, url}` → `GitPushUrlsResponse`。
    pub const REMOTE_ADD: &str = "git.remote.add";
    /// 给远端加一个推送地址（写）：`{root, workspace?, remote, url}` → `GitPushUrlsResponse`。
    pub const PUSH_URL_ADD: &str = "git.push_url.add";
    /// 移除一个推送地址（写）：`{root, workspace?, remote, url, confirm: true}` → `GitPushUrlsResponse`。
    pub const PUSH_URL_REMOVE: &str = "git.push_url.remove";
    /// 把分支合并到当前分支（能力 `git.merge`，写）：`{root, workspace?, request: GitMergeRequest, confirm: true, confirmed?}` → `GitMergeResponse`。
    pub const MERGE: &str = "git.merge";
    /// 中止合并（写）：`{root, workspace?, confirm: true, confirmed?}` → `GitMergeAbortResponse`。
    pub const MERGE_ABORT: &str = "git.merge.abort";
    /// 标记冲突文件已解决（写）：`{root, workspace?, paths: [..], force?}` → `GitMarkResolvedResponse`；仍含冲突标记的文件要 `force: true` 才写入（同图形版）。
    pub const MARK_RESOLVED: &str = "git.mark_resolved";
    /// 这个根下正在跑的对话 / 子代理（能力 `git.worktree`）：`{root, workspace?}` → `WorkspaceActivityResponse`；占用确认的数据来源。
    pub const ACTIVITY: &str = "git.activity";
    /// 本项目的分支工作树与 Fork 对话工作树：`{root, workspace?}` → `GitWorktreeListResponse`。
    pub const WORKTREE_LIST: &str = "git.worktree.list";
    /// 为分支打开工作树（写）：`{root, workspace?, request: OpenBranchWorktreeRequest}` → `OpenBranchWorktreeResponse`。
    pub const WORKTREE_OPEN: &str = "git.worktree.open";
    /// 关闭分支工作树，分支保留（写）：`{root, workspace?, id, confirm: true, confirmed?}` → `GitWorktreeInfo`。
    pub const WORKTREE_CLOSE: &str = "git.worktree.close";
    /// 把对话绑到分支工作树（写）：`{root, workspace?, id, thread_id, confirmed?}` → `GitWorktreeInfo`。
    pub const WORKTREE_BIND: &str = "git.worktree.bind";
    /// 把对话移出分支工作树（写）：`{root, workspace?, thread_id, confirm: true, confirmed?}` → `{unbound}`。
    pub const WORKTREE_UNBIND: &str = "git.worktree.unbind";
}

/// 推送事件名。
pub(super) mod events {
    /// 仓库变了（任何来源的 git 写操作结束，含失败与冲突）：`{root, reason}`，`reason` 取 `commit` / `push` / `switch` / `stash` / `fetch` / `pull` / `merge` / `resolve` / `identity` / `remote` / `init` / `worktree`，广播。客户端按 `root` 重拉 `git.status`；不认识的客户端忽略。
    pub const REPO_CHANGED: &str = "git.repo_changed";
}

/// `hello.host.capabilities` 里追加的能力串（字面值与 tui `protocol/host_info.rs` 逐字一致，只增不改）。
pub(super) mod capabilities {
    /// 读写、分支、同步、提交、推送、身份、建议、远端。
    pub const WRITE: &str = "git.write";
    /// 合并、中止合并、标记已解决。
    pub const MERGE: &str = "git.merge";
    /// 运行占用与分支工作树。
    pub const WORKTREE: &str = "git.worktree";
    /// 两种宿主都列。
    pub const ALL: [&str; 3] = [WRITE, MERGE, WORKTREE];
}

/// 桥自己的错误码（§92.1）；git 的错误照搬 `GIT_OPS_*`（`GIT_OPS_WORKSPACE_ACTIVE` 另带 `units`）。
pub(super) mod codes {
    /// 这个项目没有本机仓库根（全局模式没配项目主目录、SSH 项目），宿主什么都没做。
    /// 处理：提示用户到本地项目的对话里操作；不要重试。
    pub const GIT_ROOT_UNRESOLVED: &str = "TUI_BRIDGE_GIT_ROOT_UNRESOLVED";
}

/// 参数与应答字段名。
pub(super) mod fields {
    pub const ROOT: &str = "root";
    pub const ROOTS: &str = "roots";
    pub const WORKSPACE: &str = "workspace";
    pub const REQUEST: &str = "request";
    pub const CONFIRMED: &str = "confirmed";
    pub const PATH: &str = "path";
    pub const IDENTITY: &str = "identity";
    pub const COMMIT: &str = "commit";
    pub const REMOTE: &str = "remote";
    pub const MODE: &str = "mode";
    pub const NAME: &str = "name";
    pub const URL: &str = "url";
    pub const PATHS: &str = "paths";
    pub const FORCE: &str = "force";
    pub const ID: &str = "id";
    pub const THREAD_ID: &str = "thread_id";
    pub const UNBOUND: &str = "unbound";
    /// `GIT_OPS_WORKSPACE_ACTIVE` 错误对象里附的占用条目（`WorkspaceActivityItem[]`）。
    pub const UNITS: &str = "units";
}
