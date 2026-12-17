/**
 * 错误条「重试」（Q-86）：按原用户消息原地重跑失败的那一轮。
 *
 * 失败轮的用户段在发送时就已落盘（sendActions 先写用户段再开流），sidecar 不存会话历史、
 * 每轮由前端带 history，所以重跑只需要：删掉这一轮留下的回答片段（只有发出后才会有），
 * 再以同一用户段（id 与 turnId 不变）为最后一条重新开流。`sendMessage` 收到
 * `rerunUserSegment` 时不再写用户段，history 也照常排除本轮 user turn，wire 上只有一条
 * 用户消息，库里也只有一条。
 *
 * 只认错误条所属的那一轮（`streamId` 对得上登记）；轮内有已注入的插话、用户段之后
 * 混着别的回合，或这一轮已发出 / 执行过工具（含子代理，不论成败）时不给重试——重跑会把
 * 写文件、跑 shell、发消息等副作用静默再做一遍。只剩文本、思考或空占位的仍可重试。重跑走 `sendMessage`：开流即清错误条、队列 `beginTurn` 清掉
 * 普通暂停，成功收尾接着发队首，再失败按 pausesQueue 重新暂停。
 */
import { isToolSegment } from "../../../entities/chat/toolSegments";
import { isTurnOfStream } from "../../../entities/chat/userSteer";
import { PLAN_CONTEXT_INTENT, PLAN_STATUS } from "../../../entities/chat/planConstants";
import type { ChatSegment } from "../../../entities/chat/types";
import {
  captureAccountScopeToken,
  isCurrentAccountScopeToken,
  type AccountScopeToken,
} from "../../../platform/accountScope";
import { logger } from "../../../platform/log";
import type { ChatErrorNotice, ChatState } from "../../../stores/chatState";
import { useChatStore } from "../../../stores/chatStore";
import {
  commitHistoryBoundary,
  hasVisibleOutputAfterTurn,
  truncateRenderPage,
} from "../../../stores/chatActions/turnHistory";
import { withPluginBindings } from "../../plugin-workspace/agentBindings";
import { rememberedTurnFor, type RetryableTurn } from "./turnRetryRegistry";

type ChatApi = Pick<typeof useChatStore, "getState" | "setState">;

/** 正在重跑的对话：点击到开流之间不接受第二次。 */
const inFlight = new Set<string>();

function rerunUserSegment(
  segments: readonly ChatSegment[],
  turn: RetryableTurn,
): ChatSegment | undefined {
  const userSeg = segments.find(
    (seg) => seg.id === turn.userSegmentId && seg.turnId === turn.userTurnId,
  );
  if (!userSeg || userSeg.role !== "user") return undefined;
  // 用户段之后只能是这一轮自己的回答片段：有插话或别的回合时原地重跑会丢内容；
  // 有工具类片段说明工具已发出或执行过，重跑会重复副作用。
  const trailingIsRerunnable = segments
    .filter((seg) => seg.seqNo > userSeg.seqNo)
    .every(
      (seg) =>
        seg.role !== "user" &&
        !isToolSegment(seg) &&
        isTurnOfStream(seg.turnId, turn.assistantTurnId),
    );
  return trailingIsRerunnable ? userSeg : undefined;
}

/** 这条错误条能否重跑：可以时返回登记的那一轮，否则为 null。 */
export function retryableTurnOf(
  state: Pick<ChatState, "segmentsByThread" | "streamingByThread">,
  threadId: string,
  notice: ChatErrorNotice | undefined,
): RetryableTurn | null {
  if (!notice?.decision.canRetry) return null;
  if (inFlight.has(threadId) || state.streamingByThread[threadId]) return null;
  const turn = rememberedTurnFor(threadId, notice.streamId);
  if (!turn) return null;
  return rerunUserSegment(state.segmentsByThread[threadId] || [], turn) ? turn : null;
}

function withoutNotice(
  notices: ChatState["errorNoticeByThread"],
  threadId: string,
): ChatState["errorNoticeByThread"] {
  return Object.fromEntries(Object.entries(notices ?? {}).filter(([id]) => id !== threadId));
}

