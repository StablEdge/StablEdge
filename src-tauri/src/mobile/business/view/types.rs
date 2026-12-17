//! 手机业务帧投影的输入、常量与帧信封。
//!
//! 投影规则逐条移植自前端 `src/features/mobile-companion/`（snapshot.ts、bridgeView.ts …），这里只放数据形状；每条规则的出处写在用到它的模块里。
//!
//! 工具标题、状态行、待确定项与 [`SegmentHints`] 的各项按 [`BridgeInput::locale`] 现算（texts.rs 读前端
//! 语言包），提示只用来覆盖。`activity`、`usage`、`artifacts`、`setting`、`safety` 依赖别的 store，由调用方算好传进来；没有时留空，按各字段注明的缺省处理。

use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

// ── 条数、字数与字节预算（snapshot.ts / bridgeView.ts / bridgeAppend.ts / bridgeThinking.ts）──

/// 快照最多带多少条对话（`SNAPSHOT_CONVERSATION_LIMIT`）。
pub const SNAPSHOT_CONVERSATION_LIMIT: usize = 50;
/// `conversation.messages` 最多回多少条正文（`MESSAGE_LIMIT`）。
pub const MESSAGE_LIMIT: usize = 40;
/// 单条正文上限，按 UTF-16 码元（`TEXT_LIMIT`）。
pub const TEXT_LIMIT: usize = 4000;
/// `ask` / `last` / `now` 的摘要长度（`PREVIEW_LIMIT`）。
pub const PREVIEW_LIMIT: usize = 160;
/// 提问题干（`QUESTION_TEXT_LIMIT`）。
pub const QUESTION_TEXT_LIMIT: usize = 500;
/// 审批命令预览（`COMMAND_PREVIEW_CHARS`）。
pub const COMMAND_PREVIEW_CHARS: usize = 240;
const KIB: usize = 1024;
/// 各帧的 UTF-8 JSON 字节预算（`*_BYTE_BUDGET`）。
pub const MESSAGES_BYTE_BUDGET: usize = 40 * KIB;
pub const PROCESS_BYTE_BUDGET: usize = 14 * KIB;
pub const CONVERSATIONS_BYTE_BUDGET: usize = 40 * KIB;
pub const NEEDS_BYTE_BUDGET: usize = 16 * KIB;
/// 单次 `conversation.append` 的增量上限（bridgeAppend.ts `APPEND_MAX_BYTES`）。
pub const APPEND_MAX_BYTES: usize = 16 * KIB;
/// `message.thinking` 全文上限（bridgeThinking.ts `THINKING_MAX_BYTES`）。
pub const THINKING_MAX_BYTES: usize = 16 * KIB;
/// phase / tail 两次变化的最短间隔（bridgePhase.ts `PHASE_MIN_INTERVAL_MS`）。
pub const PHASE_MIN_INTERVAL_MS: i64 = 1000;
/// `phase.tail` 的码点数（bridgeThinking.ts `TAIL_CHARS`）。
pub const TAIL_CHARS: usize = 300;
/// 截止时间过后多久算失效（bridgeTimeout.ts `EXPIRY_GRACE_MS`）。
pub const EXPIRY_GRACE_MS: f64 = 1000.0;
/// `timeoutSeconds` 换算（approvalDeadline.ts `MS_PER_SECOND`）。
pub const MS_PER_SECOND: f64 = 1000.0;
/// 工具标题的码点上限（processItems.ts `TOOL_TITLE_CHARS`）。
pub const TOOL_TITLE_CHARS: usize = 120;
/// 每轮最多几条工具，再多合成一条 `more`（processItems.ts `TURN_TOOL_LIMIT`）。
pub const TURN_TOOL_LIMIT: usize = 60;
/// 预发送队列（bridgeView.ts `QUEUED_MAX_ITEMS` / `QUEUED_MAX_CHARS`）。
pub const QUEUED_MAX_ITEMS: usize = 5;
pub const QUEUED_MAX_CHARS: usize = 200;
/// 提问历史题干（bridgeQuestionHistory.ts `QUESTION_HISTORY_TEXT_LIMIT`）。
pub const QUESTION_HISTORY_TEXT_LIMIT: usize = 300;
/// 续跑卡的当前步骤（resumable.ts `TODO_LIMIT`）。
pub const HARNESS_TODO_LIMIT: usize = 120;

