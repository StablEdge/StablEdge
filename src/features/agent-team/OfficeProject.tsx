import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown } from "../../shared/ui/icons";
import { DropdownShell } from "../../shared/ui/overlay";
import {
  CONTEXT_MENU_PANEL_CLASS,
  contextMenuItemClass,
} from "../../shared/ui/overlay/ContextMenuShell";
import { TEAM_MICRO_ICON_SIZE } from "./constants";
import { projectIcon, useProjectName, useProjectOptions } from "./officeProjects";
import { setOfficeWorkspace } from "./officeWorkspace";
import { useTeamErrorText } from "./teamErrors";

/** 项目列表，新建办公室与切换项目共用。 */
export function ProjectOptionList({
  value,
  onPick,
}: {
  value: string | null;
  onPick: (uuid: string | null) => void;
}) {
  const options = useProjectOptions(value);
  return (
    <div role="listbox" className="max-h-60 overflow-y-auto">
      {options.map((option) => {
        const Icon = projectIcon(option.kind);
        const selected = option.uuid === value;
        return (
          <button
            key={option.uuid ?? "__none__"}
            type="button"
            role="option"
            aria-selected={selected}
            onClick={() => onPick(option.uuid)}
            className={`${contextMenuItemClass()} ${selected ? "bg-surface-active text-fg" : ""}`}
          >
            <Icon size={TEAM_MICRO_ICON_SIZE} className="shrink-0" />
            <span className="min-w-0 truncate">{option.name}</span>
          </button>
        );
      })}
    </div>
  );
}

/** 办公室标题下的项目标签，点开换项目；团队还在工作时变灰。 */
export function OfficeProjectChip({
  threadId,
  workspaceUuid,
  busy,
}: {
  threadId: string;
  workspaceUuid: string | null;
  busy: boolean;
}) {
  const { t } = useTranslation("pages");
  const errorText = useTeamErrorText();
  const projectName = useProjectName();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = useProjectOptions(workspaceUuid).find((option) => option.uuid === workspaceUuid);
  const Icon = projectIcon(current?.kind);
  const pick = async (uuid: string | null) => {
    setOpen(false);
    setError(null);
    try {
      if (!(await setOfficeWorkspace(threadId, uuid))) setError(t("agentTeam.project.busy"));
    } catch (failure) {
      setError(errorText(failure));
    }
  };

  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <DropdownShell
        open={open && !busy}
        onOpenChange={setOpen}
        placement="bottom-start"
        className={`w-64 ${CONTEXT_MENU_PANEL_CLASS}`}
        trigger={({ ref, getReferenceProps }) => (
          <button
            {...getReferenceProps()}
            ref={ref}
            type="button"
            disabled={busy}
            title={t(busy ? "agentTeam.project.busy" : "agentTeam.project.switch")}
            aria-haspopup="listbox"
            aria-expanded={open && !busy}
            className="inline-flex min-w-0 max-w-56 items-center gap-1 rounded-full border border-line bg-surface px-2 py-0.5 text-caption text-fg-secondary transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Icon size={TEAM_MICRO_ICON_SIZE} className="shrink-0" />
            <span className="min-w-0 truncate">{projectName(workspaceUuid)}</span>
            <ChevronDown size={TEAM_MICRO_ICON_SIZE} className="shrink-0" />
          </button>
        )}
      >
        <ProjectOptionList value={workspaceUuid} onPick={(uuid) => void pick(uuid)} />
        <p className="mx-1.5 mb-1 mt-1.5 rounded-lg bg-warning-soft px-3 py-2 text-micro text-warning">
          {t("agentTeam.project.switchHint")}
        </p>
      </DropdownShell>
      {error && <span className="text-micro text-danger">{error}</span>}
    </span>
  );
}
