//! 问题表的规则常量（设计 `docs/mode/主从对话归属方案.md` §3.2、§4）。

/// 标题、正文、选项、回答、作废原因各自的字符上限。
pub const QUESTION_BODY_MAX_CHARS: usize = 4000;
/// 每个问题最多几个选项。
pub const QUESTION_OPTIONS_MAX: usize = 8;
/// 来源原文摘录的字符上限（原文找不到时兜底显示）。
pub const QUESTION_EXCERPT_MAX_CHARS: usize = 280;
/// 每个主对话最多几个待答问题；再多用户也答不过来。
pub const QUESTION_PENDING_MAX: usize = 50;
/// 回传真失败几次后停止自动重试，界面显示「回传失败」，用户改答后清零重来。
pub const QUESTION_DELIVERY_MAX_ATTEMPTS: i64 = 3;
/// 回传失败原因只留前这么多字符，避免把整段报错存进库。
pub const QUESTION_DELIVERY_ERROR_MAX_CHARS: usize = 500;

pub const QUESTION_ID_PREFIX: &str = "tq_";
pub const QUESTION_CLAIM_ID_PREFIX: &str = "qclaim_";

/// `source_kind`：用户自己记的问题。
pub const SOURCE_KIND_USER: &str = "user";
/// `source_kind`：主对话的 Agent 用 `question_ask` 提的问题（历史上也含自成一组的来信对话）。
pub const SOURCE_KIND_MASTER_AGENT: &str = "master_agent";
/// `source_kind`：从对话的 Agent 用 `question_ask` 提的问题（记到它的主对话名下）。
pub const SOURCE_KIND_SLAVE_AGENT: &str = "slave_agent";
/// `source_kind`：Agent 用 ask_user 弹提问卡时镜像进表的问题（`via_card_id` 存在 `via_peer_message_id`）。
pub const SOURCE_KIND_AGENT_CARD: &str = "agent_card";
/// Agent 提的问题：计每轮限流、只有提问对话自己能关闭。
pub const AGENT_SOURCE_KINDS: [&str; 3] = [
    SOURCE_KIND_MASTER_AGENT,
    SOURCE_KIND_SLAVE_AGENT,
    SOURCE_KIND_AGENT_CARD,
];
/// 用户在表里答了提问卡问题后，这段时间内不让回传认领，留给前端先转交给仍在等待的卡片；
/// 卡片收下后由 `/secure/question/card_answered` 记为已送达，过时没收下再按普通回传送达。
pub const QUESTION_CARD_HANDOFF_MS: i64 = 15_000;
/// `void_by` 取值。
pub const VOID_BY_USER: &str = "user";
/// 提问对话的 Agent 自己关闭（`/secure/question/resolve`）。
pub const VOID_BY_SOURCE: &str = "source";
pub const VOID_BY_SYSTEM: &str = "system";
/// 系统作废的原因：来源对话 / 回答目标对话被删除。
pub const VOID_REASON_SOURCE_DELETED: &str = "source_deleted";
pub const VOID_REASON_TARGET_DELETED: &str = "target_deleted";

/// 每组（同一 `master_thread_id`）待答问题达到这个数后，Agent 不能再提问。
pub const QUESTION_GROUP_OPEN_MAX: usize = 8;
/// 每个对话每轮（同一 `source_turn_id`）最多提几个问题。
pub const QUESTION_TURN_ASK_MAX: usize = 3;
/// 拿不到轮次 id 时，按这段时间窗口内同一对话的提问数代替「每轮」。
pub const QUESTION_TURN_WINDOW_MS: i64 = 60_000;
/// `/secure/question/list` 里回答摘要的字符上限。
pub const QUESTION_ANSWER_SUMMARY_MAX_CHARS: usize = 200;

/// `question_scope` 的 `reason`：在 thread_link 里是主对话或从对话（`scope::is_linked`）。
pub const SCOPE_REASON_LINKED: &str = "linked";
/// `question_scope` 的 `reason`：不适用（含只收发过 peer 消息的普通对话、子代理、隐藏对话）。
pub const SCOPE_REASON_NONE: &str = "none";
/// 子代理隐藏线程的 id 前缀（与 sidecar `delegate.SUBAGENT_THREAD_PREFIX`、前端
/// `workerTypes.SUBAGENT_THREAD_PREFIX` 同值）：这类线程一律不适用问题表。
pub const SUBAGENT_THREAD_PREFIX: &str = "subagent-";

/// `/secure/question/list` 的 `status` 取值（缺省 `open`）。
pub const LIST_STATUS_OPEN: &str = "open";
pub const LIST_STATUS_ANSWERED: &str = "answered";
pub const LIST_STATUS_DELIVERED: &str = "delivered";
pub const LIST_STATUS_ALL: &str = "all";

// ── 对话卡片只读镜像（`docs/mode/待决面板全卡片入表方案.md` §2–§5） ──

