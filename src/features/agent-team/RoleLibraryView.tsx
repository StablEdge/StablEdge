import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus, Search } from "../../shared/ui/icons";
import { FIELD_BARE_INPUT_CLASS, FIELD_SHELL_CLASS } from "../../shared/ui/fieldControlStyles";
import {
  TEAM_CARD_GRID_CLASS,
  TEAM_ICON_SIZE,
  TEAM_NEW_CARD_CLASS,
  TEAM_ORG_ICON_SIZE,
  TEAM_PRIMARY_BUTTON_CLASS,
} from "./constants";
import { LibraryGate } from "./LibraryGate";
import { RoleCard } from "./RoleCard";
import { RoleEditorDialog } from "./RoleEditor";
import { emptyRole, teamsUsingRole, useTeamLibraryStore } from "./teamLibraryStore";
import { TransferImportButton } from "./TeamTransferControls";
import type { TeamRole } from "./types";

export function RoleLibraryView() {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto @container">
      <LibraryGate>
        <RoleLibrary />
      </LibraryGate>
    </div>
  );
}

function RoleLibrary() {
  const { t } = useTranslation("pages");
  const roles = useTeamLibraryStore((state) => state.roles);
  const teams = useTeamLibraryStore((state) => state.teams);
  const policy = useTeamLibraryStore((state) => state.policy);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<{ role: TeamRole; isNew: boolean } | null>(null);
  const keyword = query.trim().toLowerCase();
  const visible = roles.filter(
    (role) => !keyword || `${role.name} ${role.description}`.toLowerCase().includes(keyword),
  );
  const create = () => setEditing({ role: emptyRole(policy), isNew: true });

  return (
    <div className="px-8 py-6">
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <label className={`${FIELD_SHELL_CLASS} max-w-xs pl-2`}>
          <Search size={TEAM_ICON_SIZE} className="shrink-0 text-fg-subtle" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("agentTeam.roles.search")}
            className={FIELD_BARE_INPUT_CLASS}
          />
        </label>
        <div className="ml-auto flex gap-2">
          <TransferImportButton />
          <button type="button" onClick={create} className={TEAM_PRIMARY_BUTTON_CLASS}>
            <Plus size={TEAM_ICON_SIZE} />
            {t("agentTeam.roles.new")}
          </button>
        </div>
      </div>

      <div className={TEAM_CARD_GRID_CLASS}>
        {visible.map((role) => (
          <RoleCard
            key={role.id}
            role={role}
            teamCount={teamsUsingRole(teams, role.id).length}
            onOpen={() => setEditing({ role, isNew: false })}
          />
        ))}
        <button type="button" onClick={create} className={`${TEAM_NEW_CARD_CLASS} min-h-48`}>
          <Plus size={TEAM_ORG_ICON_SIZE} />
          <span className="text-body">{t("agentTeam.roles.new")}</span>
        </button>
      </div>

      {editing && (
        <RoleEditorDialog
          key={editing.role.id}
          role={editing.role}
          isNew={editing.isNew}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}
