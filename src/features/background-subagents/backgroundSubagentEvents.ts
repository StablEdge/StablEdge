/**
 * 把轮询到的后台子代理事件接回对话：派出它的那一轮已经结束，事件不再走流，这里按 worker_id
 * 找到当初那张子代理卡片所在的回合，复用流式处理函数更新卡片、子代理实况标签与审批卡。
 *
 * 对话没有载入内存时只更新子代理自己的隐藏子线程：主对话的分段不全，写进去再落盘会覆盖历史。
 */
import type { ChatSegment, WorkerInfo } from "../../entities/chat/types";
import { subagentThreadId } from "../../entities/chat/workerTypes";
import { workersOf } from "../../entities/chat/workerGroupGuard";
import { captureAccountScopeToken } from "../../platform/accountScope";
import { SSE_AGENT_EVENT } from "../../platform/events";
import { logger } from "../../platform/log";
import { scheduleSave } from "../../stores/chatPersistence";
import { useChatStore } from "../../stores/chatStore";
import type { StreamContext } from "../../stores/streamHandlers";
import {
  handleSubagentCompactDone,
  handleSubagentCompactFailed,
  handleSubagentCompactStarted,
  handleSubagentDone,
  handleSubagentSpawned,
  handleSubagentThinking,
  handleSubagentTodoUpdate,
  handleSubagentToken,
  handleSubagentToolResult,
  handleSubagentToolStart,
  handleSubagentUsage,
} from "../../stores/streamHandlers/streamSubagent";
import { handleSubagentDialogState } from "../../stores/streamHandlers/streamSubagentDialog";
import { handleToolPermissionRequest } from "../../stores/streamHandlers/streamTool";
import { approvalSettleHandler } from "../../stores/streamHandlers/streamApprovalSettle";
import { handleAskUserQuestion } from "../../stores/streamHandlers/streamMisc";
import { handleWorkerQuestionsDone } from "../../stores/streamHandlers/streamQuestionSource";
import {
  handleWorkerDone,
  handleWorkerState,
  handleWorkerTodoUpdate,
} from "../../stores/streamHandlers/streamWorkers";
import { createChatStoreBatch, type ChatStoreBatch } from "./chatStoreBatch";

type BackgroundEvent = Record<string, unknown>;
type Handler = (evt: BackgroundEvent, ctx: StreamContext) => void;

const CHILD_THREAD_HANDLERS: Record<string, Handler> = {
  [SSE_AGENT_EVENT.WORKER_THINKING]: handleSubagentThinking,
  [SSE_AGENT_EVENT.WORKER_TOKEN]: handleSubagentToken,
  [SSE_AGENT_EVENT.WORKER_TOOL_START]: handleSubagentToolStart,
  [SSE_AGENT_EVENT.WORKER_TOOL_RESULT]: handleSubagentToolResult,
  [SSE_AGENT_EVENT.WORKER_COMPACT_STARTED]: handleSubagentCompactStarted,
  [SSE_AGENT_EVENT.WORKER_COMPACT_DONE]: handleSubagentCompactDone,
  [SSE_AGENT_EVENT.WORKER_COMPACT_FAILED]: handleSubagentCompactFailed,
  [SSE_AGENT_EVENT.WORKER_USAGE]: handleSubagentUsage,
};

export function findWorker(segments: ChatSegment[], workerId: string): WorkerInfo | undefined {
  for (const segment of segments) {
    if (segment.segType !== "worker_group") continue;
    const worker = workersOf(segment.metadata?.workerGroup).find((item) => item.id === workerId);
    if (worker) return worker;
  }
  return undefined;
}

/** sidecar 总会多缓存一份 worker_done（防派出那一轮结束时丢帧）：已经收过就跳过。 */
function workerDoneSeen(segments: ChatSegment[] | undefined, evt: BackgroundEvent): boolean {
  const workerId = typeof evt.worker_id === "string" ? evt.worker_id : "";
  const worker = segments ? findWorker(segments, workerId) : undefined;
  if (worker) return worker.status !== "running";
  const childId =
    (typeof evt.instance_thread_id === "string" && evt.instance_thread_id) ||
    subagentThreadId(workerId);
  const last = useChatStore.getState().segmentsByThread[childId]?.at(-1);
  return last?.segType === "assistant_final" && last.content === evt.answer;
}

/** 这个 worker 的子代理卡片所在回合；找不到时退回最后一个助手回合（审批卡总得有处落）。 */
export function findWorkerTurnId(segments: ChatSegment[], workerId: string): string | null {
  let lastAssistantTurn: string | null = null;
  for (const segment of segments) {
    if (segment.role === "assistant") lastAssistantTurn = segment.turnId;
    if (segment.segType !== "worker_group") continue;
    const workers = workersOf(segment.metadata?.workerGroup);
    if (workers.some((worker) => worker.id === workerId)) return segment.turnId;
  }
  return workerId ? lastAssistantTurn : null;
}

