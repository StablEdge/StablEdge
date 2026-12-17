import { useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TeamTask } from "../../generated/commands";
import { MEMBER_STATE, OFFICE_VIEW } from "./constants";
import { OfficeBoardPanel } from "./OfficeBoardPanel";
import { OfficeScene } from "./OfficeScene";
import { splitRounds, type OfficeRound } from "./officeTasks";
import { TaskDrawer } from "./TaskDrawer";
import type { Team, TeamConversation, TeamRole } from "./types";

type OfficeView = (typeof OFFICE_VIEW)[keyof typeof OFFICE_VIEW];

/** 办公室：标题与人数统计，下面是办公室场景或任务看板。 */
export function OfficeFloor({
  conversation,
  team,
  roleById,
  onOpenMember,
  project,
  tasks,
  rounds,
  streaming = false,
}: {
  conversation: TeamConversation;
  team: Team | undefined;
  roleById: Map<string, TeamRole>;
  onOpenMember: (roleId: string) => void;
  /** 真实办公室的项目标签；示例对话没有。 */
  project?: ReactNode;
  /** 真实办公室的任务卡片；示例对话没有看板。 */
  tasks?: TeamTask[];
  /** 用户每次提问开始一轮，看板按轮分「本轮」和「历史」。 */
  rounds?: OfficeRound[];
  streaming?: boolean;
}) {
  const { t } = useTranslation("pages");
  const [view, setView] = useState<OfficeView>(OFFICE_VIEW.DESKS);
  const [openTaskId, setOpenTaskId] = useState<string | null>(null);
  const split = useMemo(() => splitRounds(tasks ?? [], rounds ?? []), [tasks, rounds]);
  const openBoard = (taskId?: string) => {
    setView(OFFICE_VIEW.BOARD);
    setOpenTaskId(taskId ?? null);
  };
  const lead = team ? roleById.get(team.leadRoleId) : undefined;
  const working = conversation.members.filter((m) => m.state === MEMBER_STATE.WORKING).length;
  const resting = conversation.members.filter(
    (member) => member.state === MEMBER_STATE.IDLE && member.queue.length === 0,
  ).length;
  const queued = conversation.members.reduce((sum, member) => sum + member.queue.length, 0);
  const review = (tasks ?? []).filter((task) => task.status === "review").length;
  const board = tasks !== undefined && view === OFFICE_VIEW.BOARD;
  const openTask = board ? tasks.find((task) => task.id === openTaskId) : undefined;

  return (
    <div className="relative flex min-w-0 flex-1">
      <section className="min-w-0 flex-1 overflow-y-auto px-6 py-5">
        <header className="mb-4 flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <h3 className="truncate text-title font-semibold text-fg">{conversation.title}</h3>
            <p className="mt-1 flex min-w-0 items-center gap-2 text-caption text-fg-muted">
              <span className="shrink-0">{team?.name}</span>
              {project}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <StatPill
              tone="bg-success"
              label={t("agentTeam.office.statWorking", { count: working })}
            />
            {tasks === undefined ? (
              <StatPill
                tone="bg-brand"
                label={t("agentTeam.office.statQueued", { count: queued })}
              />
            ) : (
              <StatPill
                tone="bg-brand"
                label={t("agentTeam.office.statReview", { count: review })}
              />
            )}
            <StatPill
              tone="bg-fg-subtle"
              label={t("agentTeam.office.statIdle", { count: resting })}
            />
            {tasks !== undefined && <ViewSwitch view={view} onChange={setView} />}
          </div>
        </header>

        {board ? (
          <OfficeBoardPanel
            current={split.current}
            history={split.history}
            roleById={roleById}
            streaming={streaming}
            onOpen={setOpenTaskId}
          />
        ) : (
          <OfficeScene
            conversation={conversation}
            lead={lead}
            roleById={roleById}
            onOpenMember={onOpenMember}
            tasks={tasks && split.current}
            streaming={streaming}
            onOpenBoard={tasks && openBoard}
          />
        )}
      </section>

      {openTask && (
        <TaskDrawer
          task={openTask}
          role={roleById.get(openTask.memberId)}
          nameOf={(roleId) => roleById.get(roleId)?.name ?? roleId}
          onClose={() => setOpenTaskId(null)}
        />
      )}
    </div>
  );
}

function ViewSwitch({
  view,
  onChange,
}: {
  view: OfficeView;
  onChange: (view: OfficeView) => void;
}) {
  const { t } = useTranslation("pages");
  const options: Array<{ value: OfficeView; label: string }> = [
    { value: OFFICE_VIEW.DESKS, label: t("agentTeam.office.viewDesks") },
    { value: OFFICE_VIEW.BOARD, label: t("agentTeam.office.viewBoard") },
  ];
  return (
    <div
      role="tablist"
      aria-label={t("agentTeam.office.view")}
      className="inline-flex rounded-lg border border-line bg-surface-elevated p-0.5"
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="tab"
          aria-selected={view === option.value}
          onClick={() => onChange(option.value)}
          className={`rounded-md px-2.5 py-0.5 text-caption transition-colors ${
            view === option.value
              ? "bg-surface text-fg shadow-sm"
              : "text-fg-secondary hover:text-fg"
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function StatPill({ tone, label }: { tone: string; label: string }) {
  return (
    <span className="flex items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-1 text-caption text-fg-secondary">
      <span className={`h-2 w-2 rounded-full ${tone}`} />
      {label}
    </span>
  );
}
