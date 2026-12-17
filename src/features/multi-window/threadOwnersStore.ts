/**
 * 多窗口：一个对话同一时间只在一个窗口里「打开」（出现在该窗口任一分栏的标签里）。
 *
 * 缓存「别的窗口打开着哪些对话」，切换对话、侧栏标记据此同步判断；宿主登记时硬校验，
 * 缓存偶尔落后也不会让两个窗口同开一条。本文件是叶子模块，store 层（chatActions、
 * bootThread）直接引它；对外 API 统一从 `threadOwners.ts` 导出（那边要引 chatStore）。
 */
import { create } from "zustand";
import type { WindowThreadOwner } from "../../generated/commands";
import { CommandError } from "../../platform/invoke";
import { logger } from "../../platform/log";
import {
  currentWindowLabel,
  focusThreadWindow,
  listWindowThreadOwners,
} from "../../platform/windowIdentity";
import { THREAD_OWNER_ERROR } from "./constants";

interface ThreadOwnersState {
  /** 对话 id → 打开着它的**别的**窗口 label（不含本窗口）。 */
  owners: Record<string, string>;
  /** 向宿主重拉（宿主只返回别的窗口的登记）。 */
  refresh: () => Promise<void>;
  /** 用 `window_thread_owners_changed` 的全量登记整表替换，滤掉本窗口。 */
  replace: (list: readonly WindowThreadOwner[]) => void;
  /** 补记几条（`window_threads_sync` 退回的 `rejected`），不动其余条目。 */
  merge: (list: readonly WindowThreadOwner[]) => void;
}

function toOwners(list: readonly WindowThreadOwner[], ownLabel: string | null) {
  return Object.fromEntries(
    list
      .filter((owner) => owner.window_label !== ownLabel)
      .map((owner) => [owner.thread_id, owner.window_label]),
  );
}

/** 每次事件写入都换代：比它早发出的重拉结果回来时直接丢掉，不覆盖更新的登记。 */
let revision = 0;

export const useThreadOwnersStore = create<ThreadOwnersState>((set) => ({
  owners: {},
  refresh: async () => {
    const started = revision;
    try {
      const list = await listWindowThreadOwners();
      if (started === revision) set({ owners: toOwners(list, null) });
    } catch (error) {
      logger.warn(`读取对话所在窗口失败: ${String(error)}`);
    }
  },
  replace: (list) => {
    revision += 1;
    set({ owners: toOwners(list, currentWindowLabel()) });
  },
  merge: (list) => {
    revision += 1;
    set((s) => ({ owners: { ...s.owners, ...toOwners(list, currentWindowLabel()) } }));
  },
}));

function dropOwner(threadId: string): void {
  revision += 1;
  useThreadOwnersStore.setState((s) => {
    const { [threadId]: _dropped, ...owners } = s.owners;
    return { owners };
  });
}

/** 宿主错误码；不是宿主命令错误时为 null。 */
export function commandErrorCode(error: unknown): string | null {
  return CommandError.is(error) ? error.code : null;
}

/** 打开着该对话的「另一个」窗口 label；没在别的窗口打开 → null。非 hook。 */
export function threadOwnerWindow(threadId: string | null | undefined): string | null {
  if (!threadId) return null;
  return useThreadOwnersStore.getState().owners[threadId] ?? null;
}

/** 同 {@link threadOwnerWindow}，订阅式：登记一变就重渲染。 */
export function useThreadOwnerWindow(threadId: string | null | undefined): string | null {
  return useThreadOwnersStore((s) => (threadId ? (s.owners[threadId] ?? null) : null));
}

type FocusOutcome = "focused" | "not-elsewhere" | "failed";

async function focusOwner(threadId: string): Promise<FocusOutcome> {
  try {
    await focusThreadWindow(threadId);
    return "focused";
  } catch (error) {
    const notElsewhere = commandErrorCode(error) === THREAD_OWNER_ERROR.NOT_IN_OTHER_WINDOW;
    // 宿主说没有别的窗口开着它：缓存已过期，先摘掉这条，重拉失败也不会一直往外交。
    if (notElsewhere) dropOwner(threadId);
    logger.warn(`切到对话所在窗口失败 thread=${threadId}: ${String(error)}`);
    await useThreadOwnersStore.getState().refresh();
    return notElsewhere ? "not-elsewhere" : "failed";
  }
}

/** 切换到所在窗口。true = 已交给另一个窗口；false = 没在别的窗口打开（调用方可就地打开）。 */
export async function focusThreadOwnerWindow(threadId: string): Promise<boolean> {
  return (await focusOwner(threadId)) === "focused";
}

/** {@link focusIfOpenElsewhere} 退回就地打开时放行一次，避免再被自己拦回去。 */
let bypassThreadId: string | null = null;

/**
 * switchThread 用的同步判断：缓存显示别的窗口开着它 → 发起 focus 并返回 true，调用方放弃本窗口切换。
 * 宿主回 `THREAD_NOT_IN_OTHER_WINDOW`（缓存过期）时调 `openHere` 就地打开一次；其它失败只记日志。
 */
export function focusIfOpenElsewhere(threadId: string, openHere?: () => void): boolean {
  if (bypassThreadId === threadId) return false;
  if (!threadOwnerWindow(threadId)) return false;
  void focusOwner(threadId).then((outcome) => {
    if (outcome !== "not-elsewhere" || !openHere) return;
    bypassThreadId = threadId;
    try {
      openHere();
    } finally {
      bypassThreadId = null;
    }
  });
  return true;
}
