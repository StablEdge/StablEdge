/**
 * `agent.lite.reveal`（契约 §3.5、§10 第 7 条）：把主窗口切到这条对话并带到前台。
 *
 * - 必须来自用户手势。`user_activated` 不是插件自己报的值：侧栏、整页由 `PluginSurfaceHost` 在
 *   收消息入口按浏览器激活状态改写，窗口由窗口壳页核实后经宿主中继带来（第 10 节第 24 条）。
 * - 不限于本插件建的对话；对话不存在返回 `PLUGIN_AGENT_LITE_THREAD_NOT_FOUND`。
 * - 「带到前台」是窗口层面的动作（主窗口可能被插件窗口挡住或收在托盘里）。窗口发起的 reveal
 *   由宿主在这里应答成功之后做（窗口中继 `plugin/window/relay.rs`），前端不再做一遍；侧栏、整页本来
 *   就在主窗口里，只在应用内切过去。{@link installAgentRevealForeground} 是留给前端一侧要补这个动作时
 *   用的接口，目前没有调用方。
 */
import { PLUGIN_WORKSPACE_ERROR } from "../../../generated/pluginWorkspaceProtocol";
import { logger } from "../../../platform/log";
import { useChatStore } from "../../../stores/chatStore";
import { PLUGIN_AGENT_LITE_ERROR_KIND, PluginAgentLiteError } from "../../plugin-agent-lite";
import { bridgeError } from "../bridgeMessaging";
import { AGENT_BRIDGE_LOG_TAG, PLUGIN_AGENT_TRIGGERED_DOM_EVENT } from "./constants";

/** 把主窗口带到前台；失败只记日志，不影响应用内已经完成的切换。窗口中继不装它（宿主已做）。 */
export type AgentRevealForeground = () => void | Promise<void>;

let foreground: AgentRevealForeground | null = null;

/** 装上「把主窗口带到前台」的实现；返回卸载函数（只卸掉自己装的那个）。 */
export function installAgentRevealForeground(next: AgentRevealForeground): () => void {
  foreground = next;
  return () => {
    if (foreground === next) foreground = null;
  };
}

/** 应用切到对话页（`agent.trigger` 受理后也用它，契约 §10 第 2 条）。 */
export function showChatPage(): void {
  window.dispatchEvent(new CustomEvent(PLUGIN_AGENT_TRIGGERED_DOM_EVENT));
}

function threadListed(threadId: string): boolean {
  return useChatStore.getState().threads.some((thread) => thread.id === threadId);
}

export async function revealAgentLiteThread(
  threadId: string,
  userActivated: boolean,
): Promise<Record<string, never>> {
  if (!userActivated) {
    throw bridgeError(
      PLUGIN_WORKSPACE_ERROR.PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED,
      "agent.lite.reveal requires a user gesture",
    );
  }
  // 列表里没有时重拉一次再找：对话可能刚由别的窗口建出来。
  if (!threadListed(threadId)) await useChatStore.getState().refreshThreadList();
  if (!threadListed(threadId)) {
    throw new PluginAgentLiteError(PLUGIN_AGENT_LITE_ERROR_KIND.THREAD_NOT_FOUND);
  }
  useChatStore.getState().switchThread(threadId);
  showChatPage();
  try {
    await foreground?.();
  } catch (error: unknown) {
    logger.warn(`${AGENT_BRIDGE_LOG_TAG} 主窗口带到前台失败 thread=${threadId}:`, error);
  }
  return {};
}
