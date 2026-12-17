/**
 * 预发送队列：Agent 仍在回答时按回车，消息先排在输入框上方，上一轮正常结束后按顺序发出。
 *
 * 按账号同步持久化，重启后恢复原文、结构化参数与顺序；恢复的统一暂停，不自动补发。
 *
 * `pausedByThread`：这一轮是被中止的（停止按钮、切模式、删对话、登出都走 `stopStreaming`）、
 * 以错误结束或刚从持久化恢复时置位，队列停住等用户手动发送。普通下一轮开始时清掉；
 * 恢复闩锁只能由用户显式「继续」解除，避免另起一轮把恢复队列自动发出。
 *
 * `steeringByThread`（仅内存）：已投给 sidecar、等主图注入的插话。挂起项留在队列里显示「插话中」，
 * 轮末调度不取它；收到 `user_steer_applied` 才移除，流结束仍未确认就还原成普通排队项。
 * 宿主没有撤回接口，插话中的项不能编辑，用户「清空」也保留它（`clear`）；只有内部流程用 `clearAll`。
 *
 * `editingByThread`（仅内存）：正在编辑的那条。它和排在它后面的都不参与自动发送，
 * 编辑框里的草稿只在保存时写回，避免轮末把没改完的内容发出去；与 `pausedByThread` 互不影响。
 */
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { onScopedStorageChange } from "../platform/scopedStorage";
import { PERSIST_KEY } from "../platform/storage";
import {
  nonEmptyQueues,
  persistedQueues,
  queueStorage,
  type QueuedMessage,
  type QueuedSendOptions,
} from "./queuedMessagePersistence";

export type { QueuedMessage, QueuedSendOptions } from "./queuedMessagePersistence";

interface QueuedMessageState {
  queueByThread: Record<string, QueuedMessage[]>;
  pausedByThread: Record<string, boolean>;
  /** 仅内存：本次从持久化恢复的队列，等待用户明确继续。 */
  restoredByThread: Record<string, boolean>;
  enqueue: (threadId: string, options: QueuedSendOptions) => void;
  updateContent: (threadId: string, id: string, content: string) => void;
  /** 编辑后整体替换正文与结构化字段（技能 / 提及 / 引用 / 图片）。 */
  updateOptions: (threadId: string, id: string, patch: Partial<QueuedSendOptions>) => void;
  /** 拖动排序：把 `id` 挪到 `toIndex`（按移除后的下标）。 */
  move: (threadId: string, id: string, toIndex: number) => void;
  /** 用户「清空」：只清不在插话中的项；插话中的项已交给 sidecar、撤不回，连同标记留下。 */
  clear: (threadId: string) => void;
  /** 内部流程（删对话、测试复位）用：整条队列连同插话标记全清。 */
  clearAll: (threadId: string) => void;
  remove: (threadId: string, id: string) => void;
  /** 取出一条（缺省队首）；没有返回 `undefined`。 */
  take: (threadId: string, id?: string) => QueuedMessage | undefined;
  /** 把取出后没发成的一条放回 `index`（越界夹到队尾）；队里已有同 id 时不动。 */
  restore: (threadId: string, item: QueuedMessage, index: number) => void;
  setPaused: (threadId: string, paused: boolean) => void;
  /** 新回合开始可解除普通暂停，但不能解除恢复闩锁。 */
  beginTurn: (threadId: string) => void;
  /** 仅内存：已投出、等注入确认的插话 id。 */
  steeringByThread: Record<string, Record<string, true>>;
  setSteering: (threadId: string, id: string, steering: boolean) => void;
  /** 仅内存：正在编辑的排队项 id。 */
  editingByThread: Record<string, string>;
  /** 插话中的项忽略（已交给 sidecar，改了也不生效）。 */
  beginEdit: (threadId: string, id: string) => void;
  /** 只在仍是 `id` 在编辑时清除，避免旧编辑框卸载时清掉新开的编辑。 */
  endEdit: (threadId: string, id: string) => void;
}

