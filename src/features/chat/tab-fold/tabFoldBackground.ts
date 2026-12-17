/**
 * 这一轮已经答完、但后台还有活的对话：子代理在跑或结果待送回、终端 / CI 在后台等待、
 * Agent 常驻终端还活着。看上去「停了」，其实随时会被唤醒继续，所以不收进收纳。
 */
import type { ChatState } from "../../../stores/chatState";
import type { TerminalSessionInfo } from "../../../generated/commands";
import { WORKER_KIND } from "../../../generated/ipc_constants";
import {
  useBackgroundSubagentStore,
  type BackgroundThreadState,
} from "../../background-subagents/backgroundSubagentStore";
import { isSubagentTabRunning } from "../../background-subagents/subagentRunning";
import { useTerminalStore } from "../../../stores/terminalStore";

export const BACKGROUND_WORK = {
  SUBAGENT: "subagent",
  TERMINAL: "terminal",
} as const;

export type BackgroundWork = (typeof BACKGROUND_WORK)[keyof typeof BACKGROUND_WORK];

const TERMINAL_JOB_KINDS: ReadonlySet<string> = new Set([WORKER_KIND.TERMINAL, WORKER_KIND.CI]);
const AGENT_OWNER: TerminalSessionInfo["owner"] = "agent";
const ALIVE: TerminalSessionInfo["status"] = "running";

export interface BackgroundSources {
  backgroundByThread: Record<string, BackgroundThreadState>;
  terminalSessions: readonly TerminalSessionInfo[];
}

export function readBackgroundSources(): BackgroundSources {
  return {
    backgroundByThread: useBackgroundSubagentStore.getState().byThread,
    terminalSessions: useTerminalStore.getState().sessions,
  };
}

/** 对话后台还在做的事；没有返回 null。终端优先于子代理报告（子代理结果总会先送回对话）。 */
export function backgroundWorkOf(
  state: ChatState,
  id: string,
  sources: BackgroundSources,
): BackgroundWork | null {
  const polled = sources.backgroundByThread[id];
  const jobs = polled?.running ?? [];
  if (jobs.some((job) => job.kind !== undefined && TERMINAL_JOB_KINDS.has(job.kind))) {
    return BACKGROUND_WORK.TERMINAL;
  }
  if (
    sources.terminalSessions.some(
      (session) =>
        session.owner === AGENT_OWNER && session.thread_id === id && session.status === ALIVE,
    )
  ) {
    return BACKGROUND_WORK.TERMINAL;
  }
  if (jobs.length > 0 || (polled?.undelivered ?? 0) > 0) return BACKGROUND_WORK.SUBAGENT;
  const parentSegments = state.segmentsByThread[id];
  for (const tab of Object.values(state.subagentTabs ?? {})) {
    if (tab.parentThreadId === id && isSubagentTabRunning(tab, parentSegments, jobs)) {
      return BACKGROUND_WORK.SUBAGENT;
    }
  }
  return null;
}
