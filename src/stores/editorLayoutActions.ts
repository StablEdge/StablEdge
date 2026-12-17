/**
 * 编辑工作区分屏动作切片（从 `editorStore` 拆出，控制单文件体量）。
 *
 * 只编排「归属 + 焦点」，不复制 tab 内容：tab 数据仍存于全局 `tabs`，`tabPaneId` 记录
 * 归属，`panes[].activeTabId` 记录各 pane 激活 tab。分屏的**排布**不在这里——每个分屏
 * 组是工作区布局树上的一个叶子，拆分 / 关闭都委托给 `workspaceLayoutStore`，改完由
 * `syncEditorPanes` 把归属归一回来。
 */
import { EDITOR_DEFAULT_PANE_ID } from "../components/editor/constants";
import {
  parseTabKindPane,
  reconcileEditorPaneLayout,
  repointTabKindPane,
  type EditorPaneState,
  type TabKindPaneBinding,
} from "./editorSplitLayout";
import { markSplitLayoutRestored, readSplitLayoutSnapshot } from "./editorPersistence";
import { useWorkspaceLayoutStore } from "./workspaceLayoutStore";
import { slidePaneClosed } from "./paneCloseSlideStore";
import {
  dropEdgeToSplit,
  editorLeafId,
  type WorkspaceDropEdge,
  type WorkspaceSplitDirection,
} from "./workspaceLayoutTree";
import { isBrowserTab, type EditorTab, type EditorTabKind } from "./editorTabs";
import {
  guardPluginMove,
  guardPluginSwitch,
} from "../features/plugin-editors/pluginEditorLeaveGuard";

/** 默认单分屏状态（根 pane，无归属、无激活、无种类固定）。 */
export function defaultEditorLayout(): {
  panes: EditorPaneState[];
  activePaneId: string;
  tabPaneId: Record<string, string>;
  tabKindPane: TabKindPaneBinding;
} {
  return {
    panes: [{ id: EDITOR_DEFAULT_PANE_ID, activeTabId: null }],
    activePaneId: EDITOR_DEFAULT_PANE_ID,
    tabPaneId: {},
    tabKindPane: {},
  };
}

/** 分屏动作子集（并入 `EditorState`）。 */
export interface LayoutActions {
  /** 聚焦某个 pane（其激活 tab 成为全局 activeKey）。 */
  setActivePane: (paneId: string) => void;
  /** 在指定 pane 内激活某个 tab（同时聚焦该 pane）。 */
  selectTabInPane: (paneId: string, tabId: string) => void;
  /** 拆分指定 pane（默认拆分当前 active pane）；已达上限则忽略。 */
  splitPane: (direction: WorkspaceSplitDirection, paneId?: string) => void;
  /** 关闭指定分屏；仅剩一个 pane 时忽略，其名下 tab 回退到相邻 pane。 */
  closeEditorPane: (paneId: string) => void;
  /** 把某个 tab 移动到指定 pane 并在该 pane 激活。 */
  moveTabToPane: (tabId: string, paneId: string) => void;
  /** 拖入另一标签栏：改变 pane 归属，并按目标标签/栏尾重排。 */
  mergeTabIntoPane: (
    tabId: string,
    paneId: string,
    targetTabId: string | null,
    placement: "before" | "after",
  ) => void;
  /**
   * 拖拽标签到目标 pane 的某条边触发分屏：按边新开一个分屏组（左/上落在前侧），把该
   * tab 移入并激活。已达分屏上限则退化为把 tab 移入目标 pane（不分屏）。
   */
  splitPaneWithTab: (tabId: string, targetPaneId: string, edge: WorkspaceDropEdge) => void;
  /**
   * 把某个标签种类固定到指定分屏：此后该种类新打开的标签一律落到这里，并把已打开
   * 的同类标签一次性收拢过来。`paneId` 传 null 解除固定。
   */
  setTabKindPane: (kind: EditorTabKind, paneId: string | null) => void;
  /** 布局树里的分屏组集合变了：按新集合把归属与焦点归一回自洽。 */
  syncEditorPanes: () => void;
  /** 启动期恢复分屏快照（在 session 恢复之后调用）。 */
  restoreSplitLayout: () => Promise<void>;
}

// 仅声明本切片读写的字段，避免反向 import `EditorState` 造成循环依赖。
interface LayoutActionsStore {
  tabs: EditorTab[];
  activeKey: string | null;
  panes: EditorPaneState[];
  activePaneId: string;
  tabPaneId: Record<string, string>;
  tabKindPane: TabKindPaneBinding;
}
type Set = (
  updater: Partial<LayoutActionsStore> | ((s: LayoutActionsStore) => Partial<LayoutActionsStore>),
) => void;
type Get = () => LayoutActionsStore;

