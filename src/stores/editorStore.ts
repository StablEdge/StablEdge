/**
 * 富编辑/渲染容器的状态装配门面：打开的文件 / 浏览器标签、激活标签、脏标记与诊断
 * 标记。
 *
 * 标签模型是 discriminated union（见 `editorTabs.ts`）：文件标签承载编辑/预览，
 * 浏览器标签承载内嵌 WebView 页面。文件 IO 经 Tauri 安全网关命令（`FS_*`），
 * 浏览器标签生命周期经 `browser_tab_*` 命令（`browserTabManager.ts` 封装），
 * 前端不直接触盘 / 不持有 WebView 句柄（B1/SEC1，方案 §6）。
 *
 * 动作按域拆成切片工厂以控制单文件体量，本文件只做装配：
 * - `browserTabActions`：内嵌浏览器标签保活 / 导航 / LRU
 * - `editorFileActions`：文件标签生命周期 + 会话恢复
 * - `editorMarkerActions`：诊断错误 / 警告计数
 */
import { create } from "zustand";
import {
  createBrowserActions,
  type BrowserActions,
  type OpenBrowserTabOptions,
} from "./browserTabActions";
import { createFileActions, type FileActions } from "./editorFileActions";
import { createMarkerActions, type MarkerActions } from "./editorMarkerActions";
import {
  createLayoutActions,
  defaultEditorLayout,
  type LayoutActions,
} from "./editorLayoutActions";
import { persistSession, persistSplitLayout } from "./editorPersistence";
import {
  isSameLayoutResult,
  reconcileEditorPaneLayout,
  type EditorPaneState,
  type TabKindPaneBinding,
} from "./editorSplitLayout";
import { isBrowserTab, isFileTab, type EditorTab } from "./editorTabs";
import { reconcileBrowserWebviews } from "./browserTabManager";
import { useWorkspaceLayoutStore } from "./workspaceLayoutStore";

export type { EditorTab, FileEditorTab, BrowserEditorTab, EditorTabKind } from "./editorTabs";
export type { OpenBrowserTabOptions };

// 浏览器标签运行期动作（保活 / 导航 / LRU）、文件标签、诊断标记、分屏布局
// 分别拆到各自切片，经对应接口并入本状态。
export interface EditorState extends BrowserActions, FileActions, MarkerActions, LayoutActions {
  tabs: EditorTab[];
  /** 文件正文独立于标签/布局元数据，输入时只替换当前 path 的内容记录。 */
  documentContentByPath: Record<string, string>;
  activeKey: string | null;
  errorsByPath: Record<string, number>;
  warningsByPath: Record<string, number>;
  revealRequest: { path: string; startLine: number; endLine: number; nonce: number } | null;
  /** 上次会话恢复中途进程退出，本次文件标签都等手动加载（只在内存，驱动提示条）。 */
  restoreSafeMode: boolean;
  /** 各 pane 运行态（身份 + 激活 tab）；归属关系存在 `tabPaneId`。 */
  panes: EditorPaneState[];
  /** 当前聚焦的 pane id（新打开 tab / 拆分的目标）。 */
  activePaneId: string;
  /** tab→pane 归属表：保证同一 tab 只在一个 pane 渲染。 */
  tabPaneId: Record<string, string>;
  /** 标签种类→pane 固定表：决定新打开的标签落到哪个分屏。 */
  tabKindPane: TabKindPaneBinding;
}

export const useEditorStore = create<EditorState>()((set, get) => ({
  ...createBrowserActions(set, get),
  ...createFileActions(set, get),
  ...createMarkerActions(set, get),
  ...createLayoutActions(set, get),

  tabs: [],
  documentContentByPath: {},
  activeKey: null,
  errorsByPath: {},
  warningsByPath: {},
  revealRequest: null,
  restoreSafeMode: false,
  ...defaultEditorLayout(),
}));

let lastBrowserReconcileKey = "";
let lastLayoutReconcileKey = "";
let lastSessionPersistKey = "";

// 布局树里的分屏组增减（拆分 / 关闭 / 拖到别的工作区旁边）只改拓扑，不改归属；这里
// 把变化转成一次归一，让失去归宿的标签落到仍在的分屏组里。
useWorkspaceLayoutStore.subscribe((state, prev) => {
  if (state.editorPaneIds === prev.editorPaneIds) return;
  useEditorStore.getState().syncEditorPanes();
});

// 订阅副作用：先把分屏归属归一到自洽态（幂等，stable 后才落库），再做会话持久化与
// 浏览器 WebView 对账。归一改写状态会再次触发本订阅，靠 `isSameLayoutResult` 收敛。
useEditorStore.subscribe((state) => {
  const paneIds = useWorkspaceLayoutStore.getState().editorPaneIds;
  const layoutKey = JSON.stringify({
    tabs: state.tabs.map((tab) => [tab.id, tab.kind]),
    activeKey: state.activeKey,
    panes: state.panes,
    tabPaneId: state.tabPaneId,
    tabKindPane: state.tabKindPane,
    paneIds,
    activePaneId: state.activePaneId,
  });
  if (layoutKey !== lastLayoutReconcileKey) {
    lastLayoutReconcileKey = layoutKey;
    const layout = reconcileEditorPaneLayout({
      tabs: state.tabs,
      activeKey: state.activeKey,
      panes: state.panes,
      tabPaneId: state.tabPaneId,
      tabKindPane: state.tabKindPane,
      paneIds,
      activePaneId: state.activePaneId,
    });
    const current = {
      panes: state.panes,
      tabPaneId: state.tabPaneId,
      activePaneId: state.activePaneId,
      activeKey: state.activeKey,
    };
    if (!isSameLayoutResult(layout, current)) {
      useEditorStore.setState({
        panes: layout.panes,
        tabPaneId: layout.tabPaneId,
        activePaneId: layout.activePaneId,
        activeKey: layout.activeKey,
      });
      return;
    }
    persistSplitLayout({
      panes: layout.panes,
      tabPaneId: layout.tabPaneId,
      tabKindPane: state.tabKindPane,
      activePaneId: layout.activePaneId,
    });
  }

  const sessionKey = JSON.stringify({
    activeKey: state.activeKey,
    tabs: state.tabs.map((tab) =>
      isFileTab(tab) ? { kind: tab.kind, id: tab.id, pinned: tab.pinned } : tab,
    ),
  });
  if (sessionKey !== lastSessionPersistKey) {
    lastSessionPersistKey = sessionKey;
    persistSession(state.tabs, state.activeKey);
  }

  const browserTabs = state.tabs.filter(isBrowserTab);
  const browserKey = browserTabs.map((tab) => tab.id).join("\n");
  if (browserKey !== lastBrowserReconcileKey) {
    lastBrowserReconcileKey = browserKey;
    void reconcileBrowserWebviews(browserTabs);
  }
});