/** 删掉失败轮留下的回答片段；有可见输出时与撤回一样先提交历史边界并落盘。 */
async function dropFailedOutput(
  store: ChatApi,
  tid: string,
  turn: RetryableTurn,
  userSeg: ChatSegment,
  scopeToken: AccountScopeToken,
): Promise<void> {
  const state = store.getState();
  const segments = state.segmentsByThread[tid] || [];
  const kept = segments.filter((seg) => seg.seqNo <= userSeg.seqNo);
  const keepPage = (seg: ChatSegment) => seg.seqNo <= userSeg.seqNo;
  if (!hasVisibleOutputAfterTurn(state, tid, turn.userTurnId, false)) {
    if (kept.length === segments.length) return;
    // 只剩空占位：随后的 sendMessage 立即整份落盘，删除一并写库。
    store.setState((s) => ({
      segmentsByThread: { ...s.segmentsByThread, [tid]: kept },
      ...truncateRenderPage(s, tid, keepPage),
    }));
    return;
  }
  const thread = state.threads.find((item) => item.id === tid);
  const { cacheEpoch, boundary } = await commitHistoryBoundary(
    tid,
    kept,
    Math.max(1, thread?.cacheEpoch ?? 1),
    "withdraw",
    scopeToken,
  );
  store.setState((s) => ({
    threads: s.threads.map((item) =>
      item.id === tid
        ? {
            ...item,
            cacheEpoch,
            cacheBoundaryPending: boundary,
            structureFingerprint: "",
            historyTrimFingerprint: "",
          }
        : item,
    ),
    segmentsByThread: { ...s.segmentsByThread, [tid]: kept },
    ...truncateRenderPage(s, tid, keepPage),
  }));
}

/**
 * 点「重试」：清掉错误条，按原用户段重跑本轮。返回是否已发起重跑；不能重跑（登记不在、
 * 正在重跑、用户段已不在、轮内执行过工具等）时返回 false，中途失败恢复原错误条。
 */
export async function retryFailedTurn(
  threadId: string,
  store: ChatApi = useChatStore,
): Promise<boolean> {
  const notice = store.getState().errorNoticeByThread?.[threadId];
  if (!notice || !retryableTurnOf(store.getState(), threadId, notice)) return false;
  const scopeToken = captureAccountScopeToken();
  if (!scopeToken) return false;
  inFlight.add(threadId);
  store.setState((s) => ({ errorNoticeByThread: withoutNotice(s.errorNoticeByThread, threadId) }));
  try {
    await store.getState().ensureThreadHydrated(threadId);
    if (!isCurrentAccountScopeToken(scopeToken)) return false;
    const state = store.getState();
    const turn = rememberedTurnFor(threadId, notice.streamId);
    const userSeg = turn && rerunUserSegment(state.segmentsByThread[threadId] || [], turn);
    if (!turn || !userSeg || state.streamingByThread[threadId]) {
      throw new Error("失败轮已不可重跑");
    }
    await dropFailedOutput(store, threadId, turn, userSeg, scopeToken);
    if (!isCurrentAccountScopeToken(scopeToken)) return false;
    const plan = turn.options.planContext;
    // 与「执行方案」一致：出错时方案卡已回退待确认，重跑前重新置为执行中。
    if (plan && plan.intent !== PLAN_CONTEXT_INTENT.REVISE) {
      store.getState().updatePlanStatus(plan.plan_id, PLAN_STATUS.EXECUTING, threadId);
    }
    store.getState().sendMessage(
      withPluginBindings({
        ...turn.options,
        threadId,
        rerunUserSegment: { id: userSeg.id, turnId: userSeg.turnId },
      }),
    );
    return true;
  } catch (error) {
    logger.warn("[chat] 错误条重试未能发起，已恢复错误条", { threadId, error });
    store.setState((s) =>
      s.errorNoticeByThread?.[threadId] || s.streamingByThread[threadId]
        ? {}
        : { errorNoticeByThread: { ...s.errorNoticeByThread, [threadId]: notice } },
    );
    return false;
  } finally {
    inFlight.delete(threadId);
  }
}

export function resetTurnRetryForTests(): void {
  inFlight.clear();
}