function bumpBrowserAccess(tabs: EditorTab[], tabId: string): EditorTab[] {
  return tabs.map((t) =>
    t.id === tabId && isBrowserTab(t) ? { ...t, lastAccessed: Date.now() } : t,
  );
}

/** 按布局树当前的分屏组集合归一归属 / 焦点，并顺带自愈失效的种类固定项。 */
function reconcileAgainstLayout(state: LayoutActionsStore): Partial<LayoutActionsStore> {
  const paneIds = useWorkspaceLayoutStore.getState().editorPaneIds;
  const result = reconcileEditorPaneLayout({
    tabs: state.tabs,
    activeKey: state.activeKey,
    panes: state.panes,
    tabPaneId: state.tabPaneId,
    tabKindPane: state.tabKindPane,
    paneIds,
    activePaneId: state.activePaneId,
  });
  return {
    panes: result.panes,
    tabPaneId: result.tabPaneId,
    activePaneId: result.activePaneId,
    activeKey: result.activeKey,
    // 指向已关闭分屏的固定项跟着标签一起搬到接收分屏——用户要的是「这类东西归在
    // 一起」，关掉一个分屏不代表放弃这个分组。
    tabKindPane: repointTabKindPane(state.tabKindPane, paneIds, result.activePaneId),
  };
}

