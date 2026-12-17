/**
 * 窗口中继的两端入口（Q459）。
 *
 * - 主窗口：{@link installPluginWindowRelayMain} 装主窗口端（报就绪、收请求、迟到应答停掉那一轮）。
 *   各方法的处理器由各自的线登记（{@link registerPluginWindowRelayHandler}）：
 *   - bridge 线：`agent.lite.*` / `agent.trigger`，由 {@link installPluginWindowRelayAgent} 接到
 *     `plugin-workspace/agentLite`（随主窗口端一起装）；
 *   - 账号线：`account.*` 用 {@link createRelayAccountHandler}，`account.changed` 推送时调
 *     {@link relayAccountChangedToPluginWindows}。
 * - 插件窗口壳页：{@link subscribePluginWindowRelayEvents} 把回推事件转给本窗口的插件实例。
 */
import { stopPluginAgentLiteRunById } from "../../plugin-agent-lite";
import { postPluginSurfaceEvent } from "../../plugin-workspace/surface";
import { installPluginWindowRelayAgent } from "./relayAgentHandler";
import { installRelayChipDragMain } from "./relayChipDragHandler";
import { livePluginWindowRelayMainDeps, startPluginWindowRelayMain } from "./relayMainHost";
import { subscribePluginWindowRelayEvents } from "./relayShellClient";

export { createRelayAccountHandler } from "./relayAccountHandler";
export { registerPluginWindowRelayHandler, type PluginWindowRelayContext } from "./relayHandlers";
export { relayAccountChangedToPluginWindows, relayRunEventToPluginWindow } from "./relayMainHost";

/** 只在主窗口装；返回卸下函数（报 `offline`）。 */
export function installPluginWindowRelayMain(): () => void {
  const offAgent = installPluginWindowRelayAgent();
  const offChipDrag = installRelayChipDragMain();
  const offMain = startPluginWindowRelayMain(
    livePluginWindowRelayMainDeps((pluginId, runId) => {
      stopPluginAgentLiteRunById({ pluginId }, runId);
    }),
  );
  return () => {
    offMain();
    offChipDrag();
    offAgent();
  };
}

/** 插件窗口壳页里装：只转 `instance_id` 等于本窗口实例的回推事件。 */
export function subscribeShellPluginWindowRelay(instanceId: string): () => void {
  return subscribePluginWindowRelayEvents(
    () => instanceId,
    (target, event, payload) => {
      postPluginSurfaceEvent(target, event, payload);
    },
  );
}
