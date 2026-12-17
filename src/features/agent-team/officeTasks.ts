/**
 * 办公室的任务卡片：从宿主 `team_task_list` 只读，状态只由 sidecar 经网关推进。
 *
 * 打开办公室时读一次；这一轮还在跑时定时刷新，结束时再读一次拿到收尾的状态。
 */
import { useEffect } from "react";
import { create } from "zustand";
import type { TaskProgress, TeamTask, TeamTaskStatus } from "../../generated/commands";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { BOARD_COLUMN, OFFICE_TASK_POLL_MS } from "./constants";

type BoardColumn = (typeof BOARD_COLUMN)[keyof typeof BOARD_COLUMN];

interface OfficeTaskState {
  tasksByThread: Record<string, TeamTask[]>;
}

export const useOfficeTaskStore = create<OfficeTaskState>()(() => ({ tasksByThread: {} }));

const NO_TASKS: TeamTask[] = [];

export async function loadOfficeTasks(threadId: string): Promise<void> {
  try {
    const tasks = await invokeCmd(CMD.TEAM_TASK_LIST, { threadId });
    useOfficeTaskStore.setState((state) => ({
      tasksByThread: { ...state.tasksByThread, [threadId]: tasks },
    }));
  } catch (error) {
    logger.warn("office tasks load failed:", error);
  }
}

export function useOfficeTasks(threadId: string | undefined, streaming: boolean): TeamTask[] {
  const tasks = useOfficeTaskStore((state) =>
    threadId ? state.tasksByThread[threadId] : undefined,
  );
  useEffect(() => {
    if (!threadId) return;
    void loadOfficeTasks(threadId);
    if (!streaming) return;
    const timer = setInterval(() => void loadOfficeTasks(threadId), OFFICE_TASK_POLL_MS);
    return () => clearInterval(timer);
  }, [threadId, streaming]);
  return tasks ?? NO_TASKS;
}

const COLUMN_OF: Record<TeamTaskStatus, BoardColumn> = {
  todo: BOARD_COLUMN.TODO,
  running: BOARD_COLUMN.TODO,
  rejected: BOARD_COLUMN.TODO,
  interrupted: BOARD_COLUMN.TODO,
  review: BOARD_COLUMN.REVIEW,
  accepted: BOARD_COLUMN.ACCEPTED,
};

export function columnOf(status: TeamTaskStatus): BoardColumn {
  return COLUMN_OF[status];
}

/** 负责人这一轮已经结束，卡片却还没验收通过。 */
export function isUnfinished(task: Pick<TeamTask, "status">, streaming: boolean): boolean {
  return !streaming && task.status !== "accepted";
}

function lastOf(task: Pick<TeamTask, "progress">, kind: TaskProgress["kind"]): string {
  return [...task.progress].reverse().find((step) => step.kind === kind)?.text ?? "";
}

/** 用户在办公室里发的一句话开始一轮；`title` 是那句话。 */
export interface OfficeRound {
  id: string;
  at: number;
  title: string;
}

export interface BoardRound {
  round: OfficeRound;
  tasks: TeamTask[];
}

/**
 * 卡片按派出时间归到当时那一轮：最近一轮是「本轮」，更早的按轮放进历史（新的在前，没卡片的轮不列）。
 * 没有轮次信息时全部算本轮。
 */
export function splitRounds(
  tasks: TeamTask[],
  rounds: OfficeRound[],
): { current: TeamTask[]; history: BoardRound[] } {
  const ordered = [...rounds].sort((a, b) => a.at - b.at);
  const last = ordered.at(-1);
  if (!last) return { current: tasks, history: [] };
  const history = ordered.slice(0, -1).flatMap((round, index): BoardRound[] => {
    const until = ordered[index + 1].at;
    const own = tasks.filter(
      (task) => task.createdAt < until && (index === 0 || task.createdAt >= round.at),
    );
    return own.length > 0 ? [{ round, tasks: own }] : [];
  });
  return {
    current: tasks.filter((task) => task.createdAt >= last.at || ordered.length === 1),
    history: history.reverse(),
  };
}

/** 成员正在做的一步与负责人最近的补充要求，悬停卡片时看。 */
export function taskGlance(task: Pick<TeamTask, "status" | "progress">) {
  return {
    doing: task.status === "running" ? lastOf(task, "tool") : "",
    steer: lastOf(task, "steer"),
  };
}
