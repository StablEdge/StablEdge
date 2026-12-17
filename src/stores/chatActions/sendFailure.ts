/**
 * `agent_send_message` 没能发出本轮时的本地收尾。
 *
 * - 未确认送达且调用方能接住拒绝（传了 `onRejected`）：撤回本地刚写入的用户段与空的 assistant
 *   占位，再交还调用方，由它按自己的重试循环重投——否则重投会在对话里留下重复的用户段。
 * - 输入框直接发送带 outbox 包的 `onRejected`，同上撤回，原文进「未发出」条（Q-286-3）；
 *   其余不带 `onRejected` 的保留用户段（输入框已清空，原文不能丢），只删空占位。
 * - 撞上 Host 仍在收尾的上一轮（`AGENT_THREAD_STREAM_ACTIVE`）：不碰别的流的 streaming；
 *   软拒绝时不弹横幅，直接发送时横幅用专门文案「上一轮还在收尾」。
 * - refresh 会话已被服务端判死（预检 `CREDENTIAL_SESSION_INVALID` + `code=4219/4220`）或其登出进行中：
 *   不出横幅，静默撤掉本轮占位与流态，登出交给 `features/auth/credentialSessionLogout`（只做一次）。
 * - 额度账本撞锁（`QUOTA_LEDGER_BUSY`）：发流入口已自动重发过一次仍失败，按普通失败收尾，横幅用专门文案。
 * - 定时轮的认领已不归本进程（`THREAD_SCHEDULE_RUN_NOT_CLAIMED`）：同样不出横幅、静默撤掉本轮，
 *   把码交还投递器（它丢掉本地认领、不结算，诊断日志也由它记）。
 */
import {
  HARNESS_STOP_KIND,
  type ChatSegment,
  type SendMessageOptions,
} from "../../entities/chat/types";
import { SEND_REJECT_REASON } from "../../entities/chat/segmentTypes";
import { createDabErrorDetail, type DabErrorDetail } from "../../entities/errors";
import { createChatErrorNotice } from "../../features/chat/errors/errorNoticeFactory";
import { SCHEDULE_ERROR_CODE } from "../../features/thread-schedule/constants";
import { TEAM_AUTH } from "../../flavor/teamAuth";
import { isCurrentAccountScopeGeneration } from "../../platform/accountScope";
import { CommandError } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { isQuotaLedgerBusyError } from "../../platform/quotaErrorCodes";
import { sidecarFetch } from "../../platform/sidecar";
import { patchHarnessProjection, projectionFromEvent } from "../streamHandlers/streamHarness";
import type { ChatErrorNotice } from "../chatState";
import { scheduleSave } from "../chatPersistence";
import type { ChatGet, ChatSet } from "./actionTypes";
import type { SendConfirmation } from "./sendConfirmation";
import { QUOTA_LEDGER_BUSY_TEXT_KEY, THREAD_STREAM_ACTIVE_TEXT_KEY } from "./sendConstants";
import { isThreadStreamActiveError } from "./streamActiveGuard";
import { detachStream } from "./streamRecovery";
import { withoutOwnThreadStreaming } from "./streamingState";

type HarnessResume = NonNullable<SendMessageOptions["harnessResume"]>;

export interface LocalTurn {
  set: ChatSet;
  get: ChatGet;
  tid: string;
  streamId: string;
  userTurnId: string;
  assistantTurnId: string;
}

/** 本轮是否要撤回用户段：还没确认送达、且调用方会接住拒绝。 */
export function shouldWithdrawUserTurn(confirmation: SendConfirmation): boolean {
  return confirmation.canReject && !confirmation.settled;
}

/** 删掉本轮空的 assistant 占位；`withdrawUser` 时连同本轮用户段一起删。 */
export function withoutLocalTurn(
  segments: ChatSegment[],
  turn: Pick<LocalTurn, "userTurnId" | "assistantTurnId">,
  withdrawUser: boolean,
): ChatSegment[] {
  return segments.filter((segment) => {
    if (withdrawUser && segment.turnId === turn.userTurnId) return false;
    return !(
      segment.turnId === turn.assistantTurnId &&
      segment.segType === "assistant_final" &&
      !segment.content
    );
  });
}

