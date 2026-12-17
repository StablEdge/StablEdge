/**
 * 停靠条里的后台任务胶囊：子代理、后台终端、CI/CD 运行等待、定时唤醒各一个，各自有任务在跑时才出现。
 * 胶囊是汇总，泡泡里逐条列出（点子代理行打开它的会话标签、点后台终端行切到终端区里那个终端，
 * 点 ✕ 只停它）；完成后主 agent 会被自动唤醒，等待期间照常可以发消息。
 *
 * 派出它们的那一轮还在流式时，轮询器尚未启动，名单从对话里的子代理卡片取；轮询器接手后
 * 以 sidecar 快照为准，两边按 worker_id 合并。
 */
import { useMemo, type KeyboardEvent, type MouseEvent } from "react";
import { AlarmClock, Bot, Loader2, SquareTerminal, Workflow, X } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { ChatSegment, WorkerGroupData } from "../../entities/chat/types";
import { useChatStore } from "../../stores/chatStore";
import { DOCK_BUTTON, DOCK_LIST_ICON_SIZE } from "../chat/composerDock";
import { DOCK_CHIP_ICON_SIZE } from "../chat/dock-chips/constants";
import { DockChip, type DockChipSegment } from "../chat/dock-chips/DockChip";
import { DockAutoResumeIcon } from "../chat/dock-chips/DockTip";
import { openBackgroundSubagent, openBackgroundTerminal } from "./openBackgroundJob";
import { useSubagentStop } from "./useSubagentStop";
import {
  EMPTY_BACKGROUND_THREAD,
  useBackgroundSubagentStore,
  type BackgroundWorkerSummary,
} from "./backgroundSubagentStore";
import { sleepWakeLabel, wakeClock } from "./sleepWake";
import { CI_JOB_KIND, SLEEP_JOB_KIND, TERMINAL_JOB_KIND } from "./terminalBackground";
import { ScheduleBarSection } from "../thread-schedule/ScheduleBarSection";

/** 提示条上的四栏：子代理（可看实况）、后台终端、CI/CD 运行等待、定时唤醒。 */
type JobKind = "subagent" | "terminal" | "ci" | "sleep";

interface RunningWorker {
  workerId: string;
  title: string;
  kind: JobKind;
  /** 后台登记的 `shell_id`：sleep 时是唤醒时刻（epoch 毫秒）。 */
  target?: string;
}

const SECTION_TEST_ID: Record<JobKind, string> = {
  subagent: "background-subagent-section",
  terminal: "background-terminal-section",
  ci: "background-ci-section",
  sleep: "background-sleep-section",
};
/** 胶囊上的短汇总；泡泡表头用完整的 SUMMARY_KEY。 */
const CHIP_KEY: Record<JobKind, string> = {
  subagent: "dock.chip.subagents",
  terminal: "dock.chip.terminals",
  ci: "dock.chip.ci",
  sleep: "worker.bg.sleepSummary",
};
const SUMMARY_KEY: Record<JobKind, string> = {
  subagent: "worker.bg.subagentSummary",
  terminal: "worker.bg.terminalSummary",
  ci: "worker.bg.ciSummary",
  sleep: "worker.bg.sleepSummary",
};
const STOP_KEY: Record<JobKind, string> = {
  subagent: "worker.bg.stopOne",
  terminal: "worker.bg.stopTerminal",
  ci: "worker.bg.stopCi",
  sleep: "worker.bg.stopSleep",
};
const ROW_ICON = {
  subagent: Bot,
  terminal: SquareTerminal,
  ci: Workflow,
  sleep: AlarmClock,
} as const;
/** 点行能打开的两类：子代理 → 对话区的子代理标签；后台终端 → 终端区里那个终端。 */
const OPEN_KEY: Partial<Record<JobKind, string>> = {
  subagent: "worker.bg.openSubagent",
  terminal: "worker.bg.openTerminal",
};
/** 行当按钮用时与原生按钮一致：回车、空格都触发。 */
const ROW_ACTIVATE_KEYS: ReadonlySet<string> = new Set(["Enter", " "]);
const ROW_CLASS =
  "group flex h-7 min-w-0 items-center gap-1.5 rounded-md px-1 text-caption hover:bg-surface-hover";
