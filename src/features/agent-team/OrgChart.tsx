/**
 * 组织架构图：负责人在上，成员在下。只画团队由谁组成，运行状态看办公室。
 */
import { useTranslation } from "react-i18next";
import { RoleAvatar } from "./RoleAvatar";
import { CapabilityBadge } from "./TeamBadges";
import type { TeamRole } from "./types";

export function OrgChart({ lead, members }: { lead: TeamRole | undefined; members: TeamRole[] }) {
  const { t } = useTranslation("pages");
  return (
    <div className="flex flex-col items-center">
      {lead && <RoleNode role={lead} lead />}
      <div className="h-6 w-px bg-line-strong" />
      {members.length === 0 ? (
        <p className="text-caption text-fg-subtle">{t("agentTeam.org.empty")}</p>
      ) : (
        <div className="relative flex flex-wrap justify-center gap-4 pt-6">
          {members.length > 1 && <span className="absolute inset-x-16 top-0 h-px bg-line-strong" />}
          {members.map((member) => (
            <div key={member.id} className="relative">
              <span className="absolute -top-6 left-1/2 h-6 w-px bg-line-strong" />
              <RoleNode role={member} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function RoleNode({ role, lead = false }: { role: TeamRole; lead?: boolean }) {
  const { t } = useTranslation("pages");
  return (
    <div
      className={`flex w-36 flex-col items-center rounded-xl border bg-surface px-3 py-4 text-center ${
        lead ? "border-brand-border" : "border-line"
      }`}
    >
      <RoleAvatar roleId={role.id} name={role.name} size="md" lead={lead} />
      <p className="mt-2 w-full truncate text-caption font-medium text-fg">{role.name}</p>
      <p className="w-full truncate text-micro text-fg-subtle">
        {lead ? t("agentTeam.org.lead") : (role.model ?? t("agentTeam.model.follow"))}
      </p>
      <div className="mt-2">
        <CapabilityBadge capability={role.capability} />
      </div>
    </div>
  );
}
