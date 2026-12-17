import { create } from "zustand";
import { AGENT_OUTPUT_NOTIFICATION_HISTORY_LIMIT } from "../entities/agent-output/constants";
import type { AgentOutputCursor, AgentOutputRow } from "../generated/commands";
import {
  currentAccountScopeGeneration,
  isCurrentAccountScopeGeneration,
} from "../platform/accountScope";
import { logger } from "../platform/log";
import {
  migrateLegacyArtifactReminders,
  readArtifactPinned,
  readArtifactReminders,
  reminderPrefsChanged,
  remindersFromPrefs,
  writeArtifactPinned,
  writeArtifactReminders,
  type ArtifactReminderPrefs,
} from "./artifactOutputPrefs";
import { useUiPreferences } from "./uiPreferencesStore";
import {
  EMPTY_THREAD_VIEW,
  mergeArtifactRows as mergeUnique,
  queryRecentPage,
  removeFromThreadView,
  upsertIntoThreadView,
  type ArtifactThreadView,
} from "./artifactThreadView";

/** 产物窗口的列表范围：全部对话，或只看当前对话。 */
export type ArtifactPanelFilter = "all" | "thread";
/** 主对话里窗口的两个分段：产物 / 问题表；非主对话只有产物。 */
export type ArtifactPanelSection = "artifacts" | "questions";

interface ArtifactOutputState {
  panelOpen: boolean;
  /** 窗口展开在哪一栏（分屏时每栏各有入口）；null 表示不限定，任何一栏都按展开处理。 */
  panelOwner: string | null;
  /** 固定偏好：对话区够宽时窗口常驻，把消息和输入框挤到左侧。只决定「怎么摆」，不决定启动时是否展开。 */
  pinned: boolean;
  /**
   * 窗口此刻是否真的常驻（已固定且对话区放得下），由抽屉量完宽度后写入。
   * 只有常驻时才无视点外部 / Esc；固定但太窄而退回浮层时，它就是普通浮层，必须能失焦收起。
   */
  panelDocked: boolean;
  setPanelDocked: (docked: boolean) => void;
  togglePinned: () => void;
  panelFilter: ArtifactPanelFilter;
  setPanelFilter: (filter: ArtifactPanelFilter) => void;
  panelSection: ArtifactPanelSection;
  setPanelSection: (section: ArtifactPanelSection) => void;
  reminders: ArtifactReminderPrefs;
  setReminders: (patch: Partial<ArtifactReminderPrefs>) => void;
  /**
   * 还没看过的产物（新到在前）。只记在内存里，重启清空：鼠标悬停过、在小窗里点开 / 移除、
   * 拖拽或右键操作过都算看过。
   */
  unseenIds: string[];
  markSeen: (ids: readonly string[]) => void;
  /** 两种提醒都关掉时，每来一件新产物加一，入口据此摇一下。 */
  attentionTick: number;
  notifiedIds: string[];
  items: AgentOutputRow[];
  nextCursor: AgentOutputCursor | null;
  loading: boolean;
  error: boolean;
  openPanel: (filter?: ArtifactPanelFilter, owner?: string, section?: ArtifactPanelSection) => void;
  closePanel: () => void;
  togglePanel: () => void;
  loadInitial: () => Promise<void>;
  loadMore: () => Promise<void>;
  /** 「本对话」视图：按 thread 直接向宿主分页，与「全部」的 items / nextCursor 互不影响。 */
  threadView: ArtifactThreadView;
  /** 拉本对话第一页；`groupBoundaries` 是非递增的分组下界（秒），用来取真实分组计数。 */
  loadThreadInitial: (threadId: string, groupBoundaries: number[]) => Promise<void>;
  loadThreadMore: () => Promise<void>;
  upsert: (item: AgentOutputRow) => boolean;
  remove: (id: string) => void;
  /**
   * 卡片的右键菜单 / 删除确认挂在 body 上，点它们在面板看来是"点到外面"。
   * 持有期间面板忽略这类关闭请求。
   */
  panelHolds: number;
  holdPanel: () => () => void;
  requestClosePanel: () => void;
}

