/**
 * 撤回无回答的一轮（点用户气泡）：界面先行、后台确认。
 *
 * 同步阶段（不等任何 IPC）登记撤回切点，渲染投影随即隐去这一轮及之后；后台再按前端
 * 已知的 stream_id 取消（Host 还没登记这条流时建 tombstone，返回 cancel_pending_registration），
 * 确认停流后排空迟到帧与落盘，最后截断并提交历史边界。任一步失败都撤销隐去、给出提示，
 * 片段在取消确认前从未被删除，因此原样恢复。
 */
import { i18n } from "../../i18n";
import { logger } from "../../platform/log";
import {
  captureAccountScopeToken,
  isCurrentAccountScopeToken,
  type AccountScopeToken,
} from "../../platform/accountScope";
import { useSystemReminderStore } from "../../features/system-reminders/systemReminderStore";
import { discardTurnSummary } from "../../features/desktop-notification/turnSummaryNotifications";
import { noteTurnEnded } from "../../features/desktop-notification/abortedTurns";
import type { ChatSegment } from "../../entities/chat/types";
import { useQueuedMessageStore } from "../queuedMessageStore";
import {
  isTurnWithdrawalPending,
  registerWithdrawalCompletion,
  useTurnWithdrawalStore,
} from "../turnWithdrawalStore";
import { withoutThreadStreaming } from "./streamingState";
import type { ChatGet, ChatSet } from "./actionTypes";
import {
  commitHistoryBoundary,
  confirmThreadCancellation,
  findUserSegment,
  quiesceCancelledStream,
  truncateRenderPage,
} from "./turnHistory";

/** 撤回失败提示：同一对话只保留一条。 */
export const WITHDRAW_FAILED_REMINDER_ID_PREFIX = "turn-withdraw-failed:";
const WITHDRAW_FAILED_REMINDER_MS = 6000;
const WITHDRAW_FAILED_I18N_KEY = "bubble.withdrawFailed";

interface WithdrawalContext {
  tid: string;
  turnId: string;
  /** 撤回发起时前端持有的流；发送时先于 Host 登记就已存在。 */
  streamId: string | undefined;
  scopeToken: AccountScopeToken;
}

function inMemoryUserSegment(get: ChatGet, tid: string, turnId: string): ChatSegment | undefined {
  const state = get();
  return (
    findUserSegment(state.segmentsByThread[tid] || [], turnId) ??
    findUserSegment(state.renderPagesByThread[tid]?.segments ?? [], turnId)
  );
}

async function runWithdrawal(
  set: ChatSet,
  get: ChatGet,
  ctx: WithdrawalContext,
  progress: { cancelled: boolean },
): Promise<string> {
  const { tid, turnId, streamId, scopeToken } = ctx;
  // 刚发送的对话发送前已全量载入，这里直接命中快路径。
  await get().ensureThreadHydrated(tid);
  if (!isCurrentAccountScopeToken(scopeToken)) return "";
  await confirmThreadCancellation(tid, streamId);
  progress.cancelled = true;
  if (streamId) {
    // 这条流随后退役，不会再有收尾帧：在这里记下这一轮是被中止的（手机推送据此不推）。
    noteTurnEnded(tid, true);
    await quiesceCancelledStream(tid, streamId, () => get().segmentsByThread[tid] || []);
  }
  const segments = get().segmentsByThread[tid] || [];
  const userSeg = findUserSegment(segments, turnId);
  if (!userSeg) return "";
  const userSeqNo = userSeg.seqNo;
  const turnIds = new Set<string>([turnId]);
  for (const s of segments) {
    if (s.seqNo >= userSeqNo) turnIds.add(s.turnId);
  }
  const kept = segments.filter((s) => !turnIds.has(s.turnId));
  const currentThread = get().threads.find((thread) => thread.id === tid);
  const { cacheEpoch, boundary } = await commitHistoryBoundary(
    tid,
    kept,
    Math.max(1, currentThread?.cacheEpoch ?? 1),
    "withdraw",
    scopeToken,
  );
  set((s) => ({
    threads: s.threads.map((thread) =>
      thread.id === tid
        ? {
            ...thread,
            cacheEpoch,
            cacheBoundaryPending: boundary,
            structureFingerprint: "",
            historyTrimFingerprint: "",
          }
        : thread,
    ),
    segmentsByThread: { ...s.segmentsByThread, [tid]: kept },
    ...truncateRenderPage(s, tid, (seg) => !turnIds.has(seg.turnId) && seg.seqNo < userSeqNo),
    ...withoutThreadStreaming(s, tid),
  }));
  return userSeg.content || "";
}

