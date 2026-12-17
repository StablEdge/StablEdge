import { useCallback, useEffect, useRef } from "react";
import type { SendMessageOptions } from "../../../entities/chat/segmentTypes";
import { useChatStore } from "../../../stores/chatStore";
import {
  nextAutoSendable,
  useQueuedMessageStore,
  type QueuedSendOptions,
} from "../../../stores/queuedMessageStore";
import { dispatchQueued, threadIdle } from "./queueDispatch";
import { useQueueSteer } from "./useQueueSteer";

/**
 * 预发送队列的调度：一轮正常结束时发出队首一条；那一条开始后再结束，才轮到下一条。
 *
 * 只看"流式 → 空闲"这一跳：挂载时本来就空闲的对话不会被自动补发。中止让队列停住（由
 * `stopStreaming` 置位）；出错时按错误条的 `decision.pausesQueue` 决定——可自愈的错误照常接着发，
 * 鉴权 / 额度 / 未知等停住，用户在面板上手动发。
 */
export function useQueuedMessages({
  threadId,
  blocked,
  sendMessage,
}: {
  threadId: string | null;
  blocked: boolean;
  sendMessage: (options: SendMessageOptions) => void;
}) {
  // 直接看本对话的真实流式状态，不能用视图按 active 门控的那份：切到别的标签时它会假装一轮
  // 结束，队首被提前取出、发送又因「已有在途流」被拒，消息就丢了；后台标签一轮真结束时也要接着发。
  const isStreaming = useChatStore((state) =>
    threadId ? Boolean(state.streamingByThread[threadId]) : false,
  );
  const wasStreamingRef = useRef(isStreaming);
  // 强制发送：已请求中止当前流，等它真正结束（流式 → 空闲）再发这一条。
  const forcedIdRef = useRef<string | null>(null);
  const errorPausesQueue = useChatStore((state) =>
    threadId ? Boolean(state.errorNoticeByThread[threadId]?.decision.pausesQueue) : false,
  );
  const stopStreaming = useChatStore((state) => state.stopStreaming);
  // 出队发送要先问 Host（异步），重试时闸门得读当时的值。
  const blockedRef = useRef(blocked);
  blockedRef.current = blocked;
  const sendRef = useRef(sendMessage);
  sendRef.current = sendMessage;
  const editingId = useQueuedMessageStore((state) =>
    threadId ? state.editingByThread[threadId] : undefined,
  );
  // 轮末本该发出一条，却因为队首正在编辑而按住：编辑结束时要补上这一发。
  const heldByEditRef = useRef(false);

  useEffect(() => {
    forcedIdRef.current = null;
    heldByEditRef.current = false;
  }, [threadId]);

  /** 按 Host 判忙后发出一条；`honorPause` 为 false 时是用户点名要发的，不受暂停影响。 */
  const dispatch = useCallback((tid: string, itemId: string | undefined, honorPause: boolean) => {
    void dispatchQueued({
      threadId: tid,
      itemId,
      sendMessage: (options) => sendRef.current(options),
      canSend: () =>
        !blockedRef.current &&
        threadIdle(tid) &&
        !(honorPause && useQueuedMessageStore.getState().pausedByThread[tid]),
    });
  }, []);

  /**
   * 仅在空闲、未暂停时经 Host 判忙发出下一条可自动发送的；被正在编辑的那条挡住就记下来，
   * 等编辑结束再发。出队时 `take` 仍按 `nextAutoSendable` 取，判忙期间开始的编辑同样挡得住。
   */
  const sendHeadIfIdle = useCallback(
    (tid: string) => {
      const queue = useQueuedMessageStore.getState();
      if (blockedRef.current || queue.pausedByThread[tid] || !threadIdle(tid)) return;
      heldByEditRef.current = !nextAutoSendable(queue, tid) && Boolean(queue.editingByThread[tid]);
      if (!heldByEditRef.current && queue.queueByThread[tid]?.length) {
        dispatch(tid, undefined, true);
      }
    },
    [dispatch],
  );

  // 插话对账落定后，被还原的那条若赶不上轮末调度，就在仍空闲、未暂停时补发队首
  // （同样经 Host 判忙出队，避免撞上仍在收尾的活动流）。
  const { steer } = useQueueSteer(threadId, isStreaming, (restored) => {
    if (restored && threadId) sendHeadIfIdle(threadId);
  });

  // 编辑结束（保存 / 取消 / 编辑框卸载）：轮末那一发曾被按住就立即补发队首。
  useEffect(() => {
    if (editingId || !threadId || !heldByEditRef.current) return;
    heldByEditRef.current = false;
    sendHeadIfIdle(threadId);
    // 只由编辑状态跳变驱动；闸门 / 暂停在跳变那一刻读当前值即可。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingId, threadId]);

  useEffect(() => {
    const wasStreaming = wasStreamingRef.current;
    wasStreamingRef.current = isStreaming;
    if (!threadId) return;
    const queue = useQueuedMessageStore.getState();
    if (isStreaming) {
      heldByEditRef.current = false;
      if (!wasStreaming) queue.beginTurn(threadId);
      return;
    }
    if (!wasStreaming) return;
    const forcedId = forcedIdRef.current;
    forcedIdRef.current = null;
    if (forcedId) {
      // 中止本身会让队列停住；强制发送是用户明确要发这一条，不受暂停与中止报错影响。
      const exists = queue.queueByThread[threadId]?.some((item) => item.id === forcedId);
      if (exists && !blocked && threadIdle(threadId)) {
        dispatch(threadId, forcedId, false);
        return;
      }
    }
    if (errorPausesQueue) {
      queue.setPaused(threadId, true);
      return;
    }
    sendHeadIfIdle(threadId);
    // 只由流式状态的跳变驱动；错误 / 闸门在跳变那一刻读当前值即可。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isStreaming, threadId]);

  /**
   * 排进预发送队列。`steerNow`（输入框 Ctrl/⌘+Enter）：入队后立即对这条静默插话；不能插话的
   * （带附件 / 引用、超长、任务档、子代理 / 办公室对话）留在队列里按普通排队，不打断当前生成。
   */
  const enqueue = useCallback(
    (options: QueuedSendOptions, steerNow = false) => {
      if (!threadId) return;
      const queue = useQueuedMessageStore.getState();
      queue.enqueue(threadId, options);
      if (!steerNow || blockedRef.current) return;
      const items = useQueuedMessageStore.getState().queueByThread[threadId] ?? [];
      const added = items[items.length - 1];
      if (added) steer(added.id);
    },
    [steer, threadId],
  );

  const sendNow = useCallback(
    (id: string) => {
      if (!threadId || isStreaming || blocked || !threadIdle(threadId)) return;
      dispatch(threadId, id, false);
    },
    [blocked, dispatch, isStreaming, threadId],
  );

  /** 「继续」：空闲时发出下一条可自动发送的；队首正在编辑就等编辑结束再发。 */
  const sendNext = useCallback(() => {
    if (threadId && !isStreaming) sendHeadIfIdle(threadId);
  }, [isStreaming, sendHeadIfIdle, threadId]);

  /** 停止当前进度并发出这一条；空闲时等同 `sendNow`。 */
  const forceSend = useCallback(
    (id: string) => {
      if (!threadId || blocked) return;
      if (!isStreaming) {
        sendNow(id);
        return;
      }
      forcedIdRef.current = id;
      stopStreaming(threadId, "user_insert");
    },
    [blocked, isStreaming, sendNow, stopStreaming, threadId],
  );

  /** ↑ 的默认动作：生成中能插话就静默插话，不能就停止并发送；空闲时等同直接发送。 */
  const steerOrSend = useCallback(
    (id: string) => {
      if (blocked || (isStreaming && steer(id))) return;
      forceSend(id);
    },
    [blocked, forceSend, isStreaming, steer],
  );

  return {
    enqueue,
    sendNow,
    sendNext,
    forceSend,
    steerOrSend,
    canSendNow: !isStreaming && !blocked,
    canForceSend: isStreaming && !blocked,
  };
}

export type QueuedMessagesControls = ReturnType<typeof useQueuedMessages>;
