import { useCallback, useMemo, useState } from "react";
import { useEditorStore } from "../../../stores/editorStore";
import { useUiPreferences } from "../../../stores/uiPreferencesStore";
import {
  profileRoot,
  readCustomLayoutProfiles,
  upsertCustomLayoutProfile,
  type CustomLayoutProfile,
} from "../../../stores/workspaceLayoutProfiles";
import {
  FRESH_INSTALL_WORKSPACE_LAYOUT_ID,
  officialLayoutTabKindPane,
  officialPaneHidden,
  officialWorkspaceLayout,
  type OfficialWorkspaceLayoutId,
} from "../../../stores/workspaceLayoutPresets";
import { useWorkspaceLayoutStore } from "../../../stores/workspaceLayoutStore";
import type {
  WorkspaceDropEdge,
  WorkspaceLeafId,
  WorkspaceRenderNode,
} from "../../../stores/workspaceLayoutTree";
import {
  DEFAULT_PEEK_DOCK_SETTINGS,
  readPeekDockSettings,
  writePeekDockSettings,
  type PeekDockSettings,
  type PeekDockSide,
} from "../../chat-peek/peekDockPrefs";
import { applyWorkspaceLayoutSnapshot } from "../applyWorkspaceLayoutSnapshot";
import { readChatPaneHiddenFlags, type ChatPaneHiddenFlags } from "../chatPaneVisibility";
import {
  checkpoint,
  commitChange,
  createHistory,
  redo as redoHistory,
  replacePresent,
  undo as undoHistory,
  type DraftHistory,
} from "./layoutDraftHistory";
import {
  hideDraftPane,
  moveDraftLeaf,
  setDraftPeekRatio,
  setDraftPeekSide,
  setDraftRatio,
  showDraftPaneAt,
  toggleDraftPane,
  type DraftPaneKind,
  type LayoutDraftSource,
  type LayoutDraftState,
} from "./layoutDraftOps";
import { detectDraftSource } from "./layoutDraftSource";
import { projectDraftLayout } from "./projectDraftLayout";

export type { DraftPaneKind, LayoutDraftSource } from "./layoutDraftOps";

export interface LayoutDraft {
  /** 完整草稿，供拖放前试算「放下去会变成什么样」。 */
  state: LayoutDraftState;
  /** 只含可见叶子的草稿投影，喂给中间的画布。 */
  visibleRoot: WorkspaceRenderNode | null;
  hidden: ChatPaneHiddenFlags;
  source: LayoutDraftSource;
  /** 选定预设之后又改过。 */
  modified: boolean;
  /** 相对进入编辑页时是否有改动。 */
  dirty: boolean;
  canUndo: boolean;
  canRedo: boolean;
  move: (leafId: WorkspaceLeafId, targetLeafId: WorkspaceLeafId, edge: WorkspaceDropEdge) => void;
  /** 开始拖分隔条：记一次历史，之后的 `setRatio` 不再逐帧记。 */
  beginResize: () => void;
  setRatio: (path: readonly number[], ratio: number) => void;
  hidePane: (kind: DraftPaneKind) => void;
  showPaneAt: (kind: DraftPaneKind, targetLeafId: WorkspaceLeafId, edge: WorkspaceDropEdge) => void;
  applyOfficial: (id: OfficialWorkspaceLayoutId) => void;
  applyCustom: (profile: CustomLayoutProfile) => void;
  togglePane: (kind: DraftPaneKind) => void;
  peek: PeekDockSettings;
  setPeekSide: (side: PeekDockSide) => void;
  /** 拖宽度过程中调用（先 `beginResize`），不逐帧记历史。 */
  setPeekRatio: (ratio: number) => void;
  undo: () => void;
  redo: () => void;
  /** 恢复默认：套用全新安装时的官方布局与临时编辑器默认设置（可撤销）。 */
  reset: () => void;
  /** 把草稿写回真实工作区。 */
  commit: () => void;
  /** 以给定名字存成自定义预设，再写回真实工作区。 */
  saveAs: (name: string) => void;
}

function readCurrentLayout(): LayoutDraftState {
  const root = useWorkspaceLayoutStore.getState().root;
  const hidden = readChatPaneHiddenFlags();
  const profiles = readCustomLayoutProfiles(useUiPreferences.getState().values);
  return {
    root,
    tabKindPane: useEditorStore.getState().tabKindPane,
    hidden,
    source: detectDraftSource(root, hidden, profiles),
    modified: false,
    peek: readPeekDockSettings(),
  };
}

/**
 * 布局编辑页的草稿。
 *
 * 编辑页里的拖动、调比例、选预设、显隐板块都只改这份草稿，「应用」才一次性写回；「取消」
 * 直接丢弃，所以不需要在进入时给真实布局拍快照再回滚。
 */
