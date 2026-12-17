/**
 * P7-2 抽出：流事件处理器分发表 + 公共类型再导出。
 *
 * 仅在此处维护 `evt.type -> handler` 的映射；新增事件类型时只需在对应
 * 子模块里实现，再注册到 `STREAM_EVENT_HANDLERS`，避免主入口积累 if/else。
 */
import {
  SSE_TYPE_DONE,
  SSE_TYPE_ERROR,
  SSE_TYPE_PING,
  SSE_AGENT_EVENT,
} from "../../platform/events";
import { logger } from "../../platform/log";
import { scheduleStreamingSave } from "../chatPersistence";
import { handleTokenRetract, type StreamContext, type StreamLocalState } from "./streamSegments";
import { isStreamRetired } from "./retiredStreams";
import {
  handleToolDelta,
  handleToolStart,
  handleToolResult,
  handleToolPermissionRequest,
} from "./streamTool";
import {
  handlePlanStart,
  handlePlanDone,
  handleTodoDelta,
  handleAwaitUserConfirm,
  handlePlanExecuteStarted,
} from "./streamPlan";
import {
  handleWorkerSpawned,
  handleWorkerDone,
  handleWorkerState,
  handleWorkerTodoUpdate,
} from "./streamWorkers";
import {
  handleSubagentSpawned,
  appendSubagentSegment,
  handleSubagentTodoUpdate,
  handleSubagentToolStart,
  handleSubagentToolResult,
  handleSubagentDone,
  handleSubagentCompactStarted,
  handleSubagentCompactDone,
  handleSubagentCompactFailed,
  handleSubagentUsage,
} from "./streamSubagent";
import { handleSubagentDialogState } from "./streamSubagentDialog";
import { bufferSubagentFrame } from "./streamSubagentTextBuffer";
import { handleWorkerQuestionsDone } from "./streamQuestionSource";
import {
  handleTodoUpdate,
  handleAskUserQuestion,
  handleThinkingBlocks,
  handleFileOutput,
  handleSkillsUsed,
  handleUsage,
  handleCacheEpoch,
  handleLlmRetry,
  handleSkillRuntimeState,
} from "./streamMisc";
import {
  handleCompact,
  handleCompactStarted,
  handleCompactFailed,
  handleRecoverableModelFailure,
} from "./streamCompact";
import {
  handleCompactApplied,
  handleCompactBackgroundStarted,
  handleCompactDiscarded,
} from "./streamBackgroundCompact";
import {
  handleExecutorTodoUpdate,
  handleHarnessCheckpoint,
  handleHarnessPlan,
  handleTodoStatus,
  handleHarnessSummary,
} from "./streamHarness";
import { handleStreamEnd } from "./streamEnd";
import { FAILOVER_EVENT_HANDLERS } from "./streamFailover";
import { DEFINITION_EVENT_HANDLERS } from "./streamDefinition";
import { MID_ROUND_INJECTION_HANDLERS } from "./streamMidRoundDelivery";
import { handleEnterpriseQuota, handleUsageAccountingPending } from "./streamEnterpriseQuota";
import { setThreadStatus } from "./streamStatus";
import { auditStreamTurn, noteAuditFrame } from "./streamTurnAudit";
import { bufferStreamText } from "./streamTextBuffer";
import { finishStreamStats, noteStreamEvent } from "./streamStats";
import { flushStreamBuffersBefore, withStreamNotifyPolicy } from "./streamNotifyPolicy";
import { handleChatTaskGraphOp } from "../../features/task/chat/chatTaskGraphOps";
import { handleMcpCallEvent } from "../../features/abilities/mcp/chat/mcpCallState";
import { APPROVAL_SETTLE_HANDLERS } from "./streamApprovalSettle";
import { noteSubagentBranchActivity } from "../../features/subagent-branches/subagentBranchStore";
import { SUBAGENT_TOOL_NAME } from "../../features/subagent-branches/constants";
import { handleProjectInstructionsSkipped, handleSkillSkipped } from "./streamTurnNotices";
import { observePluginAgentLiteFrame } from "../../features/plugin-agent-lite/runFrameObserver";

