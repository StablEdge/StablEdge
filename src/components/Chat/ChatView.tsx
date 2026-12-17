import "@ant-design/x-markdown/es/XMarkdown/index.css";
import { useCallback, useRef, useState } from "react";
import { useChatStore } from "../../stores/chatStore";
import { chatGroupActiveId, chatGroupTabs } from "../../stores/chatActions/chatGroupActions";
import {
  groupFocusDetail,
  THREAD_SWITCH_REASON,
  type ThreadSwitchReason,
} from "../../stores/chatActions/threadSwitchLog";
import { ThreadHostRegistry } from "../../features/chat/keep-alive/threadHostRegistry";
import { ThreadViewHosts } from "../../features/chat/keep-alive/ThreadViewHost";
import { useMountedThreadsByGroup } from "../../features/chat/keep-alive/useMountedThreadsByGroup";
import {
  THREAD_SLOT_ATTR,
  useThreadHostSlot,
} from "../../features/chat/keep-alive/useThreadHostSlot";
import {
  ChatSplitView,
  type ChatPaneSlotProps,
} from "../../features/chat/split-layout/ChatSplitView";
import { useChatPaneDropEdge } from "../../features/chat/split-layout/chatSplitLayoutStore";
import { PaneDropOverlay } from "../../shared/ui/PaneDropOverlay";
import { overlayPanelProps } from "../../shared/ui/overlay/panelBoundary";
import { ConversationFindTabLayer } from "../../features/conversation-find";
import { ConversationTabs } from "./ConversationTabs";
import { MediaViewer } from "../../features/media/viewer/MediaViewer";
import { ChatResourceContextMenu, type ChatResourceMenuState } from "./ChatResourceContextMenu";
import { resourceFromContextMenu, selectionFromContextMenu } from "./chatResourceTarget";
import { ChatSelectionToolbar } from "./ChatSelectionToolbar";

const EMPTY_SLOT_KEYS: readonly string[] = [];

interface ChatViewProps {
  compact?: boolean;
}

interface ChatGroupPaneProps extends ChatPaneSlotProps {
  registry: ThreadHostRegistry;
  slotKeys: readonly string[];
}

/**
 * 对话区的一栏：自己的标签栏 + 一个对话视图槽位 + 拖标签到边缘时的落点高亮；按下即成为聚焦栏。
 * 视图本身常驻在 `ThreadViewHosts` 的宿主节点里，对话换栏只是宿主换槽位，不重挂。
 */
function ChatGroupPane({
  groupId,
  groupCount,
  dividerClass,
  registry,
  slotKeys,
}: ChatGroupPaneProps) {
  const tabIds = useChatStore((s) => chatGroupTabs(s, groupId));
  const activeId = useChatStore((s) => chatGroupActiveId(s, groupId));
  const focused = useChatStore((s) => s.focusedChatGroupId === groupId);
  const focusChatGroup = useChatStore((s) => s.focusChatGroup);
  const slotRef = useThreadHostSlot(registry, slotKeys);
  const dropEdge = useChatPaneDropEdge(groupId);
  // 诊断：按事件种类记换栏来源（见 threadSwitchLog），聚焦行为本身不变。
  const focusBy = (reason: ThreadSwitchReason) => (event: React.SyntheticEvent<HTMLElement>) =>
    focusChatGroup(groupId, reason, groupFocusDetail(event));

  return (
    <div
      className={`relative flex min-h-0 min-w-0 flex-1 flex-col ${dividerClass}`}
      data-chat-group={groupId}
      data-chat-group-focused={focused ? "true" : "false"}
      // 对话列里弹出的浮层（within="panel"）以这里为边界，不伸进旁边的编辑器 / 浏览器。
      {...overlayPanelProps}
      // 标签的 pointerdown 会 preventDefault（拖拽需要），兼容 mousedown 随之被抑制，
      // 所以以 pointerdown 为主；mousedown / focus 留作兜底。
      onPointerDownCapture={focusBy(THREAD_SWITCH_REASON.GROUP_POINTER_DOWN)}
      onMouseDownCapture={focusBy(THREAD_SWITCH_REASON.GROUP_MOUSE_DOWN)}
      onFocusCapture={focusBy(THREAD_SWITCH_REASON.GROUP_DOM_FOCUS)}
    >
      <ConversationFindTabLayer threadId={activeId}>
        <ConversationTabs
          groupId={groupId}
          tabIds={tabIds}
          activeId={activeId}
          groupCount={groupCount}
        />
      </ConversationFindTabLayer>
      <div ref={slotRef} className="contents" {...{ [THREAD_SLOT_ATTR]: groupId }} />
      <PaneDropOverlay edge={dropEdge} />
    </div>
  );
}

export function ChatView({ compact = false }: ChatViewProps = {}) {
  const [resourceMenu, setResourceMenu] = useState<ChatResourceMenuState | null>(null);
  const closeResourceMenu = useCallback(() => setResourceMenu(null), []);
  const rootRef = useRef<HTMLDivElement>(null);
  const [registry] = useState(() => new ThreadHostRegistry());
  const plan = useMountedThreadsByGroup();
  const setParking = useCallback(
    (element: HTMLDivElement | null) => registry.setParking(element),
    [registry],
  );
  const renderPane = useCallback(
    (pane: ChatPaneSlotProps) => (
      <ChatGroupPane
        key={pane.groupId}
        {...pane}
        registry={registry}
        slotKeys={plan.slotKeys[pane.groupId] ?? EMPTY_SLOT_KEYS}
      />
    ),
    [registry, plan],
  );

  return (
    <div
      ref={rootRef}
      className="flex-1 flex min-h-0 bg-surface transition-colors duration-300"
      onContextMenu={(event) => {
        event.preventDefault();
        const target = resourceFromContextMenu(event);
        const selection = selectionFromContextMenu();
        setResourceMenu(
          target || selection ? { x: event.clientX, y: event.clientY, target, selection } : null,
        );
      }}
    >
      <ChatSplitView renderPane={renderPane} />
      <div ref={setParking} className="contents" />
      <ThreadViewHosts registry={registry} mounts={plan.mounts} compact={compact} />
      <MediaViewer />
      <ChatResourceContextMenu menu={resourceMenu} close={closeResourceMenu} />
      <ChatSelectionToolbar rootRef={rootRef} />
    </div>
  );
}
