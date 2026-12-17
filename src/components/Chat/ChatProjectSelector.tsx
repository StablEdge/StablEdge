/**
 * 对话所属项目选择器（输入框上沿，模式选择器旁）。
 *
 * 空对话可随意换项目，也可在下拉底部直接新建项目（建好即选中）；一旦发出第一条消息即锁定（宿主侧 `thread_set_workspace`
 * 同样拒绝改绑），这样每条对话固定在自己的项目里，可以并行开多个项目的对话工作区。
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { FolderPlus, ICON_SLOT, Lock, SlotIcon } from "../../shared/ui/icons";
import type { WorkspaceInfo } from "../../generated/commands";
import { useChatStore } from "../../stores/chatStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { isThreadWorkspaceLocked } from "../../stores/chatActions/threadWorkspaceAction";
import { workspaceKindIcon } from "../Layout/workspaceSidebar/workspaceKindIcon";
import { DropdownShell } from "../../shared/ui/overlay";
import { useProjectCreation } from "../../features/workspace-create/useProjectCreation";
import { ProjectCreationDialogs } from "../../features/workspace-create/ProjectCreationDialogs";
import { isWorkspaceArchived } from "../../entities/workspace/visibleWorkspaces";
import {
  CHAT_DROPDOWN_CHECK,
  CHAT_DROPDOWN_DIVIDER,
  CHAT_DROPDOWN_OPTION,
  CHAT_DROPDOWN_OPTION_HOVER,
  CHAT_DROPDOWN_OPTION_SELECTED,
  CHAT_DROPDOWN_PANEL,
  CHAT_HEADER_CHIP,
  CHAT_HEADER_CHIP_HOVER,
} from "./dropdownStyles";

const NO_WORKSPACES: WorkspaceInfo[] = [];

const TRIGGER_CLASS = `${CHAT_HEADER_CHIP} min-w-0 max-w-[14rem] text-fg-muted`;

export function ChatProjectSelector({ threadId }: { threadId?: string | null }) {
  const { t } = useTranslation("chat");
  const { t: tWorkspace } = useTranslation("workspace");
  const [open, setOpen] = useState(false);
  const id = threadId ?? null;
  const workspaces = useWorkspaceStore((s) => s.state?.workspaces ?? NO_WORKSPACES);
  const currentUuid = useChatStore((s) =>
    id
      ? (s.threads.find((thread) => thread.id === id)?.workspaceUuid ?? null)
      : s.draftWorkspaceUuid,
  );
  const locked = useChatStore((s) => isThreadWorkspaceLocked(s, id));
  const setThreadWorkspace = useChatStore((s) => s.setThreadWorkspace);
  // 这里只给当前对话挑项目：新建或「打开该项目」都只绑定当前对话，不另开对话。
  const bindProject = (uuid: string) => setThreadWorkspace(id, uuid);
  const projectCreation = useProjectCreation(bindProject, { onOpenExisting: bindProject });

  const current = workspaces.find((ws) => ws.uuid === currentUuid);
  const CurrentIcon = workspaceKindIcon(current?.kind);
  const label = current?.name ?? t("project.none");

  if (locked) {
    return (
      <span
        className={`${TRIGGER_CLASS} cursor-default`}
        title={t("project.lockedHint")}
        data-testid="chat-project-locked"
      >
        <CurrentIcon size={12} className="shrink-0" />
        <span className="min-w-0 truncate">{label}</span>
        <Lock size={11} className="shrink-0 opacity-70" />
      </span>
    );
  }

  const options = [
    { uuid: null as string | null, name: t("project.none"), kind: undefined as string | undefined },
    // 已归档项目不列（设计稿 §3.1）；当前选中的那个保留，勾选状态才对得上。
    ...workspaces
      .filter((ws) => ws.uuid === currentUuid || !isWorkspaceArchived(ws))
      .map((ws) => ({ uuid: ws.uuid as string | null, name: ws.name, kind: ws.kind })),
  ];

  return (
    <div className="relative min-w-0">
      <DropdownShell
        within="panel"
        open={open}
        onOpenChange={setOpen}
        placement="bottom-start"
        className={`min-w-[10rem] max-w-[18rem] max-h-72 overflow-y-auto ${CHAT_DROPDOWN_PANEL}`}
        trigger={({ ref, getReferenceProps }) => (
          <button
            {...getReferenceProps()}
            ref={ref}
            type="button"
            className={`${TRIGGER_CLASS} ${CHAT_HEADER_CHIP_HOVER} hover:text-fg`}
            title={t("project.selectHint")}
            aria-haspopup="listbox"
            aria-expanded={open}
            data-testid="chat-project-trigger"
          >
            <CurrentIcon size={12} className="shrink-0" />
            <span className="min-w-0 truncate">{label}</span>
            <SlotIcon
              slot={ICON_SLOT.COMPOSER_SELECTOR_CHEVRON}
              size={12}
              className={`shrink-0 transition-transform ${open ? "rotate-180" : ""}`}
            />
          </button>
        )}
      >
        {options.map((opt) => {
          const Icon = workspaceKindIcon(opt.kind);
          const selected = opt.uuid === (current ? currentUuid : null);
          return (
            <button
              key={opt.uuid ?? "__none__"}
              type="button"
              role="option"
              aria-selected={selected}
              onClick={() => {
                setOpen(false);
                void setThreadWorkspace(id, opt.uuid);
              }}
              className={`${CHAT_DROPDOWN_OPTION} ${
                selected ? CHAT_DROPDOWN_OPTION_SELECTED : CHAT_DROPDOWN_OPTION_HOVER
              }`}
            >
              <Icon size={12} className={`shrink-0 ${selected ? "text-chat-selected-fg" : ""}`} />
              <span className="min-w-0 flex-1 truncate">{opt.name}</span>
              {selected && (
                <SlotIcon
                  slot={ICON_SLOT.COMPOSER_OPTION_CHECKED}
                  size={12}
                  className={CHAT_DROPDOWN_CHECK}
                />
              )}
            </button>
          );
        })}
        <div className={CHAT_DROPDOWN_DIVIDER} role="separator" />
        <button
          type="button"
          onClick={() => {
            setOpen(false);
            projectCreation.openCreate();
          }}
          className={`${CHAT_DROPDOWN_OPTION} ${CHAT_DROPDOWN_OPTION_HOVER}`}
          data-testid="chat-project-create"
        >
          <FolderPlus size={12} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate">{tWorkspace("sidebar.newProject")}</span>
        </button>
      </DropdownShell>
      <ProjectCreationDialogs
        controller={projectCreation}
        workspaces={workspaces}
        offerStartChat={false}
      />
    </div>
  );
}
