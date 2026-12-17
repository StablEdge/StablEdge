import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Building2, PencilLine, Trash2, UsersRound } from "../../shared/ui/icons";
import { formatNumber, getLocale } from "../../i18n";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import {
  BUDGET_UNLIMITED,
  TEAM_ICON_SIZE,
  TEAM_ORG_ICON_SIZE,
  TEAM_PANEL_CLASS,
  TEAM_PRIMARY_BUTTON_CLASS,
  TEAM_SECONDARY_BUTTON_CLASS,
} from "./constants";
import { OrgChart } from "./OrgChart";
import { TeamDialog } from "./TeamDialog";
import { useTeamErrorText } from "./teamErrors";
import { deleteTeamDefinition, saveTeamDefinition, toTeamInput } from "./teamLibraryPersistence";
import { TransferExportButton } from "./TeamTransferControls";
import { buildTeamExport } from "./teamTransferFormat";
import type { Team, TeamRole } from "./types";

export function TeamDetailDialog({
  team,
  roleById,
  onOpenOffice,
  onEdit,
  onClose,
}: {
  team: Team;
  roleById: Map<string, TeamRole>;
  onOpenOffice: (teamId: string) => void;
  onEdit: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation("pages");
  const errorText = useTeamErrorText();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const lead = roleById.get(team.leadRoleId);
  const members = team.memberRoleIds.flatMap((roleId) => {
    const role = roleById.get(roleId);
    return role ? [role] : [];
  });

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };
  const toggleRecruit = (allowRecruit: boolean) =>
    run(async () => {
      await saveTeamDefinition({ ...toTeamInput(team), allowRecruit });
    });
  const remove = () => {
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    void run(async () => {
      await deleteTeamDefinition(team.id);
      onClose();
    });
  };

  const footer = (
    <>
      <div className="flex gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={remove}
          className={TEAM_SECONDARY_BUTTON_CLASS}
        >
          <Trash2 size={TEAM_ICON_SIZE} />
          {t(confirmDelete ? "agentTeam.teams.deleteConfirm" : "agentTeam.common.delete")}
        </button>
        <TransferExportButton
          name={team.name}
          build={() => buildTeamExport(team, roleById)}
          disabled={busy}
          onError={setError}
        />
      </div>
      <div className="flex gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={onEdit}
          className={TEAM_SECONDARY_BUTTON_CLASS}
        >
          <PencilLine size={TEAM_ICON_SIZE} />
          {t("agentTeam.teams.edit")}
        </button>
        <button
          type="button"
          onClick={() => onOpenOffice(team.id)}
          className={TEAM_PRIMARY_BUTTON_CLASS}
        >
          <Building2 size={TEAM_ICON_SIZE} />
          {t("agentTeam.teams.openOffice")}
        </button>
      </div>
    </>
  );

  return (
    <TeamDialog
      title={team.name}
      subtitle={team.description}
      icon={<UsersRound size={TEAM_ORG_ICON_SIZE} />}
      wide
      closeLabel={t("agentTeam.common.close")}
      onClose={onClose}
      footer={footer}
    >
      <div className="space-y-5">
        {error && <InlineAlert tone="danger">{error}</InlineAlert>}
        <section className={`${TEAM_PANEL_CLASS} px-4 py-6`}>
          <OrgChart lead={lead} members={members} />
        </section>

        <section className={`${TEAM_PANEL_CLASS} p-5`}>
          <h4 className="mb-4 text-body font-medium text-fg">{t("agentTeam.teams.limits")}</h4>
          <dl>
            <dt className="text-caption text-fg-muted">{t("agentTeam.teams.budget")}</dt>
            <dd className="mt-1 text-subtitle font-medium text-fg">
              {team.limits.budgetTokens > BUDGET_UNLIMITED
                ? formatNumber(team.limits.budgetTokens, getLocale())
                : t("agentTeam.teams.budgetUnlimited")}
            </dd>
          </dl>
          <label className="mt-5 flex cursor-pointer items-start gap-3 border-t border-line pt-4">
            <input
              type="checkbox"
              checked={team.allowRecruit}
              disabled={busy}
              onChange={(e) => void toggleRecruit(e.target.checked)}
              className="mt-0.5 accent-brand-500"
            />
            <span>
              <span className="block text-body text-fg">{t("agentTeam.teams.allowRecruit")}</span>
              <span className="block text-caption text-fg-muted">
                {t("agentTeam.teams.allowRecruitHint")}
              </span>
            </span>
          </label>
        </section>
      </div>
    </TeamDialog>
  );
}
