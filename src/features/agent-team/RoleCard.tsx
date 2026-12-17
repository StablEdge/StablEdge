import { useTranslation } from "react-i18next";
import { Cpu, Users, Wrench } from "../../shared/ui/icons";
import { TEAM_CARD_CLASS, TEAM_MICRO_ICON_SIZE } from "./constants";
import { ImportMissingBadge } from "./ImportMissingNotice";
import { RoleAvatar } from "./RoleAvatar";
import { CapabilityBadge } from "./TeamBadges";
import { useModelLabel } from "./teamModels";
import type { TeamRole } from "./types";

export function RoleCard({
  role,
  teamCount,
  onOpen,
}: {
  role: TeamRole;
  teamCount: number;
  onOpen: () => void;
}) {
  const { t } = useTranslation("pages");
  const modelLabel = useModelLabel(role.model);
  return (
    <button type="button" onClick={onOpen} className={`${TEAM_CARD_CLASS} p-4`}>
      <div className="flex items-start gap-3">
        <RoleAvatar roleId={role.id} name={role.name} size="lg" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-subtitle font-semibold text-fg">{role.name}</p>
          <p className="mt-1 flex items-center gap-1 truncate text-caption text-fg-subtle">
            <Cpu size={TEAM_MICRO_ICON_SIZE} className="shrink-0" />
            {modelLabel ?? t("agentTeam.model.follow")}
          </p>
        </div>
      </div>
      <p className="mt-3 line-clamp-2 min-h-10 text-caption text-fg-muted">
        {role.description || t("agentTeam.roles.noDescription")}
      </p>
      <div className="mt-3 flex items-center gap-3 border-t border-line pt-3 text-micro text-fg-subtle">
        <CapabilityBadge capability={role.capability} />
        <ImportMissingBadge roleId={role.id} />
        <span className="flex items-center gap-1">
          <Wrench size={TEAM_MICRO_ICON_SIZE} />
          {t("agentTeam.roles.toolCount", { count: role.tools.length })}
        </span>
        <span className="ml-auto flex items-center gap-1">
          <Users size={TEAM_MICRO_ICON_SIZE} />
          {t("agentTeam.roles.teamCount", { count: teamCount })}
        </span>
      </div>
    </button>
  );
}
