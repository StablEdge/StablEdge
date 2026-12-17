/**
 * 一批后台子代理事件合成一次 chat store 写入（0.4.5 长对话止血 ③）。
 *
 * 轮询一次拿回几十上百个 token / 工具帧，逐条 `setState` 会让每个订阅者（对话列表、导航、
 * 渲染投影）跟着跑同样多遍。批次内的处理函数读写一份草稿：`get` 看到的是前面各帧已应用后的
 * 状态，与逐条写入时完全一样；`flush` 把各帧改过的顶层字段合成一次写入，最终状态与逐条应用一致。
 *
 * 只给只经 `ctx.get` / `ctx.set` 读写 chat store 的处理函数用（子线程事件）；会直接读
 * `useChatStore.getState()` 的处理函数在调用前必须先 `flush`。
 */
import type { ChatState } from "../../stores/chatState";
import { useChatStore } from "../../stores/chatStore";
import type { StreamContext } from "../../stores/streamHandlers";

export interface ChatStoreBatch {
  get: () => ChatState;
  set: StreamContext["set"];
  /** 把草稿写回 store（一次 `setState`）；没有改动时什么都不做。 */
  flush: () => void;
}

export function createChatStoreBatch(): ChatStoreBatch {
  let draft: ChatState | null = null;
  let patch: Partial<ChatState> = {};
  const get = () => draft ?? useChatStore.getState();
  return {
    get,
    set: (partial) => {
      const base = get();
      const next = typeof partial === "function" ? partial(base) : partial;
      draft = { ...base, ...next };
      patch = { ...patch, ...next };
    },
    flush: () => {
      if (draft === null) return;
      const pending = patch;
      draft = null;
      patch = {};
      useChatStore.setState(pending);
    },
  };
}
