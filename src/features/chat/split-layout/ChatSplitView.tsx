import type { ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { useChatStore } from "../../../stores/chatStore";
import { WORKSPACE_SPLIT_DIRECTION } from "../../../stores/workspaceLayoutTree";
import { useChatSplitLayoutStore } from "./chatSplitLayoutStore";
import { flattenChatLayout, reconcileChatLayout, type ChatLayoutRenderNode } from "./chatSplitTree";

/** 同一排里第二块起的分隔线：横排画左边线，竖排画上边线。 */
const DIVIDER_CLASS = {
  [WORKSPACE_SPLIT_DIRECTION.ROW]: "border-l border-line",
  [WORKSPACE_SPLIT_DIRECTION.COLUMN]: "border-t border-line",
} as const;
const SPLIT_FLOW_CLASS = {
  [WORKSPACE_SPLIT_DIRECTION.ROW]: "flex-row",
  [WORKSPACE_SPLIT_DIRECTION.COLUMN]: "flex-col",
} as const;
const NO_DIVIDER = "";

export interface ChatPaneSlotProps {
  groupId: string;
  groupCount: number;
  /** 本栏外框的分隔线类名（排头为空）。 */
  dividerClass: string;
}

interface ChatSplitViewProps {
  renderPane: (props: ChatPaneSlotProps) => ReactNode;
}

function nodeKey(node: ChatLayoutRenderNode): string {
  return node.kind === "pane"
    ? node.groupId
    : `${node.direction}:${node.children.map(nodeKey).join("|")}`;
}

/**
 * 按布局树摆放各栏：没分过上下时就是 `chatGroups` 顺序的一排等分。栏换了父节点会重挂，
 * 但对话视图常驻在 ThreadViewHost 宿主里，只是换槽位，不受影响。
 */
export function ChatSplitView({ renderPane }: ChatSplitViewProps) {
  const groupIds = useChatStore(useShallow((s) => s.chatGroups.map((group) => group.id)));
  const tree = useChatSplitLayoutStore((s) => s.tree);
  const root = flattenChatLayout(reconcileChatLayout(tree, groupIds));
  const groupCount = groupIds.length;

  const render = (node: ChatLayoutRenderNode, dividerClass: string): ReactNode => {
    if (node.kind === "pane") {
      return renderPane({ groupId: node.groupId, groupCount, dividerClass });
    }
    return (
      <div
        key={nodeKey(node)}
        className={`flex min-h-0 min-w-0 flex-1 ${SPLIT_FLOW_CLASS[node.direction]} ${dividerClass}`}
        data-chat-split={node.direction}
      >
        {node.children.map((child, index) =>
          render(child, index === 0 ? NO_DIVIDER : DIVIDER_CLASS[node.direction]),
        )}
      </div>
    );
  };

  return <>{render(root, NO_DIVIDER)}</>;
}
