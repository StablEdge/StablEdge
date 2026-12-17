/**
 * P7-2 抽出：SSE done / error 收尾。
 *
 * 错误事件只写按 thread 隔离的瞬时 notice，不进入 segment/history，避免下一轮
 * prompt 把上游错误原样传回模型。已有部分正文保留，空 assistant 占位移除。
 * 收尾后仍保存正常 segments；notice 由 Composer 上方的会话外提示消费。
 *
 * 例外：`USAGE_ACCOUNTING_UNAVAILABLE` 只表示计费未同步落账，回答内容完整，按"完成 +
 * 结算待确认"处理，不写错误条、不阻塞后续发送。
 *
 * 例外：sidecar 申请租约时 refresh 会话已被服务端判死（`CREDENTIAL_SESSION_INVALID` + `code=4219/4220`）或其
 * 登出进行中：不写错误条、不标中断，登出交给 `features/auth/credentialSessionLogout`（只做一次）。
 */
import { SSE_REASON_ABORTED, SSE_REASON_FIELD, SSE_TYPE_ERROR } from "../../platform/events";
import { HARNESS_STOP_KIND } from "../../entities/chat/types";
import type { ChatState } from "../chatState";
import type { StreamContext } from "./streamSegments";
import { withoutThreadStreaming } from "../chatActions/streamingState";
import { visibleChatThreadIds } from "../chatActions/chatGroupActions";
import { withThreadNotice } from "../chatActions/threadAttention";
import { threadStatusPatch } from "./streamStatus";
import { getSegmentPlan, planToHistoryText } from "../planHelpers";
import {
  createDabErrorDetail,
  DAB_ERROR_CODE,
  decideDabError,
  parseDabSseError,
} from "../../entities/errors";
import { parseQuotaSnapshot } from "../../entities/quota/desktopEntitlement";
import { createChatErrorNotice, NO_STREAM_ID } from "../../features/chat/errors/errorNoticeFactory";
import { TEAM_AUTH } from "../../flavor/teamAuth";
import { logger } from "../../platform/log";
import { useEnterpriseEntitlementStore } from "../enterpriseEntitlementStore";
import { useModelStore } from "../modelStore";
import { notifyFocusReply, notifyStreamCompleted } from "./streamNotifications";
import { useFocusStore } from "../../features/focus/focusStore";
import { relayFocusReply } from "../../features/focus/focusRemotePush";
import { TEAM_SKILLS } from "../../flavor/teamSkills";
import {
  cancelTurnCompletion,
  deferTurnCompletion,
} from "../../features/background-subagents/turnCompletionNotice";
import {
  awaitTurnSummary,
  flushTurnSummary,
  hasHeldConfirmations,
  settleInterruptedTurn,
} from "../../features/desktop-notification/turnSummaryNotifications";
import { turnTodosAllCompleted } from "../../features/desktop-notification/turnSummaryTitle";
import { noteTurnEnded } from "../../features/desktop-notification/abortedTurns";
import { keepPendingCompactionAfterTurn } from "./streamBackgroundCompact";
import { settlePlanExecution } from "./streamPlanSettle";
import { isTurnOfStream } from "../../entities/chat/userSteer";
import { turnFinalReplyText, turnSegmentsOf } from "../../entities/chat/finalReply";
import { settleUnconsumedSteers } from "../../features/chat/queue/queueSteerSettle";
import { settleMidRoundDeliveries } from "./streamMidRoundReconcile";
import { settleStreamTurnSegments } from "./turnInterruptSettle";
import { isScheduledTaskTurn } from "../../features/thread-schedule/inbox/scheduledTurn";
import {
  markLastFailoverFailed,
  summarizeTurnFailover,
} from "../../features/chat/model-failover/turnFailoverSummary";

