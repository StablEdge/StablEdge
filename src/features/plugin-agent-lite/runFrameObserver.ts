/**
 * 流式分发入口的插件运行挂点（契约 §4.1、§10 第 3、4 条）：把插件发起的那一轮的帧变成
 * `agent.lite.run` 的 delta / tool / waiting 事件；终止帧只把结局记到观察态上，终态事件由
 * `runEndWatch` 在流从前端消失时统一发（`handleStreamEnd` 的 `set` 同步触发它，那时段已收尾）。
 *
 * - delta 只取主回复正文（`token`），不含思考与子代理（`worker_*`）输出；撤回不补发更正。
 * - tool 只报主对话的工具调用，只给工具名；失败按工具卡的判法（`executed:false` 或结果表示失败）。
 * - 每一帧都会经过这里：没有插件运行在观察时只是一次按 stream id 的 Map 查找（常数级）。
 *
 * 不 import store / `liteHost`：分发入口 → 本模块不能和 chatStore 成环。
 */
import { DAB_ERROR_CODE, parseDabSseError } from "../../entities/errors";
import { TOOL_RESULT_FRAME } from "../../generated/ipc_constants";
import {
  SSE_AGENT_EVENT,
  SSE_REASON_ABORTED,
  SSE_REASON_FIELD,
  SSE_TYPE_DONE,
  SSE_TYPE_ERROR,
} from "../../platform/events";
import { isFailedToolOutput } from "../chat/tool-output/toolOutputDisplay";
import {
  PLUGIN_AGENT_LITE_RUN_PHASE,
  PLUGIN_AGENT_LITE_TOOL_STATUS,
  PLUGIN_AGENT_LITE_WAITING_REASON,
} from "./constants";
import {
  appendRunDelta,
  emitRunProgress,
  flushRunDelta,
  observationOfStream,
  retractRunDelta,
  type RunObservation,
  type RunOutcome,
} from "./runObservation";
import type { PluginAgentLiteToolStatus, PluginAgentLiteWaitingReason } from "./types";

const PHASE = PLUGIN_AGENT_LITE_RUN_PHASE;
const TOOL_STATUS = PLUGIN_AGENT_LITE_TOOL_STATUS;
const WAITING = PLUGIN_AGENT_LITE_WAITING_REASON;

/** 分发入口的 `StreamContext` 里本模块用到的部分。 */
export interface RunFrameContext {
  threadId: string;
  streamId?: string;
  assistantTurnId: string;
  rootAssistantTurnId?: string;
  get: () => { streamingByThread: Record<string, { streamId: string } | undefined> };
}

type Frame = Record<string, unknown>;
type FrameObserver = (evt: Frame, observation: RunObservation, ctx: RunFrameContext) => void;

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** 与 `resolveStreamToolCallId` 同序：先 `call_id`，再 `id`。 */
function callIdOf(evt: Frame): string {
  return text(evt.call_id) || text(evt.id);
}

function emitTool(
  observation: RunObservation,
  toolName: string,
  status: PluginAgentLiteToolStatus,
): void {
  flushRunDelta(observation);
  emitRunProgress(observation, {
    runId: observation.runId,
    threadId: observation.threadId,
    phase: PHASE.TOOL,
    toolName,
    status,
  });
}

function emitWaiting(observation: RunObservation, reason: PluginAgentLiteWaitingReason): void {
  flushRunDelta(observation);
  emitRunProgress(observation, {
    runId: observation.runId,
    threadId: observation.threadId,
    phase: PHASE.WAITING,
    reason,
  });
}

function onToolDelta(evt: Frame, observation: RunObservation): void {
  const name = text(evt.name);
  const callId = callIdOf(evt);
  if (name && callId && !observation.toolNames.has(callId)) observation.toolNames.set(callId, name);
}

