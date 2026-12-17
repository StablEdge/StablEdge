import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Check, PencilLine, UsersRound } from "../../shared/ui/icons";
import { formatNumber, getLocale } from "../../i18n";
import { FIELD_TEXT_INPUT_CLASS } from "../../shared/ui/fieldControlStyles";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import {
  BUDGET_UNLIMITED,
  DEFAULT_BUDGET_TOKENS,
  TEAM_MICRO_ICON_SIZE,
  TEAM_ORG_ICON_SIZE,
  TEAM_PRIMARY_BUTTON_CLASS,
  TEAM_SECONDARY_BUTTON_CLASS,
} from "./constants";
import { RoleAvatar } from "./RoleAvatar";
import { TeamDialog } from "./TeamDialog";
import { CapabilityBadge } from "./TeamBadges";
import { useTeamErrorText } from "./teamErrors";
import { saveTeamDefinition } from "./teamLibraryPersistence";
import { useTeamLibraryStore } from "./teamLibraryStore";
import type { Team, TeamRole } from "./types";

/**
 * 新建或编辑团队：负责人和成员都只能从角色库里选，所以必须先有角色。人数上限含负责人。
 * 预算默认不限，也可以设一个每轮的上限。
 */
export function TeamFormDialog({
  team,
  onClose,
  onGoRoles,
}: {
  team?: Team;
  onClose: () => void;
  onGoRoles: () => void;
}) {
  const { t } = useTranslation("pages");
  const roles = useTeamLibraryStore((state) => state.roles);
  const policy = useTeamLibraryStore((state) => state.policy);
  const errorText = useTeamErrorText();
  const [name, setName] = useState(team?.name ?? "");
  const [description, setDescription] = useState(team?.description ?? "");
  const [leadRoleId, setLeadRoleId] = useState(team?.leadRoleId ?? roles[0]?.id ?? "");
  const [memberRoleIds, setMemberRoleIds] = useState<string[]>(team?.memberRoleIds ?? []);
  const savedBudget = team?.limits.budgetTokens ?? BUDGET_UNLIMITED;
  const [limited, setLimited] = useState(savedBudget > BUDGET_UNLIMITED);
  const [budget, setBudget] = useState(
    String(savedBudget > BUDGET_UNLIMITED ? savedBudget : DEFAULT_BUDGET_TOKENS),
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const members = memberRoleIds.filter((roleId) => roleId !== leadRoleId);
  const maxMembers = policy?.maxMembers ?? 0;
  const full = members.length >= maxMembers;
  const enough = members.length >= (policy?.minMembers ?? 0);
  const budgetTokens = limited ? Number(budget) : BUDGET_UNLIMITED;
  const budgetValid =
    !limited ||
    (Number.isInteger(budgetTokens) &&
      budgetTokens >= (policy?.budgetTokensMin ?? 0) &&
      budgetTokens <= (policy?.budgetTokensMax ?? Number.MAX_SAFE_INTEGER));
  const people = new Set([leadRoleId, ...members]);
  const removedSomeone = Boolean(
    team && [team.leadRoleId, ...team.memberRoleIds].some((roleId) => !people.has(roleId)),
  );

  const toggleMember = (roleId: string) =>
    setMemberRoleIds((current) =>
      current.includes(roleId) ? current.filter((id) => id !== roleId) : [...current, roleId],
    );

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await saveTeamDefinition({
        id: team?.id ?? null,
        name,
        description,
        leadRoleId,
        memberRoleIds: members,
        limits: { budgetTokens },
        allowRecruit: team?.allowRecruit ?? false,
      });
      onClose();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };

  const footer = (
    <>
      <span className="text-caption text-fg-subtle">
        {t("agentTeam.teams.peopleCount", {
          count: members.length + (leadRoleId ? 1 : 0),
          max: policy?.maxPeople,
        })}
      </span>
      <div className="flex gap-2">
        <button type="button" onClick={onClose} className={TEAM_SECONDARY_BUTTON_CLASS}>
          {t("agentTeam.common.cancel")}
        </button>
        <button
          type="button"
          disabled={busy || !name.trim() || !leadRoleId || !enough || !budgetValid}
          onClick={save}
          className={TEAM_PRIMARY_BUTTON_CLASS}
        >
          {t(team ? "agentTeam.common.save" : "agentTeam.teams.create")}
        </button>
      </div>
    </>
  );

  return (
    <TeamDialog
      title={t(team ? "agentTeam.teams.editTitle" : "agentTeam.teams.new")}
      subtitle={t(team ? "agentTeam.teams.editHint" : "agentTeam.teams.newHint")}
      icon={
        team ? <PencilLine size={TEAM_ORG_ICON_SIZE} /> : <UsersRound size={TEAM_ORG_ICON_SIZE} />
      }
      wide
      closeLabel={t("agentTeam.common.close")}
      onClose={onClose}
      footer={footer}
    >
      <div className="space-y-5">
        {roles.length < 2 && (
          <InlineAlert
            tone="info"
            actions={
              <button type="button" onClick={onGoRoles} className="font-medium underline">
                {t("agentTeam.teams.goRoles")}
              </button>
            }
          >
            {t("agentTeam.teams.needRolesHint")}
          </InlineAlert>
        )}
        {error && <InlineAlert tone="danger">{error}</InlineAlert>}
        <div className="grid grid-cols-2 gap-4">
          <Field label={t("agentTeam.teams.name")}>
            <input
              value={name}
              maxLength={policy?.nameMaxChars}
              onChange={(e) => setName(e.target.value)}
              className={FIELD_TEXT_INPUT_CLASS}
            />
          </Field>
          <Field label={t("agentTeam.teams.description")}>
            <input
              value={description}
              maxLength={policy?.descriptionMaxChars}
              onChange={(e) => setDescription(e.target.value)}
              className={FIELD_TEXT_INPUT_CLASS}
            />
          </Field>
        </div>
        <Field label={t("agentTeam.teams.budget")} hint={t("agentTeam.teams.budgetHint")}>
          <div
            role="radiogroup"
            aria-label={t("agentTeam.teams.budget")}
            className="inline-flex rounded-lg border border-line bg-surface-elevated p-0.5"
          >
            {[false, true].map((option) => (
              <button
                key={String(option)}
                type="button"
                role="radio"
                aria-checked={limited === option}
                onClick={() => setLimited(option)}
                className={`rounded-md px-2.5 py-0.5 text-caption transition-colors ${
                  limited === option
                    ? "bg-surface text-fg shadow-sm"
                    : "text-fg-secondary hover:text-fg"
                }`}
              >
                {t(option ? "agentTeam.teams.budgetLimited" : "agentTeam.teams.budgetUnlimited")}
              </button>
            ))}
          </div>
          {limited && (
            <>
              <input
                type="number"
                inputMode="numeric"
                value={budget}
                min={policy?.budgetTokensMin}
                max={policy?.budgetTokensMax}
                aria-label={t("agentTeam.teams.budgetLimited")}
                aria-invalid={!budgetValid}
                onChange={(e) => setBudget(e.target.value)}
                className={`${FIELD_TEXT_INPUT_CLASS} mt-2`}
              />
              <p className="mt-1 text-micro text-fg-subtle">
                {t("agentTeam.teams.budgetRange", {
                  min: formatNumber(policy?.budgetTokensMin ?? 0, getLocale()),
                  max: formatNumber(policy?.budgetTokensMax ?? 0, getLocale()),
                })}
              </p>
            </>
          )}
        </Field>
        <Field label={t("agentTeam.teams.lead")} hint={t("agentTeam.teams.leadHint")}>
          <RolePickGrid
            roles={roles}
            isPicked={(role) => role.id === leadRoleId}
            onPick={(role) => setLeadRoleId(role.id)}
            lead
          />
        </Field>
        <Field
          label={t("agentTeam.teams.members")}
          hint={t("agentTeam.teams.membersHint", { max: maxMembers })}
        >
          <RolePickGrid
            roles={roles.filter((role) => role.id !== leadRoleId)}
            isPicked={(role) => members.includes(role.id)}
            isLocked={(role) => full && !members.includes(role.id)}
            onPick={(role) => toggleMember(role.id)}
          />
        </Field>
        {removedSomeone && (
          <InlineAlert tone="info">{t("agentTeam.teams.removedMemberNote")}</InlineAlert>
        )}
      </div>
    </TeamDialog>
  );
}

