/**
 * 对话安全档的**镜像**（docs/mode/手机安全档契约.md §7.1）：宿主是唯一来源。
 *
 * - 启动时 `thread_safety_snapshot()` 拿全量，之后只按事件 `thread_safety_changed` 更新；
 *   跳号（漏事件）时重拉全量。不持久化、不做判断、不做乐观更新。
 * - 写入一律调宿主命令（`api/threadSafety`），结果由随后的事件反映到镜像。
 * - 新对话草稿（还没有 id）上的选择只留在内存里，首次发送前 `await setThreadSafety`。
 */
import { create } from "zustand";
import { getThreadSafetySnapshot, importThreadSafety, setThreadSafety } from "../api/threadSafety";
import { DRAFT_ACTIVATION_KEY } from "../features/plugin-workspace/pluginActivationStore";
import { SAFETY_LEVEL, SAFETY_REASON, SAFETY_SOURCE } from "../features/thread-safety/constants";
import type {
  ThreadSafetyChangedPayload,
  ThreadSafetyLevel,
  ThreadSafetySnapshot,
  ThreadSafetySource,
} from "../generated/commands";
import { whenAccountScopeReady } from "../platform/accountScope";
import { logger } from "../platform/log";
import { PERSIST_KEY } from "../platform/storage";
import { scopedPersistStorage } from "../platform/scopedStorage";

export type { ThreadSafetyLevel, ThreadSafetySource };

export interface ThreadSafetyEntry {
  level: ThreadSafetyLevel;
  source: Exclude<ThreadSafetySource, typeof SAFETY_SOURCE.GLOBAL>;
  expires_at: number | null;
  device_name: string | null;
}

interface ThreadSafetyState {
  revision: number;
  globalLevel: ThreadSafetyLevel;
  /** 有覆盖的对话；没有条目 = 跟随全局。 */
  entries: Record<string, ThreadSafetyEntry>;
  /** 新对话草稿上的选择（内存，`null` = 跟随全局）。 */
  draftLevel: ThreadSafetyLevel | null;
  loaded: boolean;
  ensureLoaded: () => Promise<void>;
  /** 整份替换（启动、跳号、换账号）。 */
  replace: (snapshot: ThreadSafetySnapshot) => void;
  /** 应用一条事件；返回 false 表示跳号，调用方需要重拉全量。 */
  apply: (event: ThreadSafetyChangedPayload) => boolean;
  /** 草稿刚变成对话（还没落库）：草稿上的选择挂到新 id 上，等首发前写入宿主。 */
  pendingByThread: Record<string, ThreadSafetyLevel>;
  setDraftLevel: (level: ThreadSafetyLevel | null) => void;
  moveDraftTo: (threadId: string) => void;
  /**
   * 草稿变成真实对话、第一次发送前：把草稿上的选择写进宿主（§7.1）。失败时保留并抛出，
   * 由调用方中止这次发送——不能带着用户没选的档位跑。
   */
  adoptDraftForSend: (threadId: string) => Promise<void>;
  /** 发送请求里的 `safety_confirmation`：只作参考，宿主以自己的状态为准（§7.1）。 */
  requestValue: (threadId: string) => boolean | undefined;
  reset: () => void;
}

const INITIAL = {
  revision: 0,
  globalLevel: SAFETY_LEVEL.CONFIRM as ThreadSafetyLevel,
  entries: {} as Record<string, ThreadSafetyEntry>,
  draftLevel: null,
  pendingByThread: {} as Record<string, ThreadSafetyLevel>,
  loaded: false,
};

export const levelOf = (enabled: boolean): ThreadSafetyLevel =>
  enabled ? SAFETY_LEVEL.CONFIRM : SAFETY_LEVEL.AUTO_ALLOW;

export const enabledOf = (level: ThreadSafetyLevel): boolean => level === SAFETY_LEVEL.CONFIRM;

export function entriesOf(snapshot: ThreadSafetySnapshot): Record<string, ThreadSafetyEntry> {
  const entries: Record<string, ThreadSafetyEntry> = {};
  for (const entry of snapshot.entries) {
    if (entry.source === SAFETY_SOURCE.GLOBAL) continue;
    entries[entry.conversation_id] = {
      level: entry.level,
      source: entry.source,
      expires_at: entry.expires_at,
      device_name: entry.device_name,
    };
  }
  return entries;
}

let loading: Promise<void> | null = null;

