/**
 * 插件发起的每一轮（run）的内存登记：属于哪个插件 / 界面实例、发到哪条对话、走到哪一步、
 * 宿主受理后的 stream id。只在内存里（契约 §3.1 规则 2：排队应用重启即丢）。
 *
 * 结束的运行留最近 {@link PLUGIN_AGENT_LITE_FINISHED_RUN_LIMIT} 条，供事件线按 stream id
 * 找回 run（流的尾帧可能晚于「结束」到达）。
 */
import type { PluginOriginSurface } from "../../entities/chat/pluginOrigin";
import { PLUGIN_AGENT_LITE_FINISHED_RUN_LIMIT } from "./constants";

export const PLUGIN_AGENT_LITE_RUN_STATUS = {
  /** 在对话队列里等。 */
  QUEUED: "queued",
  /** 已交给发送链路，等宿主受理。 */
  SENDING: "sending",
  /** 宿主已受理，流在跑。 */
  RUNNING: "running",
  /** 跑完 / 被停 / 被拒。 */
  ENDED: "ended",
} as const;
export type PluginAgentLiteRunStatus =
  (typeof PLUGIN_AGENT_LITE_RUN_STATUS)[keyof typeof PLUGIN_AGENT_LITE_RUN_STATUS];

export interface PluginAgentLiteRun {
  runId: string;
  threadId: string;
  pluginId: string;
  instanceId: string;
  surfaceKind: PluginOriginSurface;
  status: PluginAgentLiteRunStatus;
  /** 宿主受理后这一轮的 stream id；停止时用它确认在跑的就是这一轮。 */
  streamId?: string;
  /** 交给发送链路之后、受理之前被插件停止：受理后立即停掉。 */
  stopRequested?: boolean;
  /** 已发过终态事件（completed / failed / stopped / rejected）：每一轮恰好一个。 */
  terminalSent?: boolean;
}

const runs = new Map<string, PluginAgentLiteRun>();
/** 结束顺序，最早结束的在前；超出上限时从头删。 */
const finishedOrder: string[] = [];

export function registerRun(run: PluginAgentLiteRun): PluginAgentLiteRun {
  runs.set(run.runId, run);
  return run;
}

export function getRun(runId: string): PluginAgentLiteRun | undefined {
  return runs.get(runId);
}

export function updateRun(runId: string, patch: Partial<Omit<PluginAgentLiteRun, "runId">>): void {
  const run = runs.get(runId);
  if (run) runs.set(runId, { ...run, ...patch });
}

/** 标记结束（重复调用无副作用），并按上限修剪最早结束的记录。 */
export function finishRun(runId: string): void {
  const run = runs.get(runId);
  if (!run || run.status === PLUGIN_AGENT_LITE_RUN_STATUS.ENDED) return;
  runs.set(runId, { ...run, status: PLUGIN_AGENT_LITE_RUN_STATUS.ENDED });
  finishedOrder.push(runId);
  while (finishedOrder.length > PLUGIN_AGENT_LITE_FINISHED_RUN_LIMIT) {
    const oldest = finishedOrder.shift();
    if (oldest !== undefined) runs.delete(oldest);
  }
}

/** 这条对话上正在跑（已受理）的插件运行；同一对话同时只会有一条。 */
export function runningRunOnThread(threadId: string): PluginAgentLiteRun | undefined {
  for (const run of runs.values()) {
    if (run.threadId === threadId && run.status === PLUGIN_AGENT_LITE_RUN_STATUS.RUNNING) {
      return run;
    }
  }
  return undefined;
}

/** 按宿主 stream id 找 run（事件线用）。 */
export function runByStreamId(streamId: string): PluginAgentLiteRun | undefined {
  for (const run of runs.values()) if (run.streamId === streamId) return run;
  return undefined;
}

export function resetRunRegistry(): void {
  runs.clear();
  finishedOrder.length = 0;
}
