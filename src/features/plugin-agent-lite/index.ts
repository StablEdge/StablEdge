/**
 * 插件发起 Agent Lite 的前端引擎（Q459）。bridge 线只从这里取：
 * - {@link sendPluginAgentLite}：`agent.lite.send` / `agent.trigger`；
 * - {@link stopPluginAgentLiteRun}：`agent.lite.stop`；
 * - {@link stopPluginAgentLiteRunById}：宿主内部按 run id 撤掉一轮（窗口中继用）；
 * - {@link installPluginAgentLiteEventSink}：`agent.lite.run` 事件出口；
 * - 「本插件建的对话」登记：`threads.list` / `threads.get` 的过滤依据。
 */
export {
  PLUGIN_AGENT_LITE_ERROR_KIND,
  PLUGIN_AGENT_LITE_REJECT_REASON,
  PLUGIN_AGENT_LITE_RUN_PHASE,
  PLUGIN_AGENT_LITE_THREAD_KIND,
  PLUGIN_AGENT_LITE_TOOL_STATUS,
  PLUGIN_AGENT_LITE_WAITING_REASON,
} from "./constants";
export { PluginAgentLiteError } from "./errors";
export { PLUGIN_AGENT_LITE_FIELD } from "./validation";
export { sendPluginAgentLite } from "./sendPluginAgentLite";
export {
  stopPluginAgentLiteRun,
  stopPluginAgentLiteRunById,
  type PluginAgentLiteStopResult,
} from "./stopRun";
export { emitPluginAgentLiteRunEvent, installPluginAgentLiteEventSink } from "./runEvents";
export { resetPluginAgentLiteRuntime } from "./runQueue";
export {
  getRun as getPluginAgentLiteRun,
  runByStreamId as pluginAgentLiteRunByStreamId,
  runningRunOnThread as pluginAgentLiteRunningRun,
  type PluginAgentLiteRun,
} from "./runRegistry";
export {
  isThreadOwnedBy,
  ownedThreadIds,
  useOwnedThreadsStore,
  type OwnedThread,
} from "./ownedThreadsStore";
export type {
  PluginAgentLiteErrorDetails,
  PluginAgentLiteErrorKind,
  PluginAgentLiteEventSink,
  PluginAgentLiteOrigin,
  PluginAgentLiteRunEvent,
  PluginAgentLiteSendRequest,
  PluginAgentLiteSendResult,
  PluginAgentLiteSummon,
  PluginAgentLiteThreadTarget,
} from "./types";
