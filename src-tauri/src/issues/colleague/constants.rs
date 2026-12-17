//! 同事接手（Q175-D6）的常量。上限与 UB 契约（`docs/messaging/api.md` §4.1 `task` 字段）一致，
//! 前端 `src/features/issues/colleague/constants.ts` 抄同一组值，vitest 读本文件对照。

/// 总开关：关着时「派给同事」与派任务的各项动作一律返回 `ISSUE_COLLEAGUE_DISABLED`；
/// 改回自己、改给 Agent 不受影响。开关只在这里，命令层把它作为参数传给服务，便于测试注入。
pub const COLLEAGUE_TASK_ENABLED: bool = true;

/// `url` 种类关联的值上限（字符）；其他种类仍用 `LINK_VALUE_MAX_CHARS`。
pub const URL_LINK_VALUE_MAX_CHARS: usize = 2_048;
/// 一次派出最多带多少条链接；超过整体拒绝，不截断。
pub const TASK_LINKS_MAX: usize = 20;

/// 派出的 task 字段上限（与 UB 一致，宿主先拦，免得发出去才被拒）。
pub const TASK_TITLE_MAX_CHARS: usize = 200;
pub const TASK_DESCRIPTION_MAX_CHARS: usize = 4_000;
pub const TASK_DONE_CRITERIA_MAX_CHARS: usize = 2_000;
pub const TASK_NOTE_MAX_CHARS: usize = 500;
pub const TASK_LINK_SUMMARY_MAX_CHARS: usize = 300;
/// 拒绝、打回、取消的原因上限。
pub const TASK_REASON_MAX_CHARS: usize = 500;
/// 提交验收的说明上限。
pub const TASK_SUMMARY_MAX_CHARS: usize = 2_000;

/// 本机在这条派任务里的角色。
pub const ROLE_ASSIGNER: &str = "assigner";
pub const ROLE_ASSIGNEE: &str = "assignee";

/// 远端派任务的状态（UB `task.status`）。
pub mod status {
    pub const PENDING: &str = "pending";
    pub const ACCEPTED: &str = "accepted";
    pub const DECLINED: &str = "declined";
    pub const SUBMITTED: &str = "submitted";
    pub const RETURNED: &str = "returned";
    pub const APPROVED: &str = "approved";
    pub const CANCELLED: &str = "cancelled";
    /// 只在本机（Q278）：同步时 UB 回 `SHARE_NOT_FOUND`，这条派任务在对方那边已不存在。不发给 UB，
    /// 之后不再去 UB 取它的状态；本机待办保留。
    pub const GONE: &str = "gone";
    /// UB 撤回派任务时下发的状态（本机迁移表里没有这一档，只在删除判定里认，见
    /// `issues::sync::stabledge_eligibility`）。不算终态：不进 [`TERMINAL`]。
    pub const REVOKED: &str = "revoked";
    /// 终态：之后不再有迁移。
    pub const TERMINAL: &[&str] = &[DECLINED, APPROVED, CANCELLED, GONE];
    /// 终态里「已完成」的那部分：派出方不能再收回（Q274 复核）。UB 没有单独的 `done`，完成就是
    /// `approved`；`declined` / `cancelled` / `gone` 仍允许收回，用来做本机清理。
    pub const COMPLETED: &[&str] = &[APPROVED];
    /// 接收方能在本机点「开始做」的远端状态（Q272③a）。
    pub const STARTABLE: &[&str] = &[ACCEPTED, RETURNED];
}

/// 系统取消的原因码（成员或派出方离开团队）。
pub const REASON_CODE_MEMBER_LEFT: &str = "member_left";
pub const REASON_CODE_ASSIGNER_LEFT: &str = "assigner_left";

/// 历史条目的 actor：`colleague:<user_uuid>`，系统取消记 `colleague:system`。
pub const HISTORY_ACTOR_COLLEAGUE_PREFIX: &str = "colleague:";
pub const HISTORY_ACTOR_COLLEAGUE_SYSTEM: &str = "colleague:system";

/// 历史条目种类：改了负责人（改回自己、改给 Agent）；正文是新负责人 `self` / `agent:<thread>`。
/// 派给同事记 `dispatched`（正文 `colleague:<user_uuid>`），远端状态变化记 `status`。
pub const HISTORY_KIND_REASSIGNED: &str = "reassigned";
/// 历史条目种类：派给同事时 UB 没建成（Q275）；正文是错误码，前端换成「派发失败：<原因>」。
pub const HISTORY_KIND_DISPATCH_FAILED: &str = "dispatch_failed";
/// 一次同步最多去 UB 取多少条在途派任务的最新状态（旧的在前）。
pub const TASK_SYNC_BATCH: usize = 50;
/// 对齐 UB task.request_id 校验：`task.request_id`（同时作 UB 的 `Idempotency-Key`）只能是
/// 32 位小写十六进制，或标准 UUID（8-4-4-4-12）；不合法 UB 回 422 / 5626。本机只认小写，
/// 不合规的旧 id（如 0.4.5 的 `req_` 前缀）一律换新，不再复用。
pub const TASK_REQUEST_ID_HEX32_PATTERN: &str = r"^[0-9a-f]{32}$";
pub const TASK_REQUEST_ID_UUID_PATTERN: &str =
    r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";
/// 进程内「同一任务同一时刻只派一条」的占位键：`<user_root>|<issue_id>`。
pub const DISPATCH_CLAIM_SEPARATOR: &str = "|";
/// 改给 Agent 时授权依据里的准入路径。
pub const BASIS_PATH_REASSIGN: &str = "reassign";
