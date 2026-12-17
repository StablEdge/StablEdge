/**
 * 「把标签拖到某个分屏的某条边」的落点态。
 *
 * 各个分屏组现在是工作区布局树上彼此独立的叶子，可能被摆到工作区的任意角落，没有共同
 * 的父组件能持有这份状态；因此落点态提到 store 里，由标签条上报坐标、各分屏自己订阅
 * 「我是不是当前落点」。命中判定统一走 `elementFromPoint`，跟树的形状无关。
 *
 * 同一次标签拖拽还有第二种落点：聊天输入卡片。落在那里不是移动标签，而是把标签
 * 指向的对象（文件 / 网页 / 子代理）作为附件 / 引用放进输入框，见
 * {@link chatPayloadFromEditorTab}。两种落点互斥，输入框优先。
 */
import { create } from "zustand";
import { useEditorStore } from "../../stores/editorStore";
import { WORKSPACE_DROP_EDGE, type WorkspaceDropEdge } from "../../stores/workspaceLayoutTree";
import { paneDropEdgeAt, type PaneDropHit } from "../../shared/ui/paneDropZone";
import {
  deliverPathsToChat,
  deliverReferencesToChat,
  isOverChatDropzone,
  setChatDropActive,
} from "../../platform/localFileDrag";
import { EDITOR_PANE_DATA_ATTR } from "./constants";
import { chatPayloadFromEditorTab } from "./tabToChatReference";

type DropZone = PaneDropHit;

interface TabDropZoneState {
  zone: DropZone | null;
  /** 标签拖拽进行中（离开标签条后）；插件编辑器保活层据此让出指针命中。 */
  dragging: boolean;
  setZone: (zone: DropZone | null) => void;
}

const useTabDropZoneStore = create<TabDropZoneState>()((set) => ({
  zone: null,
  dragging: false,
  setZone: (zone) => set({ zone }),
}));

function setTabDragging(dragging: boolean): void {
  if (useTabDropZoneStore.getState().dragging === dragging) return;
  useTabDropZoneStore.setState({ dragging });
}

/**
 * 订阅「标签拖拽中」的变化。同步回调：浮在分屏上的层（插件 iframe）要在下一次
 * `elementFromPoint` 之前让出命中，否则落点判定找不到下面的分屏。
 */
export function subscribeTabDragActive(listener: (active: boolean) => void): () => void {
  return useTabDropZoneStore.subscribe((next, prev) => {
    if (next.dragging !== prev.dragging) listener(next.dragging);
  });
}

export function isPointInWorkspaceTabBar(x: number, y: number): boolean {
  return Boolean(document.elementFromPoint(x, y)?.closest("[data-workspace-tab-bar]"));
}

/** 由光标位置 hit-test 出落点分屏 + 边；落在标签条上或无分屏时返回 null。 */
function zoneFromPoint(x: number, y: number): DropZone | null {
  return paneDropEdgeAt(x, y, EDITOR_PANE_DATA_ATTR);
}

export function onTabDragMove(_tabId: string, x: number, y: number): void {
  setTabDragging(true);
  const overChat = isOverChatDropzone(x, y);
  setChatDropActive(overChat);
  useTabDropZoneStore.getState().setZone(overChat ? null : zoneFromPoint(x, y));
}

/** 标签落进聊天输入框：按标签种类投递为文件附件或对象引用；不可投递的标签返回 false。 */
function dropTabIntoChat(tabId: string): boolean {
  const tab = useEditorStore.getState().tabs.find((t) => t.id === tabId);
  const payload = tab ? chatPayloadFromEditorTab(tab) : null;
  if (!payload) return false;
  return "paths" in payload
    ? deliverPathsToChat(payload.paths)
    : deliverReferencesToChat(payload.refs);
}

/** 松手：落在输入框 → 投递为附件 / 引用；中心落点只把标签挪过去，四边则在该侧新开一个分屏组。 */
export function onTabDrop(tabId: string, x: number, y: number): boolean {
  // 先按穿透后的命中算落点，再恢复浮层的指针命中。
  try {
    return dropTabAt(tabId, x, y);
  } finally {
    setTabDragging(false);
  }
}

function dropTabAt(tabId: string, x: number, y: number): boolean {
  if (isOverChatDropzone(x, y)) {
    setChatDropActive(false);
    useTabDropZoneStore.getState().setZone(null);
    return dropTabIntoChat(tabId);
  }
  if (isPointInWorkspaceTabBar(x, y)) {
    useTabDropZoneStore.getState().setZone(null);
    return false;
  }
  const zone = zoneFromPoint(x, y);
  useTabDropZoneStore.getState().setZone(null);
  if (!zone) return false;
  const editor = useEditorStore.getState();
  if (zone.edge === WORKSPACE_DROP_EDGE.CENTER) {
    if (editor.tabPaneId[tabId] === zone.paneId) return false;
    editor.moveTabToPane(tabId, zone.paneId);
    return true;
  }
  editor.splitPaneWithTab(tabId, zone.paneId, zone.edge);
  return true;
}

export function onTabDragEnd(): void {
  setTabDragging(false);
  setChatDropActive(false);
  useTabDropZoneStore.getState().setZone(null);
}

/** 本分屏当前是否为落点，是则给出落在哪条边。 */
export function useTabDropEdge(paneId: string): WorkspaceDropEdge | null {
  return useTabDropZoneStore((s) => (s.zone?.paneId === paneId ? s.zone.edge : null));
}
