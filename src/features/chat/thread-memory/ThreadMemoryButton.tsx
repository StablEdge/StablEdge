import { useState } from "react";
import { useTranslation } from "react-i18next";
import { BookMarked } from "../../../shared/ui/icons";
import { PopoverShell } from "../../../shared/ui/overlay/PopoverShell";
import { UnreadBadge } from "../../../shared/ui/UnreadBadge";
import { UNREAD_BADGE_TONE } from "../../../shared/ui/unreadBadgeConstants";
import { DOCK_ROW_ICON_SIZE } from "../composerDock";
import { THREAD_MEMORY_BADGE_CLASS, THREAD_MEMORY_POPOVER_WIDTH } from "./constants";
import { ThreadMemoryPanel, type ThreadMemoryPanelProps } from "./ThreadMemoryPanel";

/** 鼠标从按钮移到气泡要经过箭头间隙，与用量环同一离开延迟。 */
const POPOVER_LEAVE_DELAY_S = 0.2;
// 弹层限制在对话列内（within="panel"）：列窄时外框收窄，内容跟着缩、换行。
const CONTENT_STYLE = { width: THREAD_MEMORY_POPOVER_WIDTH, maxWidth: "100%" };

/** 输入框上沿右侧、用量环旁的小按钮，角标是条数，点开气泡即面板；升级交出去后收起气泡。 */
export function ThreadMemoryButton({ memory, onUpgrade }: ThreadMemoryPanelProps) {
  const { t } = useTranslation("chat");
  const [open, setOpen] = useState(false);
  const count = memory.entries.length;
  return (
    <PopoverShell
      within="panel"
      open={open}
      onOpenChange={setOpen}
      trigger="click"
      placement="topRight"
      mouseLeaveDelay={POPOVER_LEAVE_DELAY_S}
      title={t("threadMemory.title")}
      content={
        <div style={CONTENT_STYLE}>
          <ThreadMemoryPanel
            memory={memory}
            onUpgrade={
              onUpgrade &&
              ((entry) => {
                setOpen(false);
                onUpgrade(entry);
              })
            }
          />
        </div>
      }
    >
      <button
        type="button"
        data-testid="thread-memory-button"
        aria-label={t("threadMemory.buttonLabel", { count })}
        title={t("threadMemory.buttonLabel", { count })}
        className="relative flex h-6 w-6 shrink-0 items-center justify-center rounded-chat-control text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
      >
        <BookMarked size={DOCK_ROW_ICON_SIZE} />
        <UnreadBadge
          count={count}
          tone={UNREAD_BADGE_TONE.NEUTRAL}
          className={THREAD_MEMORY_BADGE_CLASS}
        />
      </button>
    </PopoverShell>
  );
}
