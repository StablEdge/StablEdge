/**
 * 插件 bridge 上的 Agent 方法与事件（Q459 接口契约 §1–§5、§10）。
 *
 * - {@link handleAgentBridgeMethod}：`agent.lite.*`、`agent.trigger` 的统一入口。侧栏面板、整页的
 *   处理器直接调；独立窗口由宿主中继到主窗口后调（授权清单用宿主带来的）。
 * - {@link installAgentLiteEventSink}：`agent.lite.run` 事件出口，主窗口装一份。
 * - {@link installAgentLiteRemoteEventForwarder}、{@link installAgentRevealForeground}：留给窗口
 *   中继线的两个接口——把事件转给窗口里的实例、把主窗口带到前台。
 */
export {
  AGENT_CAPABILITY,
  AGENT_CAPABILITY_PREFIX,
  AGENT_SEND_CAPABILITIES,
  PLUGIN_AGENT_TRIGGERED_DOM_EVENT,
} from "./constants";
export {
  handleAgentBridgeMethod,
  isAgentBridgeMethod,
  isAgentLiteMethod,
  runAgentTrigger,
  type AgentBridgeSurface,
  type AgentSendContext,
  type AgentTriggerOptions,
  type AgentTriggerResult,
} from "./dispatch";
export {
  agentLiteRunEventPayload,
  installAgentLiteEventSink,
  installAgentLiteRemoteEventForwarder,
  type AgentLiteEventSinkOptions,
  type AgentLiteRemoteEventForwarder,
  type AgentLiteRunEventPayload,
} from "./eventSink";
export { agentCapabilityDenied, agentCaptureUnavailable } from "./errors";
export type { AgentCaptureParams } from "./params";
export { installAgentRevealForeground, type AgentRevealForeground } from "./reveal";
export { adoptDraftAsThread, workspaceAgentSurface } from "./workspaceSurface";