export function createLayoutActions(set: Set, get: Get): LayoutActions {
  // 切走 / 移走插件标签先问离开确认（§3.4 E4）：有常驻实例的只隐藏、不拦，否则按卸载拦。
  const actions: LayoutActions = {
    setActivePane: (paneId) => {
      set((s) => {
        const pane = s.panes.find((p) => p.id === paneId);
        if (!pane) return {};
        return { activePaneId: paneId, activeKey: pane.activeTabId };
      });
    },

    selectTabInPane: (paneId, tabId) => {
      const again = () => actions.selectTabInPane(paneId, tabId);
      if (guardPluginSwitch(get(), tabId, again, paneId)) return;
      set((s) => ({
        tabs: bumpBrowserAccess(s.tabs, tabId),
        activePaneId: paneId,
        activeKey: tabId,
        tabPaneId: { ...s.tabPaneId, [tabId]: paneId },
        panes: s.panes.map((p) => (p.id === paneId ? { ...p, activeTabId: tabId } : p)),
      }));
    },

    splitPane: (direction, paneId) => {
      const target = paneId ?? get().activePaneId;
      const newPaneId = useWorkspaceLayoutStore.getState().splitEditorPane(target, direction);
      if (!newPaneId) return;
      set((s) => ({ panes: [...s.panes, { id: newPaneId, activeTabId: null }] }));
    },

    closeEditorPane: (paneId) => {
      const layout = useWorkspaceLayoutStore.getState();
      // 只剩一个分屏时布局会拒绝关闭；此时不能先播滑出、再弹回原位。
      if (layout.editorPaneIds.length <= 1) return;
      slidePaneClosed(editorLeafId(paneId), () =>
        useWorkspaceLayoutStore.getState().closeEditorPane(paneId),
      );
    },

    moveTabToPane: (tabId, paneId) => {
      const again = () => actions.moveTabToPane(tabId, paneId);
      if (guardPluginMove(get(), tabId, paneId, again)) return;
      set((s) => {
        if (!s.panes.some((p) => p.id === paneId)) return {};
        return {
          activePaneId: paneId,
          activeKey: tabId,
          tabPaneId: { ...s.tabPaneId, [tabId]: paneId },
          panes: s.panes.map((p) => (p.id === paneId ? { ...p, activeTabId: tabId } : p)),
        };
      });
    },

    mergeTabIntoPane: (tabId, paneId, targetTabId, placement) => {
      const again = () => actions.mergeTabIntoPane(tabId, paneId, targetTabId, placement);
      if (guardPluginMove(get(), tabId, paneId, again)) return;
      set((s) => {
        if (!s.panes.some((pane) => pane.id === paneId)) return {};
        if (!s.tabs.some((tab) => tab.id === tabId)) return {};
        if (targetTabId && s.tabPaneId[targetTabId] !== paneId) return {};
        const oldPaneId = s.tabPaneId[tabId];
        const tabs = reorderTabsForPaneDrop(
          s.tabs,
          s.tabPaneId,
          tabId,
          paneId,
          targetTabId,
          placement,
        );
        const tabPaneId = { ...s.tabPaneId, [tabId]: paneId };
        const panes = s.panes.map((pane) => {
          if (pane.id === paneId) return { ...pane, activeTabId: tabId };
          if (pane.id !== oldPaneId || pane.activeTabId !== tabId) return pane;
          const fallback =
            tabs.find((tab) => tabPaneId[tab.id] === oldPaneId && tab.id !== tabId)?.id ?? null;
          return { ...pane, activeTabId: fallback };
        });
        return { tabs, tabPaneId, panes, activePaneId: paneId, activeKey: tabId };
      });
    },

    splitPaneWithTab: (tabId, targetPaneId, edge) => {
      const again = () => actions.splitPaneWithTab(tabId, targetPaneId, edge);
      if (guardPluginMove(get(), tabId, targetPaneId, again)) return;
      const state = get();
      if (!state.tabs.some((t) => t.id === tabId)) return;
      if (!state.panes.some((p) => p.id === targetPaneId)) return;
      const split = dropEdgeToSplit(edge);
      const newPaneId = split
        ? useWorkspaceLayoutStore
            .getState()
            .splitEditorPane(targetPaneId, split.direction, split.newFirst)
        : null;
      // 中心落点或已达分屏上限：不分屏，仅把 tab 移入目标 pane。
      const destPaneId = newPaneId ?? targetPaneId;
      if (!newPaneId && state.tabPaneId[tabId] === targetPaneId) return;
      set((s) => ({
        panes: newPaneId
          ? [...s.panes, { id: newPaneId, activeTabId: tabId }]
          : s.panes.map((p) => (p.id === destPaneId ? { ...p, activeTabId: tabId } : p)),
        tabPaneId: { ...s.tabPaneId, [tabId]: destPaneId },
        activePaneId: destPaneId,
        activeKey: tabId,
      }));
    },

    setTabKindPane: (kind, paneId) => {
      set((s) => {
        const tabKindPane = { ...s.tabKindPane };
        if (!paneId) {
          if (!(kind in tabKindPane)) return {};
          delete tabKindPane[kind];
          return { tabKindPane };
        }
        if (tabKindPane[kind] === paneId) return {};
        if (!s.panes.some((p) => p.id === paneId)) return {};
        tabKindPane[kind] = paneId;
        // 「固定」的意思是这类东西都在这儿，所以已打开的同类标签一并收拢过去；此后
        // 用户仍可把单个标签拖走，只有下一个新标签才会再落回来。
        const tabPaneId = { ...s.tabPaneId };
        for (const tab of s.tabs) {
          if (tab.kind === kind) tabPaneId[tab.id] = paneId;
        }
        return { tabKindPane, tabPaneId };
      });
    },

    syncEditorPanes: () => {
      set(reconcileAgainstLayout(get()));
    },

    restoreSplitLayout: async () => {
      const snapshot = await readSplitLayoutSnapshot();
      if (snapshot) {
        // 旧版本把分屏排布存在编辑器自己的快照里；把它嫁接进布局树，用户拆好的分屏
        // 不会因为升级而合并回一块。
        if (snapshot.legacyEditorSplit) {
          useWorkspaceLayoutStore.getState().adoptLegacyEditorSplits(snapshot.legacyEditorSplit);
        }
        set({
          panes: snapshot.panes,
          tabPaneId: snapshot.tabPaneId,
          tabKindPane: parseTabKindPane(snapshot.tabKindPane),
          activePaneId:
            snapshot.activePaneId || useWorkspaceLayoutStore.getState().editorPaneIds[0],
        });
      }
      // 立即按当前 tabs 归一，建立自洽基线，再标记已恢复（之后变更才落库）。
      const normalized = reconcileAgainstLayout(get());
      set(normalized);
      markSplitLayoutRestored({
        panes: normalized.panes ?? [],
        tabPaneId: normalized.tabPaneId ?? {},
        tabKindPane: normalized.tabKindPane ?? {},
        activePaneId: normalized.activePaneId ?? EDITOR_DEFAULT_PANE_ID,
      });
    },
  };
  return actions;
}

export function reorderTabsForPaneDrop(
  tabs: EditorTab[],
  ownership: Record<string, string>,
  tabId: string,
  paneId: string,
  targetTabId: string | null,
  placement: "before" | "after",
): EditorTab[] {
  const moved = tabs.find((tab) => tab.id === tabId);
  if (!moved) return tabs;
  const next = tabs.filter((tab) => tab.id !== tabId);
  if (targetTabId) {
    const targetIndex = next.findIndex((tab) => tab.id === targetTabId);
    if (targetIndex < 0) return tabs;
    next.splice(placement === "after" ? targetIndex + 1 : targetIndex, 0, moved);
    return next;
  }
  let insertAt = -1;
  next.forEach((tab, index) => {
    if (ownership[tab.id] === paneId) insertAt = index + 1;
  });
  next.splice(insertAt < 0 ? next.length : insertAt, 0, moved);
  return next;
}
