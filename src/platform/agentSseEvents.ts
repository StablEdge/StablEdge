/**
 * agent SSE（`agent_stream`）帧的 `type` 取值字典与 payload 形态。从 `events.ts` 拆出，
 * 由它原样 re-export，业务代码仍从 `platform/events` 引用。登记见 `docs/events.md` §2.1.1。
 */
import { AGENT_SSE_EVENT } from "../generated/ipc_constants";
import { MID_ROUND_DELIVERY_EVENT } from "../generated/midRoundDeliveryProtocol";

/**
 * `agent_stream` payload（受控例外）。
 *
 * 当前宿主把 sidecar SSE 的 JSON 注入 `stream_id` / `stream_thread_id` 后转发，未做严格 schema。
 * 前端明确依赖 `stream_id` 归属字段（`stream_thread_id` 作线程守卫，缺失时放行），以及 `type === "done"` /
 * `type === "error"` 两个终止态；用户取消时 `done.reason` 可为 `"aborted"`。
 * 其余字段以 sidecar SSE 实际输出为准。
 * 严格结构化归后续 agent 切片，不在 P1-5。
 */
export interface AgentStreamEvent {
  type?: string;
  stream_id?: string;
  stream_thread_id?: string;
  [key: string]: unknown;
}

export const SSE_TYPE_DONE = "done" as const;
export const SSE_TYPE_ERROR = "error" as const;
export const SSE_STREAM_ID_FIELD = "stream_id" as const;
/**
 * 宿主注入的帧归属线程，与 Rust `sse::STREAM_THREAD_ID_FIELD` 同值。不同于 sidecar 自带的
 * `thread_id`（如 `recoverable_model_failure` 里可能是子线程），守卫只看这个字段。
 */
export const SSE_STREAM_THREAD_ID_FIELD = "stream_thread_id" as const;
/** `done.reason`：与 sidecar `sse.REASON_ABORTED`、Rust `sse::ABORTED_REASON` 同值。 */
export const SSE_REASON_FIELD = "reason" as const;
export const SSE_REASON_ABORTED = "aborted" as const;
/**
 * 保活心跳帧（长任务贯通 P0-B）。sidecar 在图静默期（模型长思考 / 工具长执行）
 * 周期性补发，仅用于维持连接活跃 / loading；前端显式忽略，不改变任何状态。
 */
export const SSE_TYPE_PING = "ping" as const;

/**
 * agent SSE **中间事件**的 `type` 字段取值字典（单一定义点）。
 *
 * 真相源：Python sidecar 的 SSE 发射端。三端（Python 产出 / Rust 透传 /
 * 前端消费）的 `type` 字符串必须一致；前端事件分发表（`streamHandlers`）只引用
 * 本字典，不再散落 `"plan_start"` 这类字面量（§2.5 零魔法值）。
 *
 * 终止态 done / error 与保活 ping 不在此列，见 `SSE_TYPE_DONE` /
 * `SSE_TYPE_ERROR` / `SSE_TYPE_PING`。
 */
