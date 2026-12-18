/**
 * 流式合帧窗口按对话是否在屏幕上区分。
 *
 * 每次写 store 都会让所有挂载组件（含隐藏的对话视图）重跑选择器。多路流并行时，看不见的对话
 * 也按 50 ms 一次写入，store 每秒被写几十次（压测 5 路流约 57 次/秒），主线程大半时间花在
 * 没人看的更新上。看不见的对话放宽到 1 s 一次（Q-286 1c，与暂缓通知同频），正在看的对话
 * （任一分栏当前标签、单独开着的子代理实况等）仅超长历史放宽；窗口被最小化 / 切到后台时一律
 * 按看不见处理。看不见的对话写 store 时还会暂缓通知订阅者（见 `chatNotifyHold`）。
 *
 * 只推迟写 store，不丢内容：非文本事件、done 与换轮前仍会先冲刷缓冲（见各缓冲文件的顺序保证），
 * 切回后台对话时最多晚一个窗口补齐。
 */
import type { ChatState } from "../chatState";
import { flushChatNotify, holdChatNotify } from "../chatNotifyHold";
import type { StreamContext } from "./streamSegments";

/** 看不见的对话的合帧窗口（ms）。 */
export const STREAM_BACKGROUND_FLUSH_MS = 1000;
/** 超长历史每次发布都须创建不可变快照，限制前台连续刷新的拷贝频率。 */
export const LONG_THREAD_SEGMENTS = 32_768;
export const LONG_THREAD_FLUSH_MS = 150;

/**
 * 不在分栏里、却被单独看着的线程（编辑区的子代理实况标签、团队成员的过程面板）。按引用计数：
 * 同一线程多处在看时，一处卸载不算看不见。
 */
const watchedThreads = new Map<string, number>();

/** 登记「这里正看着这条线程」；返回注销函数（重复调用只生效一次）。 */
export function watchThreadOnScreen(threadId: string): () => void {
  watchedThreads.set(threadId, (watchedThreads.get(threadId) ?? 0) + 1);
  // 刚开始看：把积压的通知发出去，之后按看得见处理。
  flushChatNotify();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const count = (watchedThreads.get(threadId) ?? 0) - 1;
    if (count > 0) watchedThreads.set(threadId, count);
    else watchedThreads.delete(threadId);
  };
}

export function resetWatchedThreadsForTest(): void {
  watchedThreads.clear();
}

/** 对话是否正显示在某个分栏里或被单独看着（且窗口本身可见）。 */
export function isThreadOnScreen(state: ChatState, threadId: string): boolean {
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return false;
  if (state.activeThreadId === threadId || watchedThreads.has(threadId)) return true;
  return (state.chatGroups ?? []).some((group) => group.activeId === threadId);
}

/** 这次缓冲应等多久再写 store：在屏幕上用 `foregroundMs`，否则用后台窗口。 */
export function streamFlushDelay(
  ctx: StreamContext,
  foregroundMs: number,
  alsoThreadId?: string,
): number {
  if (!streamTargetOnScreen(ctx, alsoThreadId)) return STREAM_BACKGROUND_FLUSH_MS;
  const segments = ctx.get().segmentsByThread;
  const length = Math.max(
    segments?.[ctx.threadId]?.length ?? 0,
    (alsoThreadId && segments?.[alsoThreadId]?.length) || 0,
  );
  return length >= LONG_THREAD_SEGMENTS
    ? Math.max(foregroundMs, LONG_THREAD_FLUSH_MS)
    : foregroundMs;
}

/** 流的对话（或它的子线程 `alsoThreadId`）有没有一个在屏幕上。 */
export function streamTargetOnScreen(ctx: StreamContext, alsoThreadId?: string): boolean {
  const state = ctx.get();
  if (isThreadOnScreen(state, ctx.threadId)) return true;
  return alsoThreadId !== undefined && isThreadOnScreen(state, alsoThreadId);
}

/** 写 store：目标在屏幕上照常通知，否则在暂缓区间里写（见 `chatNotifyHold`）。 */
export function writeForStream(ctx: StreamContext, write: () => void, alsoThreadId?: string) {
  if (streamTargetOnScreen(ctx, alsoThreadId)) write();
  else holdChatNotify(write);
}