function recoverFailedWithdrawal(
  set: ChatSet,
  tid: string,
  cancelled: boolean,
  pausedByUs: boolean,
): void {
  if (cancelled) {
    // 流已确认停止且已退役：不会再有终止帧来解除转圈，这里收掉流式态；队列按"已中止"保持暂停。
    set((s) => withoutThreadStreaming(s, tid));
  } else if (pausedByUs) {
    // 流没停，一切照旧：这一轮结束后队列应像撤回前一样接着发。
    useQueuedMessageStore.getState().setPaused(tid, false);
  }
  useSystemReminderStore.getState().upsert({
    id: `${WITHDRAW_FAILED_REMINDER_ID_PREFIX}${tid}`,
    tone: "warning",
    title: i18n.t(WITHDRAW_FAILED_I18N_KEY, { ns: "chat" }),
    autoDismissMs: WITHDRAW_FAILED_REMINDER_MS,
  });
}

function startWithdrawal(
  set: ChatSet,
  get: ChatGet,
  tid: string,
  turnId: string,
  cutSeqNo: number,
  scopeToken: AccountScopeToken,
): Promise<string> {
  const streamId = get().streamingByThread[tid]?.streamId || undefined;
  const queue = useQueuedMessageStore.getState();
  const pausedByUs = Boolean(streamId) && !queue.pausedByThread[tid];
  // 撤回会中止进行中的一轮；流一结束队列不能紧接着把排队的消息自动发出去。
  if (streamId) queue.setPaused(tid, true);
  useTurnWithdrawalStore.getState().mark(tid, { turnId, cutSeqNo });
  // 这一轮要被撤掉：本轮累计的产物数与挂起的确认提醒一并丢弃，留到中止帧会被补弹。
  discardTurnSummary(tid);
  const progress = { cancelled: false };
  const clearMark = () => useTurnWithdrawalStore.getState().clear(tid);
  const completion = runWithdrawal(set, get, { tid, turnId, streamId, scopeToken }, progress).then(
    (text) => {
      clearMark();
      return text;
    },
    (error: unknown) => {
      clearMark();
      logger.warn("[withdraw] 撤回失败，已恢复这一轮", { threadId: tid, turnId, error });
      recoverFailedWithdrawal(set, tid, progress.cancelled, pausedByUs);
      throw error;
    },
  );
  registerWithdrawalCompletion(tid, completion);
  return completion;
}

/**
 * 撤回 `turnId` 这一轮及之后的全部片段，返回原文。内存里已有该用户片段时，隐去与队列暂停
 * 在调用返回前同步生效；否则先全量载入再定位。同一对话已有撤回在途时直接返回空串。
 * Host 未确认停流或落盘失败时 reject，并已恢复显示、给出提示。
 */
export function withdrawTurnOptimistically(
  set: ChatSet,
  get: ChatGet,
  tid: string,
  turnId: string,
): Promise<string> {
  const scopeToken = captureAccountScopeToken();
  if (!scopeToken || isTurnWithdrawalPending(tid)) return Promise.resolve("");
  const known = inMemoryUserSegment(get, tid, turnId);
  if (known) return startWithdrawal(set, get, tid, turnId, known.seqNo, scopeToken);
  return get()
    .ensureThreadHydrated(tid)
    .then(() => {
      if (!isCurrentAccountScopeToken(scopeToken) || isTurnWithdrawalPending(tid)) return "";
      const userSeg = findUserSegment(get().segmentsByThread[tid] || [], turnId);
      return userSeg ? startWithdrawal(set, get, tid, turnId, userSeg.seqNo, scopeToken) : "";
    });
}
