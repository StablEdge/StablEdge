/** Persisted segment types and segment metadata shapes. */

/** `SendMessageOptions.onRejected` 的拒绝原因。 */
export const SEND_REJECT_REASON = {
  /** Host 上该对话仍有活动流（`AGENT_THREAD_STREAM_ACTIVE`），通常是上一轮还在收尾。 */
  THREAD_STREAM_ACTIVE: "thread_stream_active",
  /** 推迟中的发送在重入前账号已切换：不再发出，调用方立即释放认领、留待下次投递。 */
  ACCOUNT_SWITCHED: "account_switched",
  /**
   * 系统轮发送时模型目录仍未就绪（启动期凭据还没装好、目录加载失败）：瞬时状态，不写错误通知；
   * 认领式投递按「忙」软释放、退避重投，不计入失败次数。
   */
  MODEL_CATALOG_PENDING: "model_catalog_pending",
} as const;
export type SendRejectReason = (typeof SEND_REJECT_REASON)[keyof typeof SEND_REJECT_REASON];

export type SegmentRole = "user" | "assistant" | "tool" | "system" | "summary";

export type SegmentType =
  | "user"
  | "thinking"
  /**
   * 模型回传的结构化思考块（`content` 存 JSON 数组），不渲染。存在的唯一理由是
   * 重建历史时能原样回挂给所属那次模型迭代的 ai 消息——见 `historyBuilder`。
   */
  | "thinking_blocks"
  | "tool_call"
  | "tool_result"
  | "tool_permission"
  | "todo_list"
  | "ask_question"
  | "plan"
  | "worker_group"
  | "assistant_final"
  | "system"
  | "summary"
  | "compact_status"
  | "recoverable_model_failure"
  /** 主模型失败后静默切到兜底模型的提示条（`metadata` 见 `ModelFailoverMetadata`），不进入模型 history。 */
  | "model_failover"
  /** 断网轮询提示条；恢复后同一条转为已恢复，不进入模型 history。 */
  | "network_wait"
  /** 写到输出上限、自动续写用满仍没写完的提示（回复「继续」接着写），不进入模型 history。 */
  | "output_limit"
  | "harness_summary"
  /** 任务档的任务草稿卡片（`metadata.taskDraft`），不进入模型 history。 */
  | "task_draft";

/**
 * `segType: "summary"` segment 的 metadata 形状（sidecar `compact` SSE 事件
 * 持久化产物）。`content` 存摘要正文；`attachmentsText` 存压缩后仍激活的
 * 技能重注入文本，重建 history 时需一并下发。
 */
export interface CompactSummaryMetadata {
  tokensBefore: number;
  tokensAfter: number;
  messagesCompacted: number;
  /** 压缩前的消息条数，从进行中状态段接过来；旧记录没有时为 0。 */
  messagesBefore?: number;
  attachmentsText: string;
  skillRuntimeState: SkillRuntimeStateItem[];
  /** Sidecar 完成压缩后生效的新 Prompt Cache epoch。 */
  cacheEpoch: number;
  /**
   * 后台压缩换入时摘要覆盖到的最后一个 seqNo：重建历史时它之后的 segment 原样保留。
   * 同步压缩与旧记录没有该字段，以摘要自身的 seqNo 为切点。
   */
  coversThroughSeqNo?: number;
  /** 由后台压缩任务换入（摘要卡片标注「后台整理」）。 */
  background?: boolean;
  /** 后台换入时原样保留的尾部消息条数；旧记录没有。 */
  messagesRetained?: number;
  /**
   * 压缩后 sidecar 补发的那条 head 全文（非阻断式上下文压缩设计 §4.6）。重建历史时作为一条
   * 用户侧条目放回压缩时已有的最后一条之后，使下一轮发出的历史与本轮逐条一致；旧记录没有。
   */
  reissueHead?: string;
  /** 补发 head 的 definitionState（整体重置 seen），随条目原样交回 sidecar。 */
  reissueDefinitionState?: Record<string, unknown>;
  /** 压缩时已激活的技能名（含被摘要历史里按路径激活的），下一轮据此保留激活。 */
  activeSkills?: string[];
}

/** Content-free Skill runtime metadata persisted with assistant/summary segments. */
export interface SkillRuntimeStateItem {
  skill_name: string;
  fingerprint: string;
  loaded_section_ids: string[];
  last_used_at: number;
}

/**
 * 压缩任务卡片的过程态（问题 2 可观测化）。`running` 由 `compact_started`
 * 帧写入；失败转 `failed`；成功时过程段被移除，由 `segType: "summary"`
 * 的完成态卡片接棒（兼作 history 重建切点）。
 */
export type CompactRunStatus = "running" | "failed";

/** `segType: "compact_status"` segment 的 metadata 形状。 */
export interface CompactStatusMetadata {
  status: CompactRunStatus;
  tokensBefore: number;
  /** 压缩前的消息条数；旧 sidecar 不发时为 0。 */
  messagesBefore: number;
  contextWindow: number;
  /** 失败原因（仅 `failed` 态）。 */
  reason?: string;
  /** `failed` 态的子类：流被中止 / 断开 / 界面重载导致压缩没跑完（中性展示，非错误）。 */
  interrupted?: boolean;
}

export interface RecoverableModelFailureMetadata {
  threadId: string;
  modelKey: string;
  source: string;
  compacted: true;
  errorType: string;
  safeMessage: string;
  recommendedActions: string[];
}

/** `segType: "model_failover"` segment 的 metadata（sidecar `model_failover` 帧）。 */
export interface ModelFailoverMetadata {
  fromModel: string;
  toModel: string;
  /**
   * transient_exhausted / rate_limited / model_unavailable / context_overflow / quota_exhausted
   * / primary_restored。
   */
  reason: string;
  source: string;
  /** 实际应答模型（= toModel），键名见 `RESPONDED_MODEL_META_KEY`。 */
  respondedModelKey?: string;
  /** 切过去的 toModel 也没成功（这一轮又从它切走或以错误结束），键名见 `FAILOVER_FAILED_META_KEY`。 */
  failoverFailed?: boolean;
}

export type NetworkWaitStatus = "waiting" | "restored";

/** `segType: "network_wait"` segment 的 metadata（`network_wait` / `network_restored` 帧）。 */
export interface NetworkWaitMetadata {
  status: NetworkWaitStatus;
  /** 开始等待的毫秒时间戳。 */
  startedAt: number;
  pollIntervalSeconds: number;
  /** 恢复时已等待的秒数（仅 restored）。 */
  waitedSeconds?: number;
}
