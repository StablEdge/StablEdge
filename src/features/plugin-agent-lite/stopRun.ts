/**
 * `agent.lite.stop`（契约 §3.2）：只停本插件发起的、这条对话上正在跑或排队中的那一轮；
 * 用户自己发起的、别的插件发起的一律不动。返回 `{stopped}`。
 *
 * 一次只停一轮，优先级：
 * 1. 正在跑的那一轮属于本插件、且前端在跑的流就是它（stream id 对得上）→ 停流；
 * 2. 已交给发送链路、宿主还没受理的那一轮属于本插件 → 记下「受理后立即停」；
 * 3. 否则取消本插件在这条对话上最早排队的一轮。
 * 停下的那一轮发 `stopped` 事件（发给发起它的界面实例），作为这一轮唯一的终态：之后到的终止帧不再发。
 *
 * {@link stopPluginAgentLiteRunById} 按 run id 只停指定的那一轮，给宿主内部用（窗口中继：应答送不回
 * 窗口时撤掉刚受理的那一轮，契约 §10 第 23 条）；同一插件在这条对话上别的轮次不受影响。
 */
import { PLUGIN_AGENT_LITE_RUN_PHASE } from "./constants";
import { liteHost } from "./liteHost";
import { cancelQueuedRun, queuedRunIds } from "./runQueue";
import {
  finishRun,
  getRun,
  PLUGIN_AGENT_LITE_RUN_STATUS,
  runningRunOnThread,
  updateRun,
  type PluginAgentLiteRun,
} from "./runRegistry";
import { emitRunTerminal } from "./runObservation";

const STATUS = PLUGIN_AGENT_LITE_RUN_STATUS;

export interface PluginAgentLiteStopResult {
  stopped: boolean;
}

function emitStopped(run: PluginAgentLiteRun): void {
  emitRunTerminal(run.runId, {
    runId: run.runId,
    threadId: run.threadId,
    phase: PLUGIN_AGENT_LITE_RUN_PHASE.STOPPED,
  });
}

/** 停正在跑的这一轮；前端在跑的流不是它（stream id 对不上）就不动。 */
function stopStream(run: PluginAgentLiteRun): boolean {
  if (!run.streamId) return false;
  const chat = liteHost.chat();
  if (chat.streamingByThread[run.threadId]?.streamId !== run.streamId) return false;
  emitStopped(run); // 先发终态：停流引起的 store 变化会触发结束观察，那时已发过就不再发
  chat.stopStreaming(run.threadId);
  finishRun(run.runId);
  return true;
}

/** 停还没被宿主受理的这一轮：已交给发送链路的记下「受理后立即停」，还在排队的从队列里拿掉。 */
function stopPending(run: PluginAgentLiteRun): boolean {
  if (run.status === STATUS.SENDING) {
    if (run.stopRequested) return false;
    updateRun(run.runId, { stopRequested: true });
    return true;
  }
  return run.status === STATUS.QUEUED && cancelQueuedRun(run.threadId, run.runId);
}

function stopRunning(pluginId: string, threadId: string): PluginAgentLiteRun | null {
  const run = runningRunOnThread(threadId);
  return run && run.pluginId === pluginId && stopStream(run) ? run : null;
}

function stopQueued(pluginId: string, threadId: string): PluginAgentLiteRun | null {
  for (const runId of queuedRunIds(threadId)) {
    const run = getRun(runId);
    if (run && run.pluginId === pluginId && stopPending(run)) return run;
  }
  return null;
}

export function stopPluginAgentLiteRun(
  origin: { pluginId: string },
  threadId: string,
): PluginAgentLiteStopResult {
  const run = stopRunning(origin.pluginId, threadId) ?? stopQueued(origin.pluginId, threadId);
  if (!run) return { stopped: false };
  emitStopped(run);
  return { stopped: true };
}

/** 只停 `runId` 这一轮（必须是本插件发起的）；已结束、不存在或不是本插件的返回 `stopped:false`。 */
export function stopPluginAgentLiteRunById(
  origin: { pluginId: string },
  runId: string,
): PluginAgentLiteStopResult {
  const run = getRun(runId);
  if (!run || run.pluginId !== origin.pluginId) return { stopped: false };
  const stopped = run.status === STATUS.RUNNING ? stopStream(run) : stopPending(run);
  if (!stopped) return { stopped: false };
  emitStopped(run);
  return { stopped: true };
}
