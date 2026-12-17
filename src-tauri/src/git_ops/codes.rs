//! `git_ops` 域的 `SerializableError.code` 常量（单一来源）。
//!
//! 与前端 `src/platform/errorCodes.ts` 的 `ERROR_CODE.GIT_OPS_*` 一一对齐
//! （§五 单一来源）。路径越权 / 非法路径复用 `git_status::codes`（同一安全语义，
//! 不重复定义），本模块只声明写链特有失败。
//!
//! `git 不存在` 在写链是**真错误**（无法 init/commit），故有独立码——区别于只读
//! `git_status` 把"git 不存在"降级为 `is_repo = false` 的正常态。
//!
//! 图形版与纯终端宿主都编（终端桥 `git.*` 原样透传这些码，方案 C 支10a）。

/// 目标根目录不是独立 git 仓库。
pub const NOT_A_REPO: &str = "GIT_OPS_NOT_A_REPO";
/// `git init` 失败。
pub const INIT_FAILED: &str = "GIT_OPS_INIT_FAILED";
/// 已存在 Git 元数据，但当前进程无法可靠读取；必须拒绝 init 以保护原仓库。
pub const EXISTING_REPO_UNREADABLE: &str = "GIT_OPS_EXISTING_REPO_UNREADABLE";
/// 写入提交身份（user.name / user.email）失败。
pub const CONFIG_FAILED: &str = "GIT_OPS_CONFIG_FAILED";
/// 没有可用的提交身份（全局与仓库都未配置，或用户填写的姓名 / 邮箱无效）；
/// 前端据此弹出 §4.6 的身份引导，不写占位身份。
pub const IDENTITY_MISSING: &str = "GIT_OPS_IDENTITY_MISSING";
/// `git add` 失败。
pub const ADD_FAILED: &str = "GIT_OPS_ADD_FAILED";
/// `git commit` 失败（非"无改动"空操作）。
pub const COMMIT_FAILED: &str = "GIT_OPS_COMMIT_FAILED";
/// git 子进程超时（可重试）。
pub const TIMEOUT: &str = "GIT_OPS_TIMEOUT";
/// git 可执行不可用（系统无、便携兜底也无）。
pub const GIT_NOT_FOUND: &str = "GIT_OPS_GIT_NOT_FOUND";

// ---- 分支与同步（状态栏 P1） ----

/// 同一仓库已有写操作在执行（不排队，直接拒绝）。
pub const BUSY: &str = "GIT_OPS_BUSY";
/// 分支名 / 引用非法或不存在。
pub const INVALID_REF: &str = "GIT_OPS_INVALID_REF";
/// 目标分支已被另一个工作树检出。
pub const BRANCH_IN_USE: &str = "GIT_OPS_BRANCH_IN_USE";
/// 未提交改动与目标分支冲突，git 拒绝切换。
pub const SWITCH_BLOCKED: &str = "GIT_OPS_SWITCH_BLOCKED";
/// 切换 / 新建分支的其他失败。
pub const SWITCH_FAILED: &str = "GIT_OPS_SWITCH_FAILED";
/// 暂存（stash）或恢复暂存失败。
pub const STASH_FAILED: &str = "GIT_OPS_STASH_FAILED";
/// 列分支失败。
pub const BRANCHES_FAILED: &str = "GIT_OPS_BRANCHES_FAILED";
/// 当前分支没有上游，无法拉取。
pub const NO_UPSTREAM: &str = "GIT_OPS_NO_UPSTREAM";
/// 本地与远端已分叉，不能快进。
pub const PULL_NOT_FF: &str = "GIT_OPS_PULL_NOT_FF";
/// 未提交改动会被拉取覆盖，git 拒绝拉取。
pub const PULL_BLOCKED: &str = "GIT_OPS_PULL_BLOCKED";
/// fetch / pull 的其他失败。
pub const SYNC_FAILED: &str = "GIT_OPS_SYNC_FAILED";
/// 远端认证失败（SSH 公钥被拒 / HTTPS 无凭据）。
pub const AUTH_FAILED: &str = "GIT_OPS_AUTH_FAILED";
/// SSH 主机指纹未确认。
pub const HOST_KEY_UNKNOWN: &str = "GIT_OPS_HOST_KEY_UNKNOWN";
/// 网络不可达（可重试）。
pub const NETWORK: &str = "GIT_OPS_NETWORK";

// ---- 多分支并行（状态栏 §4.7） ----

/// 目录里有对话 / 子代理在运行，请求未带确认；前端查 `git_workspace_activity` 后二次确认重发。
pub const WORKSPACE_ACTIVE: &str = "GIT_OPS_WORKSPACE_ACTIVE";
/// 关闭有未提交改动的分支工作树。
pub const WORKTREE_DIRTY: &str = "GIT_OPS_WORKTREE_DIRTY";
/// 分支工作树不存在或已关闭。
pub const WORKTREE_NOT_FOUND: &str = "GIT_OPS_WORKTREE_NOT_FOUND";
/// 创建 / 绑定 / 关闭分支工作树的其他失败。
pub const WORKTREE_FAILED: &str = "GIT_OPS_WORKTREE_FAILED";

// ---- 提交、推送与合并（状态栏 P2 / P3） ----

/// 用户经 `git_cancel` 取消了正在执行的操作。
pub const CANCELLED: &str = "GIT_OPS_CANCELLED";
/// 没有可提交的改动（勾选为空，或勾选的文件没有变化）。
pub const NOTHING_TO_COMMIT: &str = "GIT_OPS_NOTHING_TO_COMMIT";
/// pre-commit / commit-msg 等钩子拒绝了提交；消息里带钩子输出末尾（已脱敏）。
pub const HOOK_FAILED: &str = "GIT_OPS_HOOK_FAILED";
/// 钩子因缺少命令（`node` / `python` 等不在 PATH）失败：环境问题，不是代码问题。
pub const HOOK_COMMAND_MISSING: &str = "GIT_OPS_HOOK_COMMAND_MISSING";
/// 推送前 fetch 发现本地落后上游：先拉取再推送。
pub const BEHIND_UPSTREAM: &str = "GIT_OPS_BEHIND_UPSTREAM";
/// 远端拒绝推送（non-fast-forward 等）。
pub const PUSH_REJECTED: &str = "GIT_OPS_PUSH_REJECTED";
/// 推送到受保护分支被平台拒绝。
pub const PROTECTED_BRANCH: &str = "GIT_OPS_PROTECTED_BRANCH";
/// 推送的其他失败。
pub const PUSH_FAILED: &str = "GIT_OPS_PUSH_FAILED";
/// 合并前工作区不干净。
pub const DIRTY_TREE: &str = "GIT_OPS_DIRTY_TREE";
/// 合并中 / 有冲突 / 外部 rebase 等进行中时执行了被禁止的操作。
pub const OPERATION_IN_PROGRESS: &str = "GIT_OPS_OPERATION_IN_PROGRESS";
/// 合并 / 中止合并 / 标记已解决的其他失败。
pub const MERGE_FAILED: &str = "GIT_OPS_MERGE_FAILED";
/// 推送 / 远端地址非法（无法识别协议，或内嵌了密码）。
pub const INVALID_URL: &str = "GIT_OPS_INVALID_URL";
/// 远端 / 推送地址配置失败。
pub const REMOTE_FAILED: &str = "GIT_OPS_REMOTE_FAILED";
/// AI 起草提交信息失败（sidecar / 模型不可用）。
pub const SUGGEST_FAILED: &str = "GIT_OPS_SUGGEST_FAILED";