export function useLayoutDraft(): LayoutDraft {
  const [initial] = useState<LayoutDraftState>(readCurrentLayout);
  const [history, setHistory] = useState<DraftHistory<LayoutDraftState>>(() =>
    createHistory(initial),
  );
  const draft = history.present;

  const change = useCallback((update: (current: LayoutDraftState) => LayoutDraftState) => {
    setHistory((current) => commitChange(current, update(current.present)));
  }, []);

  const visibleRoot = useMemo(
    () => projectDraftLayout(draft.root, draft.hidden),
    [draft.root, draft.hidden],
  );

  const move = useCallback(
    (leafId: WorkspaceLeafId, targetLeafId: WorkspaceLeafId, edge: WorkspaceDropEdge) =>
      change((current) => moveDraftLeaf(current, leafId, targetLeafId, edge)),
    [change],
  );

  const beginResize = useCallback(() => setHistory(checkpoint), []);

  const setRatio = useCallback((path: readonly number[], ratio: number) => {
    setHistory((current) => replacePresent(current, setDraftRatio(current.present, path, ratio)));
  }, []);

  const hidePane = useCallback(
    (kind: DraftPaneKind) => change((current) => hideDraftPane(current, kind)),
    [change],
  );

  const showPaneAt = useCallback(
    (kind: DraftPaneKind, targetLeafId: WorkspaceLeafId, edge: WorkspaceDropEdge) =>
      change((current) => showDraftPaneAt(current, kind, targetLeafId, edge)),
    [change],
  );

  const togglePane = useCallback(
    (kind: DraftPaneKind) => change((current) => toggleDraftPane(current, kind)),
    [change],
  );

  const applyOfficial = useCallback(
    (id: OfficialWorkspaceLayoutId) =>
      change((current) => ({
        root: officialWorkspaceLayout(id),
        tabKindPane: officialLayoutTabKindPane(id),
        hidden: officialPaneHidden(id),
        source: { kind: "official", id },
        modified: false,
        peek: current.peek,
      })),
    [change],
  );

  const applyCustom = useCallback(
    (profile: CustomLayoutProfile) => {
      const root = profileRoot(profile);
      if (!root) return;
      change((current) => ({
        root,
        tabKindPane: profile.tabKindPane,
        // 老预设只存了树：显隐沿用草稿当前值，与顶栏下拉的应用语义一致。
        hidden: profile.panes?.hidden ?? current.hidden,
        source: { kind: "custom", id: profile.id },
        modified: false,
        peek: current.peek,
      }));
    },
    [change],
  );

  const undo = useCallback(() => setHistory(undoHistory), []);
  const redo = useCallback(() => setHistory(redoHistory), []);
  const reset = useCallback(
    () =>
      change(() => ({
        root: officialWorkspaceLayout(FRESH_INSTALL_WORKSPACE_LAYOUT_ID),
        tabKindPane: officialLayoutTabKindPane(FRESH_INSTALL_WORKSPACE_LAYOUT_ID),
        hidden: officialPaneHidden(FRESH_INSTALL_WORKSPACE_LAYOUT_ID),
        source: { kind: "official", id: FRESH_INSTALL_WORKSPACE_LAYOUT_ID },
        modified: false,
        peek: DEFAULT_PEEK_DOCK_SETTINGS,
      })),
    [change],
  );

  const setPeekSide = useCallback(
    (side: PeekDockSide) => change((current) => setDraftPeekSide(current, side)),
    [change],
  );

  const setPeekRatio = useCallback((ratio: number) => {
    setHistory((current) => replacePresent(current, setDraftPeekRatio(current.present, ratio)));
  }, []);

  const commit = useCallback(() => {
    applyWorkspaceLayoutSnapshot(draft.root, draft.tabKindPane, { hidden: draft.hidden });
    writePeekDockSettings(draft.peek);
    const editor = useEditorStore.getState();
    // 编辑器从隐藏变为显示时给个主页，免得新打开的一栏是空白。
    if (!draft.hidden.editor && editor.tabs.length === 0) editor.openHome();
  }, [draft]);

  const saveAs = useCallback(
    (name: string) => {
      upsertCustomLayoutProfile({
        name,
        root: draft.root,
        tabKindPane: draft.tabKindPane,
        panes: { hidden: draft.hidden },
      });
      commit();
    },
    [commit, draft],
  );

  return {
    state: draft,
    visibleRoot,
    hidden: draft.hidden,
    source: draft.source,
    modified: draft.modified,
    dirty: draft !== initial,
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
    move,
    beginResize,
    setRatio,
    hidePane,
    showPaneAt,
    applyOfficial,
    applyCustom,
    togglePane,
    peek: draft.peek,
    setPeekSide,
    setPeekRatio,
    undo,
    redo,
    reset,
    commit,
    saveAs,
  };
}
