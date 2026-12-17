import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { FileText, X } from "../../shared/ui/icons";
import type { TaskProgress, TeamTask } from "../../generated/commands";
import { ICON_BUTTON_CLASS } from "../../shared/ui/fieldControlStyles";
import { TEAM_ICON_SIZE, TEAM_MICRO_ICON_SIZE } from "./constants";
import { TaskStatusTag } from "./OfficeBoard";
import { RoleAvatar } from "./RoleAvatar";
import { formatOfficeTime } from "./useOfficeConversation";
import type { TeamRole } from "./types";

const BOX_CLASS =
  "mt-1.5 whitespace-pre-wrap break-words rounded-lg border border-line bg-surface-elevated px-2.5 py-2 text-caption text-fg-secondary";

const DOT_CLASS: Partial<Record<TaskProgress["kind"], string>> = {
  steer: "bg-brand",
  submit: "bg-success",
  accept: "bg-success",
  reject: "bg-danger",
  fail: "bg-danger",
  interrupt: "bg-warning",
  consult: "bg-info",
  consult_reply: "bg-info",
};

/** 点开看板卡片：任务原文、成员的步骤时间线、最近一次交付与验收意见。 */
export function TaskDrawer({
  task,
  role,
  nameOf,
  onClose,
}: {
  task: TeamTask;
  role: TeamRole | undefined;
  /** 问同事的步骤里，同事的名字。 */
  nameOf: (roleId: string) => string;
  onClose: () => void;
}) {
  const { t } = useTranslation("pages");
  const stepText = (step: TaskProgress) => {
    const name = nameOf(step.peer ?? "");
    if (step.kind === "consult_reply" && !step.text) {
      return t("agentTeam.task.step.consultMissed", { name });
    }
    const label =
      step.kind === "consult"
        ? t("agentTeam.task.step.consult", { name })
        : step.kind === "consult_reply"
          ? t("agentTeam.task.step.consultReply", { name })
          : t(`agentTeam.task.step.${step.kind}`);
    if (step.kind === "tool" || !step.text) return step.text || label;
    return t("agentTeam.task.stepWithText", { label, text: step.text });
  };
  const name = role?.name ?? task.memberId;
  const delivered = task.progress.some((step) => step.kind === "submit");

  return (
    <aside
      aria-label={task.title}
      className="absolute inset-y-0 right-0 z-20 flex w-96 flex-col border-l border-line bg-surface shadow-xl"
    >
      <header className="flex shrink-0 items-start gap-2 border-b border-line px-4 py-3">
        <div className="min-w-0 flex-1">
          <TaskStatusTag task={task} />
          <h3 className="mt-1.5 text-body font-semibold text-fg">{task.title}</h3>
          <p className="mt-1 flex items-center gap-1.5 text-micro text-fg-muted">
            <RoleAvatar roleId={task.memberId} name={name} size="xs" />
            {name} · {t("agentTeam.task.dispatchedAt", { time: formatOfficeTime(task.createdAt) })}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={t("agentTeam.task.close")}
          className={ICON_BUTTON_CLASS}
        >
          <X size={TEAM_ICON_SIZE} />
        </button>
      </header>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3">
        <Section title={t("agentTeam.task.detail")}>
          <p className={BOX_CLASS}>{task.detail}</p>
        </Section>

        <Section title={t("agentTeam.task.progress")}>
          <ol className="mt-1.5 border-l-2 border-line">
            {task.progress.map((step, index) => (
              <li key={index} className="relative pb-2 pl-3 text-caption text-fg-secondary">
                <span
                  className={`absolute -left-1.5 top-1.5 h-2.5 w-2.5 rounded-full ${DOT_CLASS[step.kind] ?? "bg-fg-subtle"}`}
                />
                <span className="mr-1.5 text-fg-subtle">{formatOfficeTime(step.at)}</span>
                {stepText(step)}
              </li>
            ))}
          </ol>
        </Section>

        {delivered && (
          <Section title={t("agentTeam.task.result")}>
            {!task.ticked && (
              <p className="mt-1 text-micro text-warning">{t("agentTeam.task.notTicked")}</p>
            )}
            <div className={BOX_CLASS}>
              {task.result}
              {task.files.map((file) => (
                <p key={file} className="mt-1 flex items-center gap-1 text-micro text-fg-muted">
                  <FileText size={TEAM_MICRO_ICON_SIZE} className="shrink-0" />
                  <span className="truncate">{file}</span>
                </p>
              ))}
            </div>
          </Section>
        )}

        {task.rejectReason && (
          <Section title={t("agentTeam.task.rejectReason")}>
            <p className={`${BOX_CLASS} text-danger`}>{task.rejectReason}</p>
          </Section>
        )}
      </div>
    </aside>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h4 className="text-micro font-medium text-fg-muted">{title}</h4>
      {children}
    </section>
  );
}
