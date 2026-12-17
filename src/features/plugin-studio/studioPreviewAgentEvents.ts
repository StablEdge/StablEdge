import { PLUGIN_WORKSPACE_EVENT } from "../../generated/pluginWorkspaceProtocol";
import { listenPluginWorkspaceAgentEvent } from "../plugin-workspace/pluginWorkspaceEvents";

/**
 * 把发给预览界面实例的 Agent 事件转成 `agent.custom` 推给预览插件。
 *
 * 只认事件里带的实例 id 等于本次预览界面的实例 id：预览与同 id 的已安装插件按插件 id、
 * workspace id 分不开，所以不像正式面板那样按这两项匹配。抓图请求（`host.capture_requested`）
 * 预览不支持，直接丢掉。
 */

let subscriberCount = 0;

/** 当前订阅数；供测试确认卸载（含 StrictMode 的二次挂载）后都已退订。 */
export function studioPreviewAgentEventSubscriberCount(): number {
  return subscriberCount;
}

export function subscribeStudioPreviewAgentEvents(
  instanceId: string,
  post: (event: string, payload: unknown) => void,
): () => void {
  const unlisten = listenPluginWorkspaceAgentEvent((event) => {
    if (event.instanceId !== instanceId) return;
    if (event.event === PLUGIN_WORKSPACE_EVENT.HOST_CAPTURE_REQUESTED) return;
    post(PLUGIN_WORKSPACE_EVENT.AGENT_CUSTOM, { event: event.event, payload: event.payload });
  });
  subscriberCount += 1;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    subscriberCount -= 1;
    unlisten();
  };
}