/// `source_kind`：工具确认卡（审批 / 安全确认）的只读镜像。不在 [`AGENT_SOURCE_KINDS`] 里：不计限流。
pub const SOURCE_KIND_AGENT_CONFIRM: &str = "agent_confirm";
/// `card_kind` 取值；`NULL` 是普通问题（含普通 ask_user 提问卡）。
pub const CARD_KIND_CONFIRM: &str = "confirm";
pub const CARD_KIND_CREDENTIAL: &str = "credential";
pub const CARD_KIND_SECRET_ENV: &str = "secret_env";
pub const CARD_KIND_LOGIN_STATE: &str = "login_state";
pub const CARD_KIND_SHARE: &str = "share";
/// Q314「接入本对话」插件卡（用户 11-22 定入问题面板）。
pub const CARD_KIND_PLUGIN_ACTIVATION: &str = "plugin_activation";
pub const CARD_KINDS: [&str; 6] = [
    CARD_KIND_CONFIRM,
    CARD_KIND_CREDENTIAL,
    CARD_KIND_SECRET_ENV,
    CARD_KIND_LOGIN_STATE,
    CARD_KIND_SHARE,
    CARD_KIND_PLUGIN_ACTIVATION,
];
/// 镜像可用的 `source_kind`：确认卡记 `agent_confirm`，其余卡记 `agent_card`。
pub const MIRROR_SOURCE_KINDS: [&str; 2] = [SOURCE_KIND_AGENT_CONFIRM, SOURCE_KIND_AGENT_CARD];
/// 镜像事件的阶段号：只进不退（`settled` 不会被晚到的 `open` 覆盖）。
pub const MIRROR_PHASE_OPEN: i64 = 1;
pub const MIRROR_PHASE_SETTLED: i64 = 2;
/// 卡上结局（写进 `answer_option`，状态记 `delivered`）。
pub const MIRROR_OUTCOME_APPROVED: &str = "approved";
pub const MIRROR_OUTCOME_REJECTED: &str = "rejected";
pub const MIRROR_OUTCOME_ANSWERED: &str = "answered";
pub const MIRROR_OUTCOME_SAVED: &str = "saved";
pub const MIRROR_OUTCOMES: [&str; 4] = [
    MIRROR_OUTCOME_APPROVED,
    MIRROR_OUTCOME_REJECTED,
    MIRROR_OUTCOME_ANSWERED,
    MIRROR_OUTCOME_SAVED,
];
/// 卡片没有结局时的系统作废原因（`void_by = system`）。
pub const VOID_REASON_CARD_TIMEOUT: &str = "card_timeout";
pub const VOID_REASON_CARD_CANCELLED: &str = "card_cancelled";
pub const VOID_REASON_TURN_INTERRUPTED: &str = "turn_interrupted";
/// 终端前端画不出这张卡、回了 `frontend_unsupported` 标记（「终端不支持」，不是拒绝也不是作答）。
pub const VOID_REASON_FRONTEND_UNSUPPORTED: &str = "frontend_unsupported";
pub const MIRROR_VOID_REASONS: [&str; 4] = [
    VOID_REASON_CARD_TIMEOUT,
    VOID_REASON_CARD_CANCELLED,
    VOID_REASON_TURN_INTERRUPTED,
    VOID_REASON_FRONTEND_UNSUPPORTED,
];
/// 镜像标题、摘要的字符上限（sidecar 已按白名单拼好，宿主再截一次）。
pub const MIRROR_TITLE_MAX_CHARS: usize = 80;
pub const MIRROR_SUMMARY_MAX_CHARS: usize = 120;
/// 每个主对话保留的已结束镜像条数与天数（O2：最多 100 条、30 天），轮结束清扫时删更早的。
pub const MIRROR_SETTLED_KEEP: i64 = 100;
pub const MIRROR_RETENTION_MS: i64 = 30 * 24 * 60 * 60 * 1000;
/// 宿主镜像写入器的队列容量；满了丢弃并记 warn（丢的只是镜像，卡片照常弹）。
pub const MIRROR_QUEUE_CAP: usize = 1024;
/// 写入器攒批：满这么多条或等这么久就落一次库。
pub const MIRROR_BATCH_MAX: usize = 50;
pub const MIRROR_BATCH_WINDOW_MS: u64 = 50;
/// 写入器的独立连接遇锁时只等这么久；整批失败按 [`MIRROR_RETRY_BACKOFF_MS`] 退避重试。
pub const MIRROR_BUSY_TIMEOUT_MS: u64 = 200;
pub const MIRROR_RETRY_BACKOFF_MS: [u64; 3] = [200, 400, 800];
/// 补齐卡片段定位（`source_seq_no`）时只回看对话最近这么多段。
pub const MIRROR_SEGMENT_LOOKBACK: i64 = 400;

/// `thread_question_answer_batch` 一次最多几条（B3）；超出整批拒绝。
pub const QUESTION_BATCH_MAX: usize = 20;
