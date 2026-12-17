/**
 * 安全档镜像的事件订阅与提示（docs/mode/手机安全档契约.md §7.1、§10.3）。
 *
 * 每个窗口都订阅 `thread_safety_changed` 更新自己的镜像；跳号或 `imported` 时重拉全量。
 * `initiator="mobile"` 的变化只由主窗口发一次系统通知（文案走 i18n，宿主不发通知）。
 */
import { getThreadSafetySnapshot } from "../../api/threadSafety";
import type { ThreadSafetyChangedPayload } from "../../generated/commands";
import { i18n } from "../../i18n";
import { hasAccountScopeToken } from "../../platform/accountScope";
import { EVENT } from "../../platform/events";
import { listenHostEvent } from "../../platform/listen";
import { logger } from "../../platform/log";
import {
  DESKTOP_NOTIFY_KIND,
  sendDesktopNotification,
  threadNotifyTarget,
} from "../../platform/notification";
import { isMainWindow } from "../../platform/windowIdentity";
import { useChatStore } from "../../stores/chatStore";
import { useThreadSafetyStore } from "../../stores/threadSafetyStore";
import { SAFETY_INITIATOR, SAFETY_LEVEL } from "./constants";
import { installPluginRegistrySync } from "./pluginRegistrySync";

const kb = (key: string, options?: Record<string, unknown>) =>
  i18n.t(key, { ns: "kb", ...options });

/** 手机发起的变化：放宽 / 收紧各一套文案（§1.3）；全局变化用全局文案。 */
export function mobileNotice(
  event: ThreadSafetyChangedPayload,
): { title: string; body: string } | null {
  if (event.initiator !== SAFETY_INITIATOR.MOBILE) return null;
  const device = event.device_name || kb("channel.mobile.safety.unknownDevice");
  const title = kb("channel.mobile.safety.notifyTitle");
  if (event.conversation_id === null) {
    const level = kb(
      event.global_level === SAFETY_LEVEL.CONFIRM
        ? "channel.mobile.safety.levelConfirm"
        : "channel.mobile.safety.levelAuto",
    );
    return { title, body: kb("channel.mobile.safety.notifyGlobal", { device, level }) };
  }
  const thread = useChatStore.getState().threads.find((t) => t.id === event.conversation_id);
  const name = thread?.title || event.conversation_id;
  const key =
    event.level === SAFETY_LEVEL.AUTO_ALLOW
      ? "channel.mobile.safety.notifyBody"
      : "channel.mobile.safety.notifyTighten";
  return { title, body: kb(key, { device, title: name }) };
}

/**
 * 换号时宿主在切作用域途中就广播 `imported`，此刻令牌已冻结：拉快照必然撞上
 * `ACCOUNT_SCOPE_TOKEN_UNAVAILABLE`。直接跳过——新令牌装好后 scopeRevision 递增，
 * 本订阅随外壳 key 重装，被 `resetUserStores` 清掉的镜像由 `ensureLoaded` 整份重拉。
 */
export async function resync(): Promise<void> {
  if (!hasAccountScopeToken()) {
    logger.debug("[thread-safety] resync skipped: account scope frozen");
    return;
  }
  try {
    useThreadSafetyStore.getState().replace(await getThreadSafetySnapshot());
  } catch (error) {
    logger.warn("[thread-safety] resync failed", error);
  }
}

export function handleChanged(event: ThreadSafetyChangedPayload, notify: boolean): void {
  const store = useThreadSafetyStore.getState();
  if (!store.apply(event)) void resync();
  if (!notify) return;
  const notice = mobileNotice(event);
  if (!notice) return;
  const target = event.conversation_id ? threadNotifyTarget(event.conversation_id) : undefined;
  void sendDesktopNotification(notice.title, notice.body, target, {
    kind: DESKTOP_NOTIFY_KIND.INFO,
    dedupeKey: `thread-safety:${event.revision}`,
  });
}

/** 应用外壳里装一次（每个窗口各一份），返回卸载函数。 */
export function installThreadSafetySync(): () => void {
  const notify = isMainWindow();
  const unlisten = listenHostEvent(EVENT.HOST.THREAD_SAFETY_CHANGED, (e) =>
    handleChanged(e.payload, notify),
  );
  void useThreadSafetyStore.getState().ensureLoaded();
  const stopRegistry = installPluginRegistrySync();
  return () => {
    stopRegistry();
    void unlisten.then((fn) => fn());
  };
}
