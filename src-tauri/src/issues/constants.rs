//! 任务（issue）域的常量。界面需要的上限经 `issue_policy_get` 下发，不另抄一份。

pub const ISSUES_DB_FILE: &str = "issues.db";
/// v2：41-3 外部任务准入的表（`intake::schema`）；v3：41-4 双向同步的表（`sync_shared::schema`）；
/// v4：Q98 Agent 新建待办的建议表（`intake::schema::migrate_agent_intake_table`）；
/// v5：`issue_intake` 加发起人显示名与附言两列（`intake::schema::migrate_intake_display_columns`）；
/// v6：`issue`、`issue_intake` 加可空的任务类型列（`issue_type::migrate_issue_type_columns`）；
/// v7：回复队列加种类与任务两列（`intake::writeback_schema::migrate_side_effect_kind`，Q175-D4）；
/// v8：Q175-D6 同事派任务映射表（`colleague::schema::migrate_colleague_task_table`，只建表，可重复执行）；
/// v9：映射表加可空的 `started_at`（`colleague::schema::migrate_colleague_started_at`，Q272③a，可重复执行）；
/// v10：Q242 待办上云，`issue` 加私密 / 来源 / 执行设备 / 角色 / 墓碑 / 删除前状态六列（`todo_meta`）；
/// v11：Q307 任务同步路由表 `issue_sync_route`（`sync::routes::migrate_sync_route_table`，只建表 + 按映射回填）；
/// 含 issue.self_started_at（Q322，`self_start::migrate_self_started_column`，可空、不回填）；
/// v12：0.4.7 外部任务平台三张表（`platform::ext_schema::migrate_v11_to_v12`，只建表，可重复执行）。
pub const ISSUES_SCHEMA_VERSION: u32 = 12;
/// 数据恢复时按主键合并的表，父表在前（外键）。投递队列与同步出站队列不恢复：它们属于当时的
/// 进程，恢复回来会把旧消息重新发一遍；同步游标也不恢复，恢复后从头补拉、靠确定性 id 去重。
/// 外部准入（v2）的副作用队列、游标与研判锁同理不恢复，只恢复待接入记录、准入事件、回执与准入设置。
/// v12：外部快照与审计上传队列恢复，审批决定队列（发给外部的命令）不恢复；理由见 `docs/data-lifecycle.md`。
pub const RECOVERY_TABLES: &[&str] = &[
    "issue",
    "issue_link",
    "issue_history",
    "issue_mandate",
    "issue_mandate_revocation",
    "issue_audit",
    "issue_intake",
    "issue_intake_agent",
    "issue_intake_event",
    "issue_side_effect_receipt",
    "issue_intake_setting",
    "issue_sync_binding",
    "issue_sync_map",
    "issue_sync_route",
    "issue_sync_receipt",
    "issue_sync_seen",
    "issue_sync_conflict",
    "issue_colleague_task",
    "issue_ext_item",
    "issue_ext_audit_outbox",
];

pub const TITLE_MAX_CHARS: usize = 120;
pub const DESCRIPTION_MAX_CHARS: usize = 8_000;
pub const ACCEPTANCE_MAX_CHARS: usize = 4_000;
pub const REASON_MAX_CHARS: usize = 1_000;
pub const NOTE_MAX_CHARS: usize = 4_000;
pub const LINK_VALUE_MAX_CHARS: usize = 400;
pub const LINKS_MAX: usize = 32;
pub const ID_MAX_CHARS: usize = 128;
/// 详情里一次最多带多少条历史（新的在前）。
pub const HISTORY_PAGE: usize = 200;

/// GitHub 接单且来源仓库就是绑定仓库时，默认同步到该仓库（Q307，`sync::route_defaults`）。
/// 打开：Q302 已合入，同仓库接单在同一事务里收养来源 issue（`sync::adopt::adopt_on_accept`），
/// 默认给 GitHub 路由后出站是改写来源 issue，不会再新建一个重复的镜像 issue
/// （见 `sync/tests/intake_route_adopt_tests.rs`）。
#[cfg_attr(feature = "me", allow(dead_code))]
pub const INTAKE_DEFAULT_ROUTE_ENABLED: bool = true;

pub const PRIORITY_MIN: i32 = 0;
pub const PRIORITY_MAX: i32 = 3;
/// 各档优先级（界面「无 / 低 / 中 / 高」，与前端 `issues.priority.<n>` 一致）。只有任务同步按档映射（团队版）。
#[cfg_attr(feature = "me", allow(dead_code))]
pub const PRIORITY_NONE: i32 = PRIORITY_MIN;
#[cfg_attr(feature = "me", allow(dead_code))]
pub const PRIORITY_LOW: i32 = 1;
#[cfg_attr(feature = "me", allow(dead_code))]
pub const PRIORITY_MEDIUM: i32 = 2;
#[cfg_attr(feature = "me", allow(dead_code))]
pub const PRIORITY_HIGH: i32 = PRIORITY_MAX;

/// 系统提醒转来的任务，关联值 = 前缀 + 提醒 id（与前端 `ISSUE_REMINDER_LINK_PREFIX` 一致）。
pub const ISSUE_REMINDER_LINK_PREFIX: &str = "system-reminder:";
/// 派给子代理的分支名里带任务 id 的前缀：`issue-<任务 id 前 N 位>-…`，与 sidecar
/// `ISSUE_BRANCH_PREFIX` / `ISSUE_BRANCH_ID_CHARS` 一致；合并 / 提交回报时按它认出任务。
pub const ISSUE_BRANCH_PREFIX: &str = "issue-";
pub const ISSUE_BRANCH_ID_CHARS: usize = 8;