function onToolStart(evt: Frame, observation: RunObservation): void {
  const callId = callIdOf(evt);
  // 延迟调用的 tool_start 报的是真实工具名，优先于入参增量里的外层调用名。
  const toolName = text(evt.tool) || observation.toolNames.get(callId) || "";
  if (!toolName) return;
  if (callId) observation.toolNames.set(callId, toolName);
  emitTool(observation, toolName, TOOL_STATUS.STARTED);
}

function onToolResult(evt: Frame, observation: RunObservation): void {
  // 与 `handleToolResult` 一样只认 `call_id`。
  const callId = text(evt.call_id);
  const toolName = text(evt.tool) || observation.toolNames.get(callId) || "";
  if (callId) observation.toolNames.delete(callId);
  if (!toolName) return;
  const failed =
    evt[TOOL_RESULT_FRAME.EXECUTED_FIELD] === false || isFailedToolOutput(text(evt.output));
  emitTool(observation, toolName, failed ? TOOL_STATUS.FAILED : TOOL_STATUS.FINISHED);
}

/** 与 `handleStreamEnd` 同口径：用户停止 → stopped；只差记账没落账 → completed；其余出错 → failed。 */
function outcomeOf(evt: Frame): RunOutcome {
  if (evt[SSE_REASON_FIELD] === SSE_REASON_ABORTED) return PHASE.STOPPED;
  if (evt.type !== SSE_TYPE_ERROR) return PHASE.COMPLETED;
  const code = parseDabSseError(evt)?.code;
  return code === DAB_ERROR_CODE.USAGE_ACCOUNTING_UNAVAILABLE ? PHASE.COMPLETED : PHASE.FAILED;
}

function onTerminal(evt: Frame, observation: RunObservation, ctx: RunFrameContext): void {
  // 与 `handleStreamEnd` 一样只认当前权威流：旧流迟到的终止帧不算这一轮的结束。
  if (ctx.get().streamingByThread[ctx.threadId]?.streamId !== ctx.streamId) return;
  if (observation.outcome !== null) return;
  observation.outcome = outcomeOf(evt);
  observation.turnId = ctx.rootAssistantTurnId ?? ctx.assistantTurnId;
}

const FRAME_OBSERVERS: Record<string, FrameObserver> = {
  [SSE_AGENT_EVENT.TOKEN]: (evt, observation) => {
    const content = text(evt.content);
    if (content) appendRunDelta(observation, text(evt.model_iteration_id), content);
  },
  [SSE_AGENT_EVENT.TOKEN_RETRACT]: (evt, observation) => {
    const iterationId = text(evt.model_iteration_id);
    if (iterationId) retractRunDelta(observation, iterationId);
  },
  [SSE_AGENT_EVENT.TOOL_DELTA]: onToolDelta,
  [SSE_AGENT_EVENT.TOOL_START]: onToolStart,
  [SSE_AGENT_EVENT.TOOL_RESULT]: onToolResult,
  [SSE_AGENT_EVENT.TOOL_PERMISSION_REQUEST]: (_evt, observation) =>
    emitWaiting(observation, WAITING.APPROVAL),
  [SSE_AGENT_EVENT.ASK_USER_QUESTION]: (_evt, observation) =>
    emitWaiting(observation, WAITING.QUESTION),
  // 本轮主对话的模型调用合计（含 vision 等辅助调用），不含子代理（`worker_usage`）。
  [SSE_AGENT_EVENT.USAGE]: (evt, observation) => {
    const callTokens = Number(evt.call_tokens) || 0;
    if (callTokens > 0) observation.totalTokens += callTokens;
  },
  [SSE_TYPE_DONE]: onTerminal,
  [SSE_TYPE_ERROR]: onTerminal,
};

/** 分发入口每一帧调用一次（已撤回的流、重复帧在入口处已丢）。 */
export function observePluginAgentLiteFrame(evt: Frame, ctx: RunFrameContext): void {
  const observation = ctx.streamId ? observationOfStream(ctx.streamId) : undefined;
  if (!observation) return;
  FRAME_OBSERVERS[text(evt.type)]?.(evt, observation, ctx);
}
