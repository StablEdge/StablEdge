import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { EVENT, type ChannelDeliveryNoticeEvent } from "../../platform/events";
import { listenHostEvent } from "../../platform/listen";
import { useChatStore } from "../../stores/chatStore";
import { THREAD_SWITCH_REASON } from "../../stores/chatActions/threadSwitchLog";
import { useSystemReminderStore, type SystemReminder } from "../system-reminders";

/** 同一会话同一码共用一个提醒位：宿主已节流，这里再按 id 覆盖，避免叠出一摞。 */
const REMINDER_ID_PREFIX = "channel-delivery-notice";
/** 这类提醒是"对面没收到，请他再发一条"，看过即可，不必常驻。 */
export const DELIVERY_NOTICE_DISMISS_MS = 30_000;

/**
 * 远端投递失败提示 → 系统提醒。
 *
 * 只有宿主白名单里的失败码会走到这里（被动回复窗口过期、次数用完）。文案按失败码取
 * `channel.deliveryNotice.<CODE>`，取不到时退回通用说明——以后别的渠道加新码，不改这里也能提示。
 */
export function deliveryNoticeReminder(
  notice: ChannelDeliveryNoticeEvent,
  t: TFunction,
  openThread: (threadId: string) => void,
): SystemReminder {
  const provider = t(`channel.providerName.${notice.provider}`, { defaultValue: notice.provider });
  const threadId = notice.thread_id;
  const reason = t(`channel.deliveryNotice.${notice.error_code}`, {
    defaultValue: t("channel.deliveryNotice.fallback", { code: notice.error_code }),
  });
  // 整张提醒卡就是入口（见 `SystemReminderHost`），有对话可打开时把这件事说出来。
  const message = threadId ? `${reason} ${t("channel.deliveryNotice.openThread")}` : reason;
  return {
    id: `${REMINDER_ID_PREFIX}:${notice.peer}:${notice.error_code}`,
    tone: "warning",
    title: t("channel.deliveryNotice.title", { provider }),
    message,
    autoDismissMs: DELIVERY_NOTICE_DISMISS_MS,
    ...(threadId ? { action: () => openThread(threadId) } : {}),
  };
}

/** `showChatPage` 由渲染根提供：先回到聊天页再切对话，用户可能停在别的页。 */
export function useChannelDeliveryNotice(showChatPage: () => void): void {
  const { t } = useTranslation("kb");
  useEffect(() => {
    const openThread = (threadId: string) => {
      showChatPage();
      useChatStore.getState().switchThread(threadId, THREAD_SWITCH_REASON.DELIVERY_NOTICE);
    };
    const off = listenHostEvent(EVENT.HOST.CHANNEL_DELIVERY_NOTICE, (event) => {
      useSystemReminderStore
        .getState()
        .upsert(deliveryNoticeReminder(event.payload, t, openThread));
    });
    return () => void off.then((unlisten) => unlisten());
  }, [showChatPage, t]);
}