export function handleStreamEnd(evt: Record<string, unknown>, ctx: StreamContext) {
  const { threadId: tid } = ctx;
  const assistantTurnId = ctx.rootAssistantTurnId ?? ctx.assistantTurnId;
  // 旧流的终结帧可能晚于同 thread 的新流抵达。只允许当前权威 stream 清理
  // streaming 状态，避免旧 done/error 把新流从 UI 中擦掉。
  if (ctx.streamId && ctx.get().streamingByThread[tid]?.streamId !== ctx.streamId) return;
  settleUnconsumedSteers(ctx, evt);
  settleMidRoundDeliveries(evt, ctx); // 送达帧丢了：按收尾帧清单补写，随下方整轮保存
  const evtType = (evt.type as string) || "";
  const endedAt = Date.now();
  const errorDetail =
    evtType === SSE_TYPE_ERROR
      ? (parseDabSseError(evt) ??
        createDabErrorDetail("", "stream failed", {
          retryable: false,
          attemptId: typeof evt.attempt_id === "string" ? evt.attempt_id : null,
        }))
      : null;
  const errorCode = errorDetail?.code ?? "";
  const errorDecision = errorDetail ? decideDabError(errorDetail) : null;
  // 用量记账不可用：模型回答已经完整送达，只是 DAB 没能把用量同步落到 UB（已持久化
  // outbox，后台补投）。这不是本轮失败——不写红色错误条、不阻塞下一轮；结算状态交给
  // entitlement store 的异步确认与 Composer 上方的非阻塞提示。
  const accountingOnly = errorCode === DAB_ERROR_CODE.USAGE_ACCOUNTING_UNAVAILABLE;
  // refresh 会话已失效：本轮静默收尾（不出卡、不标中断），登出只发起一次。
  const deadSession =
    errorDetail !== null &&
    TEAM_AUTH.takeOverCredentialError(errorDetail, TEAM_AUTH.deadSessionSource.STREAM);
  const showsErrorNotice = Boolean(errorDetail) && !accountingOnly && !deadSession;
  const turnSucceeded =
    (!errorDetail || accountingOnly) && evt[SSE_REASON_FIELD] !== SSE_REASON_ABORTED;
  // 记下这一轮是不是被中止的：手机推送拿不到收尾帧，据此跳过被中止的一轮。
  noteTurnEnded(tid, evt[SSE_REASON_FIELD] === SSE_REASON_ABORTED);
  const quota = errorDetail?.quota ?? parseQuotaSnapshot(evt.quota);
  if (accountingOnly) {
    useEnterpriseEntitlementStore
      .getState()
      .markAccountingPending(errorDetail?.settlementEventUuid ?? null);
  } else if (errorCode === DAB_ERROR_CODE.ENTITLEMENT_UNAVAILABLE) {
    // 上游（DAB → UB 准入）在请求入口 fail-closed。客户端不再预先拦截，所以这里是
    // 唯一能观察到"上游是否真的阻塞了请求"的位置；带上结算挂起状态方便排查是否与
    // 计费链路故障同源。该错误按普通可重试错误展示，不写入 entitlement store。
    logger.warn("[entitlement] upstream refused inference: ENTITLEMENT_UNAVAILABLE", {
      threadId: tid,
      accountingPending: useEnterpriseEntitlementStore.getState().accountingPending,
      attemptId: errorDetail?.attemptId ?? null,
    });
  } else if (errorCode === DAB_ERROR_CODE.QUOTA_EXHAUSTED) {
    useEnterpriseEntitlementStore.getState().markQuotaExhausted(quota);
  } else if (quota) {
    useEnterpriseEntitlementStore.getState().applyQuota(quota);
  }
  const failover = summarizeTurnFailover(ctx.get().segmentsByThread[tid] || [], assistantTurnId);
  // 这一轮遇到过模型不可用（哪怕切换后成功了）：目录多半已变，顺带刷新一次。
  if (errorDecision?.refreshModels || failover.hadModelUnavailable) {
    void useModelStore.getState().loadModels();
  }
  // 旧版 DAB 的「Skill 已下线」整轮失败：同步一次目录、错误条换成「请重试」，不自动重发。
  const withdrawnTextKey = errorDetail ? TEAM_SKILLS.settleLegacySkillWithdrawn(evt) : undefined;
  // DAB done 帧的版本号提示（统一字段 `revisions`，兼容旧字段 `skill_catalog_revision`）交给
  // 宿主统一同步判断是否需要拉取；unified 模式下 error 终止帧也可能带 `revisions`。
  if (evt.revisions !== undefined) {
    TEAM_SKILLS.noteCatalogRevisionHint(
      errorDetail ? undefined : evt.skill_catalog_revision,
      evt.revisions,
    );
  } else if (!errorDetail) {
    TEAM_SKILLS.noteCatalogRevisionHint(evt.skill_catalog_revision);
  }
  // Complex 计划没做完就停下：出错 / 用户停止算「中断」，正常 done（如 Executor 回复用户后
  // 结束本轮）只是「暂停」等用户回复。只差记账同步的 error 回答完整，同样算暂停。
  const stopKind =
    (errorDetail && !accountingOnly) || evt[SSE_REASON_FIELD] === SSE_REASON_ABORTED
      ? HARNESS_STOP_KIND.INTERRUPTED
      : HARNESS_STOP_KIND.PAUSED;

  ctx.set((s: ChatState) => {
    const current = s.segmentsByThread[tid] || [];
    const visible = visibleChatThreadIds(s).includes(tid);
    const completedUnreadThreadIds = withThreadNotice(s.completedUnreadThreadIds, tid, visible);
    // 意外中断只认 error 终止帧（含宿主断流 / 看门狗合成帧）；用户停止是 aborted done，不算。
    const interruptedThreadIds = showsErrorNotice
      ? withThreadNotice(s.interruptedThreadIds ?? [], tid, visible)
      : s.interruptedThreadIds;

    const planned = settlePlanExecution(current, assistantTurnId, turnSucceeded)
      .filter((segment) => {
        if (!errorDetail) return true;
        return !(
          isTurnOfStream(segment.turnId, assistantTurnId) &&
          segment.segType === "assistant_final" &&
          !segment.content.trim()
        );
      })
      .map((segment) => {
        if (segment.segType === "plan") {
          const plan = getSegmentPlan(segment);
          if (plan?.harnessResume?.resumable) {
            const nextPlan = {
              ...plan,
              harnessResume: { ...plan.harnessResume, interrupted: true, stopKind },
            };
            return {
              ...segment,
              content: planToHistoryText(nextPlan),
              metadata: { ...(segment.metadata || {}), plan: nextPlan },
            };
          }
        }
        return segment;
      });
    // 本轮收尾（见 turnInterruptSettle）：没跑完（用户停止 / 出错）时没有结果的工具调用打取消标记，
    // 残留的 running 压缩段无论怎么结束都转「已中断」。
    const ended = settleStreamTurnSegments(planned, assistantTurnId, endedAt, !turnSucceeded);
    // 以错误结束：最后一次切过去的模型也没成功，切换提示改口。
    const settled = showsErrorNotice ? markLastFailoverFailed(ended, assistantTurnId) : ended;
    const errorNoticeByThread = { ...s.errorNoticeByThread };
    if (showsErrorNotice && errorDetail) {
      errorNoticeByThread[tid] = createChatErrorNotice({
        threadId: tid,
        detail: errorDetail,
        streamId: ctx.streamId ?? NO_STREAM_ID,
        createdAt: endedAt,
        textKey: withdrawnTextKey,
        failover,
      });
    } else {
      delete errorNoticeByThread[tid];
    }

    return {
      errorNoticeByThread,
      segmentsByThread: {
        ...s.segmentsByThread,
        [tid]: settled,
      },
      // 仅清除本 thread 的在途流态（多流并行：不影响其它 thread）。
      ...withoutThreadStreaming(s, tid),
      ...threadStatusPatch(s, tid, null),
      completedUnreadThreadIds,
      interruptedThreadIds,
    };
  });
  const finalSegments = ctx.get().segmentsByThread[tid] || [];
  // 还在的后台压缩已移交轮后送达（非阻断式上下文压缩设计 §5.2）：留着暂存等轮询认领。
  keepPendingCompactionAfterTurn(tid, finalSegments);
  ctx.scheduleSave(tid, finalSegments);
  // 出错（含断流看门狗合成的 error 帧）与用户中止都不报产物数；挂起的方案确认提醒各自补弹。
  // 出错时上一轮还开着的晚到产物窗口先立即发出，不随关窗丢掉（中止时作废，见下）。
  if (errorDetail && !accountingOnly) {
    flushTurnSummary(tid);
    settleInterruptedTurn(tid);
    return;
  }
  // 用户中止的一轮（sidecar 的 aborted done 或宿主兜底合成帧）不是「完成」，不提醒；
  // 之前轮次挂着的完成通知一并作废——用户刚亲手停下，不需要再被告知。
  if (evt[SSE_REASON_FIELD] === SSE_REASON_ABORTED) {
    cancelTurnCompletion(tid);
    settleInterruptedTurn(tid);
    return;
  }
  const turnKey = ctx.streamId || assistantTurnId;
  const turnSegments = turnSegmentsOf(finalSegments, assistantTurnId);
  // 专注通知与远程转发只带本轮结论，不带工具调用前的进度话（规则见 entities/chat/finalReply）。
  const reply = turnFinalReplyText(turnSegments);
  // 没有待确认时点击通知滚到本轮最后一段回复。
  const anchorId = turnSegments
    .filter((s) => s.segType === "assistant_final" && s.content.trim())
    .at(-1)?.id;
  // 本轮写过待办清单且此刻每一项都已完成，通知标题才写「任务完成」，否则只写「已回复」。
  const todosCompleted = turnTodosAllCompleted(finalSegments, assistantTurnId);
  // 通知标题写对话名、正文写回复第一行，分得清是哪个对话答完了（用户 12-09 定乙）。
  // 部分测试替身的状态里没有对话列表，按取不到对话名处理。
  const threadName = ctx.get().threads?.find((thread) => thread.id === tid)?.title;
  const context = { threadName, reply };
  // 定时轮的结束通知只由「对话定时」收件箱在运行记录进入终态时发（专注通知也不发，免得重复）；
  // 专注会话的远程转发是功能不是通知，照常。上一轮还开着的晚到窗口先发出，再结算：本轮不报
  // 产物数、不登记完成通知，挂起的待确认各自补弹，不留状态。
  if (isScheduledTaskTurn(finalSegments, assistantTurnId)) {
    if (useFocusStore.getState().sessionByThread[tid]) {
      relayFocusReply(tid, reply);
    }
    flushTurnSummary(tid);
    settleInterruptedTurn(tid);
  } else if (useFocusStore.getState().sessionByThread[tid]) {
    notifyFocusReply(tid, reply, turnKey, anchorId, threadName);
    relayFocusReply(tid, reply);
  } else if (hasHeldConfirmations(tid)) {
    // 有等用户确认的事：不等后台子代理空闲，立即合成发出（顺带作废更早挂起的完成通知）。
    cancelTurnCompletion(tid);
    notifyStreamCompleted(tid, turnKey, anchorId, todosCompleted, context);
  } else {
    // 等后台空闲期间到的产物照常计入本轮；真正发出前还会再开晚到产物窗口。
    awaitTurnSummary(tid);
    deferTurnCompletion(tid, () =>
      notifyStreamCompleted(tid, turnKey, anchorId, todosCompleted, context),
    );
  }
}