/// 手机上不展开的提问卡（entities/chat/secretInputKinds.ts `MOBILE_HIDDEN_INPUT_KINDS`）。
pub const MOBILE_HIDDEN_INPUT_KINDS: &[&str] = &[
    "credential",
    "plugin_activation",
    "share_confirm",
    "secret_env",
    "secret_env_delete",
    "secret_env_token_grant",
    "secret_env_remote_grant",
    "task_action_confirm",
    "task_dispatch_confirm",
];
/// 卡片限时类别（entities/chat/cardTimeouts.ts `CARD_TIMEOUT_CATEGORIES`）。
pub const CARD_TIMEOUT_CATEGORIES: &[&str] = &[
    "file_edit",
    "shell",
    "skill_script",
    "install",
    "memory",
    "rule_proposal",
    "browser",
    "ask_user",
    "other",
];
/// 安装类会话（entities/chat/cardTimeouts.ts `INSTALL_SESSION_KEYS`）。
pub const INSTALL_SESSION_KEYS: &[&str] = &[
    "skill_install",
    "plugin_worker",
    "plugin_pack",
    "plugin_workspace",
    "mcp_install",
    "cli_install",
];
/// 段类型（`ChatSegment.segType`）。
pub mod seg {
    pub const USER: &str = "user";
    pub const ASSISTANT_FINAL: &str = "assistant_final";
    pub const THINKING: &str = "thinking";
    pub const THINKING_BLOCKS: &str = "thinking_blocks";
    pub const TOOL_CALL: &str = "tool_call";
    pub const TOOL_RESULT: &str = "tool_result";
    pub const TOOL_PERMISSION: &str = "tool_permission";
    pub const ASK_QUESTION: &str = "ask_question";
    pub const SUMMARY: &str = "summary";
    pub const RECOVERABLE_MODEL_FAILURE: &str = "recoverable_model_failure";
    pub const PLAN: &str = "plan";
    pub const WORKER_GROUP: &str = "worker_group";
    pub const TODO_LIST: &str = "todo_list";
    /// 其余各推一个不可合并 part 的段（renderTurns.ts 的 meta part）。
    pub const OTHER_PARTS: &[&str] = &["compact_status", "harness_summary", "task_draft"];
}

/// 段角色（`ChatSegment.role`）。
pub mod role {
    pub const USER: &str = "user";
    pub const ASSISTANT: &str = "assistant";
}

/// 帧类型（docs/手机随行配对方案.md §6.2）。
pub mod frame {
    pub const SNAPSHOT: &str = "snapshot";
    pub const DELTA: &str = "conversation.delta";
    pub const REMOVED: &str = "conversation.removed";
    pub const PROJECTS_CHANGED: &str = "projects.changed";
    pub const NEED_OPENED: &str = "need.opened";
    pub const NEED_UPDATED: &str = "need.updated";
    pub const NEED_CLOSED: &str = "need.closed";
    pub const MESSAGES: &str = "conversation.messages";
    pub const APPEND: &str = "conversation.append";
}

// ── 帧 ──

/// 一帧业务消息：`type` + 不含信封的 body（body 第一个键是 `cursor`）。
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Frame {
    #[serde(rename = "type")]
    pub kind: String,
    pub body: Value,
}

/// 发给谁：`device` 为 `None` 表示广播给所有在线手机（TS `pushToMobile(null, …)`）。
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Outgoing {
    pub device: Option<String>,
    pub frame: Frame,
}

// ── 输入 ──

