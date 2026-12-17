//! 导出口径（与前端 `src/features/chat/markdown-export/constants.ts` 逐项一致，改一边要同改另一边）。

/// 工具参数最多保留的字数（按码点计），超出部分截断并注明原长。
pub(super) const TOOL_ARGS_MAX_CHARS: usize = 600;
/// 工具结果最多保留的字数（按码点计）。
pub(super) const TOOL_RESULT_MAX_CHARS: usize = 1500;
/// 代码围栏最短长度；内容里出现更长的连续反引号时动态加长。
pub(super) const MIN_FENCE_LENGTH: usize = 3;
/// 摘要原文判缺：压缩前的原始段数少于 `messagesCompacted` 的这个比例就视为已被清理。
pub(super) const COMPACTED_ORIGINAL_MIN_RATIO: f64 = 0.5;
/// 导出器自己写出的 HTML 结构标签；正文里出现同名标签时要转义。
pub(super) const STRUCTURAL_TAGS: [&str; 2] = ["details", "summary"];
pub(super) const MARKDOWN_EXTENSION: &str = "md";
/// 文件名里标题部分的最大字数。
pub(super) const FILE_TITLE_MAX_CHARS: usize = 80;
/// 子代理工具名：回合里有子代理卡片时不再重复输出它的工具块。
pub(super) const SUBAGENT_TOOL_NAME: &str = "subagent_tool";

/// 导出允许读取的 metadata 键（正向白名单，都是界面本来就展示的字段）。
pub(super) const EXPORTED_METADATA_KEYS: [&str; 15] = [
    "hidden",
    "systemOrigin",
    "midRoundDelivery",
    "imageAttachments",
    "image_attachments",
    "questions",
    "question",
    "answer",
    "answerExpired",
    "workerGroup",
    "toolName",
    "status",
    "plan",
    "coversThroughSeqNo",
    "messagesCompacted",
];

/// 不导出的段：思考、过程态提示条、草稿卡片等。
pub(super) const SKIPPED_SEG_TYPES: [&str; 10] = [
    "thinking",
    "thinking_blocks",
    "todo_list",
    "system",
    "compact_status",
    "recoverable_model_failure",
    "model_failover",
    "network_wait",
    "output_limit",
    "task_draft",
];

/// 压缩前原始段的类型：判断摘要覆盖的原文是否还在库里。
pub(super) const ORIGINAL_SEG_TYPES: [&str; 4] =
    ["user", "assistant_final", "tool_call", "tool_result"];

/// 工具审批的两种结论。
pub(super) const PERMISSION_APPROVED: &str = "approved";
pub(super) const PERMISSION_DENIED: &str = "denied";

/// 账号密码卡与密钥类提问卡的 `inputKind`（前端 `secretInputKinds.ts`）：答案一律不导出。
pub(super) const SECRET_INPUT_KINDS: [&str; 5] = [
    "credential",
    "secret_env",
    "secret_env_delete",
    "secret_env_token_grant",
    "secret_env_remote_grant",
];

/// 后台送达的正文开头（前端 `subagentWakeText.ts` 的 `WAKE_MARKERS`）：旧数据没记 origin 时据此判系统轮。
pub(super) const WAKE_MARKERS: [&str; 6] = [
    "\u{3010}\u{540e}\u{53f0}\u{5b50}\u{4ee3}\u{7406}\u{7ed3}\u{8bba}\u{9001}\u{8fbe}\u{3011}",
    "\u{3010}\u{540e}\u{53f0}\u{4efb}\u{52a1}\u{7ed3}\u{679c}\u{9001}\u{8fbe}\u{3011}",
    "\u{3010}\u{5b50}\u{4ee3}\u{7406}\u{63d0}\u{95ee}\u{3011}",
    "[Background subagent results]",
    "[Background task results]",
    "[Subagent question]",
];

/// definition 分段的标签名（前端 `definitionTags.ts`）。
pub(super) const DEFINITION_HEAD_TAG: &str = "definition-head";
pub(super) const DEFINITION_BODY_TAG: &str = "definition-body";
pub(super) const DEFINITION_FOOT_TAG: &str = "definition-foot";

/// 导出文案的语言键（`tui` 命名空间 `export` 组，与图形版 `workspace:exportMarkdown.*` 同文）。
pub(crate) mod keys {
    pub const EXPORTED_AT: &str = "tui:export.exportedAt";
    pub const FORKED_FROM: &str = "tui:export.forkedFrom";
    pub const STREAMING: &str = "tui:export.streaming";
    pub const UNTITLED: &str = "tui:export.untitled";
    pub const USER: &str = "tui:export.user";
    pub const ASSISTANT: &str = "tui:export.assistant";
    pub const SYSTEM: &str = "tui:export.system";
    pub const SYSTEM_MID_ROUND: &str = "tui:export.systemMidRound";
    pub const TOOL: &str = "tui:export.tool";
    pub const TOOL_ARGS: &str = "tui:export.toolArgs";
    pub const TOOL_RESULT: &str = "tui:export.toolResult";
    pub const TOOL_RESULT_MISSING: &str = "tui:export.toolResultMissing";
    pub const TRUNCATED: &str = "tui:export.truncated";
    pub const COMPACTED: &str = "tui:export.compacted";
    pub const SUMMARY_ONLY: &str = "tui:export.summaryOnly";
    pub const ATTACHMENTS: &str = "tui:export.attachments";
    pub const PERMISSION_APPROVED: &str = "tui:export.permissionApproved";
    pub const PERMISSION_DENIED: &str = "tui:export.permissionDenied";
    pub const QUESTION: &str = "tui:export.question";
    pub const ANSWER: &str = "tui:export.answer";
    pub const ANSWER_SECRET: &str = "tui:export.answerSecret";
    pub const ANSWER_NONE: &str = "tui:export.answerNone";
    pub const ANSWER_EXPIRED: &str = "tui:export.answerExpired";
    pub const SUBAGENT: &str = "tui:export.subagent";
    pub const SUBAGENT_NO_ANSWER: &str = "tui:export.subagentNoAnswer";
}