export const SSE_AGENT_EVENT = {
  PLAN_START: "plan_start",
  PLAN_DONE: "plan_done",
  TODO_DELTA: "todo_delta",
  AWAIT_USER_CONFIRM: "await_user_confirm",
  PLAN_EXECUTE_STARTED: "plan_execute_started",
  TOKEN: "token",
  THINKING: "thinking",
  /**
   * 模型回传的结构化思考块，不展示，只为落库。下一轮重建历史时原样回挂进
   * `additional_kwargs.thinking_blocks`：漏存这一份，历史前缀就与运行态不一致，
   * sidecar 守卫会轮转 cache epoch 让整段 prompt cache 作废重建。
   */
  THINKING_BLOCKS: "thinking_blocks",
  TOKEN_RETRACT: "token_retract",
  STATUS: "status",
  TOOL_DELTA: "tool_delta",
  TOOL_START: "tool_start",
  TOOL_RESULT: "tool_result",
  TOOL_PERMISSION_REQUEST: "tool_permission_request",
  // 长期记忆合卡（Q-286）：组人数 / 领头变化、组内成员在别处落定（与 sidecar `sse.py` 同值）。
  TOOL_PERMISSION_GROUP: "tool_permission_group",
  TOOL_PERMISSION_SETTLED: "tool_permission_settled",
  TODO_UPDATE: "todo_update",
  ASK_USER_QUESTION: "ask_user_question",
  TASK_GRAPH_OP: AGENT_SSE_EVENT.TASK_GRAPH_OP,
  WORKER_SPAWNED: "worker_spawned",
  WORKER_DONE: "worker_done",
  // 子代理阶段：phase=queued（等沙箱槽位，带 position）/ running（开始执行）。
  WORKER_STATE: "worker_state",
  // 子代理过程实时外发（docs/events.md §2.1.1）：spawned→done 之间的
  // 思考/正文/工具实况，每帧必带 worker_id，按 worker_id 路由写入对应
  // 隐藏子线程（streamSubagent.ts），驱动右侧 sub_agent 标签页实时渲染。
  WORKER_THINKING: "worker_thinking",
  WORKER_TOKEN: "worker_token",
  WORKER_TOOL_START: "worker_tool_start",
  WORKER_TOOL_RESULT: "worker_tool_result",
  WORKER_COMPACT_STARTED: "worker_compact_started",
  WORKER_COMPACT_DONE: "worker_compact_done",
  WORKER_COMPACT_FAILED: "worker_compact_failed",
  WORKER_USAGE: "worker_usage",
  // 子代理自己的 todo_write 清单：挂到子任务卡片与子线程，不写父对话的 todo_list。
  WORKER_TODO_UPDATE: "worker_todo_update",
  WORKER_CACHE_EPOCH: "worker_cache_epoch",
  WORKER_MODEL_FAILOVER: "worker_model_failover",
  WORKER_NETWORK_WAIT: "worker_network_wait",
  WORKER_NETWORK_RESTORED: "worker_network_restored",
  FILE_OUTPUT: "file_output",
  // 本轮实际使用到的技能名（#chip ∪ skill(load)）：done 前 emit 一次，
  // 前端据此对每个技能累加 use_count。
  SKILLS_USED: "skills_used",
  SKILL_RUNTIME_STATE: AGENT_SSE_EVENT.SKILL_RUNTIME_STATE,
  USAGE: "usage",
  /** Prompt Cache 结构阶段同步；只携带 epoch 与脱敏 fingerprint/计数。 */
  CACHE_EPOCH: "cache_epoch",
  COMPACT: "compact",
  // 上下文压缩生命周期（问题 2 可观测化，docs/events.md §2.1.1）：开始 /
  // 失败帧与 COMPACT（成功）组成压缩任务卡片的三态。
  COMPACT_STARTED: "compact_started",
  COMPACT_FAILED: "compact_failed",
  // 后台（非阻断）压缩：任务启动 / 轮内换入 / 丢弃，真相源 Rust agent_sse_events。
  COMPACT_BACKGROUND_STARTED: AGENT_SSE_EVENT.COMPACT_BACKGROUND_STARTED,
  COMPACT_APPLIED: AGENT_SSE_EVENT.COMPACT_APPLIED,
  COMPACT_DISCARDED: AGENT_SSE_EVENT.COMPACT_DISCARDED,
  // LLM 调用守护（问题 1B）：瞬时错误自动重试时的可观测状态帧。
  LLM_RETRY: "llm_retry",
  RECOVERABLE_MODEL_FAILURE: "recoverable_model_failure",
  // 主模型失败后静默切到兜底模型（每次切换一帧）；断网轮询开始 / 恢复。
  MODEL_FAILOVER: "model_failover",
  NETWORK_WAIT: "network_wait",
  NETWORK_RESTORED: "network_restored",
  // 写到输出上限、自动续写用满仍没写完（P-040c）：回答末尾加一行灰字提示段。
  OUTPUT_LIMIT_REACHED: "output_limit_reached",
  // 工作区规则（AGENTS.md 链）本轮读取失败、已按未配置继续。
  PROJECT_INSTRUCTIONS_SKIPPED: "project_instructions_skipped",
  // 本轮用户消息实际发给模型的全文与 definitionState，写进该用户段 metadata。
  USER_MESSAGE_DEFINITION: "user_message_definition",
  // 某条工具结果末尾追加的 <definition-reminder>/definitionState 或截断后的 model_content，写进该结果段 metadata。
  TOOL_RESULT_REMINDER: "tool_result_reminder",
  // DAB 拒收的技能结果已换成占位文本重发：把 call_ids 对应结果段的 modelContent 改成占位文本。
  SKILL_RESULT_WITHHELD: "skill_result_withheld",
  // 主对话运行中插话已被主图注入（排队消息 ↑）：写插话段、后续回答换新回合。
  USER_STEER_APPLIED: "user_steer_applied",
  // 后台子代理结论 / 提问在轮中注入（协议 protocol/agent-v1）：写系统轮段、后续回答换新回合。
  MIDROUND_DELIVERY_APPLIED: MID_ROUND_DELIVERY_EVENT.MIDROUND_DELIVERY_APPLIED,
  // 本地 MCP 工具调用的开始 / 进度 / 结束（与 sidecar `app/mcp/constants.py` 同值），按
  // tool_call_id 挂到对应的 MCP 工具卡。
  MCP_TOOL_STARTED: "mcp_tool_started",
  MCP_TOOL_PROGRESS: "mcp_tool_progress",
  MCP_TOOL_FINISHED: "mcp_tool_finished",
  // 等待中的 MCP 确认卡因同服务器另一张卡的放行生效而自动放行：按 approval_id 把卡标为已允许。
  MCP_APPROVAL_RELEASED: "mcp_approval_released",
  // Harness（Agent Complex 档）编排（docs/events.md §2.1.1）：Lite 路径
  // 从不发出这三类帧。
  HARNESS_PLAN: "harness_plan",
  HARNESS_CHECKPOINT: "harness_checkpoint",
  EXECUTOR_TODO_UPDATE: "executor_todo_update",
  TODO_STATUS: "todo_status",
  HARNESS_SUMMARY: "harness_summary",
  ENTERPRISE_QUOTA: "enterprise_quota",
  /**
   * 计费未落账（DAB `USAGE_ACCOUNTING_UNAVAILABLE` 代替 `done`）：回答完整、用量已进
   * DAB outbox 后台补投。只标记"结算确认中"并异步轮询，不阻塞下一轮发送
   * （docs/events.md §2.1.1）。
   */
  USAGE_ACCOUNTING_PENDING: "usage_accounting_pending",
  /** 企业 Skill 不可用、本轮已跳过：刷新目录并非阻塞提示（docs/events.md §2.1.1）。 */
  SKILL_SKIPPED: "skill_skipped",
} as const;
