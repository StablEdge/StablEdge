/**
 * 排队消息 ↑ 的「静默插话」：主对话生成中点 ↑，不打断当前生成，把这条消息投给 sidecar，
 * 主图下一次从工具回到思考前把它作为用户消息注入。
 *
 * - 投递成功：排队项标为「插话中」留在队列里，等 `user_steer_applied` 移除；
 * - sidecar 说流已结束 / 收件箱满 / 投递失败：立即还原，轮末照常按普通排队消息发；
 * - sidecar 说已注入过（重复点击、断流竞态）：以它为准补写插话段，不再重发；
 * - 流结束仍未确认：`queueSteerSettle` 对账（done 帧带未取走列表，其余先 probe 再还原）。
 *
 * 只作用于主对话前台流：子代理线程、办公室（团队）对话、任务档、带附件或结构化引用
 * 的消息、超长正文都走原来的「停止并发送」。
 */
import { useCallback, useEffect, useRef } from "react";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { logger } from "../../../platform/log";
import { isSubagentThreadId } from "../../../entities/chat/workerTypes";
import { UI_MODE_TASK } from "../../../entities/chat/modeTiers";
import {
  parseAppliedUserSteer,
  USER_STEER_MAX_CHARS,
  USER_STEER_OUTCOME,
} from "../../../entities/chat/userSteer";
import { useChatStore } from "../../../stores/chatStore";
import { scheduleSave } from "../../../stores/chatPersistence";
import { useQueuedMessageStore, type QueuedMessage } from "../../../stores/queuedMessageStore";
import { OFFICE_THREAD_PREFIX } from "../../agent-team/constants";
import {
  reconcileSteers,
  trackSteerPost,
  writeLateSteer,
  type SteerSettleDeps,
} from "./queueSteerSettle";

function settleDeps(threadId: string): SteerSettleDeps {
  return {
    threadId,
    get: useChatStore.getState,
    set: useChatStore.setState,
    scheduleSave,
  };
}

/** 这条对话的在途流能不能接插话（与 sidecar `steer_accepted` 同口径，前端先挡一道）。 */
export function canSteerThread(threadId: string | null): boolean {
  if (!threadId || isSubagentThreadId(threadId) || threadId.startsWith(OFFICE_THREAD_PREFIX)) {
    return false;
  }
  const chat = useChatStore.getState();
  if (!chat.streamingByThread[threadId]) return false;
  return chat.modeByThread[threadId] !== UI_MODE_TASK;
}

/** 插话只送纯文本：附件、结构化引用、计划上下文、提及等要走完整发送管线，只能轮末发。 */
export function canSteerMessage(item: QueuedMessage): boolean {
  const { content, imageAttachments, codeReferences, officeReferences, planContext } = item.options;
  if (!content.trim() || content.length > USER_STEER_MAX_CHARS) return false;
  if (imageAttachments?.length || codeReferences?.length || officeReferences?.length) return false;
  if (planContext || item.options.mentionUsers?.length || item.options.systemOrigin) return false;
  return !item.options.team && !item.options.peerMessages?.length;
}

function readOutcome(result: unknown): string {
  if (!result || typeof result !== "object") return "";
  const outcome = (result as { outcome?: unknown }).outcome;
  return typeof outcome === "string" ? outcome : "";
}

/**
 * @param afterSettle 流结束后 probe 对账落定时调用：有插话被还原成普通排队项的话，
 *   轮末调度当时还看不到它（仍在「插话中」），由调用方在对话空闲时补发。
 */
export function useQueueSteer(
  threadId: string | null,
  isStreaming: boolean,
  afterSettle: (restored: boolean) => void,
) {
  const wasStreamingRef = useRef(isStreaming);
  const afterSettleRef = useRef(afterSettle);
  afterSettleRef.current = afterSettle;

  // 「流式 → 空闲」再对账一次：停止 / 撤回走的收尾不一定经过 done 帧处理。
  useEffect(() => {
    const wasStreaming = wasStreamingRef.current;
    wasStreamingRef.current = isStreaming;
    if (!threadId || !wasStreaming || isStreaming) return;
    const before = Object.keys(useQueuedMessageStore.getState().steeringByThread[threadId] ?? {});
    if (before.length === 0) return;
    void reconcileSteers(settleDeps(threadId)).then(() => {
      const queue = useQueuedMessageStore.getState().queueByThread[threadId] ?? [];
      afterSettleRef.current(before.some((id) => queue.some((item) => item.id === id)));
    });
  }, [isStreaming, threadId]);

  /** 投一条插话；返回 false 表示这条不能插话（调用方改走停止并发送）。 */
  const steer = useCallback(
    (id: string): boolean => {
      if (!threadId || !canSteerThread(threadId)) return false;
      const queue = useQueuedMessageStore.getState();
      const item = (queue.queueByThread[threadId] ?? []).find((entry) => entry.id === id);
      if (!item || !canSteerMessage(item)) return false;
      if (queue.steeringByThread[threadId]?.[id]) return true;
      queue.setSteering(threadId, id, true);
      const post = invokeCmd(CMD.AGENT_THREAD_STEER, {
        threadId,
        steerId: id,
        text: item.options.content,
      });
      void trackSteerPost(threadId, id, post)
        .then((result) => {
          const outcome = readOutcome(result);
          if (outcome === USER_STEER_OUTCOME.ACCEPTED) return;
          const applied = parseAppliedUserSteer(result);
          if (outcome === USER_STEER_OUTCOME.ALREADY_APPLIED && applied) {
            writeLateSteer(settleDeps(threadId), applied);
            return;
          }
          useQueuedMessageStore.getState().setSteering(threadId, id, false);
        })
        .catch((error: unknown) => {
          logger.warn("[queue] steer failed, keeping message queued", { threadId, error });
          useQueuedMessageStore.getState().setSteering(threadId, id, false);
        });
      return true;
    },
    [threadId],
  );

  return { steer };
}
