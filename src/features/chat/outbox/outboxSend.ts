/**
 * 发送链路接 outbox（Q-286-3）：输入框直接发送（`SendMessageOptions.outbox`）的一轮，
 * 用户段写入后、派发前记一条 pending；宿主确认送达即删，送达确认前失败改成 failed，
 * 输入框上方显示「未发出」条，可重发 / 编辑 / 删除。
 *
 * 接法是包一层送达回调（`outboxSettlement`）：带上 `onRejected` 后，确认前失败时发送链路会
 * 撤回本地用户段（`sendFailure.shouldWithdrawUserTurn`），原文只留在「未发出」条里，不会在
 * 历史和「未发出」条里各出现一次。
 *
 * 宿主写入只是兜底（重启后还能看到）：失败或超过大小上限只记日志，内存里的条目照样显示，
 * 发送照常进行。同一条目的宿主写入按顺序执行，避免 put 还没落库时 delete 先到、留下永远
 * pending 的行。本模块不得 import chatStore（被 `stores/chatActions/sendActions` 引用）。
 */
import {
  chipHintsFromMetadata,
  compactChipHints,
} from "../../../components/Chat/chatInput/chipHints";
import { SEND_REJECT_REASON } from "../../../entities/chat/segmentTypes";
import type { ChatSegment, SendMessageOptions } from "../../../entities/chat/types";
import { captureAccountScopeToken, type AccountScopeToken } from "../../../platform/accountScope";
import { ERROR_CODE } from "../../../platform/errorCodes";
import { withoutModelVersion } from "../../../stores/chatActions/longTextOffload";
import { persistenceOptions } from "../../../stores/queuedMessagePersistence";
import { useQueuedMessageStore } from "../../../stores/queuedMessageStore";
import {
  deleteOutboxEntry,
  markOutboxEntryFailed,
  putOutboxEntry,
  warnOutboxFailure,
} from "./outboxApi";
import { OUTBOX_STATUS } from "./constants";
import { useOutboxStore, type OutboxItem } from "./outboxStore";

type Settlement = Pick<SendMessageOptions, "onUserSegmentSaved" | "onRejected">;

const hostChains = new Map<string, Promise<void>>();
/** 本次运行里由发送链路建过的条目：打开对话 list 时据此区分「上次没等到确认」的旧 pending。 */
const sessionIds = new Set<string>();

function chainHostOp(id: string, op: string, run: () => Promise<void>): Promise<void> {
  const next = (hostChains.get(id) ?? Promise.resolve())
    .then(run)
    .catch((error: unknown) => warnOutboxFailure(op, id, error));
  hostChains.set(id, next);
  void next.then(() => {
    if (hostChains.get(id) === next) hostChains.delete(id);
  });
  return next;
}

/** 重发用的参数：去掉回调、插件绑定、本次的转存结果和 outbox 标记，重发时重新判定。 */
function resendOptions(threadId: string, options: SendMessageOptions): OutboxItem["options"] {
  const { outbox: _outbox, ...rest } = withoutModelVersion(persistenceOptions(options));
  return { ...rest, threadId };
}

export function outboxItemOf(
  threadId: string,
  userSegment: Pick<ChatSegment, "id" | "metadata">,
  options: SendMessageOptions,
  now = Date.now(),
): OutboxItem {
  const hints = compactChipHints(chipHintsFromMetadata(userSegment.metadata));
  return {
    id: userSegment.id,
    threadId,
    options: resendOptions(threadId, options),
    draftText: options.content,
    ...(hints ? { hints } : {}),
    status: OUTBOX_STATUS.PENDING,
    createdAtMs: now,
  };
}

/** `onRejected` 的原因 → 记进 `last_error_code` 的码；撞流被拒只带原因不带码。 */
export function outboxFailureCode(reason?: string, errorCode?: string): string {
  if (errorCode) return errorCode;
  return reason === SEND_REJECT_REASON.THREAD_STREAM_ACTIVE
    ? ERROR_CODE.AGENT_THREAD_STREAM_ACTIVE
    : "";
}

export function isSessionOutboxId(id: string): boolean {
  return sessionIds.has(id);
}

function settleDelivered(item: OutboxItem, scopeToken: AccountScopeToken): void {
  useOutboxStore.getState().remove(item.threadId, item.id);
  void chainHostOp(item.id, "delete", () => deleteOutboxEntry(item.id, scopeToken));
}

/** 送达确认前失败：显示「未发出」，并让该对话的排队消息停住，免得后发的先送达。 */
function settleFailed(item: OutboxItem, code: string, scopeToken: AccountScopeToken): void {
  useOutboxStore.getState().patch(item.threadId, item.id, {
    status: OUTBOX_STATUS.FAILED,
    ...(code ? { errorCode: code } : {}),
  });
  const queue = useQueuedMessageStore.getState();
  if (queue.queueByThread[item.threadId]?.length) queue.setPaused(item.threadId, true);
  void chainHostOp(item.id, "mark_failed", () => markOutboxEntryFailed(item.id, code, scopeToken));
}

/**
 * 给本轮的送达回调包一层 outbox。不是输入框直接发送、没有本轮用户段（续跑 / 压缩 / 重跑）
 * 或拿不到账号作用域时原样返回。
 */
export function outboxSettlement(
  threadId: string,
  userSegment: Pick<ChatSegment, "id" | "metadata">,
  options: SendMessageOptions,
  resumeLike: boolean,
): Settlement {
  const { onUserSegmentSaved, onRejected } = options;
  const scopeToken = captureAccountScopeToken();
  if (!options.outbox || resumeLike || !scopeToken) return { onUserSegmentSaved, onRejected };
  const item = outboxItemOf(threadId, userSegment, options);
  sessionIds.add(item.id);
  useOutboxStore.getState().upsert(item);
  void chainHostOp(item.id, "put", () => putOutboxEntry(item, scopeToken));
  return {
    onUserSegmentSaved: (segmentId) => {
      settleDelivered(item, scopeToken);
      onUserSegmentSaved?.(segmentId);
    },
    onRejected: (reason, errorCode) => {
      settleFailed(item, outboxFailureCode(reason, errorCode), scopeToken);
      onRejected?.(reason, errorCode);
    },
  };
}

/** 「编辑」「删除」「重发」前移除一条：内存立即删，宿主按顺序删。 */
export function discardOutboxItem(item: Pick<OutboxItem, "id" | "threadId">): Promise<void> {
  useOutboxStore.getState().remove(item.threadId, item.id);
  const scopeToken = captureAccountScopeToken();
  if (!scopeToken) return Promise.resolve();
  return chainHostOp(item.id, "delete", () => deleteOutboxEntry(item.id, scopeToken));
}

/** 重启后旧 pending 的收尾，`loadThreadOutbox` 用；走同一条顺序链。 */
export function markOutboxItemFailedOnHost(
  id: string,
  code: string,
  scopeToken: AccountScopeToken,
): Promise<void> {
  return chainHostOp(id, "mark_failed", () => markOutboxEntryFailed(id, code, scopeToken));
}

export function deleteOutboxItemOnHost(id: string, scopeToken: AccountScopeToken): Promise<void> {
  return chainHostOp(id, "delete", () => deleteOutboxEntry(id, scopeToken));
}

export function resetOutboxSendForTests(): void {
  hostChains.clear();
  sessionIds.clear();
}