function normalizeSendError(err: unknown): DabErrorDetail {
  if (CommandError.is(err)) {
    return createDabErrorDetail(err.code, err.message, { retryable: err.retryable });
  }
  return createDabErrorDetail("", err instanceof Error ? err.message : "send failed", {
    retryable: false,
  });
}

export function sendErrorNotice(
  threadId: string,
  detail: DabErrorDetail,
  streamId: string,
  textKey?: string,
): ChatErrorNotice {
  return createChatErrorNotice({ threadId, detail, streamId, textKey });
}

/** Host 拒绝注册本轮流（该对话仍有活动流）：本轮没有发出。 */
export function handleThreadStreamActive(
  turn: LocalTurn,
  detail: DabErrorDetail,
  confirmation: SendConfirmation,
): void {
  const { set, tid, streamId } = turn;
  const soft = shouldWithdrawUserTurn(confirmation);
  logger.warn(
    `[send] Host 上该对话仍有活动流，本轮未发出 thread=${tid} stream=${streamId} soft=${soft}`,
  );
  set((s) => ({
    segmentsByThread: {
      ...s.segmentsByThread,
      [tid]: withoutLocalTurn(s.segmentsByThread[tid] || [], turn, soft),
    },
    ...(soft
      ? {}
      : {
          errorNoticeByThread: {
            ...s.errorNoticeByThread,
            [tid]: sendErrorNotice(tid, detail, streamId, THREAD_STREAM_ACTIVE_TEXT_KEY),
          },
        }),
    // 只撤本轮自己写的流态：旧流在 Host 上还在收尾，它的前端态（若有）不归本轮管。
    ...withoutOwnThreadStreaming(s, tid, streamId),
  }));
  confirmation.reject(SEND_REJECT_REASON.THREAD_STREAM_ACTIVE);
}

/**
 * 发送前置检查或 `agent_send_message` 失败（非撞流）：横幅照常显示；未确认送达且调用方能接住
 * 拒绝时撤回本轮用户段再交还调用方——它会重投，留着就会出现两条相同的用户段。
 */
export function failLocalTurn(
  turn: LocalTurn,
  detail: DabErrorDetail,
  confirmation: SendConfirmation,
): void {
  const { set, tid, streamId } = turn;
  const withdrawUser = shouldWithdrawUserTurn(confirmation);
  const textKey = isQuotaLedgerBusyError(detail) ? QUOTA_LEDGER_BUSY_TEXT_KEY : undefined;
  set((s) => ({
    errorNoticeByThread: {
      ...s.errorNoticeByThread,
      [tid]: sendErrorNotice(tid, detail, streamId, textKey),
    },
    segmentsByThread: {
      ...s.segmentsByThread,
      [tid]: withoutLocalTurn(s.segmentsByThread[tid] || [], turn, withdrawUser),
    },
    ...withoutOwnThreadStreaming(s, tid, streamId),
  }));
  confirmation.reject(undefined, detail.code || undefined);
}

/**
 * refresh 会话已失效的预检失败：不写错误条，只撤掉空占位与本轮流态（未确认且调用方能接住
 * 拒绝时连用户段一起撤）。队列来的消息照常 reject，由队列放回原位；登出由调用方发起。
 */
export function settleDeadSessionTurn(turn: LocalTurn, confirmation: SendConfirmation): void {
  logger.warn(`[send] 登录会话已失效，本轮静默收尾 thread=${turn.tid} stream=${turn.streamId}`);
  withdrawSilently(turn, confirmation);
  confirmation.reject();
}

/** 定时轮发送回 `THREAD_SCHEDULE_RUN_NOT_CLAIMED`：不写错误条，撤掉本轮，把码交还投递器。 */
export function settleUnclaimedScheduleTurn(
  turn: LocalTurn,
  confirmation: SendConfirmation,
  code: string,
): void {
  withdrawSilently(turn, confirmation);
  confirmation.reject(undefined, code);
}

