/**
 * 把一轮交给发送链路（`chatStore.sendMessage`），等到确定结局为止：
 *
 * - 受理：宿主已登记本轮流槽（`onUserSegmentSaved`，用户段此前已写入并发起落盘），带回
 *   这时 `streamingByThread[threadId]` 里的 stream id；
 * - 被拒：`onRejected`。原因为 `THREAD_STREAM_ACTIVE` 时是「对话忙」，调用方排队重试；
 * - 超时：等满 {@link PLUGIN_AGENT_LITE_ACCEPT_TIMEOUT_MS} 仍没结局，若宿主上能查到本轮的流
 *   就按受理处理，否则按被拒（`accept_timeout`），并让推迟中的发送不再发出（`isAbandoned`）。
 *
 * 做法与来信投递（`peer-inbox/deliveryLoop.sendSystemTurn`）一致。
 */
import { SEND_REJECT_REASON } from "../../entities/chat/segmentTypes";
import type { SendMessageOptions } from "../../entities/chat/types";
import { logger } from "../../platform/log";
import { PLUGIN_AGENT_LITE_ACCEPT_TIMEOUT_MS, PLUGIN_AGENT_LITE_REJECT_REASON } from "./constants";
import { liteHost } from "./liteHost";

export type TurnDispatchOutcome =
  | { accepted: true; streamId?: string }
  | { accepted: false; busy: boolean; reason: string; hostErrorCode?: string };

/** 交给发送链路的一轮；结局回调与目标对话由本模块填。 */
export type DispatchedTurn = Omit<
  SendMessageOptions,
  "threadId" | "onUserSegmentSaved" | "onRejected" | "isAbandoned"
>;

function notAccepted(reason: string): TurnDispatchOutcome {
  return { accepted: false, busy: false, reason };
}

/**
 * `onStreamSeen`：第一次拿到本轮 stream id 时调一次（早于受理：本流首帧也可能就是受理确认点，
 * 事件线要从首帧起观察）。
 */
export function dispatchTurn(
  threadId: string,
  turn: DispatchedTurn,
  onStreamSeen?: (streamId: string) => void,
): Promise<TurnDispatchOutcome> {
  return new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    // 发送前对话空闲（调用方已核过）：发送后第一条写进 streamingByThread 的就是本轮。
    let streamId: string | undefined;
    const noteStream = (seen: string | undefined) => {
      if (streamId || !seen) return;
      streamId = seen;
      onStreamSeen?.(seen);
    };
    const stopWatching = liteHost.subscribeChat((state) => {
      noteStream(state.streamingByThread[threadId]?.streamId || undefined);
    });
    const settle = (outcome: TurnDispatchOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stopWatching();
      resolve(outcome);
    };
    const accept = () => {
      noteStream(liteHost.chat().streamingByThread[threadId]?.streamId || undefined);
      settle({ accepted: true, ...(streamId ? { streamId } : {}) });
    };
    const settleTimedOut = async () => {
      timedOut = true;
      const running = streamId ? await liteHost.hostStreamRunning(streamId) : false;
      if (running) {
        settle({ accepted: true, streamId });
        return;
      }
      settle(notAccepted(PLUGIN_AGENT_LITE_REJECT_REASON.ACCEPT_TIMEOUT));
    };
    const sendFailed = (error: unknown) => {
      logger.warn(`[plugin-agent-lite] 发送异常 thread=${threadId}:`, error);
      settle(notAccepted(PLUGIN_AGENT_LITE_REJECT_REASON.SEND_REJECTED));
    };
    const timer = setTimeout(() => void settleTimedOut(), PLUGIN_AGENT_LITE_ACCEPT_TIMEOUT_MS);
    try {
      void Promise.resolve(
        liteHost.chat().sendMessage({
          ...turn,
          threadId,
          onUserSegmentSaved: accept,
          onRejected: (reason, errorCode) =>
            settle({
              accepted: false,
              busy: reason === SEND_REJECT_REASON.THREAD_STREAM_ACTIVE,
              reason: reason ?? PLUGIN_AGENT_LITE_REJECT_REASON.SEND_REJECTED,
              ...(errorCode ? { hostErrorCode: errorCode } : {}),
            }),
          isAbandoned: () => settled || timedOut,
        }),
      ).catch(sendFailed);
    } catch (error: unknown) {
      sendFailed(error);
    }
  });
}
