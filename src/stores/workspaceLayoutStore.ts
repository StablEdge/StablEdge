/**
 * 工作区排布的单一真源：那棵横竖可嵌套的布局树。
 *
 * 之所以做成全局 store 而不是某个组件里的 hook 状态：树上的叶子既有文件区 / 对话区，
 * 也有**编辑器的每一个分屏组**，因此「在编辑器标签条上点拆分」和「在布局编辑模式里
 * 把某块拖到别处」改的是同一棵树。编辑器的动作深埋在 `editorStore` 里，够不到 React
 * 上下文，只能靠 store 交汇。
 *
 * 与 `editorStore` 的分工：这里只管**拓扑**（有哪些分屏组、怎么排、各占多少），标签
 * 归属哪个分屏组由 `editorStore` 管。分屏组增减后由 `editorStore.syncEditorPanes`
 * 归一，失去归宿的标签会自动落到仍在的分屏组里。
 *
 * 插件工作区同样是树上的一块，且与常驻工作区一视同仁：位置落库、可任意拖动、可多块
 * 并存。它只在「打开 / 关闭」这件事上不同——关掉是真的从树上摘掉，而不是像常驻工作区
 * 那样藏起来留着位置。
 */
import { create } from "zustand";
import { EDITOR_DEFAULT_PANE_ID, EDITOR_MAX_PANES } from "../components/editor/constants";
import {
  PREF_KEY_CHAT_WORKSPACE_LAYOUT,
  PREF_KEY_CONVERSATION_HIDDEN,
  PREF_KEY_EDITOR_PANEL_HIDDEN,
  PREF_KEY_FILE_PANEL_HIDDEN,
  PREF_KEY_TERMINAL_PANEL_HIDDEN,
} from "../components/Layout/layoutPrefs";
import { useUiPreferences } from "./uiPreferencesStore";
import {
  isFreshChatWorkspacePrefs,
  readWorkspaceLayout,
  serializeWorkspaceLayout,
} from "./workspaceLayoutPrefs";
import { FRESH_INSTALL_WORKSPACE_LAYOUT_ID, officialPaneHidden } from "./workspaceLayoutPresets";
import {
  WORKSPACE_PANE_KIND,
  WORKSPACE_SPLIT_DIRECTION,
  collectEditorPaneIds,
  collectLeafIds,
  collectPluginLeafIds,
  createEditorPaneId,
  defaultWorkspaceLayout,
  editorLeafId,
  hasLeaf,
  moveLeaf as moveLeafInTree,
  removeLeaf,
  setRatioAtPath,
  splitLeafSided,
  withoutPluginLeaves,
  type WorkspaceDropEdge,
  type WorkspaceLeafId,
  type WorkspaceNode,
  type WorkspaceSplitDirection,
} from "./workspaceLayoutTree";
import type { SplitRatioUpdate } from "./workspaceSplitDrag";

/** 插件叶子头一回挂上树时落在哪：锚点、以及落在锚点的哪一侧。 */
export interface PluginLeafAnchor {
  /** 插件挂在这块旁边；锚点不在树上时退回对话区。 */
  anchorLeafId: WorkspaceLeafId;
  /** true = 插件在锚点的左 / 上侧。 */
  newFirst?: boolean;
}