const EMPTY: QueuedMessage[] = [];
type SteeringByThread = QueuedMessageState["steeringByThread"];
type EditingByThread = QueuedMessageState["editingByThread"];

function withoutEditing(all: EditingByThread, threadId: string, id?: string): EditingByThread {
  if (!(threadId in all) || (id !== undefined && all[threadId] !== id)) return all;
  const { [threadId]: _removed, ...rest } = all;
  return rest;
}

/**
 * 轮末自动发送的下一条：跳过插话中的；碰到正在编辑的那条就停，它和后面的都等编辑结束。
 */
export function nextAutoSendable(
  state: Pick<QueuedMessageState, "queueByThread" | "steeringByThread" | "editingByThread">,
  threadId: string,
): QueuedMessage | undefined {
  const steering = state.steeringByThread[threadId] ?? {};
  const editingId = state.editingByThread[threadId];
  for (const entry of state.queueByThread[threadId] ?? EMPTY) {
    if (entry.id === editingId) return undefined;
    if (!steering[entry.id]) return entry;
  }
  return undefined;
}

function withoutSteering(all: SteeringByThread, threadId: string, id: string): SteeringByThread {
  if (!all[threadId]?.[id]) return all;
  const { [id]: _removed, ...rest } = all[threadId];
  return { ...all, [threadId]: rest };
}

/**
 * 清空一条对话的队列。`keepSteering` 时插话中的项与其标记原样留下（顺序不变）；
 * 恢复闩锁随被清掉的恢复批一起解除，留下的插话项本就由用户显式发出。
 */
function clearedQueue(state: QueuedMessageState, threadId: string, keepSteering: boolean) {
  const steering = keepSteering ? (state.steeringByThread[threadId] ?? {}) : {};
  const kept = (state.queueByThread[threadId] ?? EMPTY).filter((item) => steering[item.id]);
  return {
    queueByThread: { ...state.queueByThread, [threadId]: kept.length ? kept : EMPTY },
    restoredByThread: { ...state.restoredByThread, [threadId]: false },
    steeringByThread: { ...state.steeringByThread, [threadId]: steering },
    editingByThread: withoutEditing(state.editingByThread, threadId),
  };
}

