import { useEffect, useState } from "react";
import { Folder, Plus, Server } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import {
  CHAT_DROPDOWN_OPTION,
  CHAT_DROPDOWN_OPTION_HOVER,
  CHAT_DROPDOWN_PANEL,
} from "../../components/Chat/dropdownStyles";
import { WORKSPACE_KIND_COMPOSITE } from "../../components/Layout/workspaceSidebar/constants";
import type { CompositeMemberInfo } from "../../generated/commands";
import { EDITOR_TAB_BAR_ICON_BUTTON_CLASS } from "../../shared/ui/workspacePaneStyles";
import { DropdownShell } from "../../shared/ui/overlay";
import { useWorkspaceStore } from "../../stores/workspaceStore";

const EMPTY_COMPOSITE_MEMBERS: CompositeMemberInfo[] = [];

/** 终端工作区的“新建终端”入口；联调组下可选择具体成员项目。 */
export function NewTerminalMenu({
  onCreate,
}: {
  onCreate: (memberWorkspaceUuid?: string) => void;
}) {
  const { t } = useTranslation("editor");
  const [open, setOpen] = useState(false);
  const activeWorkspace = useWorkspaceStore((state) => state.state?.active_workspace ?? null);
  const memberSnapshot = useWorkspaceStore((state) =>
    activeWorkspace ? state.compositeMembers[activeWorkspace.uuid] : undefined,
  );
  const members = memberSnapshot ?? EMPTY_COMPOSITE_MEMBERS;
  const loadMembers = useWorkspaceStore((state) => state.loadCompositeMembers);
  const isComposite = activeWorkspace?.kind === WORKSPACE_KIND_COMPOSITE;
  const choose = (memberWorkspaceUuid: string) => {
    setOpen(false);
    onCreate(memberWorkspaceUuid);
  };

  useEffect(() => {
    if (!isComposite || !activeWorkspace || memberSnapshot !== undefined) return;
    void loadMembers(activeWorkspace.uuid).catch(() => undefined);
  }, [activeWorkspace, isComposite, loadMembers, memberSnapshot]);

  useEffect(() => {
    setOpen(false);
  }, [activeWorkspace?.uuid]);

  if (!isComposite) {
    return (
      <button
        type="button"
        onClick={() => onCreate()}
        className={EDITOR_TAB_BAR_ICON_BUTTON_CLASS}
        title={t("browser.newTerminal")}
        aria-label={t("browser.newTerminal")}
      >
        <Plus size={15} />
      </button>
    );
  }

  return (
    <DropdownShell
      open={open}
      onOpenChange={setOpen}
      placement="bottom-end"
      role="menu"
      offset={4}
      className={`min-w-[190px] overflow-y-auto ${CHAT_DROPDOWN_PANEL}`}
      trigger={({ ref, getReferenceProps }) => (
        <button
          {...getReferenceProps()}
          ref={ref}
          type="button"
          className={EDITOR_TAB_BAR_ICON_BUTTON_CLASS}
          title={t("browser.newTerminal")}
          aria-label={t("browser.newTerminal")}
        >
          <Plus size={15} />
        </button>
      )}
    >
      {members.map((member) => (
        <button
          key={member.workspace_uuid}
          type="button"
          role="menuitem"
          onClick={() => choose(member.workspace_uuid)}
          className={`${CHAT_DROPDOWN_OPTION} ${CHAT_DROPDOWN_OPTION_HOVER}`}
          title={member.path}
        >
          {member.kind === "ssh" ? <Server size={13} /> : <Folder size={13} />}
          <span className="min-w-0 truncate">{member.name}</span>
        </button>
      ))}
      {members.length === 0 && (
        <div role="status" className="px-3 py-2 text-caption text-fg-muted">
          {memberSnapshot === undefined ? t("browser.loading") : `${t("browser.newTerminal")}…`}
        </div>
      )}
    </DropdownShell>
  );
}