/// 一次投影的全部输入。`now` 是 Unix 毫秒（TS 里各处的 `Date.now()`）；图形版窗口经 `mobile_bridge_input` 整份送来。
#[derive(Debug, Clone, Default, Serialize, Deserialize, specta::Type)]
#[serde(default)]
pub struct BridgeInput {
    pub now: i64,
    /// 在线设备，按上线顺序（TS `bridge.online`）。
    pub online: Vec<String>,
    /// 全部对话（TS `chat.threads`，顺序有意义：待处理项按它排）。
    pub threads: Vec<ThreadInput>,
    /// 待确定项（`d:`，bridgeDecisions.ts 算好的 need 原样）。
    pub needs: Vec<NeedInput>,
    /// 待答表原始项（宿主 `ThreadQuestionPendingItem` JSON），在这里算成 `d:` 项并与活的 `q:` 去重。
    pub decision_items: Vec<Value>,
    /// 宿主界面语言（`en-US`、`zh_TW`…）；缺省或认不出按 zh-CN。
    pub locale: Option<String>,
    /// 当前项目根目录（TS `currentWorkspaceRoot()`），搜索摘要据此显示相对路径。
    pub workspace_root: Option<String>,
    /// 已离开待答的待确定项里查到已回答的 id（TS `takeDecisionOutcome`）。
    pub answered_decisions: Vec<String>,
    /// device_id → 正打开着的对话（TS bridgeThinking.ts `viewing`）。
    pub viewing: HashMap<String, String>,
    /// 全部项目（含已归档）与各自的侧栏分组。
    pub projects: Vec<ProjectInput>,
    pub card_timeouts: CardTimeouts,
    /// 附件存放路径 → 字节数（messageAttachments.ts `knownSizes`）。
    pub attachment_sizes: HashMap<String, u64>,
    /// 段落没变的对话（图形版窗口只送有变化的）：这些对话的 `segments` 为空，沿用宿主手里的上一份。
    pub segments_unchanged: Vec<String>,
}

/// 待确定项：bridgeDecisions.ts `currentDecisionNeeds` 的一项，原样透传。
#[derive(Debug, Clone, Default, Serialize, Deserialize, specta::Type)]
#[serde(transparent)]
pub struct NeedInput {
    pub need: Value,
}

/// 项目（workspace）与分组；纯终端第一阶段 `folders` 为空（Q-257）。
#[derive(Debug, Clone, Default, Serialize, Deserialize, specta::Type)]
#[serde(default)]
pub struct ProjectInput {
    pub id: String,
    pub name: String,
    pub pinned: bool,
    /// local / ssh / composite；缺省按 local。
    pub kind: Option<String>,
    pub archived: bool,
    pub folders: Vec<MobileFolder>,
}

/// 侧栏分组（snapshot.ts `MobileFolder`）。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(default)]
pub struct MobileFolder {
    pub id: String,
    pub name: String,
    pub icon: String,
    pub color: String,
    pub pinned: bool,
}

/// 卡片限时设置（stores/cardTimeoutStore.ts 的状态）。
#[derive(Debug, Clone, Default, Serialize, Deserialize, specta::Type)]
#[serde(default)]
pub struct CardTimeouts {
    pub loaded: bool,
    pub untimed: Vec<String>,
    pub confirmed_untimed: Vec<String>,
    pub released_at: HashMap<String, Vec<i64>>,
}

/// 对话行：`tui_threads` 用的 `ThreadInfo` 里投影要用的同名字段（多余字段忽略）。
#[derive(Debug, Clone, Default, Serialize, Deserialize, specta::Type)]
#[serde(default)]
pub struct ThreadMeta {
    pub id: String,
    pub title: String,
    pub updated_at: i64,
    pub is_pinned: bool,
    pub workspace_uuid: Option<String>,
}

