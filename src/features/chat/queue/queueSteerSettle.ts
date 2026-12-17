/**
 * 主对话插话的收尾对账：流结束时，还挂着「插话中」的排队项要么还原成普通排队项，要么
 * （sidecar 其实已经注入、只是 `user_steer_applied` 没送到）补写插话段。
 *
 * 以 sidecar 为准、绝不重发：
 * - done 帧 `unconsumed_steer_ids` 里的 id 是 sidecar 明确没取走的，同步还原，赶得上本轮
 *   结束时的队列调度；
 * - 其余仍挂着的 id（error / 取消 / 断流，没有 done 列表）先 `probe` 查一次：已注入就补写
 *   插话段并出队，查不到才还原。查询失败也还原——sidecar 已重启时插话不可能再被注入。
 */
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { logger } from "../../../platform/log";
import type { ChatSegment } from "../../../entities/chat/types";
import {
  DONE_UNCONSUMED_STEER_IDS_FIELD,
  LATE_STEER_TURN_PREFIX,
  parseAppliedUserSteer,
  parseUnconsumedSteerIds,
  type AppliedUserSteer,
} from "../../../entities/chat/userSteer";
import type { ChatState } from "../../../stores/chatState";
import { createChatScopedId } from "../../../stores/chatIds";
import { useQueuedMessageStore } from "../../../stores/queuedMessageStore";
import { withUserSteerSegment } from "../../../stores/streamHandlers/streamUserSteer";

export interface SteerSettleDeps {
  threadId: string;
  get: () => ChatState;
  set: (partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => void;
  scheduleSave: (threadId: string, segments: ChatSegment[]) => void;
}

/** 正在 probe 的 `threadId:steerId`：done 与「流式 → 空闲」两个入口都会对账，共用同一次查询。 */
const probing = new Map<string, Promise<void>>();
/**
 * 还在路上的投递。probe 必须等它落定：否则先还原、再被自动发出开了新一轮，迟到的投递会被
 * 新一轮收下，同一句话就进了两次模型上下文。
 */
const posting = new Map<string, Promise<unknown>>();

const steerKey = (threadId: string, steerId: string) => `${threadId}:${steerId}`;

/** 登记一次投递（`useQueueSteer` 调用），落定后自动注销。 */
export function trackSteerPost<T>(threadId: string, steerId: string, task: Promise<T>): Promise<T> {
  const key = steerKey(threadId, steerId);
  const tracked = task.finally(() => {
    if (posting.get(key) === tracked) posting.delete(key);
  });
  posting.set(key, tracked);
  return tracked;
}

function steeringIds(threadId: string): string[] {
  return Object.keys(useQueuedMessageStore.getState().steeringByThread[threadId] ?? {});
}

function restore(threadId: string, steerId: string) {
  useQueuedMessageStore.getState().setSteering(threadId, steerId, false);
}

/** sidecar 已注入但前端没写段：补写插话段并把它移出队列。 */
export function writeLateSteer(deps: SteerSettleDeps, applied: AppliedUserSteer) {
  const { threadId, get, set, scheduleSave } = deps;
  useQueuedMessageStore.getState().remove(threadId, applied.steerId);
  set((s) => ({
    segmentsByThread: {
      ...s.segmentsByThread,
      [threadId]: withUserSteerSegment(
        s.segmentsByThread[threadId] || [],
        threadId,
        createChatScopedId(LATE_STEER_TURN_PREFIX),
        applied,
      ),
    },
  }));
  scheduleSave(threadId, get().segmentsByThread[threadId] || []);
}

function probeAndSettle(deps: SteerSettleDeps, steerId: string): Promise<void> {
  const key = steerKey(deps.threadId, steerId);
  const inFlight = probing.get(key);
  if (inFlight) return inFlight;
  const task = runProbe(deps, steerId).finally(() => probing.delete(key));
  probing.set(key, task);
  return task;
}

async function runProbe(deps: SteerSettleDeps, steerId: string) {
  await posting.get(steerKey(deps.threadId, steerId))?.catch(() => undefined);
  // 投递的结果已经把它处理掉（还原 / 补写）就不必再查。
  if (!steeringIds(deps.threadId).includes(steerId)) return;
  try {
    const result = await invokeCmd(CMD.AGENT_THREAD_STEER, {
      threadId: deps.threadId,
      steerId,
      text: "",
      probe: true,
    });
    const applied = parseAppliedUserSteer(result);
    if (applied && applied.steerId === steerId) writeLateSteer(deps, applied);
    else restore(deps.threadId, steerId);
  } catch (error) {
    logger.warn("[queue] steer probe failed, restoring queued message", { steerId, error });
    restore(deps.threadId, steerId);
  }
}

/**
 * 对账本对话所有仍挂着的插话。`unconsumed` 里的同步还原，其余逐条 probe；
 * 返回的 Promise 在全部查询落定后完成（调用方据此补发还原出来的排队项）。
 */
export function reconcileSteers(
  deps: SteerSettleDeps,
  unconsumed: readonly string[] = [],
): Promise<void> {
  const notSeen = new Set(unconsumed);
  const probes: Promise<void>[] = [];
  for (const steerId of steeringIds(deps.threadId)) {
    if (notSeen.has(steerId)) restore(deps.threadId, steerId);
    else probes.push(probeAndSettle(deps, steerId));
  }
  return Promise.all(probes).then(() => undefined);
}

/** `streamEnd` 的挂载点：读 done 帧的 `unconsumed_steer_ids` 后对账。 */
export function settleUnconsumedSteers(deps: SteerSettleDeps, evt: Record<string, unknown>) {
  void reconcileSteers(deps, parseUnconsumedSteerIds(evt[DONE_UNCONSUMED_STEER_IDS_FIELD]));
}
