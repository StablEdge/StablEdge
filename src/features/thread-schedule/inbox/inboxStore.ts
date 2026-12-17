/**
 * 「对话定时」页的数据：全部定时项 + 运行记录收件箱（分页、未读、已读）。
 *
 * 宿主是唯一来源：本 store 只缓存最近一次读到的快照，写操作（取消、删除、暂停 / 恢复、标已读）先乐观改本地，
 * 再调命令，失败时重读并记 `lastError`。消息中心的定时条目与「消息」按钮的件数要按全部未读算，
 * 第一页之外的未读由 `loadUnreadRuns` 翻页取齐，放在 `unreadExtra`（见 `unreadRuns.ts`）。宿主事件经 `useThreadScheduleInboxSync` 防抖后调 `refresh`。
 * 登出 / 换号时由 `resetUserStores` 调 `reset`；账号作用域代号变了，旧账号晚到的读取结果直接丢弃。
 */
import { create } from "zustand";
import type {
  ThreadScheduleDto,
  ThreadScheduleRunChangedPayload,
  ThreadScheduleRunDto,
} from "../../../generated/commands";
import {
  currentAccountScopeGeneration,
  isCurrentAccountScopeGeneration,
} from "../../../platform/accountScope";
import { logger } from "../../../platform/log";
import {
  cancelSchedule,
  deleteSchedule,
  listRuns,
  listSchedules,
  markRunsRead,
  setSchedulePaused,
} from "../../../platform/threadSchedule";
import { RUN_LIVE_STATUSES, RUNS_PAGE_SIZE, SCHEDULE_STATUS } from "./constants";
import { DEFAULT_SCHEDULE_FILTER, type ScheduleFilter } from "./scheduleFilters";
import { allUnreadRuns, fetchUnreadRunsOnce, resetUnreadRunsFetch } from "./unreadRuns";