/** 异步返回时视图已切到别的对话（或被新的首页请求取代）就丢弃结果。 */
let threadRequestSeq = 0;

export const useArtifactOutputStore = create<ArtifactOutputState>((set, get) => ({
  // 启动 / 登录一律收起：窗口是用户点入口才打开的，固定只是打开后的摆放偏好。
  panelOpen: false,
  panelOwner: null,
  pinned: readArtifactPinned(),
  panelDocked: false,
  setPanelDocked: (panelDocked) => {
    if (get().panelDocked !== panelDocked) set({ panelDocked });
  },
  togglePinned: () => {
    const pinned = !get().pinned;
    writeArtifactPinned(pinned);
    set({ pinned });
  },
  panelFilter: "all",
  setPanelFilter: (panelFilter) => set({ panelFilter }),
  panelSection: "artifacts",
  setPanelSection: (panelSection) => set({ panelSection }),
  reminders: readArtifactReminders(),
  setReminders: (patch) => {
    const reminders = { ...get().reminders, ...patch };
    writeArtifactReminders(reminders);
    set({ reminders });
  },
  unseenIds: [],
  markSeen: (ids) => {
    if (ids.length === 0) return;
    const seen = new Set(ids);
    set((state) => {
      if (!state.unseenIds.some((id) => seen.has(id))) return {};
      return { unseenIds: state.unseenIds.filter((id) => !seen.has(id)) };
    });
  },
  attentionTick: 0,
  notifiedIds: [],
  items: [],
  nextCursor: null,
  loading: false,
  error: false,
  openPanel: (filter, owner, section) =>
    set((state) => ({
      panelOpen: true,
      panelOwner: owner ?? null,
      panelFilter: filter ?? state.panelFilter,
      panelSection: section ?? state.panelSection,
    })),
  closePanel: () => set({ panelOpen: false, panelOwner: null }),
  togglePanel: () => set((state) => ({ panelOpen: !state.panelOpen, panelOwner: null })),
  loadInitial: async () => {
    const generation = currentAccountScopeGeneration();
    set({ loading: true, error: false });
    try {
      const page = await queryRecentPage({ cursor: null });
      if (!isCurrentAccountScopeGeneration(generation)) return;
      set({
        // Initial load is the authoritative first page for this account. Replacing also prevents
        // records removed by retention from surviving a refresh.
        items: mergeUnique([], page.items),
        nextCursor: page.next_cursor,
        loading: false,
        error: false,
      });
    } catch (error) {
      if (!isCurrentAccountScopeGeneration(generation)) return;
      logger.error("agent_output_list_recent initial error:", error);
      set({ loading: false, error: true });
    }
  },
  loadMore: async () => {
    const { loading, nextCursor } = get();
    if (loading || !nextCursor) return;
    const generation = currentAccountScopeGeneration();
    set({ loading: true, error: false });
    try {
      const page = await queryRecentPage({ cursor: nextCursor });
      if (!isCurrentAccountScopeGeneration(generation)) return;
      set((state) => ({
        items: mergeUnique(state.items, page.items),
        nextCursor: page.next_cursor,
        loading: false,
        error: false,
      }));
    } catch (error) {
      if (!isCurrentAccountScopeGeneration(generation)) return;
      logger.error("agent_output_list_recent page error:", error);
      set({ loading: false, error: true });
    }
  },
  threadView: EMPTY_THREAD_VIEW,
  loadThreadInitial: async (threadId, groupBoundaries) => {
    const generation = currentAccountScopeGeneration();
    const seq = ++threadRequestSeq;
    set((state) => ({
      threadView:
        state.threadView.threadId === threadId
          ? { ...state.threadView, loading: true, error: false }
          : { ...EMPTY_THREAD_VIEW, threadId, loading: true },
    }));
    try {
      const page = await queryRecentPage({ cursor: null, threadId, groupBoundaries });
      if (!isCurrentAccountScopeGeneration(generation) || seq !== threadRequestSeq) return;
      set({
        threadView: {
          threadId,
          items: mergeUnique([], page.items),
          nextCursor: page.next_cursor,
          total: page.total,
          groupCounts: page.group_counts.length > 0 ? page.group_counts : null,
          boundaries: groupBoundaries,
          loading: false,
          error: false,
        },
      });
    } catch (error) {
      if (!isCurrentAccountScopeGeneration(generation) || seq !== threadRequestSeq) return;
      logger.error("agent_output_list_recent thread initial error:", error);
      set((state) => ({ threadView: { ...state.threadView, loading: false, error: true } }));
    }
  },
  loadThreadMore: async () => {
    const { threadId, loading, nextCursor } = get().threadView;
    if (!threadId || loading || !nextCursor) return;
    const generation = currentAccountScopeGeneration();
    const seq = ++threadRequestSeq;
    set((state) => ({ threadView: { ...state.threadView, loading: true, error: false } }));
    try {
      // 翻页只要条目：计数以首页为准，之后由 upsert / remove 就地加减。
      const page = await queryRecentPage({ cursor: nextCursor, threadId });
      if (!isCurrentAccountScopeGeneration(generation) || seq !== threadRequestSeq) return;
      set((state) => ({
        threadView: {
          ...state.threadView,
          items: mergeUnique(state.threadView.items, page.items),
          nextCursor: page.next_cursor,
          loading: false,
          error: false,
        },
      }));
    } catch (error) {
      if (!isCurrentAccountScopeGeneration(generation) || seq !== threadRequestSeq) return;
      logger.error("agent_output_list_recent thread page error:", error);
      set((state) => ({ threadView: { ...state.threadView, loading: false, error: true } }));
    }
  },
  upsert: (item) => {
    let newlyNotified = false;
    set((state) => {
      const alreadyNotified = state.notifiedIds.includes(item.id);
      newlyNotified = !alreadyNotified;
      const items = mergeUnique(state.items, [item]);
      const threadView = upsertIntoThreadView(state.threadView, item);
      // SSE 已确认新产物完成系统级入库，之前的列表加载错误已失效。
      if (alreadyNotified) return { items, threadView, error: false };
      const silent = !state.reminders.peek && !state.reminders.badge && !state.panelOpen;
      return {
        items,
        threadView,
        error: false,
        unseenIds: [item.id, ...state.unseenIds].slice(0, AGENT_OUTPUT_NOTIFICATION_HISTORY_LIMIT),
        attentionTick: silent ? state.attentionTick + 1 : state.attentionTick,
        notifiedIds: [...state.notifiedIds, item.id].slice(
          -AGENT_OUTPUT_NOTIFICATION_HISTORY_LIMIT,
        ),
      };
    });
    return newlyNotified;
  },
  remove: (id) =>
    set((state) => ({
      items: state.items.filter((item) => item.id !== id),
      threadView: removeFromThreadView(state.threadView, id),
      unseenIds: state.unseenIds.filter((unseen) => unseen !== id),
    })),
  panelHolds: 0,
  holdPanel: () => {
    set((state) => ({ panelHolds: state.panelHolds + 1 }));
    let released = false;
    return () => {
      if (released) return;
      released = true;
      set((state) => ({ panelHolds: Math.max(0, state.panelHolds - 1) }));
    };
  },
  requestClosePanel: () => {
    if (get().panelHolds > 0 || get().panelDocked) return;
    set({ panelOpen: false, panelOwner: null });
  },
}));

// 提醒开关存 ui_pref：偏好读回 / 换账号 / 别处改了这两个键时跟着变；第一次读回时搬一次旧版本地值。
useUiPreferences.subscribe((next, prev) => {
  if (next.loaded && !prev.loaded) void migrateLegacyArtifactReminders();
  if (reminderPrefsChanged(next.values, prev.values)) {
    useArtifactOutputStore.setState({ reminders: remindersFromPrefs(next.values) });
  }
});
if (useUiPreferences.getState().loaded) void migrateLegacyArtifactReminders();
