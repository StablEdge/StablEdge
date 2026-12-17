/**
 * 流式事件两组单测（进度事件 / 终态事件）共用的喂帧与断言工具。
 * 和 harness 分开：这里 import 依赖 `./liteHost` 的模块，不能被 `vi.mock` 工厂加载（工厂只取 harness）。
 * 调用方必须已用 `vi.useFakeTimers()`。
 */
import { vi } from "vitest";

import { SSE_AGENT_EVENT } from "../../platform/events";
import { PLUGIN_AGENT_LITE_RUN_PHASE as PHASE } from "./constants";
import {
  ORIGIN,
  THREAD,
  TURN,
  frameContext,
  recordedEvents,
  request,
} from "./pluginAgentLiteTestHarness";
import { observePluginAgentLiteFrame } from "./runFrameObserver";
import { sendPluginAgentLite } from "./sendPluginAgentLite";
import type { PluginAgentLiteOrigin, PluginAgentLiteRunEvent } from "./types";

export const OTHER_THREAD = "thread-active";
export const FIRST_RUN = "run-1";

/** 本轮助手最终回复段（`handleStreamEnd` 收尾后留在 store 里的样子）。 */
export function reply(content: string, turnId = TURN) {
  return { turnId, segType: "assistant_final", content };
}

export function token(content: string, iteration = "it-1"): Record<string, unknown> {
  return { type: SSE_AGENT_EVENT.TOKEN, content, model_iteration_id: iteration };
}

/** 把一帧喂给分发入口的挂点；默认取这条对话当前登记的流。 */
export function feed(evt: Record<string, unknown>, threadId = THREAD, streamId?: string): void {
  observePluginAgentLiteFrame(evt, frameContext(threadId, streamId));
}

/** 让事件出口派发（下一个宏任务）；默认推进 1 ms，不碰 delta 的合并间隔。 */
export function deliver(ms = 1): void {
  vi.advanceTimersByTime(ms);
}

function label(event: PluginAgentLiteRunEvent): string {
  switch (event.phase) {
    case PHASE.DELTA:
      return `delta:${event.text}`;
    case PHASE.TOOL:
      return `tool:${event.toolName}:${event.status}`;
    case PHASE.WAITING:
      return `waiting:${event.reason}`;
    case PHASE.COMPLETED:
      return `completed:${event.text}`;
    default:
      return event.phase;
  }
}

/** 某一轮收到的事件，按到达顺序写成短标签。 */
export function labels(runId = FIRST_RUN): string[] {
  return recordedEvents
    .filter(({ event }) => event.runId === runId)
    .map(({ event }) => label(event));
}

export function lastEvent(): PluginAgentLiteRunEvent | undefined {
  return recordedEvents.at(-1)?.event;
}

/** 发起一轮并等它被受理，返回 run id。 */
export async function startRun(
  threadId = THREAD,
  origin: PluginAgentLiteOrigin = ORIGIN,
): Promise<string> {
  const result = await sendPluginAgentLite(request({ origin, thread: { kind: "id", threadId } }));
  return result.runId;
}
