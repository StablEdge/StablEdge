import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AtSign } from "../../shared/ui/icons";
import { useToolLabel } from "../../entities/tool-label";
import { useModelLabel } from "./teamModels";
import { MEMBER_STATE, TEAM_ICON_SIZE, TEAM_PRIMARY_BUTTON_CLASS } from "./constants";
import { RoleAvatar } from "./RoleAvatar";
import { ProgressBar } from "./ProgressBar";
import { memberMood } from "./roleMood";
import { TeamDialog } from "./TeamDialog";
import { CapabilityBadge, MemberStateBadge, TemporaryBadge } from "./TeamBadges";
import type { RunMember, TeamMessage, TeamRole } from "./types";

export function MemberDialog({
  role,
  member,
  messages,
  speakerName,
  onMention,
  onClose,
}: {
  role: TeamRole;
  member: RunMember;
  messages: TeamMessage[];
  speakerName: (speaker: string) => string;
  onMention: (role: TeamRole) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation("pages");
  const modelLabel = useModelLabel(role.model);
  const toolName = useToolLabel();
  const dismissed = member.state === MEMBER_STATE.DISMISSED;
  const said = messages.filter((message) => message.speaker === role.id).slice(-3);

  const footer = (
    <button
      type="button"
      disabled={dismissed}
      onClick={() => onMention(role)}
      className={TEAM_PRIMARY_BUTTON_CLASS}
    >
      <AtSign size={TEAM_ICON_SIZE} />
      {t("agentTeam.member.mention")}
    </button>
  );

  return (
    <TeamDialog
      title={role.name}
      subtitle={
        <span className="flex items-center gap-1.5">
          <MemberStateBadge state={member.state} />
          {member.temporary && <TemporaryBadge />}
          <CapabilityBadge capability={role.capability} />
        </span>
      }
      icon={
        <RoleAvatar
          roleId={role.id}
          name={role.name}
          size="md"
          state={member.state}
          mood={memberMood(member)}
        />
      }
      closeLabel={t("agentTeam.common.close")}
      onClose={onClose}
      footer={footer}
    >
      <div className="space-y-6">
        <Section title={t("agentTeam.member.current")}>
          {member.state === MEMBER_STATE.WORKING ? (
            <div className="rounded-lg border border-line bg-surface-elevated p-3">
              <p className="text-caption text-fg">{member.activity}</p>
              {member.progress !== undefined && (
                <ProgressBar value={member.progress} label={t("agentTeam.office.progress")} />
              )}
            </div>
          ) : (
            <p className="text-caption text-fg-subtle">{t("agentTeam.member.nothing")}</p>
          )}
        </Section>

        <Section title={t("agentTeam.member.queue", { count: member.queue.length })}>
          {member.queue.length === 0 ? (
            <p className="text-caption text-fg-subtle">{t("agentTeam.member.queueEmpty")}</p>
          ) : (
            <ol className="space-y-2">
              {member.queue.map((item, index) => (
                <li
                  key={item.id}
                  className="flex items-start gap-2.5 rounded-xl border border-line bg-surface-elevated px-3 py-2"
                >
                  <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-warning-soft text-micro text-warning">
                    {index + 1}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-micro text-fg-subtle">{speakerName(item.from)}</p>
                    <p className="text-caption text-fg">{item.text}</p>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </Section>

        <Section title={t("agentTeam.member.recent")}>
          {said.length === 0 ? (
            <p className="text-caption text-fg-subtle">{t("agentTeam.member.recentEmpty")}</p>
          ) : (
            <div className="space-y-2">
              {said.map((message) => (
                <div key={message.id} className="rounded-xl bg-surface-hover px-3 py-2">
                  <p className="text-micro text-fg-subtle">{message.time}</p>
                  <p className="text-caption text-fg-secondary">{message.text}</p>
                </div>
              ))}
            </div>
          )}
        </Section>

        <Section title={t("agentTeam.member.profile")}>
          <dl className="grid grid-cols-2 gap-3 text-caption">
            <div>
              <dt className="text-fg-subtle">{t("agentTeam.roles.model")}</dt>
              <dd className="mt-0.5 text-fg">{modelLabel ?? t("agentTeam.model.follow")}</dd>
            </div>
            <div>
              <dt className="text-fg-subtle">{t("agentTeam.roles.tools")}</dt>
              <dd className="mt-0.5 flex flex-wrap gap-1 text-fg">
                {role.tools.length === 0
                  ? t("agentTeam.roles.toolCount", { count: 0 })
                  : role.tools.map((tool) => (
                      <span
                        key={tool}
                        title={tool}
                        className="rounded border border-line px-1.5 text-micro text-fg-muted"
                      >
                        {toolName(tool) || tool}
                      </span>
                    ))}
              </dd>
            </div>
          </dl>
          <p className="mt-3 text-caption text-fg-muted">{role.description}</p>
        </Section>
      </div>
    </TeamDialog>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h4 className="mb-2 text-caption font-medium text-fg-secondary">{title}</h4>
      {children}
    </section>
  );
}
