/**
 * 进行中的撤回（点无回答的用户气泡）：确认 Host 停流、截断落盘要走好几次 IPC，界面不能
 * 等它们。撤回一开始就在这里登记切点，渲染投影据此先把这一轮及之后隐去；片段本身要等
 * 取消确认后才删，失败时清掉登记即原样恢复。
 *
 * 同一对话同时只允许一次撤回：登记在前，第二次点击（或更早的气泡）直接忽略。
 */
import { create } from "zustand";
import type { ChatSegment } from "../entities/chat/types";

export interface PendingTurnWithdrawal {
  turnId: string;
  /** 被撤回用户片段的 seqNo；不小于它的片段一律隐去（与截断口径一致）。 */
  cutSeqNo: number;
}

interface TurnWithdrawalState {
  pendingByThread: Record<string, PendingTurnWithdrawal>;
  mark: (threadId: string, pending: PendingTurnWithdrawal) => void;
  clear: (threadId: string) => void;
}

export const useTurnWithdrawalStore = create<TurnWithdrawalState>((set) => ({
  pendingByThread: {},
  mark: (threadId, pending) =>
    set((state) => ({ pendingByThread: { ...state.pendingByThread, [threadId]: pending } })),
  clear: (threadId) =>
    set((state) => {
      if (!state.pendingByThread[threadId]) return state;
      const { [threadId]: _cleared, ...rest } = state.pendingByThread;
      return { pendingByThread: rest };
    }),
}));

/** 撤回的完成信号不参与渲染，放在 store 外，避免每次登记都通知订阅方。 */
const completionByThread = new Map<string, Promise<unknown>>();

export function registerWithdrawalCompletion(threadId: string, completion: Promise<unknown>) {
  completionByThread.set(threadId, completion);
  const release = () => {
    if (completionByThread.get(threadId) === completion) completionByThread.delete(threadId);
  };
  completion.then(release, release);
}

export function isTurnWithdrawalPending(threadId: string): boolean {
  return Boolean(useTurnWithdrawalStore.getState().pendingByThread[threadId]);
}

/** 该对话进行中撤回的完成信号（成功 resolve、失败 reject）；没有撤回时为 undefined。 */
export function pendingTurnWithdrawal(threadId: string): Promise<unknown> | undefined {
  return isTurnWithdrawalPending(threadId) ? completionByThread.get(threadId) : undefined;
}

/**
 * 该对话有撤回在途时返回其落定结果：成功 true；失败（这一轮已恢复显示）false，调用方应放弃
 * 这次发送，否则回填到输入框的原文会和恢复的那一轮重复。没有撤回在途时返回 undefined。
 */
export function settleTurnWithdrawal(
  threadId: string | null | undefined,
): Promise<boolean> | undefined {
  const pending = threadId ? pendingTurnWithdrawal(threadId) : undefined;
  return pending?.then(
    () => true,
    () => false,
  );
}

/**
 * 输入框发送用：同 `settleTurnWithdrawal`，但等待期间重复发送（`guard` 已置位）直接得到
 * false——第一次发出后输入框已清空，第二次会发出空消息或重复内容。
 */
export function settleTurnWithdrawalOnce(
  threadId: string | null | undefined,
  guard: { current: boolean },
): Promise<boolean> | undefined {
  const settled = settleTurnWithdrawal(threadId);
  if (!settled) return undefined;
  if (guard.current) return Promise.resolve(false);
  guard.current = true;
  return settled.finally(() => {
    guard.current = false;
  });
}

/**
 * 发送遇到进行中的撤回：先登记延后，撤回成功后 `resend`、失败（这一轮已恢复显示）则
 * `reject`——输入框里回填的原文此时再发出去就和恢复的那一轮重复了。返回 true 表示已延后。
 */
export function deferUntilWithdrawn(
  threadId: string,
  resend: () => void,
  reject: () => void,
): boolean {
  const pending = pendingTurnWithdrawal(threadId);
  if (!pending) return false;
  pending.then(resend, reject);
  return true;
}

/** 渲染投影：隐去正在撤回的一轮及其之后的片段。没有撤回时原样返回（保住引用）。 */
export function hideWithdrawingSegments(
  segments: ChatSegment[],
  pending: PendingTurnWithdrawal | undefined,
): ChatSegment[] {
  if (!pending) return segments;
  return segments.filter(
    (segment) => segment.seqNo < pending.cutSeqNo && segment.turnId !== pending.turnId,
  );
}
