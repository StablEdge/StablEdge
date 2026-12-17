/**
 * 受理后盯着这一轮的流，流从前端消失（或换成别的流）时发这一轮的终态事件（契约 §10 第 3 条）。
 *
 * 终态只在这里判：终止帧到达时帧观察（`runFrameObserver`）先把结局记到观察态上，
 * `handleStreamEnd` 的 `set` 同步触发这里的订阅，那时本轮的段已经收尾，completed 的 `text`
 * 取收尾后的本轮结论（`entities/chat/finalReply`，不含工具调用前的进度话；不靠 delta 累加）。没记到结局（用户撤回这一轮：帧全被丢、
 * 流被替换）按 stopped。插件自己停的、排队被拒的已由 `stopRun` / `runQueue` 直接发过终态，
 * {@link emitRunTerminal} 保证不会再发第二个。
 */
import { finalReplyTextOfTurn } from "../../entities/chat/finalReply";
import { PLUGIN_AGENT_LITE_ERROR_KIND, PLUGIN_AGENT_LITE_RUN_PHASE } from "./constants";
import { errorEventFields, PluginAgentLiteError } from "./errors";
import { liteHost } from "./liteHost";
import {
  finishRun,
  getRun,
  PLUGIN_AGENT_LITE_RUN_STATUS,
  type PluginAgentLiteRun,
} from "./runRegistry";
import { emitRunTerminal, runObservationOf, type RunObservation } from "./runObservation";
import type { PluginAgentLiteRunEvent } from "./types";

const PHASE = PLUGIN_AGENT_LITE_RUN_PHASE;
const runWatchers = new Set<() => void>();

function replyText(threadId: string, turnId: string): string {
  if (!turnId) return "";
  // 与 `handleStreamEnd` 的专注通知同口径：只取本轮结论。
  return finalReplyTextOfTurn(liteHost.chat().segmentsByThread[threadId] ?? [], turnId);
}

function terminalEvent(
  run: PluginAgentLiteRun,
  observation: RunObservation | undefined,
): PluginAgentLiteRunEvent {
  const base = { runId: run.runId, threadId: run.threadId };
  const outcome = observation?.outcome ?? PHASE.STOPPED;
  if (observation && outcome === PHASE.COMPLETED) {
    const { totalTokens } = observation;
    return {
      ...base,
      phase: PHASE.COMPLETED,
      text: replyText(run.threadId, observation.turnId),
      ...(totalTokens > 0 ? { usage: { totalTokens } } : {}),
    };
  }
  if (outcome === PHASE.FAILED) {
    // 不带上游错误原文与后端错误码（契约 §10 第 3 条）：固定种类、固定说明、空 details。
    const error = new PluginAgentLiteError(PLUGIN_AGENT_LITE_ERROR_KIND.RUN_FAILED);
    return { ...base, phase: PHASE.FAILED, ...errorEventFields(error) };
  }
  return { ...base, phase: PHASE.STOPPED };
}

/** 流已结束：按记下的结局发终态（已发过的不再发），再标记这一轮结束。 */
function settleRunEnd(runId: string): void {
  const run = getRun(runId);
  if (!run) return;
  if (!run.terminalSent) emitRunTerminal(runId, terminalEvent(run, runObservationOf(runId)));
  finishRun(runId);
}

/** 受理后盯着这一轮的流：流从前端消失（或换成别的流）即发终态并记为结束。 */
export function watchRunEnd(runId: string, threadId: string, streamId: string | undefined): void {
  const ended = () =>
    getRun(runId)?.status !== PLUGIN_AGENT_LITE_RUN_STATUS.RUNNING ||
    liteHost.chat().streamingByThread[threadId]?.streamId !== streamId;
  if (!streamId || ended()) {
    settleRunEnd(runId);
    return;
  }
  const off = liteHost.subscribeChat(() => {
    if (!ended()) return;
    off();
    runWatchers.delete(off);
    settleRunEnd(runId);
  });
  runWatchers.add(off);
}

/** 登出 / 切账号 / 单测：拆掉全部订阅，不发任何事件。 */
export function resetRunEndWatchers(): void {
  for (const off of runWatchers) off();
  runWatchers.clear();
}
