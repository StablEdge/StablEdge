import type { UserQuestionOption, UserQuestionSpec } from "./coreTypes";
import type { QuestionSource } from "./questionSource";
import type { StoredPlan, TodoItem } from "./planTypes";
import type { CompactRunStatus, NetworkWaitStatus } from "./segmentTypes";
import type { ToolPermissionApprovalScope, WorkerGroupData } from "./workerTypes";
import type { THINKING_REDACTED_PART_TYPE } from "./thinkingBlocks";
import type { ARTIFACT_IMAGE_PART_TYPE } from "./artifactImagePart";
import type { ApprovalEndedReason } from "./approvalExpiry";
/** Chat rendering projections and generated file outputs. */
export interface RenderTurn {
  turnId: string;
  role: "user" | "assistant";
  createdAt: number;
  endedAt: number;
  userText?: string;
  /** 用户消息对应的首个 `user` segment id（对话内查找滚动锚点）。 */
  userSegmentId?: string;
  /**
   * 用户段 `metadata.systemOrigin` 原值（来信、后台送达等系统生成的轮次）。按字符串保留，
   * 将来新增的来源也能被识别为系统轮，不会被画成用户气泡。
   */
  systemOrigin?: string;
  /** 系统轮是本轮还没结束时送达的（用户段带 `metadata.midRoundDelivery`），提示条标「轮中送达」。 */
  midRound?: boolean;
  /** 插件自行发起，而非用户点击插件示例卡；只影响发送定位，不改变气泡类型。 */
  pluginInitiated?: boolean;
  /** 用户段带附件（图片等）；正文为空也仍是用户自己发的消息。 */
  hasAttachments?: boolean;
  thinking?: string;
  finalText?: string;
  /** 发起该 assistant 回合时选用的模型；旧数据与渠道对话缺省。 */
  modelKey?: string;
  /** 兜底切换后实际应答的模型（本轮最后一次切换的目标）；未切换时缺省。 */
  respondedModelKey?: string;
  parts: Array<
    | {
        type: "thinking" | "output";
        content: string;
        seqNo: number;
        /** `assistant_final` 段 id；仅 output 有值。 */
        segmentId?: string;
      }
    | {
        /** 本次迭代的思考被上游隐藏（redacted_thinking）：只显示占位，没有可展开的内容。 */
        type: typeof THINKING_REDACTED_PART_TYPE;
        seqNo: number;
      }
    | {
        type: "plan";
        seqNo: number;
        plan: StoredPlan;
      }
    | {
        type: "tool_call";
        seqNo: number;
        toolCalls: Array<{
          toolCallId: string;
          toolName: string;
          input: string;
          output?: string;
          /** 安全确认被拒绝/超时取消：工具未执行，卡片应以失败（X）收尾而非常转。 */
          failed?: boolean;
          /** 用户中止了这一轮、工具没拿到结果（streamEnd 写入）。 */
          cancelled?: boolean;
          /** terminal 结果段 `metadata.shellOutcome`：结构化结束原因，卡片优先于文本行读取。 */
          shellOutcome?: unknown;
          /** 结果段 `metadata.executed`：只在工具被拦下、没真正执行时为 false；卡片显示「未执行」。 */
          executed?: boolean;
        }>;
      }
    | {
        type: "worker_group";
        seqNo: number;
        workerGroup: WorkerGroupData;
      }
    | {
        type: "tool_permission";
        seqNo: number;
        /** 确认卡所在段 id：卡片外层的定位锚点（提醒条「查看」/ 镜像定位）。 */
        anchorSegmentId?: string;
        approvalId: string;
        toolName: string;
        toolInput: Record<string, unknown>;
        /** `expired`：审批未被 sidecar 认领（已超时或 sidecar 重启），工具没有执行。 */
        status: "pending" | "approved" | "denied" | "expired";
        /** 审批类型；"file_edit" 表示在富编辑器中以 diff 形式审阅。 */
        kind?: string;
        /** 本次确认卡的自动取消秒数；未提供或为 0 时不限时、不显示倒计时。 */
        timeoutSeconds?: number;
        /** 段的创建时刻（毫秒）：截止时间 = createdAt + timeoutSeconds，不从卡片挂载时刻算。 */
        createdAt?: number;
        /** 限时类别（sidecar `card_timeouts`）；卡片底部据此切换"此类不限时"。 */
        timeoutCategory?: string;
        /** 放行记账类别（sidecar `session_approval_key`）；决定"本轮都允许⟨类别⟩"的措辞。 */
        sessionKey?: string;
        /** 发起本次高风险动作的可操作子代理实例。 */
        subagentLabel?: string;
        /** 该类别能否被「本轮全部允许」买断；为假时不给总放行按钮。 */
        turnWideAllowed?: boolean;
        /** Sidecar 明示的审批 UI 边界；`single_call` 禁止类别与整轮放行入口。 */
        approvalScope?: ToolPermissionApprovalScope;
        /** MCP 工具确认卡的载荷（sidecar `mcp_approval.card_fields`），由卡片自行缩窄。 */
        mcp?: unknown;
        /** 长期记忆合卡（Q-286）：同组还在等的卡数（含这张），大于 1 时才有。 */
        groupSize?: number;
        /** 失效原因（sidecar `APPROVAL_NOT_PENDING` 的 reason），见 `approvalExpiry`。 */
        expiredReason?: ApprovalEndedReason;
      }
    | {
        type: "todo_list";
        seqNo: number;
        todos: TodoItem[];
      }
    | {
        type: "ask_question";
        seqNo: number;
        /** 提问卡所在段 id：卡片外层的定位锚点（提醒条「查看」/ 镜像定位）。 */
        anchorSegmentId?: string;
        questionId: string;
        question: string;
        options: UserQuestionOption[];
        allowMultiple: boolean;
        questions?: UserQuestionSpec[];
        answer?: string;
        /** 应答未被 sidecar 认领（提问已超时或 sidecar 重启），该轮无法再继续。 */
        answerExpired?: boolean;
        /** 失效后用户的回答已改作一条新消息发出（此时 `answer` 记着那份回答）。 */
        answerForwarded?: boolean;
        /** 提问的自动放弃秒数；未提供或为 0 时不限时。 */
        timeoutSeconds?: number;
        /** 限时类别，含义同 tool_permission。 */
        timeoutCategory?: string;
        /** 子代理 / Team 成员发出的提问；父对话自己的提问没有。 */
        source?: QuestionSource;
      }
    | {
        type: "compact_marker";
        seqNo: number;
        tokensBefore: number;
        tokensAfter: number;
        messagesCompacted: number;
        messagesBefore: number;
        /** 由后台压缩任务换入。 */
        background: boolean;
        /** 后台换入时原样保留的尾部消息条数；未知为 0。 */
        messagesRetained: number;
      }
    | {
        type: "compact_status";
        seqNo: number;
        status: CompactRunStatus;
        tokensBefore: number;
        messagesBefore: number;
        reason?: string;
        /** 流中断收尾时写入：压缩没跑完，以中性「已中断」展示。 */
        interrupted?: boolean;
      }
    | {
        type: "recoverable_model_failure";
        seqNo: number;
        modelKey: string;
        source: string;
        safeMessage: string;
      }
    | {
        type: "model_failover";
        seqNo: number;
        fromModel: string;
        toModel: string;
        reason: string;
        /** 切过去的 toModel 也没成功。 */
        failed?: boolean;
      }
    | {
        type: "network_wait";
        seqNo: number;
        status: NetworkWaitStatus;
        waitedSeconds: number;
      }
    | {
        type: "output_limit";
        seqNo: number;
      }
    | {
        type: "harness_summary";
        seqNo: number;
        content: string;
      }
    | {
        type: "task_draft";
        seqNo: number;
        segmentId: string;
        threadId: string;
      }
    | {
        /** `artifact_report` 登记的图片：在登记结果段的位置就地出图，不进「执行过程」折叠。 */
        type: typeof ARTIFACT_IMAGE_PART_TYPE;
        seqNo: number;
        toolCallId: string;
        paths: string[];
      }
  >;
  toolCalls: Array<{
    toolCallId: string;
    toolName: string;
    input: string;
    output?: string;
    failed?: boolean;
    cancelled?: boolean;
    shellOutcome?: unknown;
    executed?: boolean;
  }>;
}

export interface AgentFileOutput {
  id?: string;
  file_name: string;
  stored_path: string;
  file_size: number;
  mime_type?: string;
  created_at?: number;
  turnId?: string;
  title?: string;
  description?: string;
  source?: "generated" | "found" | "modified" | "reference" | string;
  primary?: boolean;
}