/** 只撤空占位与本轮流态（未确认且调用方能接住拒绝时连用户段一起撤），不写错误条。 */
function withdrawSilently(turn: LocalTurn, confirmation: SendConfirmation): void {
  const { set, tid, streamId } = turn;
  const withdrawUser = shouldWithdrawUserTurn(confirmation);
  set((s) => ({
    segmentsByThread: {
      ...s.segmentsByThread,
      [tid]: withoutLocalTurn(s.segmentsByThread[tid] || [], turn, withdrawUser),
    },
    ...withoutOwnThreadStreaming(s, tid, streamId),
  }));
}

function patchHarnessPlan(
  segments: ChatSegment[],
  harnessResume: HarnessResume,
  patch: Partial<HarnessResume>,
): ChatSegment[] {
  return segments.map((segment) => {
    const plan = segment.metadata?.plan as
      | { plan_id?: string; harnessResume?: HarnessResume }
      | undefined;
    if (segment.segType !== "plan" || plan?.plan_id !== harnessResume.planId) return segment;
    return {
      ...segment,
      metadata: {
        ...(segment.metadata || {}),
        plan: { ...plan, harnessResume: { ...harnessResume, ...patch } },
      },
    };
  });
}

/**
 * 发送前会乐观清掉 interrupted；任意失败先恢复可续状态，再用 sidecar 权威 projection 覆盖
 * revision。即使刷新失败，用户也不会丢失恢复入口。
 */
async function restoreHarnessResume(
  turn: LocalTurn,
  harnessResume: HarnessResume,
  generation: number,
): Promise<void> {
  const { set, tid } = turn;
  const patchPlan = (patch: Partial<HarnessResume>) =>
    set((s) => ({
      segmentsByThread: {
        ...s.segmentsByThread,
        [tid]: patchHarnessPlan(s.segmentsByThread[tid] || [], harnessResume, patch),
      },
    }));
  patchPlan({ interrupted: true, stopKind: HARNESS_STOP_KIND.INTERRUPTED });
  try {
    const active = await sidecarFetch<Record<string, unknown> | null>(
      `/api/v1/agent/harness/active/${encodeURIComponent(tid)}`,
    );
    if (!isCurrentAccountScopeGeneration(generation)) return;
    const projection = active ? projectionFromEvent(active, HARNESS_STOP_KIND.INTERRUPTED) : null;
    if (projection) {
      set((s) => ({
        segmentsByThread: {
          ...s.segmentsByThread,
          [tid]: patchHarnessProjection(s.segmentsByThread[tid] || [], projection),
        },
      }));
    } else {
      patchPlan({ resumable: false, interrupted: false });
    }
  } catch (refreshError) {
    logger.warn(`[send] Harness revision 刷新失败 thread=${tid}:`, refreshError);
  }
}

/** `dispatchAgentMessage` 的 catch：按错误种类收尾本轮。 */
export async function handleSendFailure(
  turn: LocalTurn,
  err: unknown,
  confirmation: SendConfirmation,
  harnessResume: HarnessResume | undefined,
  generation: number,
): Promise<void> {
  const { get, tid, streamId } = turn;
  if (!isCurrentAccountScopeGeneration(generation)) {
    detachStream(streamId);
    confirmation.reject();
    return;
  }
  const detail = normalizeSendError(err);
  if (detail.code === SCHEDULE_ERROR_CODE.RUN_NOT_CLAIMED) {
    settleUnclaimedScheduleTurn(turn, confirmation, detail.code);
  } else {
    logger.error("agent_send_message failed", {
      threadId: tid,
      streamId,
      code: detail.code || "UNKNOWN",
      retryable: detail.retryable,
      confirmed: confirmation.settled,
    });
    failByKind(turn, err, detail, confirmation);
  }
  if (harnessResume) await restoreHarnessResume(turn, harnessResume, generation);
  scheduleSave(tid, get().segmentsByThread[tid] || []);
  detachStream(streamId);
}

function failByKind(
  turn: LocalTurn,
  err: unknown,
  detail: DabErrorDetail,
  confirmation: SendConfirmation,
): void {
  if (TEAM_AUTH.takeOverCredentialError(detail, TEAM_AUTH.deadSessionSource.PRECHECK)) {
    settleDeadSessionTurn(turn, confirmation);
  } else if (isThreadStreamActiveError(err)) {
    handleThreadStreamActive(turn, detail, confirmation);
  } else {
    failLocalTurn(turn, detail, confirmation);
  }
}
