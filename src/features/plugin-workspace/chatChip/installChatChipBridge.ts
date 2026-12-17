/**
 * 把 `chat.insert_chip` 接进两条分发线（同 `profile.set_status`）：
 * - 侧栏、整页：全局 surface router（`PLUGIN_SURFACE_ROUTED_METHOD_PREFIXES` 里的 `chat.`）；
 * - 独立窗口：窗口壳页经宿主中继到主窗口（壳页一端见 `plugin-window/relay/relayChatChip.ts`），
 *   主窗口这一端在这里登记，身份与手势都取宿主填的中继上下文。
 * 只在主窗口装（这是该方法在主窗口的唯一一处登记）；返回注销函数。
 */
import { PLUGIN_WORKSPACE_METHOD } from "../../../generated/pluginWorkspaceProtocol";
import { registerPluginWindowRelayHandler } from "../../plugin-window/relay/relayHandlers";
import { registerPluginSurfaceMethodHandler } from "../surface";
import { bridgeUserActivated, insertChatChipFromBridge } from "./insertChip";

const METHOD = PLUGIN_WORKSPACE_METHOD.CHAT_INSERT_CHIP;

export function installChatChipBridgeHandler(): () => void {
  const offSurface = registerPluginSurfaceMethodHandler(METHOD, ({ envelope, context }) =>
    insertChatChipFromBridge({
      pluginId: context.pluginId,
      instanceId: context.instanceId,
      params: envelope.params,
      userActivated: bridgeUserActivated(envelope.params),
    }),
  );
  const offRelay = registerPluginWindowRelayHandler([METHOD], (_method, params, context) =>
    insertChatChipFromBridge({
      pluginId: context.pluginId,
      instanceId: context.instanceId,
      params,
      userActivated: context.userActivated,
    }),
  );
  return () => {
    offRelay();
    offSurface();
  };
}
