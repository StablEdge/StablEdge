/**
 * 桌面对话的插件登记上报（docs/mode/手机安全档契约.md §7.8.1）：由**最近获得焦点**的窗口上报它
 * 当前对话点亮的插件与锚定的插件块（§16 第 17 条），其他窗口不报，避免互相覆盖。
 * 只用于宿主的两层拦截；发送时宿主还会按本轮实际签发的插件再登记一次，所以这里只尽力而为。
 */
import { syncThreadPlugins } from "../../api/threadSafety";
import { logger } from "../../platform/log";
import { useChatStore } from "../../stores/chatStore";
import { usePluginActivationStore } from "../plugin-workspace/pluginActivationStore";
import { registryPluginIds } from "./unrestrictedPlugins";

const DEBOUNCE_MS = 300;

export function installPluginRegistrySync(): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastSent = "";

  const report = () => {
    timer = null;
    if (typeof document !== "undefined" && !document.hasFocus()) return;
    const threadId = useChatStore.getState().activeThreadId;
    if (!threadId) return;
    const ids = registryPluginIds(threadId);
    const signature = `${threadId}\u0000${ids.join(",")}`;
    if (signature === lastSent) return;
    lastSent = signature;
    void syncThreadPlugins(threadId, ids).catch((error: unknown) => {
      lastSent = "";
      logger.debug("[thread-safety] plugin registry sync failed", error);
    });
  };
  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(report, DEBOUNCE_MS);
  };
  // 窗口重新获得焦点：哪怕状态没变也重报一次，以本窗口为准。
  const onFocus = () => {
    lastSent = "";
    schedule();
  };

  const unsubChat = useChatStore.subscribe((state, prev) => {
    if (state.activeThreadId !== prev.activeThreadId) schedule();
  });
  const unsubPlugins = usePluginActivationStore.subscribe(schedule);
  window.addEventListener("focus", onFocus);
  schedule();
  return () => {
    if (timer) clearTimeout(timer);
    unsubChat();
    unsubPlugins();
    window.removeEventListener("focus", onFocus);
  };
}
