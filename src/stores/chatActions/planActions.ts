/**
 * P7-2 抽出：Chat store 的方案 / 分支 / 撤回类动作。
 *
 * 包含：执行方案、更新方案状态、检测可见 AI 输出、撤
 * 回当前 turn、按指定 turn 重发新内容。所有动作都依赖会话当前 segments
 * 与发送链路（`sendMessage`）。
 */
import { invokeCmd } from "../../platform/invoke";
import { CMD } from "../../platform/commands";
import { logger } from "../../platform/log";
import { tChat } from "../../i18n/t";
import { PLAN_EXECUTE_FALLBACK_REQUEST, PLAN_STATUS } from "../../entities/chat/planConstants";
import type { ChatState } from "../chatState";
import { getSegmentPlan, planToHistoryText } from "../planHelpers";
import { sortSegments } from "../renderTurns";
import { withoutThreadStreaming } from "./streamingState";
import { isAuthorizedModelKey, resolveThreadModelKey, useModelStore } from "../modelStore";
import {
  captureAccountScopeToken,
  isCurrentAccountScopeToken,
  type AccountScopeToken,
} from "../../platform/accountScope";
import { useSystemReminderStore } from "../../features/system-reminders/systemReminderStore";
import {
  commitHistoryBoundary,
  confirmThreadCancellation,
  findUserSegment,
  hasVisibleOutputAfterTurn,
  truncateRenderPage,
} from "./turnHistory";
import { withdrawTurnOptimistically } from "./turnWithdrawal";
import {
  planNotificationTag,
  retractPendingCardNotification,
} from "../../features/desktop-notification/pendingCardNotifications";

