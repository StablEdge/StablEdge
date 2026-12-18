import type { ActiveStreamView, AbortStreamResult, StopReason } from "../../generated/commands";
import { DAB_ERROR_CODE } from "../../entities/errors";
import { CMD } from "../../platform/commands";
import {
  EVENT,
  SSE_REASON_ABORTED,
  SSE_REASON_FIELD,
  SSE_STREAM_ID_FIELD,
  SSE_TYPE_DONE,
  SSE_TYPE_ERROR,
} from "../../platform/events";
import { invokeCmd } from "../../platform/invoke";
import { listenHostEvent, type UnlistenFn } from "../../platform/listen";
import { logger } from "../../platform/log";
import { rejectForeignThreadFrame, STREAM_GUARD_SOURCE } from "../../platform/streamFrameGuard";
import type { ChatState } from "../chatState";
import {
  createStreamLocalState,
  handleStreamEvent,
  type StreamContext,
} from "../agentStreamHandler";
import { scheduleSave } from "../chatPersistence";
import { resumeUserSteerContext } from "../streamHandlers/streamUserSteer";
import { threadStatusPatch } from "../streamHandlers/streamStatus";
import { streamRootTurnId } from "../../entities/chat/userSteer";
import { deriveActiveStreamMirror, withoutOwnThreadStreaming } from "./streamingState";
import { hydrateRecoveredThreads, visibleThreadsFirst } from "./streamRecoveryHydrate";
import { reportForcedRelease } from "./streamForcedRelease";
import {
  captureAccountScopeToken,
  currentAccountScopeGeneration,
  isCurrentAccountScopeGeneration,
  isCurrentAccountScopeToken,
} from "../../platform/accountScope";

type Set = (partial: Partial<ChatState> | ((state: ChatState) => Partial<ChatState>)) => void;
type Get = () => ChatState;

/** 看门狗巡检间隔。与 sidecar 的心跳同频即可，判定阈值另算。 */
const WATCHDOG_POLL_MS = 15_000;

/**
 * 判定"这条流静默了"的时长。sidecar 每 15s 注入一次 `ping`，连丢 6 个心跳才起疑；
 * 起疑后还要向宿主求证才动手——静默本身不是证据，主线程被长任务占住时也会静默。
 */
const STREAM_SILENCE_LIMIT_MS = 90_000;

type StreamBinding = {
  unlisten: UnlistenFn;
  watchdog: ReturnType<typeof setInterval>;
  /** 本地收尾时复用监听里的上下文（插话续答回合、已见 event_id）。 */
  context: StreamContext;
  local: ReturnType<typeof createStreamLocalState>;
};

const bindingByStream = new Map<string, StreamBinding>();

/** 退出 / 换号途中（作用域冻结）：帧先丢弃，但不拆监听——同一账号恢复后还要靠它收尾。 */
function accountScopeFrozen(): boolean {
  return currentAccountScopeGeneration() === -1;
}

/**
 * 终止帧（或本地合成帧）处理完后，本流仍占着该对话的 streaming：收尾步骤抛错被分发入口
 * 吞掉时就会这样。紧接着监听和看门狗都会拆掉，不在这里清就再也没有出口，强制复位。
 */
function ensureStreamReleased(context: StreamContext, via: string): void {
  const { threadId, streamId, get, set } = context;
  if (!streamId || get().streamingByThread[threadId]?.streamId !== streamId) return;
  reportForcedRelease(threadId, streamId, via);
  set((state) => ({
    ...withoutOwnThreadStreaming(state, threadId, streamId),
    ...threadStatusPatch(state, threadId, null),
  }));
  scheduleSave(threadId, get().segmentsByThread[threadId] || []);
}

/**
 * 宿主已经没有这条流、前端却没收尾时，本地合成一帧终止帧走正常收尾（结束 streaming、
 * 落库），再兜底确认 streaming 已清。监听已拆时按 store 里的运行态现建上下文。
 */
function settleStreamLocally(
  streamId: string,
  threadId: string,
  set: Set,
  get: Get,
  frame: Record<string, unknown>,
  via: string,
): void {
  const binding = bindingByStream.get(streamId);
  let context = binding?.context;
  const local = binding?.local ?? createStreamLocalState();
  if (!context) {
    const root = streamRootTurnId(get().streamingByThread[threadId]?.turnId) ?? streamId;
    const scopeToken = captureAccountScopeToken() ?? undefined;
    context = { threadId, streamId, assistantTurnId: root, scopeToken, get, set, scheduleSave };
    resumeUserSteerContext(context);
    logger.warn(`[stream] 本地收尾时监听已不在 thread=${threadId} stream=${streamId} via=${via}`);
  }
  handleStreamEvent({ ...frame, [SSE_STREAM_ID_FIELD]: streamId }, context, local);
  ensureStreamReleased(context, via);
  detachStream(streamId);
}

