/**
 * 子代理分支工作流（5b）的跨进程取值。真相在宿主 `storage/db/subagent_branch.rs`
 * 与 `git_worktree/sandbox/integration.rs`，这里只是前端对照，改动需同步。
 */

/** 集成分支的固定名字（`INTEGRATION_NAME`）。 */
export const INTEGRATION_BRANCH_NAME = "integration";

/** 分支种类（`BranchView.kind`）。 */
export const BRANCH_KIND_TASK = "task";
export const BRANCH_KIND_INTEGRATION = "integration";

/** 分支状态（`BranchView.state`）：还没合 / 已合进集成分支 / 集成分支已应用到工作区。 */
export const BRANCH_STATE_OPEN = "open";
export const BRANCH_STATE_MERGED = "merged";
export const BRANCH_STATE_APPLIED = "applied";

/** 检出分支的槽位状态（`BranchView.slot_state`）：子代理正在用。 */
export const SLOT_STATE_BUSY = "busy";

/** 派子代理的工具名：它的结果回来时分支列表可能变了。 */
export const SUBAGENT_TOOL_NAME = "subagent_tool";

/** 连续的事件只拉一次分支列表。 */
export const BRANCH_REFRESH_DELAY_MS = 400;

/** 「查看差异」内联补丁的最大高度类名。 */
export const BRANCH_DIFF_MAX_HEIGHT_CLASS = "max-h-72";

/**
 * 影子仓库排除规则（5c，非 git 项目）：条数与单条长度上限，与 sidecar
 * `delegate_constants.SUBAGENT_SHADOW_RULES_MAX / _RULE_MAX_CHARS`、宿主 `shadow_rules.rs` 一致。
 */
export const SHADOW_RULES_MAX = 100;
export const SHADOW_RULE_MAX_CHARS = 200;

/**
 * 沙箱自动回收设置（5e）的范围，与宿主 `git_worktree/sandbox/gc_policy.rs` 的
 * `MIN_IDLE_DAYS / MAX_IDLE_DAYS / MAX_REPO_GB` 一致。磁盘上限填 0 表示不限（宿主存 `null`）。
 */
export const SANDBOX_IDLE_DAYS_MIN = 1;
export const SANDBOX_IDLE_DAYS_MAX = 365;
export const SANDBOX_REPO_GB_UNLIMITED = 0;
export const SANDBOX_REPO_GB_MAX = 1024;
