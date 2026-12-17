/**
 * 窗口经中继调 `agent.lite.*` / `agent.trigger` 时主窗口这一端的处理器（Q459 契约 §1–§5、第 10 节第 24 条）。
 *
 * 只是把中继上下文换成 bridge 线的 {@link AgentBridgeSurface}，方法实现全在
 * `plugin-workspace/agentLite`：
 * - 授权清单用宿主按窗口会话核出的 `granted`，不查前端界面登记；
 * - 不给 `sendContext`、`saveCapture`：「当前对话」＝主窗口活动对话、不带工作区绑定，带截图的请求被拒；
 * - `user_activated` 一律改写成宿主转来的值（壳页按浏览器激活状态核实过），插件自报不算数。
 *
 * 事件：`agent.lite.run` 的目标实例不在主窗口界面登记里时，bridge 线的事件出口交给
 * {@link relayRunEventToPluginWindow}（只认发起过中继的窗口实例，授权由宿主回推时再判）。
 * 「带到前台」由宿主在 reveal 应答成功后做（`relay.rs`），这里不装 `installAgentRevealForeground`。
 */
import { PLUGIN_WORKSPACE_ERROR } from "../../../generated/pluginWorkspaceProtocol";
import {
  handleAgentBridgeMethod,
  installAgentLiteRemoteEventForwarder,
  isAgentBridgeMethod,
  type AgentBridgeSurface,
} from "../../plugin-workspace/agentLite";
import { bridgeError } from "../../plugin-workspace/bridgeMessaging";
import { USER_ACTIVATED_PARAM } from "../../plugin-workspace/surface/bridgeUserActivation";
import { PLUGIN_WINDOW_RELAYED_METHODS } from "./relayConstants";
import { registerPluginWindowRelayHandler, type PluginWindowRelayHandler } from "./relayHandlers";
import { relayRunEventToPluginWindow } from "./relayMainHost";

/** 中继里归 bridge 线处理的方法（`agent.lite.*` 与 `agent.trigger`）。 */
export const PLUGIN_WINDOW_RELAYED_AGENT_METHODS: readonly string[] = [
  ...PLUGIN_WINDOW_RELAYED_METHODS,
].filter(isAgentBridgeMethod);

export const relayAgentHandler: PluginWindowRelayHandler = async (method, params, context) => {
  const surface: AgentBridgeSurface = {
    origin: {
      pluginId: context.pluginId,
      instanceId: context.instanceId,
      surfaceKind: context.surfaceKind,
    },
    capabilities: context.granted,
  };
  const outcome = await handleAgentBridgeMethod(
    method,
    { ...params, [USER_ACTIVATED_PARAM]: context.userActivated },
    surface,
  );
  if (!outcome.handled) {
    throw bridgeError(
      PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST,
      "method is not relayed to the agent bridge",
    );
  }
  return outcome.result;
};

/** 主窗口里装：登记 Agent 方法处理器并接上事件转发；返回卸载函数。 */
export function installPluginWindowRelayAgent(): () => void {
  const offHandler = registerPluginWindowRelayHandler(
    PLUGIN_WINDOW_RELAYED_AGENT_METHODS,
    relayAgentHandler,
  );
  const offForwarder = installAgentLiteRemoteEventForwarder((instanceId, payload) => {
    relayRunEventToPluginWindow(instanceId, payload);
  });
  return () => {
    offForwarder();
    offHandler();
  };
}