function RolePickGrid({
  roles,
  isPicked,
  isLocked,
  onPick,
  lead = false,
}: {
  roles: TeamRole[];
  isPicked: (role: TeamRole) => boolean;
  /** 人数满了时，没选上的角色不能再点。 */
  isLocked?: (role: TeamRole) => boolean;
  onPick: (role: TeamRole) => void;
  lead?: boolean;
}) {
  return (
    <div className="grid grid-cols-3 gap-2">
      {roles.map((role) => {
        const picked = isPicked(role);
        return (
          <button
            key={role.id}
            type="button"
            aria-pressed={picked}
            disabled={isLocked?.(role)}
            onClick={() => onPick(role)}
            className={`relative flex items-center gap-2.5 rounded-xl border p-2.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
              picked ? "border-brand-500 bg-brand-500/5" : "border-line hover:bg-surface-hover"
            }`}
          >
            <RoleAvatar roleId={role.id} name={role.name} size="sm" lead={lead && picked} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-caption font-medium text-fg">{role.name}</span>
              <span className="mt-0.5 block">
                <CapabilityBadge capability={role.capability} />
              </span>
            </span>
            {picked && (
              <span className="absolute right-2 top-2 flex h-4 w-4 items-center justify-center rounded-full bg-brand-500 text-on-accent">
                <Check size={TEAM_MICRO_ICON_SIZE} />
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div>
      <p className="text-caption font-medium text-fg-secondary">
        {label}
        {hint && <span className="ml-2 font-normal text-micro text-fg-subtle">{hint}</span>}
      </p>
      <div className="mt-1.5">{children}</div>
    </div>
  );
}