export interface WorkspaceLayoutState {
  /** 完整布局树（含被隐藏的工作区——隐藏只影响渲染，位置要留着）。 */
  root: WorkspaceNode;
  /** 视觉顺序的编辑器分屏组 id；由 `root` 派生，单独存一份以保证选择器引用稳定。 */
  editorPaneIds: string[];
  /** 视觉顺序的插件叶子 id；由 `root` 派生，供启动时按位置恢复各自的会话。 */
  pluginLeafIds: WorkspaceLeafId[];
  /** 偏好回读完成后装载一次真实布局（在那之前先用默认布局占位）。 */
  hydrate: () => void;
  /**
   * 应用官方预设或用户快照。
   *
   * 插件叶子照单全收：预设要能把「当时开着哪几个插件」一起还原。树上多出来的叶子由
   * `pluginWorkspaceStore.restoreFromLayout` 补会话，补不上的它自己会剪掉。
   */
  applyLayout: (root: WorkspaceNode) => void;
  /** 按路径调整某个分割条的比例。 */
  setSplitRatio: (path: readonly number[], ratio: number) => void;
  /** 一次改写多个分割条的比例（拖拽时连带补偿的嵌套分支），只落库一次。 */
  setSplitRatios: (updates: readonly SplitRatioUpdate[]) => void;
  /** 把某块挪到目标块的某一侧；中心落点表示两块互换。 */
  moveLeaf: (
    leafId: WorkspaceLeafId,
    targetLeafId: WorkspaceLeafId,
    edge: WorkspaceDropEdge,
  ) => void;
  /**
   * 在 `sourcePaneId` 旁边新开一个编辑器分屏组，返回新分屏组 id；已达上限或源分屏
   * 不在树上时返回 null。
   */
  splitEditorPane: (
    sourcePaneId: string,
    direction: WorkspaceSplitDirection,
    newFirst?: boolean,
  ) => string | null;
  /** 关掉一个编辑器分屏组；只剩一个时忽略（标签总得有地方待）。 */
  closeEditorPane: (paneId: string) => void;
  /** 把旧版编辑器内部分屏树嫁接到当前唯一的编辑器叶子上（一次性迁移）。 */
  adoptLegacyEditorSplits: (subtree: WorkspaceNode) => void;
  /**
   * 插件工作区打开：把它作为一块挂到锚点旁。
   *
   * 已在树上（上次关窗时记下的位置）则原地不动——这正是「记住位置」的落点。
   */
  attachPluginLeaf: (leafId: WorkspaceLeafId, anchor: PluginLeafAnchor) => void;
  /** 插件工作区关闭：摘掉那一块。 */
  detachPluginLeaf: (leafId: WorkspaceLeafId) => void;
  /** 一次摘掉所有插件块（登出等「整批不该再在场」的时刻）。 */
  detachAllPluginLeaves: () => void;
}

let _hydrated = false;

type DerivedLayout = Pick<WorkspaceLayoutState, "root" | "editorPaneIds" | "pluginLeafIds">;

/** 树一变就同步派生态。 */
function derive(root: WorkspaceNode): DerivedLayout {
  return {
    root,
    editorPaneIds: collectEditorPaneIds(root),
    pluginLeafIds: collectPluginLeafIds(root),
  };
}

/** 排布变动的统一出口：派生 + 落库。 */
function commit(root: WorkspaceNode): DerivedLayout {
  useUiPreferences.getState().set(PREF_KEY_CHAT_WORKSPACE_LAYOUT, serializeWorkspaceLayout(root));
  return derive(root);
}

/** 把某个 leaf 整体换成一棵子树（用于把旧的编辑器分屏树嫁接进来）。 */
function replaceLeaf(
  root: WorkspaceNode,
  leafId: WorkspaceLeafId,
  subtree: WorkspaceNode,
): WorkspaceNode {
  if (root.type === "leaf") return root.leafId === leafId ? subtree : root;
  const first = replaceLeaf(root.children[0], leafId, subtree);
  const second = replaceLeaf(root.children[1], leafId, subtree);
  if (first === root.children[0] && second === root.children[1]) return root;
  return { ...root, children: [first, second] };
}

const initialRoot = defaultWorkspaceLayout(EDITOR_DEFAULT_PANE_ID);

