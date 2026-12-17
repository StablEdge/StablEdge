import { useState } from "react";
import { useTranslation } from "react-i18next";
import { CircleAlert } from "../../shared/ui/icons";
import type { TeamTask, TeamTaskStatus } from "../../generated/commands";
import { DropdownShell } from "../../shared/ui/overlay/DropdownShell";
import { BOARD_COLUMNS, TEAM_MICRO_ICON_SIZE } from "./constants";
import { columnOf, isUnfinished, taskGlance } from "./officeTasks";
import { RoleAvatar } from "./RoleAvatar";
import type { TeamRole } from "./types";

const TAG_CLASS = "inline-flex shrink-0 items-center gap-1 rounded px-1.5 text-micro";

const TASK_STATUS_CLASS: Record<TeamTaskStatus, string> = {
  todo: "border border-brand-border text-brand",
  running: "bg-brand-500/10 text-brand-500",
  review: "bg-success-soft text-success",
  accepted: "bg-success-soft text-success",
  rejected: "bg-danger-soft text-danger",
  interrupted: "bg-warning-soft text-warning",
};

export function TaskStatusTag({ task }: { task: Pick<TeamTask, "status" | "attempt"> }) {
  const { t } = useTranslation("pages");
  return (
    <span className={`${TAG_CLASS} ${TASK_STATUS_CLASS[task.status]}`}>
      {task.status === "running" && (
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" />
      )}
      {t(`agentTeam.task.status.${task.status}`)}
      <span className="opacity-70">{t("agentTeam.task.attempt", { count: task.attempt })}</span>
    </span>
  );
}

/** 办公室中间区的任务看板：待执行 / 待验收 / 验收成功三栏，点卡片看详细进度。 */
export function OfficeBoard({
  tasks,
  roleById,
  streaming,
  onOpen,
}: {
  tasks: TeamTask[];
  roleById: Map<string, TeamRole>;
  streaming: boolean;
  onOpen: (taskId: string) => void;
}) {
  const { t } = useTranslation("pages");
  const open = tasks.filter((task) => isUnfinished(task, streaming)).length;

  if (tasks.length === 0) {
    return (
      <p className="rounded-xl border border-dashed border-line px-4 py-16 text-center text-caption text-fg-subtle">
        {t("agentTeam.board.empty")}
      </p>
    );
  }

  return (
    <div className="space-y-3">
      {open > 0 && (
        <p className="flex items-center gap-1.5 rounded-lg border border-warning/30 bg-warning-soft px-3 py-2 text-caption text-warning">
          <CircleAlert size={TEAM_MICRO_ICON_SIZE} className="shrink-0" />
          {t("agentTeam.board.unfinishedBanner", { count: open })}
        </p>
      )}
      <div className="grid grid-cols-3 gap-3">
        {BOARD_COLUMNS.map((column) => {
          const cards = tasks.filter((task) => columnOf(task.status) === column);
          return (
            <section
              key={column}
              className="min-h-96 rounded-xl border border-line bg-surface-elevated p-2.5"
            >
              <h4 className="mb-2 flex justify-between px-1 text-caption font-medium text-fg-secondary">
                <span>{t(`agentTeam.board.column.${column}`)}</span>
                <span className="text-fg-subtle">{cards.length}</span>
              </h4>
              <div className="space-y-2">
                {cards.map((task) => (
                  <TaskCard
                    key={task.id}
                    task={task}
                    role={roleById.get(task.memberId)}
                    unfinished={isUnfinished(task, streaming)}
                    onOpen={() => onOpen(task.id)}
                  />
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}

export function TaskCard({
  task,
  role,
  unfinished,
  onOpen,
}: {
  task: TeamTask;
  role: TeamRole | undefined;
  unfinished: boolean;
  onOpen: () => void;
}) {
  const { t } = useTranslation("pages");
  const name = role?.name ?? task.memberId;
  const [hover, setHover] = useState(false);
  const glance = taskGlance(task);
  const hasGlance = Boolean(glance.doing || glance.steer);
  const card = (
    <button
      type="button"
      onClick={onOpen}
      className="w-full rounded-lg border border-line bg-surface px-2.5 py-2 text-left transition-colors hover:border-brand-400"
    >
      <p className="mb-1.5 line-clamp-2 text-body font-medium text-fg">{task.title}</p>
      <p className="flex min-w-0 flex-wrap items-center gap-1.5 text-micro text-fg-muted">
        <RoleAvatar roleId={task.memberId} name={name} size="xs" />
        <span className="truncate">{name}</span>
        <TaskStatusTag task={task} />
        {unfinished && (
          <span className={`${TAG_CLASS} border border-dashed border-warning text-warning`}>
            {t("agentTeam.task.unfinished")}
          </span>
        )}
      </p>
      {task.rejectReason && task.status !== "accepted" && (
        <p className="mt-1.5 line-clamp-2 rounded bg-danger-soft px-1.5 py-0.5 text-micro text-danger">
          {t("agentTeam.task.lastReject", { reason: task.rejectReason })}
        </p>
      )}
    </button>
  );
  return (
    <DropdownShell
      open={hasGlance && hover}
      onOpenChange={setHover}
      offset={4}
      role="tooltip"
      className="pointer-events-none w-64 rounded-lg bg-fg px-2.5 py-2 text-micro text-surface shadow-lg"
      trigger={({ ref }) => (
        <div ref={ref} onPointerEnter={() => setHover(true)} onPointerLeave={() => setHover(false)}>
          {card}
        </div>
      )}
    >
      {glance.doing && <p>{t("agentTeam.task.doing", { step: glance.doing })}</p>}
      {glance.steer && (
        <p className="opacity-80">{t("agentTeam.task.steer", { text: glance.steer })}</p>
      )}
    </DropdownShell>
  );
}
