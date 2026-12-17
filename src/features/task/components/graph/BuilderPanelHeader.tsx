/**
 * AI 搭建面板的标签栏：会话标签 + 历史 / 新建 / 停靠↔浮动 / 关闭。
 * 浮动模式下整条标签栏是浮窗的拖拽区（按钮、标签本身不触发拖动，见 `BuilderPanel`）。
 */
import { useState } from "react";
import { LoadingOutlined } from "@ant-design/icons";
import {
  GripHorizontal,
  History,
  MessageSquare,
  PanelRight,
  PictureInPicture,
  Plus,
  X,
} from "../../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { ConversationHistoryMenu } from "../../../../components/Chat/ConversationHistoryMenu";
import type { Thread } from "../../../../entities/chat/types";
import { FLOATING_WINDOW_DRAG_HANDLE_ATTR } from "../../../../shared/ui/overlay";
import {
  WorkspaceTabBar,
  type TabReorderPlacement,
  type WorkspaceTabItem,
} from "../../../../shared/ui/WorkspaceTabBar";
import type { TaskBuilderConversation } from "../../builder/taskBuilderStore";
import type { TaskBuilderPanelMode } from "../../builder/taskBuilderTypes";
import { BUILDER_FLOATING_HEADER_CLASS } from "./graphChromeConstants";

const HEADER_ICON_BUTTON_CLASS =
  "flex h-7 w-7 items-center justify-center rounded text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg-secondary";

export interface BuilderPanelHeaderProps {
  mode: TaskBuilderPanelMode;
  conversations: TaskBuilderConversation[];
  openConversations: TaskBuilderConversation[];
  activeThreadId: string | null;
  streamingConversationId: string | null;
  onModeChange: (mode: TaskBuilderPanelMode) => void;
  onCreateConversation: () => void;
  onSwitchConversation: (threadId: string) => void;
  onCloseConversation: (threadId: string) => void;
  onReorderConversation: (dragId: string, targetId: string, placement: TabReorderPlacement) => void;
  onClose: () => void;
}

function toHistoryThreads(items: TaskBuilderConversation[]): Thread[] {
  return items.map((item) => ({
    id: item.id,
    title: item.title,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  }));
}

export function BuilderPanelHeader({
  mode,
  conversations,
  openConversations,
  activeThreadId,
  streamingConversationId,
  onModeChange,
  onCreateConversation,
  onSwitchConversation,
  onCloseConversation,
  onReorderConversation,
  onClose,
}: BuilderPanelHeaderProps) {
  const { t } = useTranslation("tasks");
  const { t: tChat } = useTranslation("chat");
  const [historyOpen, setHistoryOpen] = useState(false);
  const floating = mode === "floating";
  const tabItems: WorkspaceTabItem[] = openConversations.map((conversation) => ({
    id: conversation.id,
    title: conversation.title,
    active: conversation.id === activeThreadId,
    icon:
      conversation.id === streamingConversationId ? (
        <LoadingOutlined className="shrink-0 text-fg-muted text-caption" />
      ) : (
        <MessageSquare size={13} className="shrink-0 text-fg-muted" />
      ),
  }));

  return (
    <div
      className={`min-w-0 shrink-0 ${floating ? BUILDER_FLOATING_HEADER_CLASS : ""}`}
      {...(floating ? { [FLOATING_WINDOW_DRAG_HANDLE_ATTR]: "true" } : {})}
    >
      <WorkspaceTabBar
        tabs={tabItems}
        onSelect={onSwitchConversation}
        onClose={onCloseConversation}
        onReorder={onReorderConversation}
        closeTitle={tChat("tabs.closeTab")}
        rightActions={
          <>
            <button
              type="button"
              onClick={() => setHistoryOpen((open) => !open)}
              className={HEADER_ICON_BUTTON_CLASS}
              title={t("builder.history")}
              aria-label={t("builder.history")}
            >
              <History size={15} />
            </button>
            <button
              type="button"
              onClick={onCreateConversation}
              className={HEADER_ICON_BUTTON_CLASS}
              title={tChat("tabs.newThread")}
              aria-label={tChat("tabs.newThread")}
            >
              <Plus size={15} />
            </button>
            <button
              type="button"
              onClick={() => onModeChange(floating ? "docked" : "floating")}
              className={HEADER_ICON_BUTTON_CLASS}
              title={floating ? t("builder.dock") : t("builder.float")}
              aria-label={floating ? t("builder.dock") : t("builder.float")}
            >
              {floating ? <PanelRight size={14} /> : <PictureInPicture size={14} />}
            </button>
            <button
              type="button"
              onClick={onClose}
              className={HEADER_ICON_BUTTON_CLASS}
              title={t("action.close")}
              aria-label={t("action.close")}
            >
              <X size={14} />
            </button>
            {floating && <GripHorizontal size={14} className="mx-1 shrink-0 text-fg-subtle" />}
            {historyOpen && (
              <ConversationHistoryMenu
                threads={toHistoryThreads(conversations)}
                activeThreadId={activeThreadId}
                workspaceUuid={null}
                emptyLabel={t("builder.historyEmpty")}
                onSelect={onSwitchConversation}
                onClose={() => setHistoryOpen(false)}
              />
            )}
          </>
        }
      />
    </div>
  );
}
