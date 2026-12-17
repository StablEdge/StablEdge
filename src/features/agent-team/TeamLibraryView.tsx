import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus, Sparkles } from "../../shared/ui/icons";
import {
  TEAM_CARD_GRID_CLASS,
  TEAM_ICON_SIZE,
  TEAM_NEW_CARD_CLASS,
  TEAM_ORG_ICON_SIZE,
  TEAM_PRIMARY_BUTTON_CLASS,
  TEAM_SECONDARY_BUTTON_CLASS,
} from "./constants";
import { LibraryGate } from "./LibraryGate";
import { useOfficeStore } from "./officeStore";
import { TeamCard } from "./TeamCard";
import { TeamDetailDialog } from "./TeamDetailDialog";
import { TeamFormDialog } from "./TeamForm";
import { TeamPresetDialog } from "./TeamPresetDialog";
import { useTeamLibraryStore } from "./teamLibraryStore";
import { TransferImportButton } from "./TeamTransferControls";

interface TeamLibraryProps {
  onGoRoles: () => void;
  onOpenOffice: (teamId: string) => void;
}

export function TeamLibraryView(props: TeamLibraryProps) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto @container">
      <LibraryGate>
        <TeamLibrary {...props} />
      </LibraryGate>
    </div>
  );
}

function TeamLibrary({ onGoRoles, onOpenOffice }: TeamLibraryProps) {
  const { t } = useTranslation("pages");
  const roles = useTeamLibraryStore((state) => state.roles);
  const teams = useTeamLibraryStore((state) => state.teams);
  const offices = useOfficeStore((state) => state.offices);
  const [openId, setOpenId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [addingPresets, setAddingPresets] = useState(false);
  const roleById = useMemo(() => new Map(roles.map((role) => [role.id, role])), [roles]);
  const openTeam = teams.find((team) => team.id === openId);
  const editingTeam = teams.find((team) => team.id === editingId);

  return (
    <div className="px-8 py-6">
      <div className="mb-6 flex items-center justify-between">
        <p className="text-caption text-fg-muted">
          {t("agentTeam.teams.summary", { count: teams.length })}
        </p>
        <div className="flex gap-2">
          <TransferImportButton />
          <button
            type="button"
            onClick={() => setAddingPresets(true)}
            className={TEAM_SECONDARY_BUTTON_CLASS}
          >
            <Sparkles size={TEAM_ICON_SIZE} />
            {t("agentTeam.presets.open")}
          </button>
          <button
            type="button"
            onClick={() => setCreating(true)}
            className={TEAM_PRIMARY_BUTTON_CLASS}
          >
            <Plus size={TEAM_ICON_SIZE} />
            {t("agentTeam.teams.new")}
          </button>
        </div>
      </div>

      <div className={TEAM_CARD_GRID_CLASS}>
        {teams.map((team) => (
          <TeamCard
            key={team.id}
            team={team}
            roleById={roleById}
            officeCount={offices.filter((item) => item.teamId === team.id).length}
            onOpen={() => setOpenId(team.id)}
          />
        ))}
        <button
          type="button"
          onClick={() => setCreating(true)}
          className={`${TEAM_NEW_CARD_CLASS} min-h-48`}
        >
          <Plus size={TEAM_ORG_ICON_SIZE} />
          <span className="text-body">{t("agentTeam.teams.new")}</span>
        </button>
      </div>

      {openTeam && (
        <TeamDetailDialog
          team={openTeam}
          roleById={roleById}
          onOpenOffice={onOpenOffice}
          onEdit={() => {
            setOpenId(null);
            setEditingId(openTeam.id);
          }}
          onClose={() => setOpenId(null)}
        />
      )}
      {editingTeam && (
        <TeamFormDialog
          key={editingTeam.id}
          team={editingTeam}
          onClose={() => setEditingId(null)}
          onGoRoles={() => {
            setEditingId(null);
            onGoRoles();
          }}
        />
      )}
      {addingPresets && <TeamPresetDialog onClose={() => setAddingPresets(false)} />}
      {creating && (
        <TeamFormDialog
          onClose={() => setCreating(false)}
          onGoRoles={() => {
            setCreating(false);
            onGoRoles();
          }}
        />
      )}
    </div>
  );
}
