/**
 * 消息中心「定时」页签里的工作流条目（纯函数；用户 11-16 定方案 B，行样式沿用对话定时的条目）。
 *
 * - 「新运行」= 已结束的定时运行（成功 / 失败 / 超时；手动、测试、取消、跳过不算），结束时间晚于
 *   看过时间、且没单独点过「知道了」（见 `workflowRunAck.ts`）。
 * - 失败 / 超时：一次一条（`kind=run`），排「待你处理」。
 * - 成功：同一个工作流同一天合一行（`kind=day`），排「最近」；`runs` 新到旧。
 * - `detail`：`undefined` = 运行详情还没读回来；`null` = 读失败；有值时给出卡在哪一步 / 结果一句。
 */
import type { TaskListItem, TaskRunIndexEntry, TaskRunStatus } from "../types";
import type { RunFinish } from "./workflowRunAck";
import type { WorkflowRunDetail } from "./workflowFailure";
import { finishedAtOf, isFailedRunStatus, isFinishedScheduledRun } from "./workflowScheduleCards";
import type { AckedRunsMap, SeenAtMap } from "./workflowScheduleSeenStore";

export const WORKFLOW_ITEM_KIND = { RUN: "run", DAY: "day" } as const;
export type WorkflowItemKind = (typeof WORKFLOW_ITEM_KIND)[keyof typeof WORKFLOW_ITEM_KIND];

/** 条目 id 各段的分隔：`run:<runId>`、`day:<任务 id>:<本地日历日>`。 */
const ITEM_ID_SEPARATOR = ":";
const DATE_PAD = 2;

export interface WorkflowCenterRun {
  runId: string;
  status: TaskRunStatus;
  /** 失败或超时。 */
  failed: boolean;
  /** 结束时间（毫秒）。 */
  finishedAtMs: number;
  durationMs: number | null;
  detail: WorkflowRunDetail | null | undefined;
}

interface WorkflowItemBase {
  /**
   * 全部条目里唯一且稳定（详情读回来、同一天又多一次成功都不变）：run 条 `run:<runId>`，
   * day 条 `day:<任务 id>:<日期>`，前缀不同，两种不会相撞。用 `workflowItemId` 生成。
   */
  id: string;
  taskId: string;
  /** 工作流（任务）名。 */
  title: string;
  /** 排序与显示用的时刻：run 条是那次的结束时间，day 条是当天最近一次的。 */
  timeMs: number;
}

export interface WorkflowRunItem extends WorkflowItemBase {
  kind: typeof WORKFLOW_ITEM_KIND.RUN;
  run: WorkflowCenterRun;
}

export interface WorkflowDayItem extends WorkflowItemBase {
  kind: typeof WORKFLOW_ITEM_KIND.DAY;
  /** 至少一次，新到旧。 */
  runs: readonly WorkflowCenterRun[];
}

export type WorkflowCenterItem = WorkflowRunItem | WorkflowDayItem;

export type WorkflowRunDetails = Readonly<Record<string, WorkflowRunDetail | null>>;

export interface WorkflowCenterInput {
  tasks: readonly TaskListItem[];
  runsByTask: Readonly<Record<string, readonly TaskRunIndexEntry[]>>;
  seenAt: SeenAtMap;
  ackedRuns: AckedRunsMap;
  runDetails: WorkflowRunDetails;
}

interface FreshRun extends RunFinish {
  run: TaskRunIndexEntry;
}

function freshRuns(
  runs: readonly TaskRunIndexEntry[],
  seenAt: number | undefined,
  acked: readonly string[] | undefined,
): FreshRun[] {
  // 还没记过看过时间（同步前的一瞬）一律不算新，免得一闪而过。
  if (seenAt === undefined) return [];
  const skip = new Set(acked ?? []);
  const out: FreshRun[] = [];
  for (const run of runs) {
    if (!isFinishedScheduledRun(run) || skip.has(run.runId)) continue;
    const finishedAtMs = finishedAtOf(run);
    if (finishedAtMs === null || finishedAtMs <= seenAt) continue;
    out.push({ runId: run.runId, finishedAtMs, run });
  }
  return out.sort((a, b) => b.finishedAtMs - a.finishedAtMs);
}

