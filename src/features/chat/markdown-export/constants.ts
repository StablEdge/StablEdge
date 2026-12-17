/**
 * 对话导出 Markdown 的常量。渲染是纯函数，所有可调的口径（截断长度、附件写法、结构标签）
 * 都集中在这里。
 */
import { MID_ROUND_DELIVERY_METADATA_KEY } from "../../../entities/chat/midRoundDelivery";
import type { SegmentType } from "../../../entities/chat/types";

/** 工具参数最多保留的字数（按码点计），超出部分截断并注明原长。 */
export const TOOL_ARGS_MAX_CHARS = 600;
/** 工具结果最多保留的字数（按码点计）。 */
export const TOOL_RESULT_MAX_CHARS = 1500;

/**
 * 附件的写法。默认只写文件名：导出的文件可能被分享出去，绝对路径会暴露本机用户名。
 * 以后要改成可点击的 `file:///` 绝对路径链接，只改这一个常量（实现见 `formatAttachment`）。
 */
export const ATTACHMENT_LINK_MODE: "name" | "absolute" = "name";

/** 代码围栏最短长度；内容里出现更长的连续反引号时动态加长。 */
export const MIN_FENCE_LENGTH = 3;
/** 摘要原文判缺：压缩前的原始段数少于 `messagesCompacted` 的这个比例就视为已被清理。 */
export const COMPACTED_ORIGINAL_MIN_RATIO = 0.5;

/** 导出器自己写出的 HTML 结构标签。正文里出现同名标签时要转义，避免把结构闭合错乱。 */
export const STRUCTURAL_TAGS = ["details", "summary"] as const;

/**
 * 导出允许读取的 metadata 键（正向白名单）：都是界面本来就展示的字段。段进入渲染前先按这份
 * 清单过滤 metadata，清单外的键（发给模型的全文、分段状态、技能重注入等）渲染层一概看不到。
 * 新增展示内容时在这里登记。
 */
export const EXPORTED_METADATA_KEYS = [
  /** 隐藏工具（如 ask_user）的调用与结果。 */
  "hidden",
  /** 系统轮来源。 */
  "systemOrigin",
  /** 轮中送达标记（delivery_id / worker_ids），导出时标「轮中送达」。 */
  MID_ROUND_DELIVERY_METADATA_KEY,
  /** 图片附件（新旧两种键名）。 */
  "imageAttachments",
  "image_attachments",
  /** 问答卡片。 */
  "questions",
  "question",
  "answer",
  "answerExpired",
  /** 子代理卡片。 */
  "workerGroup",
  /** 工具审批。 */
  "toolName",
  "status",
  /** 方案卡片。 */
  "plan",
  /** 压缩切点与条数，用于判断原文是否还在。 */
  "coversThroughSeqNo",
  "messagesCompacted",
] as const;

/** 不导出的段：思考、过程态提示条、草稿卡片等。 */
export const SKIPPED_SEG_TYPES: ReadonlySet<SegmentType> = new Set<SegmentType>([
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
]);

/** 压缩前原始段的类型：判断摘要覆盖的原文是否还在库里。 */
export const ORIGINAL_SEG_TYPES: ReadonlySet<SegmentType> = new Set<SegmentType>([
  "user",
  "assistant_final",
  "tool_call",
  "tool_result",
]);

export const TOOL_PERMISSION_STATUS = { approved: "approved", denied: "denied" } as const;
export const MARKDOWN_EXTENSION = "md";
/** 文件名里标题部分的最大字数。 */
export const FILE_TITLE_MAX_CHARS = 80;

/** 导出文案的 i18n 键（workspace 命名空间）。 */
export const EXPORT_I18N = {
  exportedAt: "exportMarkdown.exportedAt",
  forkedFrom: "exportMarkdown.forkedFrom",
  streaming: "exportMarkdown.streaming",
  untitled: "exportMarkdown.untitled",
  user: "exportMarkdown.user",
  assistant: "exportMarkdown.assistant",
  system: "exportMarkdown.system",
  systemMidRound: "exportMarkdown.systemMidRound",
  tool: "exportMarkdown.tool",
  toolArgs: "exportMarkdown.toolArgs",
  toolResult: "exportMarkdown.toolResult",
  toolResultMissing: "exportMarkdown.toolResultMissing",
  truncated: "exportMarkdown.truncated",
  compacted: "exportMarkdown.compacted",
  summaryOnly: "exportMarkdown.summaryOnly",
  attachments: "exportMarkdown.attachments",
  permissionApproved: "exportMarkdown.permissionApproved",
  permissionDenied: "exportMarkdown.permissionDenied",
  question: "exportMarkdown.question",
  answer: "exportMarkdown.answer",
  answerSecret: "exportMarkdown.answerSecret",
  answerNone: "exportMarkdown.answerNone",
  answerExpired: "exportMarkdown.answerExpired",
  subagent: "exportMarkdown.subagent",
  subagentNoAnswer: "exportMarkdown.subagentNoAnswer",
} as const;

/** 导出用的翻译函数（workspace 命名空间），测试里可以直接传假的。 */
export type ExportT = (key: string, options?: Record<string, unknown>) => string;
