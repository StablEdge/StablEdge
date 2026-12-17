import type { TabKindPaneBinding } from "../../../stores/editorSplitLayout";
import type { OfficialWorkspaceLayoutId } from "../../../stores/workspaceLayoutPresets";
import {
  WORKSPACE_PANE_KIND,
  collectLeafIds,
  isResidentPaneKind,
  leafKindOf,
  moveLeaf,
  setRatioAtPath,
  type WorkspaceDropEdge,
  type WorkspaceLeafId,
  type WorkspaceNode,
  type WorkspaceResidentPaneKind,
} from "../../../stores/workspaceLayoutTree";
import {
  clampPeekDockRatio,
  type PeekDockSettings,
  type PeekDockSide,
} from "../../chat-peek/peekDockPrefs";
import type { ChatPaneHiddenFlags } from "../chatPaneVisibility";

/** 当前草稿基于哪套预设；null 表示不对应任何预设。 */
export type LayoutDraftSource =
  | { kind: "official"; id: OfficialWorkspaceLayoutId }
  | { kind: "custom"; id: string }
  | null;

export interface LayoutDraftState {
  root: WorkspaceNode;
  tabKindPane: TabKindPaneBinding;
  hidden: ChatPaneHiddenFlags;
  source: LayoutDraftSource;
  /** 选定预设之后又拖动 / 调比例 / 增减过板块，预设条上据此标「未保存」。 */
  modified: boolean;
  /** 临时编辑器设置。不属于任何预设，改它不算「未保存」。 */
  peek: PeekDockSettings;
}

export type DraftPaneKind = keyof ChatPaneHiddenFlags;

function visibleCount(hidden: ChatPaneHiddenFlags): number {
  return Object.values(hidden).filter((value) => !value).length;
}

/**
 * 能否在编辑页里把这块收进托盘。
 *
 * 对话区是工作区的主体，不提供关闭；插件没有显隐开关（关掉就是从树上摘掉），也不进托盘。
 */
export function isClosablePaneKind(
  kind: ReturnType<typeof leafKindOf>,
): kind is Exclude<WorkspaceResidentPaneKind, typeof WORKSPACE_PANE_KIND.CONVERSATION> {
  return isResidentPaneKind(kind) && kind !== WORKSPACE_PANE_KIND.CONVERSATION;
}

export function moveDraftLeaf(
  state: LayoutDraftState,
  leafId: WorkspaceLeafId,
  targetLeafId: WorkspaceLeafId,
  edge: WorkspaceDropEdge,
): LayoutDraftState {
  const root = moveLeaf(state.root, leafId, targetLeafId, edge);
  return root === state.root ? state : { ...state, root, modified: true };
}

export function setDraftRatio(
  state: LayoutDraftState,
  path: readonly number[],
  ratio: number,
): LayoutDraftState {
  const root = setRatioAtPath(state.root, path, ratio);
  return root === state.root ? state : { ...state, root, modified: true };
}

/** 隐藏某类板块；至少留一块可见。 */
export function hideDraftPane(state: LayoutDraftState, kind: DraftPaneKind): LayoutDraftState {
  if (state.hidden[kind] || visibleCount(state.hidden) <= 1) return state;
  return { ...state, hidden: { ...state.hidden, [kind]: true }, modified: true };
}

export function toggleDraftPane(state: LayoutDraftState, kind: DraftPaneKind): LayoutDraftState {
  if (!state.hidden[kind]) return hideDraftPane(state, kind);
  return { ...state, hidden: { ...state.hidden, [kind]: false }, modified: true };
}

export function setDraftPeekSide(state: LayoutDraftState, side: PeekDockSide): LayoutDraftState {
  return state.peek.side === side ? state : { ...state, peek: { ...state.peek, side } };
}

export function setDraftPeekRatio(state: LayoutDraftState, ratio: number): LayoutDraftState {
  const next = clampPeekDockRatio(ratio);
  return state.peek.ratio === next ? state : { ...state, peek: { ...state.peek, ratio: next } };
}

function leavesOfKind(root: WorkspaceNode, kind: DraftPaneKind): WorkspaceLeafId[] {
  return collectLeafIds(root).filter((leafId) => leafKindOf(leafId) === kind);
}

/**
 * 从托盘把板块放回画布的某个落点。
 *
 * 只有一块的种类直接挪到落点；编辑器有多个分屏组时整组搬动会打散用户原来的排布，
 * 所以只恢复显示，各分屏回到原位。
 */
export function showDraftPaneAt(
  state: LayoutDraftState,
  kind: DraftPaneKind,
  targetLeafId: WorkspaceLeafId,
  edge: WorkspaceDropEdge,
): LayoutDraftState {
  const shown: LayoutDraftState = {
    ...state,
    hidden: { ...state.hidden, [kind]: false },
    modified: true,
  };
  const leaves = leavesOfKind(state.root, kind);
  if (leaves.length !== 1) return shown;
  return { ...shown, root: moveLeaf(state.root, leaves[0], targetLeafId, edge) };
}