export {
  createStreamLocalState,
  appendAssistantSegment,
  type StreamContext,
  type StreamLocalState,
} from "./streamSegments";
export { handleStreamEnd } from "./streamEnd";

type EventHandler = (
  evt: Record<string, unknown>,
  ctx: StreamContext,
  local: StreamLocalState,
) => void;

function iterationIdOf(evt: Record<string, unknown>): string | undefined {
  return (typeof evt.model_iteration_id === "string" && evt.model_iteration_id) || undefined;
}

const STREAM_EVENT_HANDLERS: Record<string, EventHandler> = {
  [SSE_AGENT_EVENT.PLAN_START]: (_evt, ctx) => handlePlanStart(ctx),
  [SSE_AGENT_EVENT.PLAN_DONE]: (evt, ctx) => handlePlanDone(evt, ctx),
  [SSE_AGENT_EVENT.TODO_DELTA]: (evt, ctx) => handleTodoDelta(evt, ctx),
  [SSE_AGENT_EVENT.AWAIT_USER_CONFIRM]: (_evt, ctx) => handleAwaitUserConfirm(ctx),
  [SSE_AGENT_EVENT.PLAN_EXECUTE_STARTED]: (evt, ctx) => handlePlanExecuteStarted(evt, ctx),

  // 文本增量走合帧（`streamTextBuffer`）：逐帧写 store 会让长回答期间的主线程被
  // 全量重算 + 整列表重渲染占满，连 Stop 都点不动。
  [SSE_AGENT_EVENT.TOKEN]: (evt, ctx) => {
    if (evt.content) {
      bufferStreamText(ctx, "assistant_final", evt.content as string, iterationIdOf(evt));
    }
  },
  [SSE_AGENT_EVENT.THINKING]: (evt, ctx) => {
    if (evt.content) bufferStreamText(ctx, "thinking", evt.content as string, iterationIdOf(evt));
  },
  [SSE_AGENT_EVENT.THINKING_BLOCKS]: handleThinkingBlocks,
  // 分发入口已先冲刷文本 / 工具入参缓冲，撤回看到的是完整写出的段（scope 见 handleTokenRetract）。
  [SSE_AGENT_EVENT.TOKEN_RETRACT]: handleTokenRetract,
  [SSE_AGENT_EVENT.STATUS]: (evt, ctx) => {
    if (evt.text) setThreadStatus(ctx, evt.text as string);
  },

  [SSE_AGENT_EVENT.TOOL_DELTA]: handleToolDelta,
  [SSE_AGENT_EVENT.TOOL_START]: handleToolStart,
  [SSE_AGENT_EVENT.TOOL_RESULT]: (evt, ctx, local) => {
    handleToolResult(evt, ctx, local);
    if (evt.tool === SUBAGENT_TOOL_NAME) noteSubagentBranchActivity(ctx.threadId);
  },
  [SSE_AGENT_EVENT.TOOL_PERMISSION_REQUEST]: (evt, ctx) => handleToolPermissionRequest(evt, ctx),
  // 本地 MCP 调用的开始 / 进度 / 结束：只更新内存里的调用状态，工具卡按 call id 读取。
  [SSE_AGENT_EVENT.MCP_TOOL_STARTED]: (evt) => handleMcpCallEvent(evt),
  [SSE_AGENT_EVENT.MCP_TOOL_PROGRESS]: (evt) => handleMcpCallEvent(evt),
  [SSE_AGENT_EVENT.MCP_TOOL_FINISHED]: (evt) => handleMcpCallEvent(evt),
  // 还在等的确认卡在别处落定：MCP 同服务器放行 / 记忆合卡人数与结算（按 approval_id）。
  ...APPROVAL_SETTLE_HANDLERS,

  [SSE_AGENT_EVENT.TODO_UPDATE]: (evt, ctx) => handleTodoUpdate(evt, ctx),
  [SSE_AGENT_EVENT.ASK_USER_QUESTION]: (evt, ctx) => handleAskUserQuestion(evt, ctx),

  // worker_spawned / worker_done 双路消费：streamWorkers 维护主线程的
  // WorkerGroupCard 状态机；streamSubagent 维护隐藏子线程（建线程 / 落库）。
  [SSE_AGENT_EVENT.WORKER_SPAWNED]: (evt, ctx) => {
    handleWorkerSpawned(evt, ctx);
    handleSubagentSpawned(evt, ctx);
  },
  [SSE_AGENT_EVENT.WORKER_DONE]: (evt, ctx) => {
    handleWorkerDone(evt, ctx);
    handleWorkerQuestionsDone(evt, ctx);
    handleSubagentDone(evt, ctx);
    noteSubagentBranchActivity(ctx.threadId);
  },

  // 子代理过程实况：按 worker_id 路由写入隐藏子线程，驱动 sub_agent 标签页（正文 / 思考合帧后写）。
  [SSE_AGENT_EVENT.WORKER_THINKING]: (evt, ctx) =>
    bufferSubagentFrame(evt, ctx, "thinking", appendSubagentSegment),
  [SSE_AGENT_EVENT.WORKER_TOKEN]: (evt, ctx) =>
    bufferSubagentFrame(evt, ctx, "assistant_final", appendSubagentSegment),
  [SSE_AGENT_EVENT.WORKER_TOOL_START]: (evt, ctx) => handleSubagentToolStart(evt, ctx),
  [SSE_AGENT_EVENT.WORKER_TOOL_RESULT]: (evt, ctx) => handleSubagentToolResult(evt, ctx),
  [SSE_AGENT_EVENT.WORKER_COMPACT_STARTED]: (evt, ctx) => handleSubagentCompactStarted(evt, ctx),
  [SSE_AGENT_EVENT.WORKER_COMPACT_DONE]: (evt, ctx) => handleSubagentCompactDone(evt, ctx),
  [SSE_AGENT_EVENT.WORKER_COMPACT_FAILED]: (evt, ctx) => handleSubagentCompactFailed(evt, ctx),
  [SSE_AGENT_EVENT.WORKER_USAGE]: (evt, ctx) => handleSubagentUsage(evt, ctx),
  [SSE_AGENT_EVENT.WORKER_STATE]: (evt, ctx) => {
    handleWorkerState(evt, ctx);
    handleSubagentDialogState(evt, ctx);
  },
  [SSE_AGENT_EVENT.WORKER_TODO_UPDATE]: (evt, ctx) => {
    handleWorkerTodoUpdate(evt, ctx);
    handleSubagentTodoUpdate(evt, ctx);
  },
  [SSE_AGENT_EVENT.WORKER_CACHE_EPOCH]: () => {},

  [SSE_AGENT_EVENT.FILE_OUTPUT]: (evt, ctx) => handleFileOutput(evt, ctx),

  // 本轮技能使用统计：累加 use_count 并刷新技能管理页读数。
  [SSE_AGENT_EVENT.SKILLS_USED]: (evt) => handleSkillsUsed(evt),
  [SSE_AGENT_EVENT.SKILL_RUNTIME_STATE]: (evt, ctx) => handleSkillRuntimeState(evt, ctx),

  [SSE_AGENT_EVENT.USAGE]: (evt, ctx) => handleUsage(evt, ctx),
  [SSE_AGENT_EVENT.CACHE_EPOCH]: (evt, ctx) => handleCacheEpoch(evt, ctx),

  // 压缩任务卡片三态（问题 2 可观测化）：started 插进行中卡片，compact
  // （成功）落 summary segment，failed 转失败态并展示原因。
  [SSE_AGENT_EVENT.COMPACT_STARTED]: (evt, ctx) => handleCompactStarted(evt, ctx),
  [SSE_AGENT_EVENT.COMPACT]: (evt, ctx) => handleCompact(evt, ctx),
  [SSE_AGENT_EVENT.COMPACT_FAILED]: (evt, ctx) => handleCompactFailed(evt, ctx),
  [SSE_AGENT_EVENT.COMPACT_BACKGROUND_STARTED]: (evt, ctx) =>
    handleCompactBackgroundStarted(evt, ctx),
  [SSE_AGENT_EVENT.COMPACT_APPLIED]: (evt, ctx) => handleCompactApplied(evt, ctx),
  [SSE_AGENT_EVENT.COMPACT_DISCARDED]: (evt, ctx) => handleCompactDiscarded(evt, ctx),
  [SSE_AGENT_EVENT.RECOVERABLE_MODEL_FAILURE]: (evt, ctx) =>
    handleRecoverableModelFailure(evt, ctx),

  [SSE_AGENT_EVENT.PROJECT_INSTRUCTIONS_SKIPPED]: (evt, ctx) =>
    handleProjectInstructionsSkipped(evt, ctx),
  [SSE_AGENT_EVENT.SKILL_SKIPPED]: (evt, ctx) => handleSkillSkipped(evt, ctx), // 企业 Skill 已跳过
  ...DEFINITION_EVENT_HANDLERS, // user_message_definition / tool_result_reminder / skill_result_withheld
  ...MID_ROUND_INJECTION_HANDLERS, // user_steer_applied / midround_delivery_applied

  // LLM 调用守护（问题 1B）：重试进度走状态条，过程性状态不留持久段。
  [SSE_AGENT_EVENT.LLM_RETRY]: (evt, ctx) => handleLlmRetry(evt, ctx),
  // 兜底模型切换 / 断网轮询 / 输出上限（P-040c）：提示条落持久段（worker_* 写子线程）。
  ...FAILOVER_EVENT_HANDLERS,

  // Harness（Agent Complex 档）编排：plan 卡片复用计划模式 UI，验收推进
  // 只动 todo 状态，收尾总结落独立 segment（docs/events.md §2.1.1）。
  [SSE_AGENT_EVENT.HARNESS_PLAN]: (evt, ctx) => handleHarnessPlan(evt, ctx),
  [SSE_AGENT_EVENT.HARNESS_CHECKPOINT]: (evt, ctx) => handleHarnessCheckpoint(evt, ctx),
  [SSE_AGENT_EVENT.EXECUTOR_TODO_UPDATE]: (evt, ctx) => handleExecutorTodoUpdate(evt, ctx),
  [SSE_AGENT_EVENT.TODO_STATUS]: (evt, ctx) => handleTodoStatus(evt, ctx),
  [SSE_AGENT_EVENT.HARNESS_SUMMARY]: (evt, ctx) => handleHarnessSummary(evt, ctx),

  // 任务档：builder 改图操作写回当前轮的任务草稿卡片并回传结果。
  [SSE_AGENT_EVENT.TASK_GRAPH_OP]: (evt, ctx) => handleChatTaskGraphOp(evt, ctx),

  [SSE_AGENT_EVENT.ENTERPRISE_QUOTA]: (evt) => handleEnterpriseQuota(evt),
  // 计费未落账：只标记"结算确认中"并异步轮询，本轮仍由随后的 done 正常收尾。
  [SSE_AGENT_EVENT.USAGE_ACCOUNTING_PENDING]: (evt) => handleUsageAccountingPending(evt),

  // 保活心跳：显式登记为 no-op。心跳只为维持连接 / loading，不携带业务数据，
  // 不改变任何 store 状态（长任务贯通 P0-B）。
  [SSE_TYPE_PING]: () => {},
};