/// 一条对话。`segments` 是落盘 JSON（前端 `ChatSegment` 形状，camelCase），按读序。
#[derive(Debug, Clone, Default, Serialize, Deserialize, specta::Type)]
#[serde(default)]
pub struct ThreadInput {
    pub meta: ThreadMeta,
    pub segments: Vec<Value>,
    pub streaming: bool,
    pub mode_transitioning: bool,
    /// 状态行原文（可以是 `@i18n:` 引用），按宿主语言翻（status_text.rs）。
    pub status_text: Option<String>,
    pub error_notice: Option<ErrorNotice>,
    pub queue: Vec<QueueInput>,
    /// 待办 / 终端 / 子代理摘要（bridgeActivity.ts `activityOf`），原样透传。
    pub activity: Option<Value>,
    /// 上下文用量；有 `activity` 时写进它的 `context` 键。
    pub usage: Option<Value>,
    /// bridgeArtifacts.ts `artifactsSummary`，原样透传。
    pub artifacts: Option<Value>,
    /// 侧栏分组归属（sidebarFolderStore `folderIdByThread`）。
    pub folder_id: Option<String>,
    pub setting: SettingInput,
    pub safety: SafetyInput,
    /// 被打断、可续跑的 Agent Complex 计划（resumable.ts `harnessPlanOf` 的结论）。
    pub harness: Option<HarnessInput>,
    /// 段 id → 呈现提示。
    pub hints: HashMap<String, SegmentHints>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, specta::Type)]
#[serde(default)]
pub struct ErrorNotice {
    pub can_retry: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, specta::Type)]
#[serde(default)]
pub struct QueueInput {
    pub id: String,
    pub content: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, specta::Type)]
#[serde(default)]
pub struct HarnessInput {
    pub plan_id: String,
    pub revision: i64,
    pub todo: Option<String>,
}

/// 模型 / 档位 / 模式（snapshot.ts `ConversationSetting`），缺省 `DEFAULT_SETTING`。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(default)]
pub struct SettingInput {
    pub model_key: Option<String>,
    pub effort: Option<String>,
    pub mode: String,
}

const DEFAULT_MODE: &str = "agent";

impl Default for SettingInput {
    fn default() -> Self {
        Self {
            model_key: None,
            effort: None,
            mode: DEFAULT_MODE.to_owned(),
        }
    }
}

/// 对话安全摘要（thread-safety/safetySummary.ts），四个 `thread_safety_*` 字段原样透传。
#[derive(Debug, Clone, Default, Serialize, Deserialize, specta::Type)]
#[serde(default)]
pub struct SafetyInput {
    pub level: Value,
    pub source: Value,
    pub expires_at: Value,
    pub revision: Value,
}

/// 一段的呈现提示：调用方算好的覆盖现算结果；没有时按各字段的缺省。
#[derive(Debug, Clone, Default, Serialize, Deserialize, specta::Type)]
#[serde(default)]
pub struct SegmentHints {
    /// 审批卡详情（bridgeApproval.ts `approvalDetail`）；缺省现算（approval.rs）。
    pub approval: Option<Value>,
    /// 工具条目的标题 / 探索 / 交付物；缺省按 `tool_hint` 现算（可用 `segment_hints` 预算）。
    pub tool: Option<ToolHint>,
    /// 结果段算失败；输出本身的判定（`isFailedToolOutput`）始终现算，这里只能再加。
    pub failed: bool,
    /// 系统提示（bridgeNotices.ts `noticeOf`）；有它的用户段按系统提示发，缺省现算（notices.rs）。
    pub notice: Option<NoticeHint>,
    /// 提问历史的已回答摘要（bridgeQuestionHistory.ts `answerSummary`）；缺省现算。
    pub answer_summary: Option<String>,
    /// 提问来源的名字（`readQuestionSource`）；缺省现算（question_history.rs）。
    pub question_source: Option<String>,
    /// Agent 正文的手机版（图表块换成表格，chartFallbackText.ts）；缺省现算（chart.rs）。
    pub text: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, specta::Type)]
#[serde(default)]
pub struct ToolHint {
    pub title: String,
    pub explore: bool,
    pub deliverable: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, specta::Type)]
#[serde(default)]
pub struct NoticeHint {
    pub text: String,
    pub notice: Value,
}
