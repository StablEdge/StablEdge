import { useChatStore } from "../../stores/chatStore";

/** 订阅「对话由忙转闲」：一次 store 变化里转闲的对话一并回调。返回取消订阅函数。 */
export function onThreadsBecameIdle(handler: (threadIds: string[]) => void): () => void {
  let previous = useChatStore.getState().streamingByThread;
  return useChatStore.subscribe((state) => {
    const current = state.streamingByThread;
    if (current === previous) return;
    const idle = Object.keys(previous).filter(
      (threadId) => previous[threadId] && !current[threadId],
    );
    previous = current;
    if (idle.length > 0) handler(idle);
  });
}
