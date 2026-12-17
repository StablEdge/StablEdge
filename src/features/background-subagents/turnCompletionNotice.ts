/**
 * 「本轮已完成」系统通知的推迟发放。
 *
 * 一轮结束时对话名下可能还有后台子代理 / 后台终端在跑：它们做完会唤醒新的一轮，活其实没干完。
 * 所以完成通知先挂在这里，等轮询器确认对话已没有在跑、也没有待送达的后台结论（且没有新一轮在答）
 * 时才发；中途每开一轮唤醒，它结束时登记的通知会顶替旧的，最终只弹最后一张。
 *
 * 轮询器反过来依赖 chatStore，流处理不能直接 import 它，因此由轮询器安装时登记 watcher。
 * 没有 watcher（轮询器未安装）时立即发，不让通知丢失。
 */
type Notify = () => void;
type IdleWatcher = (threadId: string) => void;

const pending = new Map<string, Notify>();
let idleWatcher: IdleWatcher | null = null;

export function setTurnCompletionIdleWatcher(watcher: IdleWatcher | null): void {
  idleWatcher = watcher;
}

/** 登记一轮的完成通知；对话后台空闲时由 {@link flushTurnCompletion} 发出。 */
export function deferTurnCompletion(threadId: string, notify: Notify): void {
  if (!threadId || !idleWatcher) {
    notify();
    return;
  }
  pending.set(threadId, notify);
  idleWatcher(threadId);
}

/** 用户中止等不该再提醒的结局：丢弃尚未发出的完成通知。 */
export function cancelTurnCompletion(threadId: string): void {
  pending.delete(threadId);
}

/** 轮询器确认对话已空闲时调用：发出挂起的完成通知（没有则什么都不做）。 */
export function flushTurnCompletion(threadId: string): void {
  const notify = pending.get(threadId);
  if (!notify) return;
  pending.delete(threadId);
  notify();
}

export function resetTurnCompletionForTests(): void {
  pending.clear();
  idleWatcher = null;
}
