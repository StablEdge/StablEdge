/**
 * git 域错误码（文件树 diff 徽标 + 写链 / 状态栏分支同步 / 多分支并行），由 `errorCodes.ts`
 * 展开进 `ERROR_CODE`。调用方一律经 `ERROR_CODE.GIT_*` 引用，不直接 import 本文件。
 * 登记见 `docs/error-codes.md` §10。
 */
export const GIT_ERROR = {
  // ---- git_status 域（文件树 diff 徽标） ----
  /**
   * 与宿主 `src-tauri/src/git_status/codes.rs` 一一对齐。仅"真异常"走错误码；
   * git 不存在 / 非 git 仓库是正常业务态（响应 `is_repo = false`），不在此列。
   */
  /** 入参 `root` 不存在 / 不可 canonicalize。 */
  GIT_STATUS_INVALID_ROOT: "GIT_STATUS_INVALID_ROOT",
  /** `root` 不在允许的工作区 / projects_home 边界内（越权）。 */
  GIT_STATUS_PATH_NOT_ALLOWED: "GIT_STATUS_PATH_NOT_ALLOWED",
  /** 请求根解析到成员外层仓库，或成员根自身没有独立 `.git`。 */
  GIT_STATUS_REPO_ROOT_MISMATCH: "GIT_STATUS_REPO_ROOT_MISMATCH",
  /** git 子进程执行异常（spawn 失败 / 非预期非零退出）。 */
  GIT_STATUS_EXEC_FAILED: "GIT_STATUS_EXEC_FAILED",
  /** git 子进程超时（可重试）。 */
  GIT_STATUS_TIMEOUT: "GIT_STATUS_TIMEOUT",

  // git_ops 写链（init + 初始提交）；对齐 `src-tauri/src/git_ops/codes.rs`。
  // 路径越权 / 非法复用上方 `GIT_STATUS_*`（同一安全语义）。
  GIT_OPS_INIT_FAILED: "GIT_OPS_INIT_FAILED",
  GIT_OPS_EXISTING_REPO_UNREADABLE: "GIT_OPS_EXISTING_REPO_UNREADABLE",
  GIT_OPS_CONFIG_FAILED: "GIT_OPS_CONFIG_FAILED",
  /** 没有可用的提交身份（或填写无效）：前端弹出 §4.6 身份引导，不写占位身份。 */
  GIT_OPS_IDENTITY_MISSING: "GIT_OPS_IDENTITY_MISSING",
  GIT_OPS_ADD_FAILED: "GIT_OPS_ADD_FAILED",
  GIT_OPS_COMMIT_FAILED: "GIT_OPS_COMMIT_FAILED",
  GIT_OPS_TIMEOUT: "GIT_OPS_TIMEOUT",
  GIT_OPS_GIT_NOT_FOUND: "GIT_OPS_GIT_NOT_FOUND",
  // 状态栏分支与同步（P1）。
  GIT_OPS_NOT_A_REPO: "GIT_OPS_NOT_A_REPO",
  GIT_OPS_BUSY: "GIT_OPS_BUSY",
  GIT_OPS_INVALID_REF: "GIT_OPS_INVALID_REF",
  GIT_OPS_BRANCH_IN_USE: "GIT_OPS_BRANCH_IN_USE",
  GIT_OPS_SWITCH_BLOCKED: "GIT_OPS_SWITCH_BLOCKED",
  GIT_OPS_SWITCH_FAILED: "GIT_OPS_SWITCH_FAILED",
  GIT_OPS_STASH_FAILED: "GIT_OPS_STASH_FAILED",
  GIT_OPS_BRANCHES_FAILED: "GIT_OPS_BRANCHES_FAILED",
  GIT_OPS_NO_UPSTREAM: "GIT_OPS_NO_UPSTREAM",
  GIT_OPS_PULL_NOT_FF: "GIT_OPS_PULL_NOT_FF",
  GIT_OPS_PULL_BLOCKED: "GIT_OPS_PULL_BLOCKED",
  GIT_OPS_SYNC_FAILED: "GIT_OPS_SYNC_FAILED",
  GIT_OPS_AUTH_FAILED: "GIT_OPS_AUTH_FAILED",
  GIT_OPS_HOST_KEY_UNKNOWN: "GIT_OPS_HOST_KEY_UNKNOWN",
  GIT_OPS_NETWORK: "GIT_OPS_NETWORK",
  // 多分支并行（工作树）与运行保护。
  GIT_OPS_WORKSPACE_ACTIVE: "GIT_OPS_WORKSPACE_ACTIVE",
  GIT_OPS_WORKTREE_DIRTY: "GIT_OPS_WORKTREE_DIRTY",
  GIT_OPS_WORKTREE_NOT_FOUND: "GIT_OPS_WORKTREE_NOT_FOUND",
  GIT_OPS_WORKTREE_FAILED: "GIT_OPS_WORKTREE_FAILED",
  // 提交 / 推送 / 合并 / 远端 / AI 起草（P2/P3）。
  /** 用户经 `git_cancel` 取消了正在执行的操作。 */
  GIT_OPS_CANCELLED: "GIT_OPS_CANCELLED",
  /** 没有可提交的改动（勾选为空，或勾选的文件没有变化）。 */
  GIT_OPS_NOTHING_TO_COMMIT: "GIT_OPS_NOTHING_TO_COMMIT",
  /** pre-commit / commit-msg 等钩子拒绝了提交；消息里带钩子输出末尾（已脱敏）。 */
  GIT_OPS_HOOK_FAILED: "GIT_OPS_HOOK_FAILED",
  /** 钩子因缺少命令（`node` / `python` 等不在 PATH）失败：环境问题，不是代码问题。 */
  GIT_OPS_HOOK_COMMAND_MISSING: "GIT_OPS_HOOK_COMMAND_MISSING",
  /** 推送前 fetch 发现本地落后上游：先拉取再推送。 */
  GIT_OPS_BEHIND_UPSTREAM: "GIT_OPS_BEHIND_UPSTREAM",
  /** 远端拒绝推送（非快进等）。 */
  GIT_OPS_PUSH_REJECTED: "GIT_OPS_PUSH_REJECTED",
  /** 推送到受保护分支被平台拒绝。 */
  GIT_OPS_PROTECTED_BRANCH: "GIT_OPS_PROTECTED_BRANCH",
  /** 推送失败（其他原因）。 */
  GIT_OPS_PUSH_FAILED: "GIT_OPS_PUSH_FAILED",
  /** 合并前工作区不干净。 */
  GIT_OPS_DIRTY_TREE: "GIT_OPS_DIRTY_TREE",
  /** 合并中 / 有冲突 / 外部 rebase 等进行中时执行了被禁止的操作。 */
  GIT_OPS_OPERATION_IN_PROGRESS: "GIT_OPS_OPERATION_IN_PROGRESS",
  /** 合并 / 中止合并 / 标记已解决的其他失败。 */
  GIT_OPS_MERGE_FAILED: "GIT_OPS_MERGE_FAILED",
  /** 推送 / 远端地址非法（无法识别协议，或内嵌了密码）。 */
  GIT_OPS_INVALID_URL: "GIT_OPS_INVALID_URL",
  /** 远端 / 推送地址配置失败。 */
  GIT_OPS_REMOTE_FAILED: "GIT_OPS_REMOTE_FAILED",
  /** AI 起草提交信息失败（sidecar / 模型不可用）。 */
  GIT_OPS_SUGGEST_FAILED: "GIT_OPS_SUGGEST_FAILED",
} as const;
