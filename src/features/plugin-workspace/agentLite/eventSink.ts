/**
 * `agent.lite.run` 事件出口（契约 §4.1、§10 第 3、5、13、20、24 条）。
 *
 * 引擎只认一个出口，由主窗口装这一个。每条事件只发给发起这一轮的界面实例：
 *
 * - 实例在主窗口的界面存活登记里：按它的授权判断，持有 `agent.lite` 才投递。授权的查法和
 *   `account.*` 一致：侧栏面板看面板的实例登记；整页没有单独的实例登记，按插件 id 和 workspace id
 *   到整页目录里取（由装出口的一方给查法）。查不到授权的（开发预览登记的界面种类和侧栏面板相同，
 *   但不在面板的实例登记里；编辑器、标题栏、信息条）一律丢弃。
 * - 实例不在主窗口的登记里：可能是独立窗口里的实例，交给窗口中继线装的转发；窗口实例的授权由
 *   宿主在回推时判，这里不判。没装转发、或实例已关，事件丢弃。
 *
 * 载荷转成 snake_case。`failed` 的 `code`、`message` 是固定值，不带上游原文和后端错误码；
 * `rejected` 的 `code` 按错误种类映射。两者都不带 `details`。
 */
import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_EVENT,
} from "../../../generated/pluginWorkspaceProtocol";
import {
  installPluginAgentLiteEventSink,
  PLUGIN_AGENT_LITE_RUN_PHASE as PHASE,
  type PluginAgentLiteRunEvent,
} from "../../plugin-agent-lite";
import { usePluginWorkspaceStore } from "../pluginWorkspaceStore";
import { PLUGIN_SURFACE_KIND } from "../surface/pluginSurfaceConstants";
import { listPluginSurfaces, postPluginSurfaceEvent } from "../surface/pluginSurfaceRegistry";
import type { PluginSurfaceContext } from "../surface/pluginSurfaceTypes";
import { AGENT_CAPABILITY, AGENT_LITE_RUN_FAILED_MESSAGE } from "./constants";
import { agentLiteErrorCode } from "./errors";

/** 推给插件的事件载荷（snake_case）。 */
export type AgentLiteRunEventPayload = Record<string, unknown> & {
  run_id: string;
  thread_id: string;
  phase: string;
};

/** 把事件转给不在主窗口里的界面实例（独立窗口）；由窗口中继线安装。 */
export type AgentLiteRemoteEventForwarder = (
  instanceId: string,
  payload: AgentLiteRunEventPayload,
) => void;

export interface AgentLiteEventSinkOptions {
  /** 整页实例的授权：按插件 id 和 workspace id 到整页目录里取；不是可用的整页返回 null。 */
  pageCapabilities: (pluginId: string, workspaceId: string) => readonly string[] | null;
}

let remoteForwarder: AgentLiteRemoteEventForwarder | null = null;

/** 装上发往独立窗口的转发；返回卸载函数（只卸掉自己装的那个）。 */
export function installAgentLiteRemoteEventForwarder(
  next: AgentLiteRemoteEventForwarder,
): () => void {
  remoteForwarder = next;
  return () => {
    if (remoteForwarder === next) remoteForwarder = null;
  };
}

/** 引擎事件 → 给插件的载荷。 */
export function agentLiteRunEventPayload(event: PluginAgentLiteRunEvent): AgentLiteRunEventPayload {
  const base = { run_id: event.runId, thread_id: event.threadId, phase: event.phase };
  switch (event.phase) {
    case PHASE.DELTA:
      return { ...base, text: event.text };
    case PHASE.TOOL:
      return { ...base, tool_name: event.toolName, status: event.status };
    case PHASE.WAITING:
      return { ...base, reason: event.reason };
    case PHASE.COMPLETED:
      return {
        ...base,
        text: event.text,
        ...(event.usage ? { usage: { total_tokens: event.usage.totalTokens } } : {}),
      };
    case PHASE.FAILED:
      return {
        ...base,
        code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_REQUEST_FAILED,
        message: AGENT_LITE_RUN_FAILED_MESSAGE,
      };
    case PHASE.REJECTED:
      return { ...base, code: agentLiteErrorCode(event.kind), message: event.message };
    default:
      return base;
  }
}

/** 侧栏面板实例的授权：面板的实例登记里有同一个实例、插件、workspace 才算。 */
function workspaceCapabilities(context: PluginSurfaceContext): readonly string[] | null {
  const entry = Object.values(usePluginWorkspaceStore.getState().sessions).find(
    (candidate) => candidate.session.instance_id === context.instanceId,
  );
  if (!entry) return null;
  const { session } = entry;
  if (session.plugin_id !== context.pluginId || session.workspace_id !== context.workspaceId) {
    return null;
  }
  return entry.definition.capabilities;
}

function localCapabilities(
  context: PluginSurfaceContext,
  options: AgentLiteEventSinkOptions,
): readonly string[] | null {
  if (context.surfaceKind === PLUGIN_SURFACE_KIND.WORKSPACE) return workspaceCapabilities(context);
  if (context.surfaceKind === PLUGIN_SURFACE_KIND.PAGE) {
    return options.pageCapabilities(context.pluginId, context.workspaceId);
  }
  return null;
}

function deliver(
  instanceId: string,
  event: PluginAgentLiteRunEvent,
  options: AgentLiteEventSinkOptions,
): void {
  const payload = agentLiteRunEventPayload(event);
  const context = listPluginSurfaces().find((surface) => surface.instanceId === instanceId);
  if (!context) {
    remoteForwarder?.(instanceId, payload);
    return;
  }
  if (!localCapabilities(context, options)?.includes(AGENT_CAPABILITY.LITE)) return;
  postPluginSurfaceEvent(instanceId, PLUGIN_WORKSPACE_EVENT.AGENT_LITE_RUN, payload);
}

/** 主窗口装上事件出口；返回卸载函数。 */
export function installAgentLiteEventSink(options: AgentLiteEventSinkOptions): () => void {
  return installPluginAgentLiteEventSink((instanceId, event) =>
    deliver(instanceId, event, options),
  );
}
