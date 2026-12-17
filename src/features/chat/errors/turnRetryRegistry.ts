/**
 * 错误条「重试」（Q-86）要用的发送参数：每个对话只记最近发出的一轮，仅内存。
 *
 * 由 `stores/chatActions/sendDispatch` 在发出一轮时登记，`turnRetry` 按错误条的 `streamId`
 * 取回，原样重跑那一轮（代码 / Office 引用、能力点名、思考档位等只在发送参数里，用户段
 * metadata 里没有）。错误条本身也只在内存里，重启后两者一起消失。
 *
 * 不登记的轮次：三种续跑（压缩续跑 / Harness 续跑 / 主动压缩）没有本轮用户段；无人值守的
 * 定时轮由投递器按认领结算，用户手动重跑会被宿主拒绝；插件发起的轮次（`pluginOrigin`）的
 * `run_id` 是宿主审计主键，原样重跑会撞号，由插件自己重发。登记时去掉只回调一次的认领回调
 * （首发已结算）与插件绑定（必须在真正发送的那一刻重新签发）。
 */
import type { SendMessageOptions } from "../../../entities/chat/types";
import { currentAccountScopeGeneration } from "../../../platform/accountScope";
import { resendAsSent } from "../../../stores/chatActions/longTextOffload";

/** 对话数的上限：超过时丢掉最早登记的那条，避免长时间运行无限增长。 */
const MAX_REMEMBERED_THREADS = 200;

/** `sendDispatch` 发出一轮时手上的字段（与它的 DispatchContext 同名）。 */
export interface DispatchedTurn {
  tid: string;
  streamId: string;
  userTurnId: string;
  userSegmentId: string;
  assistantTurnId: string;
  /** 发给 Host 的那份参数：`content` 已是长文本转存后的模型正文。 */
  message: SendMessageOptions;
}

export interface RetryableTurn {
  threadId: string;
  streamId: string;
  userTurnId: string;
  userSegmentId: string;
  assistantTurnId: string;
  /** 登记时的账号作用域代次；换过账号就不认。 */
  generation: number;
  /** 重跑用的参数，不含回调与插件绑定。 */
  options: SendMessageOptions;
}

const lastTurnByThread = new Map<string, RetryableTurn>();

function isRerunnable(message: SendMessageOptions): boolean {
  return (
    !message.resume &&
    !message.harnessResume &&
    !message.compactOnly &&
    !message.unattended &&
    !message.pluginOrigin
  );
}

function retryOptions(turn: DispatchedTurn): SendMessageOptions {
  const {
    onUserSegmentSaved: _saved,
    onRejected: _rejected,
    isAbandoned: _abandoned,
    pluginBindings: _bindings,
    rerunUserSegment: _rerun,
    ...rest
  } = turn.message;
  // 发出去的 `content` 已是转存后的正文：交给发送路径标成模型版本，重跑时不再转存一次。
  return resendAsSent({ ...rest, threadId: turn.tid });
}

/** 登记本对话最近发出的一轮；不能重跑的轮次清掉旧登记，旧错误条也就不再给重试。 */
export function rememberRetryableTurn(turn: DispatchedTurn): void {
  lastTurnByThread.delete(turn.tid);
  if (!isRerunnable(turn.message)) return;
  if (lastTurnByThread.size >= MAX_REMEMBERED_THREADS) {
    const oldest = lastTurnByThread.keys().next().value;
    if (oldest !== undefined) lastTurnByThread.delete(oldest);
  }
  lastTurnByThread.set(turn.tid, {
    threadId: turn.tid,
    streamId: turn.streamId,
    userTurnId: turn.userTurnId,
    userSegmentId: turn.userSegmentId,
    assistantTurnId: turn.assistantTurnId,
    generation: currentAccountScopeGeneration(),
    options: retryOptions(turn),
  });
}

/** 错误条所属的那一轮（`streamId` 对得上、账号没换过）；否则为 null。 */
export function rememberedTurnFor(threadId: string, streamId: string): RetryableTurn | null {
  const turn = lastTurnByThread.get(threadId);
  if (!turn || !streamId || turn.streamId !== streamId) return null;
  return turn.generation === currentAccountScopeGeneration() ? turn : null;
}

export function resetRetryableTurnsForTests(): void {
  lastTurnByThread.clear();
}