export const useQueuedMessageStore = create<QueuedMessageState>()(
  persist(
    (set, get) => ({
      queueByThread: {},
      pausedByThread: {},
      restoredByThread: {},
      enqueue: (threadId, options) =>
        set((state) => ({
          queueByThread: {
            ...state.queueByThread,
            [threadId]: [
              ...(state.queueByThread[threadId] ?? EMPTY),
              { id: crypto.randomUUID(), options },
            ],
          },
        })),
      updateContent: (threadId, id, content) =>
        set((state) => ({
          queueByThread: {
            ...state.queueByThread,
            [threadId]: (state.queueByThread[threadId] ?? EMPTY).map((item) =>
              item.id === id
                ? { ...item, options: { ...item.options, content, displayContent: undefined } }
                : item,
            ),
          },
        })),
      updateOptions: (threadId, id, patch) =>
        set((state) => ({
          queueByThread: {
            ...state.queueByThread,
            [threadId]: (state.queueByThread[threadId] ?? EMPTY).map((item) =>
              item.id === id
                ? { ...item, options: { ...item.options, ...patch, displayContent: undefined } }
                : item,
            ),
          },
        })),
      move: (threadId, id, toIndex) =>
        set((state) => {
          const queue = [...(state.queueByThread[threadId] ?? EMPTY)];
          const from = queue.findIndex((item) => item.id === id);
          if (from < 0) return state;
          const [item] = queue.splice(from, 1);
          queue.splice(Math.max(0, Math.min(toIndex, queue.length)), 0, item);
          return { queueByThread: { ...state.queueByThread, [threadId]: queue } };
        }),
      clear: (threadId) => set((state) => clearedQueue(state, threadId, true)),
      clearAll: (threadId) => set((state) => clearedQueue(state, threadId, false)),
      remove: (threadId, id) =>
        set((state) => {
          const queue = (state.queueByThread[threadId] ?? EMPTY).filter((item) => item.id !== id);
          return {
            queueByThread: { ...state.queueByThread, [threadId]: queue },
            steeringByThread: withoutSteering(state.steeringByThread, threadId, id),
            editingByThread: withoutEditing(state.editingByThread, threadId, id),
            restoredByThread: queue.length
              ? state.restoredByThread
              : { ...state.restoredByThread, [threadId]: false },
          };
        }),
      take: (threadId, id) => {
        // 指定 id 是用户主动发送（发送 / 强制发送 / 继续），不受编辑暂停影响。
        const item = id
          ? (get().queueByThread[threadId] ?? EMPTY).find((entry) => entry.id === id)
          : nextAutoSendable(get(), threadId);
        if (item) get().remove(threadId, item.id);
        return item;
      },
      restore: (threadId, item, index) =>
        set((state) => {
          const queue = [...(state.queueByThread[threadId] ?? EMPTY)];
          if (queue.some((entry) => entry.id === item.id)) return state;
          queue.splice(Math.max(0, Math.min(index, queue.length)), 0, item);
          return { queueByThread: { ...state.queueByThread, [threadId]: queue } };
        }),
      setPaused: (threadId, paused) =>
        set((state) => {
          const pauseSame = Boolean(state.pausedByThread[threadId]) === paused;
          const restoreSame = paused || !state.restoredByThread[threadId];
          if (pauseSame && restoreSame) return state;
          return {
            pausedByThread: { ...state.pausedByThread, [threadId]: paused },
            restoredByThread: paused
              ? state.restoredByThread
              : { ...state.restoredByThread, [threadId]: false },
          };
        }),
      beginTurn: (threadId) =>
        set((state) => {
          if (state.restoredByThread[threadId] || !state.pausedByThread[threadId]) return state;
          return { pausedByThread: { ...state.pausedByThread, [threadId]: false } };
        }),
      steeringByThread: {},
      setSteering: (threadId, id, steering) =>
        set((state) => ({
          steeringByThread: steering
            ? {
                ...state.steeringByThread,
                [threadId]: { ...state.steeringByThread[threadId], [id]: true },
              }
            : withoutSteering(state.steeringByThread, threadId, id),
        })),
      editingByThread: {},
      beginEdit: (threadId, id) =>
        set((state) =>
          state.editingByThread[threadId] === id || state.steeringByThread[threadId]?.[id]
            ? state
            : { editingByThread: { ...state.editingByThread, [threadId]: id } },
        ),
      endEdit: (threadId, id) =>
        set((state) => {
          const editingByThread = withoutEditing(state.editingByThread, threadId, id);
          return editingByThread === state.editingByThread ? state : { editingByThread };
        }),
    }),
    {
      name: PERSIST_KEY.QUEUED_MESSAGES_V1,
      storage: createJSONStorage(() => queueStorage),
      version: 1,
      partialize: (state) => ({ queueByThread: nonEmptyQueues(state.queueByThread) }),
      merge: (persisted, current) => {
        const queueByThread = persistedQueues(persisted);
        return {
          ...current,
          queueByThread,
          pausedByThread: Object.fromEntries(
            Object.keys(queueByThread).map((threadId) => [threadId, true]),
          ),
          restoredByThread: Object.fromEntries(
            Object.keys(queueByThread).map((threadId) => [threadId, true]),
          ),
        };
      },
    },
  ),
);

onScopedStorageChange(PERSIST_KEY.QUEUED_MESSAGES_V1, () => {
  void useQueuedMessageStore.persist.rehydrate();
});

export function queuedMessagesFor(state: QueuedMessageState, threadId: string | null) {
  return threadId ? (state.queueByThread[threadId] ?? EMPTY) : EMPTY;
}