export function detachStream(streamId: string) {
  const binding = bindingByStream.get(streamId);
  if (!binding) return;
  binding.unlisten();
  clearInterval(binding.watchdog);
  bindingByStream.delete(streamId);
}

export function resetStreamBindings(): void {
  for (const streamId of [...bindingByStream.keys()]) detachStream(streamId);
}

export async function requestAbortStream(
  streamId: string,
  threadId: string,
  reason?: StopReason,
): Promise<AbortStreamResult> {
  logger.info(`[stop] 发起取消 thread=${threadId} stream=${streamId}`);
  const result = await invokeCmd(CMD.AGENT_ABORT_STREAM, { streamId, reason });
  logger.info(
    `[stop] 取消已受理 thread=${threadId} stream=${streamId} found=${result.found} final=${result.final_state}`,
  );
  return result;
}

/** 宿主回「没有这条流」。旧宿主不带 `found`，按 final_state 推断。 */
export function abortMissedStream(result: Partial<AbortStreamResult> | null | undefined): boolean {
  if (!result) return false;
  if (typeof result.found === "boolean") return !result.found;
  return (
    result.final_state === "cancel_pending_registration" ||
    result.final_state === "no_active_streams"
  );
}

/** Stop 未命中或终止帧丢失：仍登记就等，换号或新一轮已经开始时丢弃迟到的结果。 */
export async function reconcileMissedAbort(
  streamId: string,
  threadId: string,
  set: Set,
  get: Get,
): Promise<boolean> {
  // 新旧账号的 generation 可能相同，对账前后须比较完整账号身份。
  const scope = captureAccountScopeToken();
  if (!scope) return false;
  const streams = await invokeCmd(CMD.AGENT_ACTIVE_STREAMS);
  if (!isCurrentAccountScopeToken(scope)) return false;
  if (streams.some((item) => item.stream_id === streamId)) {
    logger.info(
      `[stop] 取消后宿主仍登记该流，不提前释放，继续等终止帧 thread=${threadId} stream=${streamId}`,
    );
    return false;
  }
  if (get().streamingByThread[threadId]?.streamId !== streamId) {
    logger.info(`[stop] 取消后本地已收尾 thread=${threadId} stream=${streamId}`);
    return false;
  }
  logger.warn(`[stop] 宿主已无此流，本地按用户停止收尾 thread=${threadId} stream=${streamId}`);
  settleStreamLocally(
    streamId,
    threadId,
    set,
    get,
    { type: SSE_TYPE_DONE, [SSE_REASON_FIELD]: SSE_REASON_ABORTED },
    "abort_missed",
  );
  return true;
}

