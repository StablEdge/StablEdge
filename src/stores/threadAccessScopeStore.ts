/**
 * 对话级文件访问范围的**镜像**（docs/events.md §2.61）：宿主是唯一来源。
 *
 * - 这里只有「与全局不同的对话」。全局值是用户配置的 `accessScope`（`configStore`），不在镜像里，
 *   取生效值时由调用方传进来。
 * - 启动时 `thread_access_scope_snapshot()` 拿全量，之后只按事件 `thread_access_scope_changed` 更新；
 *   跳号（漏事件）时重拉全量。不持久化、不做判断、不做乐观更新。
 * - 新对话草稿（还没有 id）上的选择只留在内存里，首次发送前写进宿主。
 */
import { create } from "zustand";
import { getThreadAccessScopeSnapshot, setThreadAccessScope } from "../api/threadAccessScope";
import { DRAFT_ACTIVATION_KEY } from "../features/plugin-workspace/pluginActivationStore";
import type {
  ThreadAccessScopeChangedPayload,
  ThreadAccessScopeSnapshot,
  ThreadAccessScopeValue,
} from "../generated/commands";
import { whenAccountScopeReady } from "../platform/accountScope";
import { logger } from "../platform/log";

export type { ThreadAccessScopeValue };

interface ThreadAccessScopeState {
  revision: number;
  /** 单独设过的对话；没有条目 = 跟随全局。 */
  entries: Record<string, ThreadAccessScopeValue>;
  /** 新对话草稿上的选择（内存，`null` = 跟随全局）。 */
  draftScope: ThreadAccessScopeValue | null;
  /** 草稿刚变成对话（还没落库）：草稿上的选择挂到新 id 上，等首发前写入宿主。 */
  pendingByThread: Record<string, ThreadAccessScopeValue>;
  loaded: boolean;
  ensureLoaded: () => Promise<void>;
  /** 整份替换（启动、跳号、换账号）。 */
  replace: (snapshot: ThreadAccessScopeSnapshot) => void;
  /** 应用一条事件；返回 false 表示跳号，调用方需要重拉全量。 */
  apply: (event: ThreadAccessScopeChangedPayload) => boolean;
  /**
   * 还没落到宿主的选择（草稿，或草稿刚变成对话、首发前）就地改内存，返回 true；其余返回 false，
   * 由调用方走宿主命令。`null` = 跟随全局。
   */
  chooseLocal: (threadKey: string, scope: ThreadAccessScopeValue | null) => boolean;
  moveDraftTo: (threadId: string) => void;
  /**
   * 草稿变成真实对话、第一次发送前：把草稿上的选择写进宿主。失败时保留并抛出，由调用方中止这次
   * 发送——不能带着用户没选的访问范围跑。
   */
  adoptDraftForSend: (threadId: string) => Promise<void>;
  reset: () => void;
}

const INITIAL = {
  revision: 0,
  entries: {} as Record<string, ThreadAccessScopeValue>,
  draftScope: null,
  pendingByThread: {} as Record<string, ThreadAccessScopeValue>,
  loaded: false,
};

export function entriesOf(
  snapshot: ThreadAccessScopeSnapshot,
): Record<string, ThreadAccessScopeValue> {
  const entries: Record<string, ThreadAccessScopeValue> = {};
  for (const entry of snapshot.entries) entries[entry.conversation_id] = entry.scope;
  return entries;
}

let loading: Promise<void> | null = null;

export const useThreadAccessScopeStore = create<ThreadAccessScopeState>()((set, get) => ({
  ...INITIAL,
  ensureLoaded: () => {
    if (get().loaded) return Promise.resolve();
    // 取令牌可能同步抛出（换号途中）：包进 Promise 链，一并落到下面的 catch。
    // 启动时令牌还没装好就先等它（Me 一启动就是已登录态，会抢在外壳取令牌之前）。
    loading ??= whenAccountScopeReady()
      .then(() => getThreadAccessScopeSnapshot())
      .then((snapshot) => {
        // 拉取期间已有更新的事件到达：快照是旧的，以事件为准，再拉一次补齐条目。
        if (snapshot.revision < get().revision) {
          set({ loaded: true });
          return getThreadAccessScopeSnapshot().then((fresh) => get().replace(fresh));
        }
        get().replace(snapshot);
      })
      .catch((error: unknown) => logger.warn("[thread-access-scope] snapshot failed", error))
      .finally(() => {
        loading = null;
      });
    return loading;
  },
  replace: (snapshot) =>
    set({ revision: snapshot.revision, entries: entriesOf(snapshot), loaded: true }),
  apply: (event) => {
    const state = get();
    if (event.revision <= state.revision) return true;
    const gap = state.loaded && event.revision > state.revision + 1;
    const entries = { ...state.entries };
    if (event.scope) entries[event.conversation_id] = event.scope;
    else delete entries[event.conversation_id];
    set({ revision: event.revision, entries });
    return !gap;
  },
  chooseLocal: (threadKey, scope) => {
    if (threadKey === DRAFT_ACTIVATION_KEY) {
      set({ draftScope: scope });
      return true;
    }
    const { [threadKey]: pending, ...rest } = get().pendingByThread;
    if (pending === undefined) return false;
    set({ pendingByThread: scope === null ? rest : { ...rest, [threadKey]: scope } });
    return true;
  },
  moveDraftTo: (threadId) => {
    const draft = get().draftScope;
    if (draft === null || threadId === DRAFT_ACTIVATION_KEY) return;
    set((state) => ({
      draftScope: null,
      pendingByThread: { ...state.pendingByThread, [threadId]: draft },
    }));
  },
  adoptDraftForSend: async (threadId) => {
    const pending = get().pendingByThread[threadId];
    if (pending === undefined) return;
    await setThreadAccessScope(threadId, pending);
    set((state) => {
      const { [threadId]: _done, ...rest } = state.pendingByThread;
      return { pendingByThread: rest };
    });
  },
  reset: () => {
    loading = null;
    // 草稿和待写入的选择只在本账号内存里有意义，一并清掉。
    set({ ...INITIAL });
  },
}));

/**
 * 发送入口的闸：这条对话还挂着草稿选的访问范围时，返回写入宿主的 Promise（调用方等它成功后重新
 * 进入发送，失败就中止）；没有待写入的返回 `null`，照常发送。
 */
export function pendingDraftAccessScope(threadId: string): Promise<void> | null {
  const state = useThreadAccessScopeStore.getState();
  if (state.pendingByThread[threadId] === undefined) return null;
  return state.adoptDraftForSend(threadId);
}

/** 对话单独设的值；`null` = 跟随全局。草稿键读草稿上的选择。 */
export function threadAccessScopeOverride(
  state: Pick<ThreadAccessScopeState, "entries" | "draftScope" | "pendingByThread">,
  threadKey: string,
): ThreadAccessScopeValue | null {
  if (threadKey === DRAFT_ACTIVATION_KEY) return state.draftScope;
  return state.pendingByThread[threadKey] ?? state.entries[threadKey] ?? null;
}