const TEXT_EVENT_TYPES: ReadonlySet<string> = new Set([
  SSE_AGENT_EVENT.TOKEN,
  SSE_AGENT_EVENT.THINKING,
]);

/**
 * 走合帧、不逐帧写 store 的事件：文本增量与工具入参增量。它们的落盘由各自的
 * 冲刷点负责，分发入口不再逐帧 `scheduleStreamingSave`。
 */
const BUFFERED_EVENT_TYPES: ReadonlySet<string> = new Set([
  ...TEXT_EVENT_TYPES,
  SSE_AGENT_EVENT.TOOL_DELTA,
  SSE_AGENT_EVENT.WORKER_TOKEN,
  SSE_AGENT_EVENT.WORKER_THINKING,
]);

/**
 * 跑一步流水线步骤，抛错只记日志不外泄。
 *
 * 分发入口的每一步都必须这样跑。这里的异常没有任何人接：事件回调不在 React
 * render 周期内，ErrorBoundary 看不见它，抛出去就直接穿到 Tauri 的监听回调里。
 * 而且它是**持续性**的——同一段代码下一帧还会再抛，于是从出事那帧起所有帧
 * 全被丢掉，连终止帧一起丢，线程就永远停在 streaming 态（实测：一个工具返回
 * 504 之后，sidecar 又跑了半分钟的工具与模型迭代，前端一条都没吃进去，会话
 * 再也无法结束，停止按钮也没用——后端早已跑完，没有可取消的东西）。
 */
