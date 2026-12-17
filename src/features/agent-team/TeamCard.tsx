import { useTranslation } from "react-i18next";
import { Building2, Coins, UserPlus } from "../../shared/ui/icons";
import { formatNumber, getLocale } from "../../i18n";
import { BUDGET_UNLIMITED, TEAM_CARD_CLASS, TEAM_MICRO_ICON_SIZE } from "./constants";
import { AvatarStack } from "./RoleAvatar";
import type { Team, TeamRole } from "./types";

export function TeamCard({
  team,
  roleById,
  officeCount,
  onOpen,
}: {
  team: Team;
  roleById: Map<string, TeamRole>;
  officeCount: number;
  onOpen: () => void;
}) {
  const { t } = useTranslation("pages");
  const lead = roleById.get(team.leadRoleId);
  const people = [team.leadRoleId, ...team.memberRoleIds].flatMap((roleId) => {
    const role = roleById.get(roleId);
    return role ? [{ roleId, name: role.name, lead: roleId === team.leadRoleId }] : [];
  });
  return (
    <button type="button" onClick={onOpen} className={`${TEAM_CARD_CLASS} p-4`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-subtitle font-semibold text-fg">{team.name}</p>
          <p className="mt-0.5 truncate text-caption text-fg-subtle">
            {lead ? `${t("agentTeam.org.lead")} · ${lead.name}` : ""}
          </p>
        </div>
        {officeCount > 0 && (
          <span className="flex shrink-0 items-center gap-1 rounded-full bg-info-soft px-2 py-0.5 text-micro text-info">
            <Building2 size={TEAM_MICRO_ICON_SIZE} />
            {t("agentTeam.teams.officeCount", { count: officeCount })}
          </span>
        )}
      </div>
      <div className="mt-3">
        <AvatarStack people={people} />
      </div>
      <p className="mt-3 line-clamp-2 min-h-10 text-caption text-fg-muted">{team.description}</p>
      <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3 text-micro text-fg-subtle">
        <span className="flex items-center gap-1">
          <Coins size={TEAM_MICRO_ICON_SIZE} />
          {team.limits.budgetTokens > BUDGET_UNLIMITED
            ? formatNumber(team.limits.budgetTokens, getLocale(), { notation: "compact" })
            : t("agentTeam.teams.budgetUnlimited")}
        </span>
        {team.allowRecruit && (
          <span className="ml-auto flex items-center gap-1 text-brand-500">
            <UserPlus size={TEAM_MICRO_ICON_SIZE} />
            {t("agentTeam.teams.recruitOn")}
          </span>
        )}
      </div>
    </button>
  );
}
