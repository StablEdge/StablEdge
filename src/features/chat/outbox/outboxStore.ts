/**
 * 「未发出」消息（Q-286-3）的内存视图：宿主 `thread_outbox` 表是权威，这里只镜像当前账号
 * 打开过的对话，供输入框上方的「未发出」条渲染。
 *
 * 键带账号代次（同 `composerDraftStore`）：换号后旧账号的条目读不到，新账号打开对话时重新 list。
 * 本模块不得 import chatStore（发送链路 `stores/chatActions` 经 `outboxSend` 引用它）。
 */
import { create } from "zustand";
import type { ChipHints } from "../../../components/Chat/chatInput/chipHints";
import { currentAccountScopeGeneration } from "../../../platform/accountScope";
import type { QueuedSendOptions } from "../../../stores/queuedMessageStore";
import type { OutboxStatus } from "./constants";

export interface OutboxItem {
  /** 与发送时的用户段 id 相同。 */
  id: string;
  threadId: string;
  /** 重发用的参数：排队消息落盘同形（无回调、无插件绑定）。 */
  options: QueuedSendOptions;
  /** 「编辑」回填输入框的原文（引用块以 marker 开头，回填时交还引用状态）。 */
  draftText: string;
  hints?: ChipHints;
  status: OutboxStatus;
  errorCode?: string;
  createdAtMs: number;
}

interface OutboxState {
  byThread: Record<string, OutboxItem[]>;
  /** 本账号代次下已从宿主取过的对话。 */
  loaded: Record<string, true>;
  /** 新增或按 id 整条替换。 */
  upsert: (item: OutboxItem) => void;
  patch: (threadId: string, id: string, patch: Partial<OutboxItem>) => void;
  remove: (threadId: string, id: string) => void;
  /** 用宿主 list 的结果整体替换，并记为已取过。 */
  replace: (threadId: string, items: OutboxItem[]) => void;
}

const EMPTY: OutboxItem[] = [];

export function outboxKey(threadId: string): string {
  return `${currentAccountScopeGeneration()}:${threadId}`;
}

function withItems(
  byThread: Record<string, OutboxItem[]>,
  key: string,
  items: OutboxItem[],
): Record<string, OutboxItem[]> {
  if (items.length > 0) return { ...byThread, [key]: items };
  const { [key]: _removed, ...rest } = byThread;
  return rest;
}

export const useOutboxStore = create<OutboxState>()((set) => ({
  byThread: {},
  loaded: {},
  upsert: (item) =>
    set((state) => {
      const key = outboxKey(item.threadId);
      const current = state.byThread[key] ?? EMPTY;
      const exists = current.some((entry) => entry.id === item.id);
      const next = exists
        ? current.map((entry) => (entry.id === item.id ? item : entry))
        : [...current, item];
      return { byThread: withItems(state.byThread, key, next) };
    }),
  patch: (threadId, id, patch) =>
    set((state) => {
      const key = outboxKey(threadId);
      const current = state.byThread[key];
      if (!current?.some((entry) => entry.id === id)) return {};
      const next = current.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry));
      return { byThread: withItems(state.byThread, key, next) };
    }),
  remove: (threadId, id) =>
    set((state) => {
      const key = outboxKey(threadId);
      const current = state.byThread[key];
      if (!current?.some((entry) => entry.id === id)) return {};
      const next = current.filter((entry) => entry.id !== id);
      return { byThread: withItems(state.byThread, key, next) };
    }),
  replace: (threadId, items) =>
    set((state) => {
      const key = outboxKey(threadId);
      return {
        byThread: withItems(state.byThread, key, items),
        loaded: { ...state.loaded, [key]: true },
      };
    }),
}));

/** 当前账号下这个对话的条目（按创建先后）；没有时返回同一个空数组，选择器不会反复触发渲染。 */
export function outboxItemsFor(
  state: Pick<OutboxState, "byThread">,
  threadId: string | null | undefined,
): OutboxItem[] {
  return threadId ? (state.byThread[outboxKey(threadId)] ?? EMPTY) : EMPTY;
}

export function isOutboxLoaded(threadId: string): boolean {
  return Boolean(useOutboxStore.getState().loaded[outboxKey(threadId)]);
}

export function resetOutboxStoreForTests(): void {
  useOutboxStore.setState({ byThread: {}, loaded: {} });
}