export const useWorkspaceLayoutStore = create<WorkspaceLayoutState>()((set, get) => ({
  ...derive(initialRoot),

  hydrate: () => {
    if (_hydrated) return;
    _hydrated = true;
    const values = useUiPreferences.getState().values;
    const root = readWorkspaceLayout(values);
    set(derive(root));
    // 新用户把新安装预设的显隐写进偏好，避免第一次拖分割条落库树之后被当成「有树的老用户」而四栏全开。
    if (isFreshChatWorkspacePrefs(values)) {
      const hidden = officialPaneHidden(FRESH_INSTALL_WORKSPACE_LAYOUT_ID);
      const { set: setPref } = useUiPreferences.getState();
      setPref(PREF_KEY_FILE_PANEL_HIDDEN, hidden.file ? "1" : "0");
      setPref(PREF_KEY_CONVERSATION_HIDDEN, hidden.conversation ? "1" : "0");
      setPref(PREF_KEY_EDITOR_PANEL_HIDDEN, hidden.editor ? "1" : "0");
      setPref(PREF_KEY_TERMINAL_PANEL_HIDDEN, hidden.terminal ? "1" : "0");
    }
  },

  applyLayout: (root) => {
    set(commit(root));
  },

  setSplitRatio: (path, ratio) => {
    set((s) => commit(setRatioAtPath(s.root, path, ratio)));
  },

  setSplitRatios: (updates) => {
    if (updates.length === 0) return;
    set((s) => commit(updates.reduce((root, u) => setRatioAtPath(root, u.path, u.ratio), s.root)));
  },

  moveLeaf: (leafId, targetLeafId, edge) => {
    set((s) => {
      const next = moveLeafInTree(s.root, leafId, targetLeafId, edge);
      return next === s.root ? {} : commit(next);
    });
  },

  splitEditorPane: (sourcePaneId, direction, newFirst = false) => {
    const { root } = get();
    if (collectEditorPaneIds(root).length >= EDITOR_MAX_PANES) return null;
    const sourceLeaf = editorLeafId(sourcePaneId);
    if (!hasLeaf(root, sourceLeaf)) return null;
    const newPaneId = createEditorPaneId();
    set(commit(splitLeafSided(root, sourceLeaf, editorLeafId(newPaneId), direction, newFirst)));
    return newPaneId;
  },

  closeEditorPane: (paneId) => {
    set((s) => {
      if (collectEditorPaneIds(s.root).length <= 1) return {};
      const leaf = editorLeafId(paneId);
      if (!hasLeaf(s.root, leaf)) return {};
      return commit(removeLeaf(s.root, leaf));
    });
  },

  adoptLegacyEditorSplits: (subtree) => {
    set((s) => {
      const existing = collectEditorPaneIds(s.root);
      // 用户升级后如果已经自己拆过分屏，就别再拿旧快照覆盖他的现状。
      if (existing.length !== 1) return {};
      const grafted = replaceLeaf(s.root, editorLeafId(existing[0]), subtree);
      return grafted === s.root ? {} : commit(grafted);
    });
  },

  attachPluginLeaf: (leafId, { anchorLeafId, newFirst = false }) => {
    set((s) => {
      // 已经在树上：可能是上次关窗时记下的位置，也可能是用户又点了一次「打开」。
      // 两种情况都该维持现状——重挂一次只会把他拖好的位置甩回默认锚点。
      if (hasLeaf(s.root, leafId)) return {};
      const anchor = hasLeaf(s.root, anchorLeafId) ? anchorLeafId : fallbackAnchor(s.root);
      return commit(
        splitLeafSided(s.root, anchor, leafId, WORKSPACE_SPLIT_DIRECTION.ROW, newFirst),
      );
    });
  },

  detachPluginLeaf: (leafId) => {
    set((s) => (hasLeaf(s.root, leafId) ? commit(removeLeaf(s.root, leafId)) : {}));
  },

  detachAllPluginLeaves: () => {
    set((s) => {
      const next = withoutPluginLeaves(s.root);
      return next === s.root ? {} : commit(next);
    });
  },
}));

/** 锚点不在树上时的兜底：对话区一定在（`ensureRequiredLeaves` 保证）。 */
function fallbackAnchor(root: WorkspaceNode): WorkspaceLeafId {
  return hasLeaf(root, WORKSPACE_PANE_KIND.CONVERSATION)
    ? WORKSPACE_PANE_KIND.CONVERSATION
    : collectLeafIds(root)[0];
}

/**
 * 偏好是异步从后端读回来的：首屏先用默认布局占位，读回后装载一次真实布局。
 *
 * 之后布局只由本 store 改写（改写时顺带落库），所以不需要持续跟随偏好值——否则自己
 * 写、自己再读回来会来回抖。偏好读取失败时 `loaded` 不置 true：保持默认布局、不装载。
 */
useUiPreferences.subscribe((state) => {
  if (state.loaded) useWorkspaceLayoutStore.getState().hydrate();
});
if (useUiPreferences.getState().loaded) useWorkspaceLayoutStore.getState().hydrate();

/** 仅供测试：复位装载标记与布局树。 */
export function __resetWorkspaceLayoutForTests(): void {
  _hydrated = false;
  useWorkspaceLayoutStore.setState(derive(defaultWorkspaceLayout(EDITOR_DEFAULT_PANE_ID)));
}
