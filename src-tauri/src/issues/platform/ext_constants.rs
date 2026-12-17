//! 外部任务平台接进待办（0.4.7 P5）的具名常量：拉取上限、触发字段写法、绑定选项键、幂等键、
//! 审计取值与截断上限。业务代码不写魔法值，取值都从这里拿。

use crate::issues::codes::{ISSUE_SYNC_PERMISSION_MISSING, ISSUE_SYNC_REMOTE_NOT_FOUND};

/// 单次全量拉取最多处理的条数（§5.2 第 1 步）；超了只处理前这么多条，不做「消失」判定。
pub const PULL_ITEMS_MAX: usize = 500;
/// 单次拉取最多翻的页数（防平台分页标记不前进时死循环）。
pub const PULL_PAGES_MAX: usize = 50;

/// 增量来源（`cursor=Time`）的对账间隔（§5.2「对账」）：距上次对账满这么久，这一轮不带水位全量拉，
/// 没出现的条目照全量来源一样回读。所有增量来源同一个值，不按平台分支。
pub const RECONCILE_INTERVAL_MS: i64 = 3_600_000;
/// 上次对账时间记在 `issue_sync_cursor.page_token`（外部来源不用分页续传标记）：`reconciled_at:<毫秒>`。
pub const RECONCILE_MARK_PREFIX: &str = "reconciled_at:";
/// 回读报这些码：条目已不归我（找不到、没权限），快照记 `cancelled`，照平台侧已结束处理。
pub const GONE_CODES: &[&str] = &[ISSUE_SYNC_REMOTE_NOT_FOUND, ISSUE_SYNC_PERMISSION_MISSING];

/// `ExternalTrigger.link` = `<source>:<target>/<external_id>`（§A1「ID 映射」）。
pub const LINK_SOURCE_SEPARATOR: char = ':';
pub const LINK_TARGET_SEPARATOR: char = '/';
/// `ExternalTrigger.comment_id` = `state:<content_hash 前 16 位>`（§A1）。
pub const STATE_COMMENT_PREFIX: &str = "state:";
pub const STATE_HASH_CHARS: usize = 16;
/// 同一内容被宿主作废过 n 次后再进来：`state:<hash16>#<n>`，触发 id 跟着变，旧行原样保留
/// （见 `ext_trigger::comment_id`）。
pub const GENERATION_SEPARATOR: char = '#';
/// `ExternalTrigger.updated_at` 固定 0（§A1，照 `feishu_project` 先例）。
pub const TRIGGER_UPDATED_AT: i64 = 0;

/// 绑定选项（`issue_sync_binding.options_json`）里 probe 写入的三个非机密键（决策 3）。
pub const OPT_TENANT_KEY: &str = "tenant_key";
pub const OPT_SCOPE_KEY: &str = "scope_key";
pub const OPT_SELF_ID: &str = "self_id";
/// 绑定选项值的上限（与 `sync::constants::OPTION_VALUE_MAX_CHARS` 同口径，这里单列避免跨模块依赖）。
pub const OPT_VALUE_MAX_CHARS: usize = 200;

/// 回写幂等键：`ext_<出站 seq>_<动作>_<sha256(issue_id\0seq\0动作\0评论 id) 前 12 位>`（§5.3「幂等」）。
/// 总长远小于 64，过得了 `IDEM_KEY_PATTERN`。
pub const IDEM_PREFIX: &str = "ext_";
pub const IDEM_SEPARATOR: char = '_';
pub const IDEM_HASH_CHARS: usize = 12;
/// 算 hash 时各成分之间的分隔（NUL，任何成分里都不会出现）。
pub const IDEM_HASH_JOIN: &str = "\0";

/// 本机审计（`issue_audit.kind`）：一次外部写动作、一次整轮拉取。
pub const AUDIT_KIND_EXT_ACTION: &str = "ext_action";
pub const AUDIT_KIND_EXT_PULL: &str = "ext_pull";
/// 没关联本机任务的审计行（拉取、未接受就处理的审批）记在这个 issue_id 下。
pub const AUDIT_UNMAPPED_ISSUE: &str = "";
/// 一轮拉取审计的 reason。
pub const AUDIT_REASON_PULLED: &str = "pulled";
/// 能力声明外的写动作被拒（本机审计 reason，不发命令、不入上传队列）。
pub const AUDIT_REASON_CAPS_REFUSED: &str = "caps_refused";

/// §A6 `action` 取值。
pub const ACTION_COMPLETE: &str = "complete";
pub const ACTION_REOPEN: &str = "reopen";
pub const ACTION_COMMENT: &str = "comment";
/// §A6 `result` 取值。
pub const RESULT_SUCCEEDED: &str = "succeeded";
pub const RESULT_FAILED: &str = "failed";
pub const RESULT_ALREADY_HANDLED: &str = "already_handled";
/// §A6 `confirm_via`：本机任务上的完成 / 重开 / 评论都是本人在待办里直接操作的。
pub const CONFIRM_VIA_DETAIL_BUTTON: &str = "detail_button";

/// §A6 字段上限（UB 超了整条拒，桌面先截断）。
pub const AUDIT_TITLE_MAX_CHARS: usize = 200;
pub const AUDIT_REASON_MAX_CHARS: usize = 500;
pub const AUDIT_OBJECT_ID_MAX_CHARS: usize = 128;
pub const AUDIT_CODE_MAX_CHARS: usize = 64;

/// 审计上传队列的状态（`issue_ext_audit_outbox`）：上传由 P11 做，本期只入队。
pub const AUDIT_OUTBOX_FIRST_ATTEMPT_DELAY_MS: i64 = 0;

/// 调度循环的节拍（每轮检查各来源是否到期；到期间隔取规格 `sync.poll_interval_ms`）。
pub const SCHEDULER_TICK_MS: u64 = 30_000;
/// 日志 target。日志只写平台、原因码与计数，不写标题、正文、定位字段或整份绑定选项。
pub const LOG_TARGET: &str = "stabledge::issues::ext";

/// 日志里的原因码（不带内容）。
pub const SKIP_LOCATOR_INVALID: &str = "locator_invalid";
pub const SKIP_REREAD_FAILED: &str = "reread_failed";
pub const SKIP_REREAD_GONE: &str = "reread_gone";
pub const SKIP_PULL_TRUNCATED: &str = "pull_truncated";

/// 进待接入时 `note` 的写法：对象类型 + 截止时间（§A1）。
pub const NOTE_KIND_LABEL: &str = "类型：";
pub const NOTE_DUE_LABEL: &str = "截止：";
pub const NOTE_SEPARATOR: &str = "；";
/// 截止时间的显示格式（UTC，chrono）。
pub const NOTE_DUE_FORMAT: &str = "%Y-%m-%d %H:%M UTC";

/// 只收 https 外链（§A1「外链」）。
pub const HTTPS_PREFIX: &str = "https://";