const ROW_CLICKABLE_CLASS = "cursor-pointer";

function kindOf(kind: string | undefined): JobKind {
  if (kind === TERMINAL_JOB_KIND) return "terminal";
  if (kind === CI_JOB_KIND) return "ci";
  if (kind === SLEEP_JOB_KIND) return "sleep";
  return "subagent";
}

const NO_SEGMENTS: ChatSegment[] = [];

function openerOf(threadId: string, job: RunningWorker): (() => void) | null {
  if (job.kind === "subagent") {
    return () => openBackgroundSubagent(threadId, job.workerId, job.title);
  }
  if (job.kind === "terminal") {
    return () => void openBackgroundTerminal(job.target ?? "", job.title);
  }
  return null;
}

function runningFromSegments(segments: ChatSegment[]): RunningWorker[] {
  const out: RunningWorker[] = [];
  for (const segment of segments) {
    if (segment.segType !== "worker_group") continue;
    const group = segment.metadata?.workerGroup as WorkerGroupData | undefined;
    for (const worker of group?.workers ?? []) {
      if (worker.status === "running" || worker.status === "pending") {
        out.push({ workerId: worker.id, title: worker.title, kind: "subagent" });
      }
    }
  }
  return out;
}

function mergeRunning(
  fromSegments: RunningWorker[],
  fromPoller: BackgroundWorkerSummary[],
): RunningWorker[] {
  const merged = new Map<string, RunningWorker>();
  for (const job of fromPoller)
    merged.set(job.worker_id, {
      workerId: job.worker_id,
      title: job.title,
      kind: kindOf(job.kind),
      target: job.shell_id,
    });
  for (const job of fromSegments) if (!merged.has(job.workerId)) merged.set(job.workerId, job);
  return [...merged.values()];
}

function RunningJobRow({ threadId, job }: { threadId: string; job: RunningWorker }) {
  const { t } = useTranslation("chat");
  const Icon = ROW_ICON[job.kind];
  const { stop: rawStop, requestStop } = useSubagentStop(threadId, job.workerId, true);
  // 「确认不了已结束」只对子代理卡片有意义；终端 / CI 等待没有卡片可收尾，按钮照常复位。
  const stop = rawStop === "unconfirmed" && job.kind !== "subagent" ? "idle" : rawStop;
  const stopTitle =
    stop === "stopping"
      ? t("worker.stopping")
      : stop === "failed"
        ? t("worker.stopFailed")
        : stop === "unconfirmed"
          ? t("worker.stopUnconfirmed")
          : t(STOP_KEY[job.kind]);
  const label = job.kind === "sleep" ? sleepWakeLabel(t, Number(job.target), job.title) : job.title;
  const open = openerOf(threadId, job);
  const openKey = OPEN_KEY[job.kind];
  // 整行可点（不只是名字）；✕ 自己吞掉点击和按键，不会顺带跳走。
  const rowProps = open
    ? {
        role: "button",
        tabIndex: 0,
        title: openKey ? t(openKey, { title: label }) : label,
        onClick: (event: MouseEvent<HTMLLIElement>) => {
          // 停止中的 ✕ 是 disabled，自己收不到点击；别让这一下落到行上变成跳转。
          if (event.target instanceof Element && event.target.closest("button")) return;
          open();
        },
        onKeyDown: (event: KeyboardEvent<HTMLLIElement>) => {
          if (event.target !== event.currentTarget || !ROW_ACTIVATE_KEYS.has(event.key)) return;
          event.preventDefault();
          open();
        },
      }
    : {};
  const swallow = (event: MouseEvent | KeyboardEvent) => event.stopPropagation();
  return (
    <li
      data-testid="background-job-row"
      data-job-kind={job.kind}
      className={`${ROW_CLASS} ${open ? ROW_CLICKABLE_CLASS : ""}`}
      {...rowProps}
    >
      <Icon size={DOCK_LIST_ICON_SIZE} className="shrink-0 text-fg-subtle" />
      <span
        className={`min-w-0 flex-1 truncate text-fg-secondary ${open ? "group-hover:text-fg" : ""}`}
        title={open ? undefined : label}
      >
        {label}
      </span>
      <button
        type="button"
        data-testid="background-subagent-stop"
        data-stop-state={stop}
        onClick={(event) => {
          swallow(event);
          void requestStop();
        }}
        onKeyDown={swallow}
        disabled={stop === "stopping"}
        className={`inline-flex size-5 shrink-0 items-center justify-center rounded enabled:hover:bg-danger-soft enabled:hover:text-danger disabled:cursor-default ${
          stop === "failed" || stop === "unconfirmed" ? "text-danger" : "text-fg-subtle"
        }`}
        title={stopTitle}
        aria-label={stopTitle}
      >
        {stop === "stopping" ? <Loader2 size={12} className="animate-spin" /> : <X size={12} />}
      </button>
    </li>
  );
}

