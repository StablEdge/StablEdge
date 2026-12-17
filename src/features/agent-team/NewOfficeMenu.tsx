import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronLeft, Plus } from "../../shared/ui/icons";
import {
  CONTEXT_MENU_DIVIDER_CLASS,
  CONTEXT_MENU_PANEL_CLASS,
  contextMenuItemClass,
} from "../../shared/ui/overlay/ContextMenuShell";
import { DropdownShell } from "../../shared/ui/overlay/DropdownShell";
import { TEAM_ICON_SIZE, TEAM_MICRO_ICON_SIZE, TEAM_PRIMARY_BUTTON_CLASS } from "./constants";
import { ProjectOptionList } from "./OfficeProject";
import { useTeamLibraryStore } from "./teamLibraryStore";
import type { Team } from "./types";

/** 「新建办公室」：先选团队，菜单原地换成项目列表（默认不绑定项目），再创建。 */
export function NewOfficeMenu({
  error,
  onCreate,
}: {
  error: string | null;
  onCreate: (team: Team, workspaceUuid: string | null) => void;
}) {
  const { t } = useTranslation("pages");
  const teams = useTeamLibraryStore((state) => state.teams);
  const [open, setOpen] = useState(false);
  const [team, setTeam] = useState<Team | null>(null);
  const [workspaceUuid, setWorkspaceUuid] = useState<string | null>(null);
  const toggle = (next: boolean) => {
    setOpen(next);
    setTeam(null);
    setWorkspaceUuid(null);
  };

  return (
    <div className="p-3">
      <DropdownShell
        open={open}
        onOpenChange={toggle}
        offset={4}
        matchTriggerWidth
        role={team ? "dialog" : "menu"}
        className={CONTEXT_MENU_PANEL_CLASS}
        trigger={({ ref, getReferenceProps }) => (
          <button
            {...getReferenceProps()}
            ref={ref}
            type="button"
            className={`${TEAM_PRIMARY_BUTTON_CLASS} w-full`}
          >
            <Plus size={TEAM_ICON_SIZE} />
            {t("agentTeam.conv.new")}
          </button>
        )}
      >
        {team ? (
          <>
            <p className="flex items-center gap-2 px-3 py-1.5 text-micro text-fg-subtle">
              <span className="min-w-0 flex-1 truncate">
                {t("agentTeam.project.pickTitle", { team: team.name })}
              </span>
              <button
                type="button"
                onClick={() => setTeam(null)}
                className="inline-flex shrink-0 items-center text-fg-muted hover:text-fg"
              >
                <ChevronLeft size={TEAM_MICRO_ICON_SIZE} />
                {t("agentTeam.project.backToTeams")}
              </button>
            </p>
            <ProjectOptionList value={workspaceUuid} onPick={setWorkspaceUuid} />
            <div className={CONTEXT_MENU_DIVIDER_CLASS} />
            <div className="flex items-center gap-2 px-3 py-1">
              <span className="min-w-0 flex-1 text-micro text-fg-subtle">
                {t("agentTeam.project.laterHint")}
              </span>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onCreate(team, workspaceUuid);
                }}
                className={TEAM_PRIMARY_BUTTON_CLASS}
              >
                {t("agentTeam.project.create")}
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="px-3 py-1.5 text-micro text-fg-subtle">
              {t(teams.length > 0 ? "agentTeam.conv.pickTeam" : "agentTeam.conv.noTeams")}
            </p>
            {teams.map((item) => (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                onClick={() => setTeam(item)}
                className={contextMenuItemClass()}
              >
                {item.name}
              </button>
            ))}
          </>
        )}
      </DropdownShell>
      {error && <p className="mt-2 text-caption text-danger">{error}</p>}
    </div>
  );
}