export const useThreadSafetyStore = create<ThreadSafetyState>()((set, get) => ({
  ...INITIAL,
  ensureLoaded: () => {
    if (get().loaded) return Promise.resolve();
    loading ??= whenAccountScopeReady()
      .then(importLegacy)
      .then(() => getThreadSafetySnapshot())
      .then((snapshot) => {
        // 拉取期间已有更新的事件到达：快照是旧的，以事件为准，再拉一次补齐条目。
        if (snapshot.revision < get().revision) {
          set({ loaded: true });
          return getThreadSafetySnapshot().then((fresh) => get().replace(fresh));
        }
        get().replace(snapshot);
      })
      .catch((error: unknown) => logger.warn("[thread-safety] snapshot failed", error))
      .finally(() => {
        loading = null;
      });
    return loading;
  },
  replace: (snapshot) =>
    set({
      revision: snapshot.revision,
      globalLevel: snapshot.global_level,
      entries: entriesOf(snapshot),
      loaded: true,
    }),
  apply: (event) => {
    const state = get();
    if (event.revision <= state.revision) return true;
    const gap = state.loaded && event.revision > state.revision + 1;
    const entries = { ...state.entries };
    const id = event.conversation_id;
    if (id !== null) {
      if (event.level && event.source && event.source !== SAFETY_SOURCE.GLOBAL) {
        entries[id] = {
          level: event.level,
          source: event.source,
          expires_at: event.expires_at,
          device_name: event.device_name ?? state.entries[id]?.device_name ?? null,
        };
      } else {
        delete entries[id];
      }
    }
    set({ revision: event.revision, globalLevel: event.global_level, entries });
    // `imported` 不带具体对话（导入、换账号）：一律整份对账。
    return !gap && !(event.reason === SAFETY_REASON.IMPORTED && id === null);
  },
  setDraftLevel: (level) => set({ draftLevel: level }),
  moveDraftTo: (threadId) => {
    const draft = get().draftLevel;
    if (draft === null || threadId === DRAFT_ACTIVATION_KEY) return;
    set((state) => ({
      draftLevel: null,
      pendingByThread: { ...state.pendingByThread, [threadId]: draft },
    }));
  },
  adoptDraftForSend: async (threadId) => {
    const pending = get().pendingByThread[threadId];
    if (pending === undefined) return;
    await setThreadSafety(threadId, pending);
    set((state) => {
      const { [threadId]: _done, ...rest } = state.pendingByThread;
      return { pendingByThread: rest };
    });
  },
  requestValue: (threadId) => {
    const entry = get().entries[threadId];
    return entry ? enabledOf(entry.level) : undefined;
  },
  reset: () => {
    loading = null;
    // 草稿和待写入的选择只在本账号内存里有意义，一并清掉。
    set({ ...INITIAL });
  },
}));

/**
 * 发送入口的闸：这条对话还挂着草稿选的安全档时，返回写入宿主的 Promise（调用方等它成功后重新进入
 * 发送，失败就中止）；没有待写入的返回 `null`，照常发送。
 */
export function pendingDraftSafety(threadId: string): Promise<void> | null {
  const state = useThreadSafetyStore.getState();
  if (!Object.hasOwn(state.pendingByThread, threadId)) return null;
  return state.adoptDraftForSend(threadId);
}

/** 对话当前生效档位（镜像里没有条目时为全局默认）。 */
export function threadSafetyLevel(
  state: Pick<ThreadSafetyState, "entries" | "globalLevel" | "draftLevel" | "pendingByThread">,
  threadKey: string,
): ThreadSafetyLevel {
  if (threadKey === DRAFT_ACTIVATION_KEY) return state.draftLevel ?? state.globalLevel;
  return state.pendingByThread[threadKey] ?? state.entries[threadKey]?.level ?? state.globalLevel;
}

export function threadSafetySource(
  state: Pick<ThreadSafetyState, "entries">,
  threadKey: string,
): ThreadSafetySource {
  return state.entries[threadKey]?.source ?? SAFETY_SOURCE.GLOBAL;
}

/**
 * §9.4 一次性导入旧持久化 `se_thread_safety_v1`：成功（含已导入过返回 0）后删除旧键，失败保留。
 * 只导入真实对话 id，跳过草稿键。
 */
export async function importLegacy(): Promise<void> {
  const key = PERSIST_KEY.THREAD_SAFETY_V1;
  let raw: string | null;
  try {
    raw = await scopedPersistStorage.getItem(key);
  } catch {
    return;
  }
  if (raw === null) return;
  const entries = legacyEntries(raw);
  try {
    if (entries.length > 0) await importThreadSafety(entries);
    await scopedPersistStorage.removeItem(key);
  } catch (error) {
    logger.warn("[thread-safety] legacy import failed; will retry next launch", error);
  }
}

export function legacyEntries(raw: string): { threadId: string; enabled: boolean }[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  const state = (parsed as { state?: { overrideByThread?: unknown } } | null)?.state;
  const overrides = state?.overrideByThread;
  if (!overrides || typeof overrides !== "object" || Array.isArray(overrides)) return [];
  return Object.entries(overrides as Record<string, unknown>)
    .filter(
      (pair): pair is [string, boolean] =>
        typeof pair[1] === "boolean" && pair[0] !== DRAFT_ACTIVATION_KEY && pair[0].length > 0,
    )
    .map(([threadId, enabled]) => ({ threadId, enabled }));
}
