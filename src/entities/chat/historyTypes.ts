import type { SegmentRole, SegmentType } from "./segmentMetaTypes";
/** Persisted chat segment, image attachment and model history entry types. */

export interface ChatSegment {
  id: string;
  threadId: string;
  turnId: string;
  seqNo: number;
  createdAt: number;
  role: SegmentRole;
  segType: SegmentType;
  content: string;
  toolCallId?: string;
  toolName?: string;
  /** Sidecar/Host 提供的稳定事件标识，用于重复帧幂等。 */
  eventId?: string;
  /** 一次模型输出及其工具结果所属的稳定迭代。 */
  modelIterationId?: string;
  metadata?: Record<string, unknown>;
}

/**
 * 会话图片附件的持久化描述。
 *
 * 仅保存 Host 已签发/用户选择的稳定路径和展示元数据，不保存 base64。字段形状与
 * Sidecar `ImageAttachment` wire DTO 对齐，保证当前轮与后续 history 重建复用同一份描述。
 */
export interface ImageAttachment {
  path: string;
  name: string;
  mime_type: string;
}

export interface LegacyMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: number;
  toolCalls?: Array<{ tool: string; input: string; output?: string }>;
  thinkingContent?: string;
}

export interface HistoryToolCall {
  id: string;
  name: string;
  /** 旧形状（只有解析好的参数）；新前端发 `wire_args` 并把它置空，sidecar 两种都认。 */
  args: Record<string, unknown>;
  /** 模型发出的参数原串，sidecar 优先解析它（见 wireToolCall）。 */
  wire_args?: string;
}

export interface HistoryEntry {
  type: "human" | "ai" | "tool";
  role: "user" | "assistant" | "tool";
  content: string;
  /** human 历史项对应的图片；旧会话缺省即纯文本。 */
  image_attachments?: ImageAttachment[];
  tool_calls?: HistoryToolCall[];
  tool_call_id?: string;
  additional_kwargs?: Record<string, unknown>;
  /** human 历史项或带 reminder 的 tool 历史项由 sidecar 回传的 definitionState，原样交回。 */
  definition_state?: Record<string, unknown>;
  /** tool 历史项末尾追加过的 `<definition-reminder>`；sidecar 回放时拼回结果末尾。 */
  definition_reminder?: string;
  /** tool 历史项运行时被截断或预算裁剪过时，模型实际看到的正文；sidecar 回放优先用它。 */
  model_content?: string;
  /**
   * 旧版前端在这条用户消息正文里写过进出工作树的说明（`metadata.worktreeNote`）。
   * sidecar 据此认为模型看到的访问范围未知，下一条消息重发 scope。
   */
  legacy_worktree_note?: boolean;
  /** 组成该条目的首个 segment 的 seqNo；sidecar 写成消息 id，后台压缩据此回报切点。 */
  anchor_seq?: number;
  /** 摘要条目上：压缩时已激活的技能名，sidecar 并入本轮初始激活技能。 */
  active_skills?: string[];
}