function contextFor(
  threadId: string,
  assistantTurnId: string,
  batch?: ChatStoreBatch,
): StreamContext {
  return {
    threadId,
    assistantTurnId,
    scopeToken: captureAccountScopeToken() ?? undefined,
    get: batch?.get ?? useChatStore.getState,
    set: batch?.set ?? useChatStore.setState,
    scheduleSave,
  };
}

function eventType(evt: BackgroundEvent): string {
  return typeof evt.type === "string" ? evt.type : "";
}

/**
 * 子线程事件只写子代理自己的隐藏子线程，用不到父对话里卡片所在的回合：不扫父对话段
 * （每个 token 都会来一次，父对话越长越贵）。返回是不是子线程事件。
 */
function applyChildThreadEvent(
  threadId: string,
  evt: BackgroundEvent,
  batch?: ChatStoreBatch,
): boolean {
  const type = eventType(evt);
  const childHandler = CHILD_THREAD_HANDLERS[type];
  if (!childHandler) return false;
  try {
    childHandler(evt, contextFor(threadId, "", batch));
  } catch (error) {
    logger.warn("background subagent event failed:", type, error);
  }
  return true;
}

/**
 * 按顺序应用一批事件。连续的子线程事件合成一次 store 写入；其它事件会直接读 store，
 * 处理前先把已积累的写入落到 store。
 */
export function applyBackgroundEvents(threadId: string, events: readonly BackgroundEvent[]): void {
  const batch = createChatStoreBatch();
  for (const evt of events) {
    if (applyChildThreadEvent(threadId, evt, batch)) continue;
    batch.flush();
    applyBackgroundEvent(threadId, evt);
  }
  batch.flush();
}

export function applyBackgroundEvent(threadId: string, evt: BackgroundEvent): void {
  if (applyChildThreadEvent(threadId, evt)) return;
  const type = eventType(evt);
  const workerId = typeof evt.worker_id === "string" ? evt.worker_id : "";
  const segments = useChatStore.getState().segmentsByThread[threadId];
  const turnId = segments ? findWorkerTurnId(segments, workerId) : null;
  const ctx = contextFor(threadId, turnId ?? "");
  // 确认卡在别处落定 / 合卡人数变化：按 approval_id 找卡，自己落库；对话没载入时找不到卡，不写。
  const settle = approvalSettleHandler(type);
  if (settle) {
    try {
      settle(evt, ctx);
    } catch (error) {
      logger.warn("background subagent event failed:", type, error);
    }
    return;
  }
  try {
    if (type === SSE_AGENT_EVENT.WORKER_DONE) {
      // 先撤它名下没答的提问卡：即便这份 worker_done 在流里已收过（重复的那份）也无害。
      const expired = handleWorkerQuestionsDone(evt, ctx);
      if (workerDoneSeen(segments, evt)) {
        if (expired > 0)
          scheduleSave(threadId, useChatStore.getState().segmentsByThread[threadId] || []);
        return;
      }
      if (turnId) handleWorkerDone(evt, ctx);
      handleSubagentDone(evt, ctx);
    } else if (type === SSE_AGENT_EVENT.WORKER_TODO_UPDATE) {
      if (turnId) handleWorkerTodoUpdate(evt, ctx);
      handleSubagentTodoUpdate(evt, ctx);
    } else if (type === SSE_AGENT_EVENT.WORKER_STATE) {
      handleSubagentDialogState(evt, ctx);
      if (!turnId) return;
      handleWorkerState(evt, ctx);
    } else if (type === SSE_AGENT_EVENT.WORKER_SPAWNED) {
      // 派它的那一轮已结束时才开跑的一轮（用户在子代理标签页里续聊）：只接进子线程与标签。
      handleSubagentSpawned(evt, ctx);
      return;
    } else if (type === SSE_AGENT_EVENT.TOOL_PERMISSION_REQUEST) {
      if (turnId) handleToolPermissionRequest(evt, ctx);
    } else if (type === SSE_AGENT_EVENT.ASK_USER_QUESTION) {
      // 后台子代理的提问卡：和审批卡一样落到它的子代理卡片所在的回合。
      if (turnId) handleAskUserQuestion(evt, ctx);
    } else {
      return;
    }
    if (turnId) scheduleSave(threadId, useChatStore.getState().segmentsByThread[threadId] || []);
  } catch (error) {
    logger.warn("background subagent event failed:", type, error);
  }
}