type Set = (partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => void;
type Get = () => ChatState;

export const BRANCH_RESEND_FAILED_REMINDER_ID_PREFIX = "turn-branch-resend-failed:";
const BRANCH_RESEND_FAILED_REMINDER_MS = 6000;
const BRANCH_RESEND_FAILED_I18N_KEY = "bubble.branchResendFailed";

export type PlanActionsSlice = Pick<
  ChatState,
  "executePlan" | "updatePlanStatus" | "hasVisibleAiOutput" | "withdrawTurn" | "branchAndResend"
>;

function findThreadIdByTurn(get: Get, turnId: string): string | null {
  const state = get();
  const candidates = new Set([
    ...Object.keys(state.segmentsByThread),
    ...Object.keys(state.renderPagesByThread),
  ]);
  for (const threadId of candidates) {
    const segments =
      state.segmentsByThread[threadId] ?? state.renderPagesByThread[threadId]?.segments ?? [];
    if (segments.some((segment) => segment.turnId === turnId)) return threadId;
  }
  return null;
}

function findThreadIdByPlan(get: Get, planId: string): string | null {
  const state = get();
  const candidates = new Set([
    ...Object.keys(state.segmentsByThread),
    ...Object.keys(state.renderPagesByThread),
  ]);
  for (const threadId of candidates) {
    const segments =
      state.segmentsByThread[threadId] ?? state.renderPagesByThread[threadId]?.segments ?? [];
    if (
      segments.some((segment) => {
        if (segment.segType !== "plan") return false;
        return getSegmentPlan(segment)?.plan_id === planId;
      })
    ) {
      return threadId;
    }
  }
  return null;
}

function resolveThreadId(get: Get, explicitThreadId: string | null | undefined, turnId: string) {
  return explicitThreadId || findThreadIdByTurn(get, turnId) || get().activeThreadId;
}

/**
 * 方案执行会发起一轮新流，只认显式线程或方案所在的线程；两者都没有时不回落到
 * `activeThreadId`——用户可能已切到别的标签，回落会把方案发进不相干的对话。
 */
function resolvePlanSendThreadId(
  get: Get,
  explicitThreadId: string | null | undefined,
  turnId: string,
): string | null {
  const tid = explicitThreadId || findThreadIdByTurn(get, turnId);
  if (!tid) logger.warn("[plan] 找不到方案所在线程，拒绝回落到当前标签", { turnId });
  return tid;
}

export function createPlanActions(set: Set, get: Get): PlanActionsSlice {
  return {
    executePlan: (turnId, plan, answeredQuestions, threadId) => {
      const tid = resolvePlanSendThreadId(get, threadId, turnId);
      if (!tid) return;
      retractPendingCardNotification(planNotificationTag(tid, turnId), tid);
      const enrichedPlan =
        answeredQuestions && Object.keys(answeredQuestions).length > 0
          ? { ...plan, answered_questions: answeredQuestions }
          : plan;
      // 执行中只是瞬时态：本轮 done 时写回 handed_off，中止 / 出错时回退为待确认（streamEnd）。
      get().updatePlanStatus(plan.plan_id, PLAN_STATUS.EXECUTING, tid);
      get().sendMessage({
        threadId: tid,
        content: plan.original_request || PLAN_EXECUTE_FALLBACK_REQUEST,
        chatMode: "agent",
        planContext: enrichedPlan,
        displayContent: tChat("plan.executeDisplay"),
      });
    },

    updatePlanStatus: (planId, status, threadId) => {
      const tid = threadId || findThreadIdByPlan(get, planId) || get().activeThreadId;
      if (!tid) return;
      set((s) => {
        const current = s.segmentsByThread[tid] || [];
        return {
          segmentsByThread: {
            ...s.segmentsByThread,
            [tid]: current.map((segment) => {
              if (segment.segType !== "plan") return segment;
              const plan = getSegmentPlan(segment);
              if (!plan || plan.plan_id !== planId) return segment;
              const nextPlan = { ...plan, status };
              return {
                ...segment,
                content: planToHistoryText(nextPlan),
                metadata: { ...(segment.metadata || {}), plan: nextPlan },
              };
            }),
          },
        };
      });
    },

    hasVisibleAiOutput: (turnId, threadId, options = {}) => {
      const tid = resolveThreadId(get, threadId, turnId);
      if (!tid) return false;
      return hasVisibleOutputAfterTurn(
        get(),
        tid,
        turnId,
        options.assumeAnsweredWhenMissing ?? true,
      );
    },

    withdrawTurn: (turnId, threadId) => {
      const tid = resolveThreadId(get, threadId, turnId);
      return tid ? withdrawTurnOptimistically(set, get, tid, turnId) : Promise.resolve("");
    },

    branchAndResend: async (turnId, newContent, options = {}) => {
      const scopeToken = captureAccountScopeToken();
      if (!scopeToken) return;
      const tid = resolveThreadId(get, options.threadId, turnId);
      if (!tid) return;
      try {
        await branchAndResendInThread(set, get, { tid, turnId, newContent, options, scopeToken });
      } catch (error) {
        // 调用方（气泡编辑、手机端改发）只记日志、保留编辑框；界面上要给一句看得懂的提示。
        // 切了账号时不提示：那是主动取消。
        if (isCurrentAccountScopeToken(scopeToken)) notifyBranchResendFailed(tid);
        throw error;
      }
    },
  };
}

type BranchResendOptions = NonNullable<Parameters<ChatState["branchAndResend"]>[2]>;

interface BranchResendRequest {
  tid: string;
  turnId: string;
  newContent: string;
  options: BranchResendOptions;
  scopeToken: AccountScopeToken;
}

/**
 * 改发失败时对话没被截断：内存里的截断在 `commitHistoryBoundary` 写完之后才生效，库里的截断与之
 * 同一次严格保存，失败即整笔没写。所以提示只说"没改动、可再试"。
 */
function notifyBranchResendFailed(tid: string): void {
  useSystemReminderStore.getState().upsert({
    id: `${BRANCH_RESEND_FAILED_REMINDER_ID_PREFIX}${tid}`,
    tone: "warning",
    title: tChat(BRANCH_RESEND_FAILED_I18N_KEY),
    autoDismissMs: BRANCH_RESEND_FAILED_REMINDER_MS,
  });
}

async function branchAndResendInThread(
  set: Set,
  get: Get,
  { tid, turnId, newContent, options, scopeToken }: BranchResendRequest,
): Promise<void> {
  await get().ensureThreadHydrated(tid);
  if (!isCurrentAccountScopeToken(scopeToken)) return;
  // 找不到这一轮就不能截断：以 0 为界会把整条对话截空再重发（重复提交时第二次
  // 调用就落在这里，原用户片段已被第一次删掉）。
  if (!findUserSegment(get().segmentsByThread[tid] || [], turnId)) {
    logger.warn("branchAndResend skipped: user segment not found", { threadId: tid, turnId });
    return;
  }
  const modelState = useModelStore.getState();
  const modelKey =
    typeof options.modelKey === "string"
      ? options.modelKey.trim()
      : resolveThreadModelKey(modelState, tid).trim();
  if (!isAuthorizedModelKey(modelState.models, modelKey)) {
    get().sendMessage({ content: newContent, ...options, modelKey, threadId: tid });
    return;
  }
  await confirmThreadCancellation(tid);
  const segments = get().segmentsByThread[tid] || [];
  const userSeg = findUserSegment(segments, turnId);
  if (!userSeg) {
    logger.warn("branchAndResend aborted: user segment vanished after cancellation", {
      threadId: tid,
      turnId,
    });
    return;
  }
  const cutSeqNo = userSeg.seqNo;

  try {
    await invokeCmd(CMD.THREAD_MESSAGES_BACKUP, {
      threadId: tid,
      data: JSON.stringify(sortSegments(segments)),
      scopeToken,
    });
  } catch (e) {
    logger.warn("Failed to persist backup:", e);
  }

  const kept = segments.filter((s) => s.seqNo < cutSeqNo);

  const currentThread = get().threads.find((thread) => thread.id === tid);
  const { cacheEpoch, boundary } = await commitHistoryBoundary(
    tid,
    kept,
    Math.max(1, currentThread?.cacheEpoch ?? 1),
    "branch_resend",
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
    segmentsByThread: {
      ...s.segmentsByThread,
      [tid]: kept,
    },
    ...truncateRenderPage(s, tid, (seg) => seg.seqNo < cutSeqNo),
    ...withoutThreadStreaming(s, tid),
  }));

  get().sendMessage({
    content: newContent,
    ...options,
    modelKey,
    threadId: tid,
  });
}
