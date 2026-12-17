import {
  SEND_REJECT_REASON,
  type SendMessageOptions,
  type SendRejectReason,
} from "../../entities/chat/segmentTypes";
import { logger } from "../../platform/log";
import { isCurrentAccountScopeGeneration } from "../../platform/accountScope";
import { deferUntilWithdrawn } from "../turnWithdrawalStore";
import type { ChatGet } from "./actionTypes";

export type SendRejectLevel = "warn" | "error";

/**
 * sendMessage 的拒发出口：记日志并通知调用方。等着这次发送落盘的调用方（后台结论唤醒）
 * 据此立刻释放认领，不必空等超时。
 */
export function rejectSend(
  options: Pick<SendMessageOptions, "onRejected">,
  level: SendRejectLevel,
  ...log: unknown[]
): void {
  logger[level](...log);
  options.onRejected?.();
}

/** 带原因的拒发：调用方据 `reason` 区分瞬时状态（软释放、退避重投）与真失败。 */
export function rejectSendWithReason(
  options: Pick<SendMessageOptions, "onRejected">,
  reason: SendRejectReason,
  message: string,
): void {
  logger.warn(message);
  options.onRejected?.(reason);
}

/**
 * 对话已有在途流 / 模式边界仍在转换时拒发：与 Host 拒绝 `AGENT_THREAD_STREAM_ACTIVE` 同样带
 * `SEND_REJECT_REASON.THREAD_STREAM_ACTIVE`，认领式投递据此只做软释放、退避重投，不计入失败次数。
 */
function rejectBusySend(options: Pick<SendMessageOptions, "onRejected">, message: string): void {
  rejectSendWithReason(options, SEND_REJECT_REASON.THREAD_STREAM_ACTIVE, message);
}

/**
 * 程序化发送（系统唤醒 / 来信 / 主动压缩 / 续跑 / 方案执行）必须点名目标线程：它们不是用户
 * 对着当前标签输入的，回落到 `activeThreadId` 会在用户切过标签后发进错误的对话。
 * 返回 true 表示已拒发。用户在草稿或当前标签里的普通发送仍按旧路径回落。
 */
export function rejectProgrammaticSendWithoutThread(options: SendMessageOptions): boolean {
  if (options.threadId) return false;
  const programmatic =
    !!options.systemOrigin ||
    !!options.peerMessages?.length ||
    !!options.questionAnswers?.length ||
    !!options.compactOnly ||
    !!options.resume ||
    !!options.harnessResume ||
    !!options.planContext;
  if (!programmatic) return false;
  rejectSend(options, "warn", "[send] 程序化发送未指定目标线程，拒绝回落到当前标签");
  return true;
}

/**
 * 撤回未落定前发送：新片段会被随后的截断一并删掉，先等它结束。撤回成功后（账号作用域
 * 未切换时）以同一 thread 重新 `sendMessage`，失败（那一轮已恢复显示）则拒发，免得回填到
 * 输入框的原文与恢复的一轮重复。返回 true 表示本次已延后。
 */
export function deferSendUntilWithdrawn(
  threadId: string,
  options: SendMessageOptions,
  generation: number,
  get: ChatGet,
): boolean {
  const resend = () =>
    isCurrentAccountScopeGeneration(generation) && get().sendMessage({ ...options, threadId });
  return deferUntilWithdrawn(threadId, resend, () =>
    rejectSend(options, "warn", `[send] 撤回失败，放弃等待中的发送 thread=${threadId}`),
  );
}

/**
 * 对话正忙时的发送：撤回在途则延后（见 `deferSendUntilWithdrawn`）；已有在途流或模式边界
 * 仍在转换则拒发。返回 true 表示本次已被延后或拒绝，调用方直接结束。
 */
export function holdOrRejectBusySend(
  threadId: string,
  options: SendMessageOptions,
  generation: number,
  get: ChatGet,
): boolean {
  if (deferSendUntilWithdrawn(threadId, options, generation, get)) return true;
  if (get().streamingByThread[threadId]) {
    rejectBusySend(options, `[send] 已有在途流，拒绝重复发送 thread=${threadId}`);
    return true;
  }
  if (get().modeTransitioningByThread?.[threadId]) {
    rejectBusySend(options, `[send] 模式边界仍在转换 thread=${threadId}`);
    return true;
  }
  return false;
}