function runStep(step: () => void, what: string, evtType: string): void {
  try {
    step();
  } catch (e) {
    logger.error("[stream] step failed, continuing", what, evtType, e);
  }
}

function dispatchStreamEvent(
  evt: Record<string, unknown>,
  ctx: StreamContext,
  local: StreamLocalState,
) {
  // 撤回已确认取消的流：迟到帧（含终止帧）一律丢弃，收尾已由 withdrawTurn 完成。
  if (isStreamRetired(ctx.streamId)) return;
  const evtType = (evt.type as string) || "";
  const isTerminal = evtType === SSE_TYPE_DONE || evtType === SSE_TYPE_ERROR;
  const eventId = typeof evt.event_id === "string" ? evt.event_id : "";
  if (eventId) {
    if (local.seenEventIds.has(eventId)) return;
    local.seenEventIds.add(eventId);
  }
  const statsKey = ctx.streamId || ctx.threadId;
  runStep(() => noteAuditFrame(statsKey, evtType), "noteAuditFrame", evtType);
  runStep(() => observePluginAgentLiteFrame(evt, ctx), "observePluginAgentLite", evtType);
  runStep(
    () =>
      noteStreamEvent(
        statsKey,
        ctx.threadId,
        TEXT_EVENT_TYPES.has(evtType) && typeof evt.content === "string" ? evt.content : undefined,
      ),
    "noteStreamEvent",
    evtType,
  );
  // 合帧的顺序保证：先把本对话缓冲的正文、工具入参、子代理增量写入（规则见 streamNotifyPolicy）。
  runStep(() => flushStreamBuffersBefore(evtType, ctx.threadId), "flushBuffers", evtType);
  const handler = STREAM_EVENT_HANDLERS[evtType];
  if (handler) {
    runStep(() => handler(evt, ctx, local), "handler", evtType);
    // 流式增量落盘：每个业务事件分发后节流保存当前 thread 的 segments，
    // 刷新 / 崩溃最多丢最后一个节流窗口的内容（心跳不携带业务数据，跳过；
    // 合帧事件此刻只进了缓冲、store 未变，落盘交给合帧的写出）。
    if (evtType !== SSE_TYPE_PING && !BUFFERED_EVENT_TYPES.has(evtType)) {
      runStep(
        () => scheduleStreamingSave(ctx.threadId, ctx.get().segmentsByThread[ctx.threadId] || []),
        "scheduleStreamingSave",
        evtType,
      );
    }
  }
  // 终止帧的收尾无条件执行，且不受前面任何一步的成败影响：它是线程退出
  // streaming 态的唯一出口，漏一次就是一个永远转圈、停不掉的会话。
  if (isTerminal) {
    runStep(() => void auditStreamTurn("before", ctx, statsKey), "auditBefore", evtType);
    runStep(() => handleStreamEnd(evt, ctx), "handleStreamEnd", evtType);
    runStep(() => void auditStreamTurn("after", ctx, statsKey), "auditAfter", evtType);
    runStep(() => finishStreamStats(statsKey), "finishStreamStats", evtType);
  }
}

/** 看不见的对话的帧暂缓通知订阅者，紧急帧除外（Q-286 1c，见 streamNotifyPolicy）。 */
export const handleStreamEvent: EventHandler = (evt, ctx, local) =>
  withStreamNotifyPolicy(evt, ctx, () => dispatchStreamEvent(evt, ctx, local));
