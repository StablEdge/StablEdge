import { MessageSquare } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { Thread } from "../../entities/chat/types";
import { filterThreadsByProject, groupThreadsByTime } from "./threadTimeGroups";
import { resolveThreadDisplayTitle } from "../../stores/chatActions/threadTitle";
import { DropdownShell } from "../../shared/ui/overlay";

interface ConversationHistoryMenuProps {
  threads: Thread[];
  activeThreadId: string | null;
  /** 当前激活会话所属项目；用于只展示同项目会话（null=全局）。 */
  workspaceUuid: string | null;
  onSelect: (id: string) => void;
  onClose: () => void;
  emptyLabel?: string;
}

/**
 * 对话标签栏的"历史"弹层：按当前激活会话所属项目过滤同项目会话，并按最后
 * 修改时间分组（最近 / 2小时 / 10小时 / 昨天 / 之前）。点击任一会话切换过去。
 *
 * 纯展示 + 回调，分组逻辑下沉到 `threadTimeGroups.ts`（可单测）。
 */
export function ConversationHistoryMenu({
  threads,
  activeThreadId,
  workspaceUuid,
  onSelect,
  onClose,
  emptyLabel,
}: ConversationHistoryMenuProps) {
  const { t } = useTranslation("chat");
  const scoped = filterThreadsByProject(threads, workspaceUuid);
  const groups = groupThreadsByTime(scoped, Date.now());

  return (
    <DropdownShell
      within="panel"
      open
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
      placement="bottom-end"
      role="menu"
      offset={4}
      className="w-72 overflow-y-auto rounded-lg border border-line bg-surface-overlay py-1 shadow-lg"
      style={{ maxHeight: "min(24rem, var(--overlay-available-height))" }}
      trigger={({ ref }) => (
        <span ref={ref} aria-hidden className="pointer-events-none inline-block h-0 w-0" />
      )}
    >
      {groups.length === 0 ? (
        <p className="px-3 py-3 text-body text-fg-muted">{emptyLabel ?? t("history.empty")}</p>
      ) : (
        groups.map((group) => (
          <div key={group.id}>
            <p className="px-3 pb-0.5 pt-2 text-body font-medium uppercase tracking-wide text-fg-muted">
              {group.label}
            </p>
            {group.threads.map((thread) => {
              const active = thread.id === activeThreadId;
              const displayTitle = resolveThreadDisplayTitle(thread.title);
              return (
                <button
                  key={thread.id}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onSelect(thread.id);
                    onClose();
                  }}
                  title={displayTitle}
                  className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-body transition-colors ${
                    active
                      ? "bg-surface-active text-fg"
                      : "text-fg-history-inactive hover:bg-surface-hover"
                  }`}
                >
                  <MessageSquare size={13} className="shrink-0 text-fg-muted" />
                  <span className="min-w-0 flex-1 truncate">{displayTitle}</span>
                </button>
              );
            })}
          </div>
        ))
      )}
    </DropdownShell>
  );
}