/// 投递失败后的退避（毫秒），第 n 次失败取第 n 档，超出取最后一档。
pub const DELIVERY_BACKOFF_MS: &[i64] = &[5_000, 30_000, 120_000];
/// 同一条投递连续失败到这个次数就停下，任务显示「投递失败」等本人处理。
pub const DELIVERY_MAX_ATTEMPTS: i64 = 4;
/// 认领租约：前端认领后这么久没结算，视为没送达，可被重新认领。
pub const DELIVERY_CLAIM_LEASE_MS: i64 = 120_000;

/// 执行中但这么久没有任何进展，判为「卡住」。
pub const STALL_AFTER_MS: i64 = 30 * 60 * 1_000;
/// 已结束的任务在这个窗口内可以由本人恢复，过期后要重新派发。
pub const RESUME_WINDOW_MS: i64 = 14 * 24 * 60 * 60 * 1_000;

/// 授权规则的版本，改档位表或来源默认表时一起加一。
pub const POLICY_RULE_VERSION: u32 = 1;

/// 任务派发消息的结构化前缀。只有本人发起的派发走普通用户消息这条路；
/// 外部来源（41-3）必须走别的通道，见 `delivery::enqueue` 的 actor 断言。
pub const DELIVERY_PREFIX_OPEN: &str = "[StablEdge 任务派发";
pub const DELIVERY_PREFIX_CLOSE: &str = "]";
pub const DELIVERY_PREFIX_ORIGIN: &str = "来源=本人派发的任务";
/// Agent 新建、本人接入的任务（Q98）：派发同样走这条路，前缀标明来源。
pub const DELIVERY_PREFIX_ORIGIN_AGENT: &str = "来源=Agent 建议、本人接入的任务";
/// 外部消息、本人接入并交给 Agent 的任务（Q175-D5）：正文是外部数据，授权只做到本地。
pub const DELIVERY_PREFIX_ORIGIN_EXTERNAL: &str = "来源=外部消息、本人接入的任务";

/// 宿主重启后补发给执行会话的恢复说明。
pub const RESUME_AFTER_RESTART_NOTE: &str =
    "应用刚刚重启，上一轮可能没有跑完。请先查看任务当前状态，再从中断处继续。";
/// 本人恢复任务但没写说明时用的正文。
pub const RESUME_DEFAULT_NOTE: &str = "本人恢复了这个任务，请查看当前状态后继续。";
/// 策略变化时发给执行会话的通知；只是通知，不改变它的授权。
pub const POLICY_CHANGED_NOTE: &str =
    "授权策略已更新。之后的推送、开 PR、合并等动作会按新策略重新校验，不通过时会转给本人审批。";
/// 请验收会话验收时的说明头。
pub const REVIEW_REQUEST_NOTE: &str = "请按验收标准验收这个任务，然后用 issue 工具给出通过或打回。";

/// `app_meta` 里记「已就哪个策略版本通知过运行中的任务」。
pub const POLICY_SEEN_KEY: &str = "policy_version_notified";

/// 历史里的 actor。Agent 会话记为 `agent:<thread>`。
pub const HISTORY_ACTOR_SELF: &str = "self";
pub const HISTORY_ACTOR_HOST: &str = "host";
pub const HISTORY_ACTOR_AGENT_PREFIX: &str = "agent:";
/// 外部平台回流写入的历史：`external:<平台>`（如 `external:feishu_project`）。
#[cfg_attr(feature = "me", allow(dead_code))]
pub const HISTORY_ACTOR_EXTERNAL_PREFIX: &str = "external:";

/// 本人结束时「结束」历史的正文：`<outcome>` 后接本分隔符与备注（无备注时只有 outcome）。
/// 前端按第一个分隔符拆开，与 `ENDED_NOTE_SEPARATOR`（`src/features/issues/constants.ts`）一致。
pub const ENDED_NOTE_SEPARATOR: &str = "\n";

/// 历史条目的种类（拆到 `history_kind.rs`，原路径照常可用）。
pub use super::history_kind;

/// 授权依据里的准入路径与规则名。
pub const BASIS_PATH_MANUAL: &str = "manual_dispatch";
pub const BASIS_PATH_ESCALATION: &str = "escalation_approval";
pub const BASIS_RULE_SELF_DEFAULT: &str = "self_dispatch_default";
pub const BASIS_RULE_SELF_CHOSEN: &str = "self_dispatch_chosen";
pub const BASIS_RULE_SELF_APPROVED: &str = "self_approved_escalation";

/// 子代理 thread → 父对话的映射表（`user.db`）。
pub const SUBAGENT_PARENT_SQL: &str =
    "SELECT parent_thread_id FROM subagent_instance WHERE child_thread_id = ?1";
/// 会话是否存在（`user.db`）。
pub const THREAD_EXISTS_SQL: &str = "SELECT 1 FROM thread WHERE id = ?1";

/// Agent 读待办与查人的常量（拆到 `agent_inbox_constants.rs`，原路径照常可用）。
pub use super::agent_inbox_constants::*;
