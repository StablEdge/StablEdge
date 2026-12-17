/**
 * 发送边界上的能力引用：点名的插件并入本对话的点亮集合（与顶栏插件选择器共用
 * `activatedByThread`），再随 `activated_plugin_ids` 下发；插件不进 `explicit_skills`。
 */
import type { CapabilityRefKey } from "../../../../entities/chat";
import { usePluginActivationStore } from "../../../plugin-workspace/pluginActivationStore";
import { capabilityPluginIds } from "./capabilityRef";

/** 先点亮本轮点名的插件，再取本对话要签发的插件 id。 */
export function activatedPluginIdsForSend(
  threadId: string,
  refs: readonly CapabilityRefKey[] | undefined,
): string[] {
  const pluginIds = capabilityPluginIds(refs);
  if (pluginIds.length > 0) {
    usePluginActivationStore.getState().activateForThread(threadId, pluginIds);
  }
  return usePluginActivationStore.getState().consumeForSend(threadId);
}