export interface ScheduleInboxState {
  schedules: ThreadScheduleDto[];
  schedulesLoaded: boolean;
  filter: ScheduleFilter;
  runs: ThreadScheduleRunDto[];
  runsLoaded: boolean;
  /** 下一页的 `before`；为 null 表示没有更多。 */
  nextBefore: number | null;
  loadingMore: boolean;
  /** 全部运行记录里的未读数（宿主计数，入口角标用）。 */
  unreadTotal: number;
  /** 第一页之外另取的未读；与 `runs` 重叠时以 `runs` 为准。 */
  unreadExtra: ThreadScheduleRunDto[];
  /** 上次取齐未读时的宿主未读计数；计数没变就不再翻。 */
  unreadFetchedTotal: number | null;
  lastError: string | null;
  loadSchedules: () => Promise<void>;
  cancel: (id: string) => Promise<void>;
  /** 删定时项连同它名下的运行记录（生效中的也直接删，确认由调用方做）。 */
  remove: (id: string) => Promise<void>;
  /** 只在本地抹掉一个定时项和它的运行记录（别的窗口删的，宿主事件 reason = deleted）。 */
  forgetSchedule: (id: string) => void;
  setPaused: (id: string, paused: boolean) => Promise<void>;
  loadRuns: () => Promise<void>;
  loadMoreRuns: () => Promise<void>;
  loadUnreadRuns: () => Promise<void>;
  refresh: () => Promise<void>;
  applyRunChanged: (payload: ThreadScheduleRunChangedPayload) => void;
  markRead: (runIds: string[]) => Promise<void>;
  markAllRead: () => Promise<void>;
  setFilter: (patch: Partial<ScheduleFilter>) => void;
  clearError: () => void;
  reset: () => void;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 新的第一页放前面，后面接着已翻过的更早记录（去重）。 */
function mergeFirstPage(
  page: ThreadScheduleRunDto[],
  existing: ThreadScheduleRunDto[],
  pageHasMore: boolean,
): ThreadScheduleRunDto[] {
  if (!pageHasMore || page.length === 0) return page;
  const ids = new Set(page.map((run) => run.id));
  const oldest = page[page.length - 1].due_at;
  return [...page, ...existing.filter((run) => !ids.has(run.id) && run.due_at < oldest)];
}

const INITIAL = {
  schedules: [],
  schedulesLoaded: false,
  filter: DEFAULT_SCHEDULE_FILTER,
  runs: [],
  runsLoaded: false,
  nextBefore: null,
  loadingMore: false,
  unreadTotal: 0,
  unreadExtra: [],
  unreadFetchedTotal: null,
  lastError: null,
} satisfies Partial<ScheduleInboxState>;

export const useScheduleInboxStore = create<ScheduleInboxState>((set, get) => ({
  ...INITIAL,

  loadSchedules: async () => {
    const generation = currentAccountScopeGeneration();
    try {
      const schedules = await listSchedules(null, true);
      if (!isCurrentAccountScopeGeneration(generation)) return;
      set({ schedules, schedulesLoaded: true });
    } catch (error) {
      if (!isCurrentAccountScopeGeneration(generation)) return;
      logger.warn("thread_schedule_list failed:", error);
      set({ schedulesLoaded: true, lastError: errorText(error) });
    }
  },

  cancel: async (id) => {
    set((s) => ({
      schedules: s.schedules.map((item) =>
        item.id === id ? { ...item, status: SCHEDULE_STATUS.CANCELLED, next_runs: [] } : item,
      ),
    }));
    try {
      await cancelSchedule(id);
    } catch (error) {
      set({ lastError: errorText(error) });
    }
    await get().loadSchedules();
  },

  remove: async (id) => {
    get().forgetSchedule(id);
    try {
      await deleteSchedule(id);
    } catch (error) {
      set({ lastError: errorText(error) });
    }
    await get().refresh();
  },

  forgetSchedule: (id) =>
    set((s) => {
      // 还在跑的那条（claimed / running）宿主会留下，本地也留着，结算后照常显示。
      const kept = (run: ThreadScheduleRunDto) =>
        run.schedule_id !== id || RUN_LIVE_STATUSES.includes(run.status);
      const runs = s.runs.filter(kept);
      const unreadExtra = s.unreadExtra.filter(kept);
      const dropped = allUnreadRuns(s.runs, s.unreadExtra).filter((run) => !kept(run)).length;
      return {
        schedules: s.schedules.filter((item) => item.id !== id),
        runs,
        unreadExtra,
        unreadTotal: Math.max(0, s.unreadTotal - dropped),
      };
    }),

  setPaused: async (id, paused) => {
    const status = paused ? SCHEDULE_STATUS.PAUSED : SCHEDULE_STATUS.ACTIVE;
    set((s) => ({
      schedules: s.schedules.map((item) => (item.id === id ? { ...item, status } : item)),
    }));
    try {
      await setSchedulePaused(id, paused);
    } catch (error) {
      set({ lastError: errorText(error) });
    }
    await get().loadSchedules();
  },

  loadRuns: async () => {
    const generation = currentAccountScopeGeneration();
    try {
      const page = await listRuns(false, RUNS_PAGE_SIZE, null);
      if (!isCurrentAccountScopeGeneration(generation)) return;
      const hasMore = page.next_before !== null;
      set((s) => {
        const runs = mergeFirstPage(page.items, s.runs, hasMore);
        const keptOlder = runs.length > page.items.length;
        return {
          runs,
          runsLoaded: true,
          unreadTotal: page.unread_total,
          nextBefore: keptOlder ? s.nextBefore : page.next_before,
        };
      });
    } catch (error) {
      if (!isCurrentAccountScopeGeneration(generation)) return;
      logger.warn("thread_schedule_runs_list failed:", error);
      set({ runsLoaded: true, lastError: errorText(error) });
    }
  },

  loadMoreRuns: async () => {
    const { nextBefore, loadingMore } = get();
    if (nextBefore === null || loadingMore) return;
    set({ loadingMore: true });
    const generation = currentAccountScopeGeneration();
    try {
      const page = await listRuns(false, RUNS_PAGE_SIZE, nextBefore);
      if (!isCurrentAccountScopeGeneration(generation)) return;
      set((s) => {
        const ids = new Set(s.runs.map((run) => run.id));
        return {
          runs: [...s.runs, ...page.items.filter((run) => !ids.has(run.id))],
          nextBefore: page.next_before,
          unreadTotal: page.unread_total,
          loadingMore: false,
        };
      });
    } catch (error) {
      if (!isCurrentAccountScopeGeneration(generation)) return;
      set({ loadingMore: false, lastError: errorText(error) });
    }
  },

  loadUnreadRuns: async () => {
    const total = get().unreadTotal;
    if (get().unreadFetchedTotal === total) return;
    const generation = currentAccountScopeGeneration();
    set({ unreadFetchedTotal: total });
    try {
      const items = await fetchUnreadRunsOnce();
      if (!isCurrentAccountScopeGeneration(generation)) return;
      set((s) => {
        const read = new Set(s.runs.filter((run) => !run.unread).map((run) => run.id));
        return { unreadExtra: items.filter((run) => !read.has(run.id)) };
      });
    } catch (error) {
      if (!isCurrentAccountScopeGeneration(generation)) return;
      logger.warn("thread_schedule_runs_list (unread) failed:", error);
      set({ unreadFetchedTotal: null });
    }
  },

  refresh: async () => {
    await Promise.all([get().loadSchedules(), get().loadRuns()]);
  },

  applyRunChanged: (payload) => {
    const patch = (run: ThreadScheduleRunDto): ThreadScheduleRunDto =>
      run.id === payload.run_id
        ? {
            ...run,
            status: payload.status,
            delayed: payload.delayed,
            unread: payload.unread,
            exec_thread_id: payload.exec_thread_id,
          }
        : run;
    set((s) => ({
      runs: s.runs.map(patch),
      unreadExtra: s.unreadExtra.map(patch).filter((run) => run.unread),
    }));
  },

  markRead: async (runIds) => {
    const wanted = new Set(runIds);
    if (wanted.size === 0) return;
    set((s) => {
      const unread = allUnreadRuns(s.runs, s.unreadExtra);
      const cleared = unread.filter((run) => wanted.has(run.id)).length;
      return {
        runs: s.runs.map((run) => (wanted.has(run.id) ? { ...run, unread: false } : run)),
        unreadExtra: s.unreadExtra.filter((run) => !wanted.has(run.id)),
        unreadTotal: Math.max(0, s.unreadTotal - cleared),
      };
    });
    try {
      await markRunsRead([...wanted]);
    } catch (error) {
      set({ lastError: errorText(error) });
      await get().loadRuns();
    }
  },

  markAllRead: async () => {
    set((s) => ({
      runs: s.runs.map((run) => ({ ...run, unread: false })),
      unreadExtra: [],
      unreadTotal: 0,
    }));
    try {
      await markRunsRead([]);
    } catch (error) {
      set({ lastError: errorText(error) });
      await get().loadRuns();
    }
  },

  setFilter: (patch) => set((s) => ({ filter: { ...s.filter, ...patch } })),
  clearError: () => set({ lastError: null }),
  reset: () => {
    resetUnreadRunsFetch();
    set(INITIAL);
  },
}));