interface JobSectionProps {
  threadId: string;
  jobs: RunningWorker[];
  kind: JobKind;
}

/** 定时唤醒胶囊标题用最早的唤醒时刻；一个都读不出时退回「n 个等待」。 */
function chipTitle(t: Parameters<typeof sleepWakeLabel>[0], { jobs, kind }: JobSectionProps) {
  if (kind === "sleep") {
    const earliest = Math.min(...jobs.map((job) => Number(job.target)).filter(Number.isFinite));
    const time = wakeClock(earliest);
    if (time) return t("dock.chip.sleepAt", { time });
  }
  return t(CHIP_KEY[kind], { count: jobs.length });
}

function JobSection(props: JobSectionProps) {
  const { threadId, jobs, kind } = props;
  const { t } = useTranslation("chat");
  if (jobs.length === 0) return null;

  const titles = jobs.map((job) => job.title).join(t("dock.chip.listSeparator"));
  const segments: DockChipSegment[] = [
    { id: "title", content: chipTitle(t, props) },
    { id: "resume", content: <DockAutoResumeIcon focusable={false} /> },
    { id: "titles", content: titles, secondary: true, title: titles },
  ];
  const view =
    kind === "subagent" ? (
      <button
        type="button"
        onClick={() => openBackgroundSubagent(threadId, jobs[0].workerId, jobs[0].title)}
        className={DOCK_BUTTON.secondary}
      >
        {t("worker.bg.view")}
      </button>
    ) : undefined;
  const Icon = kind === "sleep" ? AlarmClock : Loader2;

  return (
    <DockChip
      kind={kind}
      testId={SECTION_TEST_ID[kind]}
      running
      icon={
        <Icon
          size={DOCK_CHIP_ICON_SIZE}
          className={kind === "sleep" ? undefined : "animate-spin"}
        />
      }
      segments={segments}
      quickActions={view}
      bubble={{
        title: t(SUMMARY_KEY[kind], { count: jobs.length }),
        end: <DockAutoResumeIcon />,
      }}
    >
      <ul className="space-y-0.5">
        {jobs.map((job) => (
          <RunningJobRow key={job.workerId} threadId={threadId} job={job} />
        ))}
      </ul>
    </DockChip>
  );
}

export function BackgroundSubagentBar({ threadId }: { threadId?: string | null }) {
  const polled = useBackgroundSubagentStore(
    (s) => (threadId ? s.byThread[threadId] : undefined) ?? EMPTY_BACKGROUND_THREAD,
  ).running;
  const segments = useChatStore((s) =>
    threadId ? (s.segmentsByThread[threadId] ?? NO_SEGMENTS) : NO_SEGMENTS,
  );
  const running = useMemo(
    () => mergeRunning(runningFromSegments(segments), polled),
    [segments, polled],
  );
  // 各胶囊没有条目时自己返回 null；定时胶囊由它自己决定显不显示。
  if (!threadId) return null;
  const of = (kind: JobKind) => running.filter((job) => job.kind === kind);

  return (
    <>
      <JobSection threadId={threadId} jobs={of("subagent")} kind="subagent" />
      <JobSection threadId={threadId} jobs={of("terminal")} kind="terminal" />
      <JobSection threadId={threadId} jobs={of("ci")} kind="ci" />
      <JobSection threadId={threadId} jobs={of("sleep")} kind="sleep" />
      <ScheduleBarSection threadId={threadId} />
    </>
  );
}
