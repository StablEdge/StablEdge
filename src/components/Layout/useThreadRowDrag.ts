import type { PointerEvent } from "react";
import { buildContextReference } from "../../components/Chat/chatInput";
import type { ContextReference } from "../../entities/chat";
import { startContextReferenceDrag } from "../../platform/contextReferenceDrag";
import { useChatStore } from "../../stores/chatStore";
import { resolveThreadDisplayTitle } from "../../stores/chatActions/threadTitle";
import { SIDEBAR_DRAG_KIND } from "../../features/workspace-order/constants";
import { claimSidebarDrag } from "../../features/workspace-order/sidebarDragSession";
import type { SidebarThreadDropResolver } from "../../features/chat/sidebarFolders/sidebarDropTarget";

interface ThreadRowDragOptions {
  threadId: string;
  displayTitle: string;
  /** 按光标位置解析侧栏落点（分组 / 项目根层 / 另一条对话）。 */
  resolveDropTarget?: SidebarThreadDropResolver;
  /** 拖拽真正开始 / 结束时回调（fork 分组据此把竖线画成虚线、显示释放落点）。 */
  onDragStateChange?: (dragging: boolean) => void;
  /** 按下时这次拖拽带上的对话（多选时是整批，含本行）；不传只拖本行。 */
  dragIds?: () => readonly string[];
}

function titleOf(id: string): string {
  const thread = useChatStore.getState().threads.find((item) => item.id === id);
  return resolveThreadDisplayTitle(thread?.title ?? id);
}

/**
 * 侧栏对话行的指针拖拽：把这条对话（多选时整批）拖进聊天输入框变成引用 chip，或拖到侧栏落点。
 * 位移未超阈值不进入拖拽，不影响点击切换；preventDefault 阻止 WebView2 把按住拖动
 * 识别为原生文本拖拽。
 */
export function useThreadRowDrag({
  threadId,
  displayTitle,
  resolveDropTarget,
  onDragStateChange,
  dragIds,
}: ThreadRowDragOptions): (e: PointerEvent<HTMLButtonElement>) => void {
  return (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const ids = dragIds?.() ?? [threadId];
    const batch = ids.length > 1 ? ids : undefined;
    const refs = ids
      .map((id) =>
        buildContextReference({
          kind: "conversation",
          title: id === threadId ? displayTitle : titleOf(id),
          target: id,
        }),
      )
      .filter((ref): ref is ContextReference => ref !== null && ref !== undefined);
    if (refs.length === 0) return;
    let release: (() => void) | null = null;
    startContextReferenceDrag(refs, e.clientX, e.clientY, {
      resolveDropTarget: resolveDropTarget
        ? (x, y) =>
            batch ? resolveDropTarget(threadId, x, y, batch) : resolveDropTarget(threadId, x, y)
        : undefined,
      onDragStart: () => {
        release = claimSidebarDrag(SIDEBAR_DRAG_KIND.thread);
        onDragStateChange?.(true);
      },
      onDragEnd: () => {
        release?.();
        onDragStateChange?.(false);
      },
    });
  };
}
