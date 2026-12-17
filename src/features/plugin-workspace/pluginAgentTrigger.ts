import { PLUGIN_WORKSPACE_ERROR } from "../../generated/pluginWorkspaceProtocol";
import type { WorkspaceLeafId } from "../../stores/workspaceLayoutTree";
import { runAgentTrigger, workspaceAgentSurface, type AgentTriggerResult } from "./agentLite";
import { bridgeError } from "./bridgeMessaging";
import { usePluginWorkspaceStore } from "./pluginWorkspaceStore";

export type PluginAgentTriggerResult = AgentTriggerResult;

/**
 * 侧栏面板的 `agent.trigger`（Q459 接口契约 §3.6）：和 `agent.lite.send` 走同一个发送引擎，等价于
 * 往面板锚定的对话发一轮。不限频；不要求面板聚焦、不要求发布过快照（发布过才带工作区绑定）；
 * 正文不限 4096 字、不加前缀（来源写在用户段上由界面显示）；对话正忙就排队，不再返回忙碌。
 *
 * 面板所在的布局位置已经没有会话时拒绝（面板刚被关掉、迟到的请求）。
 */
export async function triggerAgentFromPlugin(
  leafId: WorkspaceLeafId,
  params: Record<string, unknown>,
): Promise<PluginAgentTriggerResult> {
  const entry = usePluginWorkspaceStore.getState().sessions[leafId];
  if (!entry) {
    throw bridgeError(
      PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_NOT_ACTIVE,
      "plugin surface is no longer active",
    );
  }
  return runAgentTrigger(params, workspaceAgentSurface(leafId, entry));
}
