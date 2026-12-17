import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronRight } from "../../shared/ui/icons";
import type { TeamTask } from "../../generated/commands";
import { TEAM_MICRO_ICON_SIZE } from "./constants";
import { OfficeBoard, TaskCard } from "./OfficeBoard";
import type { BoardRound } from "./officeTasks";
import { RoleAvatar } from "./RoleAvatar";
import type { TeamRole } from "./types";
import { formatOfficeTime } from "./useOfficeConversation";

const BOARD_TAB = { NOW: "now", HISTORY: "history" } as const;
type BoardTab = (typeof BOARD_TAB)[keyof typeof BOARD_TAB];

/** 看板页：「本轮」是这一轮的三栏看板，「历史」按轮列出以前的卡片，点卡片看详细进度。 */
export function OfficeBoardPanel({
  current,
  history,
  roleById,
  streaming,
  onOpen,
}: {
  current: TeamTask[];
  history: BoardRound[];
  roleById: Map<string, TeamRole>;
  streaming: boolean;
  onOpen: (taskId: string) => void;
}) {
  const { t } = useTranslation("pages");
  const [tab, setTab] = useState<BoardTab>(BOARD_TAB.NOW);
  const tabs: Array<{ value: BoardTab; label: string }> = [
    { value: BOARD_TAB.NOW, label: t("agentTeam.board.tabNow") },
    { value: BOARD_TAB.HISTORY, label: t("agentTeam.board.tabHistory") },
  ];
  return (
    <div className="space-y-3">
      <div
        role="tablist"
        aria-label={t("agentTeam.board.tabs")}
        className="inline-flex rounded-lg border border-line bg-surface-elevated p-0.5"
      >
        {tabs.map((option) => (
          <button
            key={option.value}
            type="button"
            role="tab"
            aria-selected={tab === option.value}
            onClick={() => setTab(option.value)}
            className={`rounded-md px-2.5 py-0.5 text-caption transition-colors ${
              tab === option.value
                ? "bg-surface text-fg shadow-sm"
                : "text-fg-secondary hover:text-fg"
            }`}
          >
            {option.label}
          </button>
        ))}
      </div>
      {tab === BOARD_TAB.NOW ? (
        <OfficeBoard tasks={current} roleById={roleById} streaming={streaming} onOpen={onOpen} />
      ) : (
        <BoardHistory rounds={history} roleById={roleById} onOpen={onOpen} />
      )}
    </div>
  );
}

function BoardHistory({
  rounds,
  roleById,
  onOpen,
}: {
  rounds: BoardRound[];
  roleById: Map<string, TeamRole>;
  onOpen: (taskId: string) => void;
}) {
  const { t } = useTranslation("pages");
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  if (rounds.length === 0) {
    return (
      <p className="rounded-xl border border-dashed border-line px-4 py-16 text-center text-caption text-fg-subtle">
        {t("agentTeam.board.historyEmpty")}
      </p>
    );
  }
  return (
    <div className="space-y-2">
      <p className="text-caption text-fg-muted">{t("agentTeam.board.historyHint")}</p>
      {rounds.map(({ round, tasks }) => {
        const open = expanded.has(round.id);
        const accepted = tasks.filter((task) => task.status === "accepted").length;
        const Chevron = open ? ChevronDown : ChevronRight;
        return (
          <section key={round.id} className="overflow-hidden rounded-xl border border-line">
            <button
              type="button"
              aria-expanded={open}
              onClick={() => toggle(round.id)}
              className="flex w-full items-center gap-2.5 bg-surface-elevated px-3 py-2.5 text-left transition-colors hover:bg-surface-hover"
            >
              <Chevron size={TEAM_MICRO_ICON_SIZE} className="shrink-0 text-fg-muted" />
              <span className="min-w-0 flex-1 truncate text-body font-medium text-fg">
                {round.title}
              </span>
              <span className="flex shrink-0 gap-0.5">
                {tasks.map((task) => (
                  <span
                    key={task.id}
                    className={task.status === "accepted" ? undefined : "opacity-40"}
                  >
                    <RoleAvatar
                      roleId={task.memberId}
                      name={roleById.get(task.memberId)?.name ?? task.memberId}
                      size="xs"
                    />
                  </span>
                ))}
              </span>
              <span className="shrink-0 text-micro text-fg-muted">
                {t("agentTeam.board.roundSummary", { accepted, total: tasks.length })} ·{" "}
                {formatOfficeTime(round.at)}
              </span>
            </button>
            {open && (
              <div className="space-y-2 px-2.5 py-2">
                {tasks.map((task) => (
                  <TaskCard
                    key={task.id}
                    task={task}
                    role={roleById.get(task.memberId)}
                    unfinished={task.status !== "accepted"}
                    onOpen={() => onOpen(task.id)}
                  />
                ))}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