export async function attachStreamListener(
  stream: Pick<ActiveStreamView, "thread_id" | "stream_id" | "assistant_turn_id">,
  set: Set,
  get: Get,
  /** 本流第一帧到达时回调一次：Host 已注册流槽、sidecar 开始回传，发送方据此确认送达。 */
  onFirstFrame?: () => void,
) {
  const generation = currentAccountScopeGeneration();
  const scopeToken = captureAccountScopeToken();
  if (!scopeToken) throw new Error("ACCOUNT_SCOPE_TOKEN_UNAVAILABLE");
  let firstFrame = onFirstFrame;
  const { thread_id: threadId, stream_id: streamId, assistant_turn_id: assistantTurnId } = stream;
  detachStream(streamId);
  const local = createStreamLocalState();
  const context: StreamContext = {
    threadId,
    streamId,
    assistantTurnId,
    scopeToken,
    get,
    set,
    scheduleSave,
  };
  resumeUserSteerContext(context);
  let lastFrameAt = Date.now();
  const unlisten = await listenHostEvent(EVENT.HOST.AGENT_STREAM, (event) => {
    const payload = event.payload as Record<string, unknown>;
    if (!payload || payload[SSE_STREAM_ID_FIELD] !== streamId) return;
    if (!isCurrentAccountScopeGeneration(generation)) {
      // 冻结只是换号事务的中间态：同一账号恢复后 store 不重置，这时拆监听会让会话永远转圈。
      if (accountScopeFrozen()) {
        logger.warn(
          `[stream] 作用域冻结中，丢弃帧 type=${String(payload.type ?? "")} stream=${streamId}`,
        );
        return;
      }
      logger.warn(`[stream] 账号作用域已变化，停止监听 thread=${threadId} stream=${streamId}`);
      detachStream(streamId);
      return;
    }
    if (rejectForeignThreadFrame(payload, threadId, STREAM_GUARD_SOURCE.CHAT)) return;
    lastFrameAt = Date.now();
    const notifyFirstFrame = firstFrame;
    firstFrame = undefined;
    notifyFirstFrame?.();
    handleStreamEvent(payload, context, local);
    const eventType = (payload.type as string) || "";
    // 技能集合由宿主目录 watcher 与安装事务同步，每轮结束不再整表拉取，避免与正文保存争写锁。
    if (eventType === SSE_TYPE_DONE || eventType === SSE_TYPE_ERROR) {
      logger.info(`[stream] 终止帧 type=${eventType} thread=${threadId} stream=${streamId}`);
      ensureStreamReleased(context, eventType);
      detachStream(streamId);
    }
  });

  // 终止帧是线程退出 streaming 态的唯一出口，可它并不保证送达：帧在宿主与前端
  // 之间任一环丢掉（实测形态是前端分发时抛错，从那一帧起后续全丢），会话就永远
  // 转圈，停止按钮也没用——后端早就跑完了，没有可取消的东西。这里做最后兜底。
  let probing = false;
  const watchdog = setInterval(() => {
    if (probing || Date.now() - lastFrameAt < STREAM_SILENCE_LIMIT_MS) return;
    probing = true;
    void (async () => {
      try {
        const streams = await invokeCmd(CMD.AGENT_ACTIVE_STREAMS);
        if (!isCurrentAccountScopeGeneration(generation)) {
          if (!accountScopeFrozen()) detachStream(streamId);
          return;
        }
        // 宿主仍登记着这条流 → 只是慢，不是丢；查不到（抛错）→ 证据不足，不动手。
        if (streams.some((item) => item.stream_id === streamId)) return;
        logger.error(
          `[stream] 宿主已无此流但前端未收到终止帧，强制收尾 thread=${threadId} stream=${streamId}`,
        );
        settleStreamLocally(
          streamId,
          threadId,
          set,
          get,
          {
            type: SSE_TYPE_ERROR,
            code: DAB_ERROR_CODE.UPSTREAM_DISCONNECT,
            retryable: true,
            message: "连接已结束但未收到完成信号，本轮已中断",
          },
          "watchdog",
        );
      } catch (e) {
        logger.warn(`[stream] 看门狗求证失败 stream=${streamId}:`, e);
      } finally {
        probing = false;
      }
    })();
  }, WATCHDOG_POLL_MS);

  bindingByStream.set(streamId, { unlisten, watchdog, context, local });
}

export async function recoverHostActiveStreams(set: Set, get: Get): Promise<void> {
  const generation = currentAccountScopeGeneration();
  const streams = await invokeCmd(CMD.AGENT_ACTIVE_STREAMS);
  if (!isCurrentAccountScopeGeneration(generation)) return;
  for (const stream of visibleThreadsFirst(streams, get())) {
    await get().loadMessages(stream.thread_id);
  }
  set((state) => {
    if (!isCurrentAccountScopeGeneration(generation)) return {};
    const streamingByThread = { ...state.streamingByThread };
    const statusTextByThread = { ...state.statusTextByThread };
    for (const stream of streams) {
      streamingByThread[stream.thread_id] = {
        streamId: stream.stream_id,
        turnId: stream.assistant_turn_id,
      };
      statusTextByThread[stream.thread_id] =
        stream.status === "cancelling" ? "正在停止…" : "正在处理…";
    }
    return {
      streamingByThread,
      statusTextByThread,
      ...deriveActiveStreamMirror(streamingByThread, state.activeThreadId),
      // 与 threadStatusPatch 同口径：只有正在看的线程才写旧镜像；草稿视图不被后台流覆盖。
      statusText: state.activeThreadId
        ? (statusTextByThread[state.activeThreadId] ?? null)
        : state.statusText,
    };
  });
  await Promise.all(streams.map((stream) => attachStreamListener(stream, set, get)));
  if (!isCurrentAccountScopeGeneration(generation)) return;
  // 接上监听之后再水合：水合合并的是当时的内存，期间到的帧不会丢；不等它，见 streamRecoveryHydrate。
  void hydrateRecoveredThreads(
    streams.map((stream) => stream.thread_id),
    set,
    get,
  );
}