/** 某任务水位之后已结束的定时运行；`acked` 传 `undefined` 时含已单独看过的（算水位用）。 */
export function freshRunFinishes(
  runs: readonly TaskRunIndexEntry[],
  seenAt: number | undefined,
  acked: readonly string[] | undefined,
): RunFinish[] {
  return freshRuns(runs, seenAt, acked).map(({ runId, finishedAtMs }) => ({ runId, finishedAtMs }));
}

function durationOf(run: TaskRunIndexEntry, finishedAtMs: number): number | null {
  if (run.durationMs !== null) return run.durationMs;
  const started = Date.parse(run.startedAt);
  return Number.isFinite(started) ? Math.max(0, finishedAtMs - started) : null;
}

function toCenterRun(fresh: FreshRun, runDetails: WorkflowRunDetails): WorkflowCenterRun {
  return {
    runId: fresh.runId,
    status: fresh.run.status,
    failed: isFailedRunStatus(fresh.run.status),
    finishedAtMs: fresh.finishedAtMs,
    durationMs: durationOf(fresh.run, fresh.finishedAtMs),
    detail: runDetails[fresh.runId],
  };
}

/** 本地日历日，如 2026-11-16（同一天的成功运行合成一行用）。 */
function dayKey(ms: number): string {
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(DATE_PAD, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 条目 id：种类前缀 + 各段，见 `WorkflowItemBase.id`。 */
export function workflowItemId(kind: WorkflowItemKind, ...parts: readonly string[]): string {
  return [kind, ...parts].join(ITEM_ID_SEPARATOR);
}

function taskItems(task: TaskListItem, input: WorkflowCenterInput): WorkflowCenterItem[] {
  const fresh = freshRuns(
    input.runsByTask[task.id] ?? [],
    input.seenAt[task.id],
    input.ackedRuns[task.id],
  ).map((run) => toCenterRun(run, input.runDetails));
  const base = { taskId: task.id, title: task.name };
  const items: WorkflowCenterItem[] = [];
  const days = new Map<string, WorkflowCenterRun[]>();
  for (const run of fresh) {
    if (run.failed) {
      items.push({
        ...base,
        kind: WORKFLOW_ITEM_KIND.RUN,
        id: workflowItemId(WORKFLOW_ITEM_KIND.RUN, run.runId),
        timeMs: run.finishedAtMs,
        run,
      });
      continue;
    }
    const id = workflowItemId(WORKFLOW_ITEM_KIND.DAY, task.id, dayKey(run.finishedAtMs));
    const group = days.get(id);
    if (group) group.push(run);
    else days.set(id, [run]);
  }
  // fresh 已按新到旧排好：每组第一个就是当天最近一次。
  for (const [id, runs] of days) {
    items.push({ ...base, kind: WORKFLOW_ITEM_KIND.DAY, id, timeMs: runs[0].finishedAtMs, runs });
  }
  return items;
}

/** 所有设了定时的任务的条目，新的在前。 */
export function buildWorkflowCenterItems(input: WorkflowCenterInput): WorkflowCenterItem[] {
  return input.tasks
    .filter((task) => task.schedule)
    .flatMap((task) => taskItems(task, input))
    .sort((a, b) => b.timeMs - a.timeMs);
}

/** 条目里的运行（新到旧）。 */
export function workflowItemRuns(item: WorkflowCenterItem): readonly WorkflowCenterRun[] {
  return item.kind === WORKFLOW_ITEM_KIND.RUN ? [item.run] : item.runs;
}

function sameRun(a: WorkflowCenterRun, b: WorkflowCenterRun): boolean {
  return (
    a.runId === b.runId &&
    a.status === b.status &&
    a.finishedAtMs === b.finishedAtMs &&
    a.durationMs === b.durationMs &&
    a.detail === b.detail
  );
}

function sameItem(a: WorkflowCenterItem, b: WorkflowCenterItem): boolean {
  const sameHead =
    a.kind === b.kind && a.id === b.id && a.title === b.title && a.timeMs === b.timeMs;
  if (!sameHead) return false;
  const runsA = workflowItemRuns(a);
  const runsB = workflowItemRuns(b);
  return runsA.length === runsB.length && runsA.every((run, i) => sameRun(run, runsB[i]));
}

/** 两份条目内容相同（详情按引用比，store 里同一次运行的详情引用不变）。 */
export function sameWorkflowItems(
  a: readonly WorkflowCenterItem[],
  b: readonly WorkflowCenterItem[],
): boolean {
  return a.length === b.length && a.every((item, i) => sameItem(item, b[i]));
}
