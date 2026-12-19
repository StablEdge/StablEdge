import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { AppModal, AppModalBody, AppModalFooter, AppModalHeader } from "../../shared/ui/AppModal";
import { useConfigStore } from "../../stores/configStore";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import {
  NOTIFICATION_PERMISSION_TESTID,
  PREF_KEY_NOTIFICATION_PROMPTED,
  PREF_KEY_NOTIFICATION_PROMPTED_AT,
} from "./constants";
import { shouldPromptNotificationPermission } from "./gate";
import { NotificationPermissionPanel, NotificationStatusIcon } from "./NotificationPermissionPanel";
import { useNotificationAuthorization } from "./useNotificationAuthorization";

/**
 * 老用户的通知授权引导弹窗，随升级后的首次启动出现一次。
 *
 * 为什么不塞进初始化向导：向导只有新用户会走，老用户升级上来永远见不到那一步，
 * 而通知授权恰恰是他们最可能一直缺着的东西（macOS 的系统授权框一辈子只弹一次，
 * 早年拒绝过的人此后再也收不到任何提醒，也不会有任何提示告诉他们原因）。
 *
 * 弹一次就记进偏好，之后无论用户选了什么都不再自动打扰；要改只能去设置页。
 */
export function NotificationPermissionModal() {
  const { t } = useTranslation("settings");
  const controller = useNotificationAuthorization();
  const prefsLoaded = useUiPreferences((s) => s.loaded);
  const promptedPref = useUiPreferences((s) => s.values[PREF_KEY_NOTIFICATION_PROMPTED]);
  const setPref = useUiPreferences((s) => s.set);
  const setupCompleted = useConfigStore((s) => s.config?.setupCompleted ?? false);
  const [open, setOpen] = useState(false);
  /** 本次会话已作出处置：防止 gate 在授权状态变化后再次开窗。 */
  const [settled, setSettled] = useState(false);

  useEffect(() => {
    if (settled || open) return;
    if (
      !shouldPromptNotificationPermission({
        prefsLoaded,
        setupCompleted,
        alreadyPrompted: promptedPref === "1",
        authorization: controller.authorization,
      })
    ) {
      return;
    }
    setOpen(true);
  }, [settled, open, prefsLoaded, setupCompleted, promptedPref, controller.authorization]);

  const close = useCallback(() => {
    setPref(PREF_KEY_NOTIFICATION_PROMPTED, "1");
    setPref(PREF_KEY_NOTIFICATION_PROMPTED_AT, new Date().toISOString());
    setSettled(true);
    setOpen(false);
  }, [setPref]);

  if (!open) return null;

  return (
    <AppModal variant="form" onClose={close}>
      <div data-testid={NOTIFICATION_PERMISSION_TESTID.MODAL}>
        <AppModalHeader
          title={t("system.notification.modal.title")}
          description={t("system.notification.modal.desc")}
          icon={<NotificationStatusIcon authorization={controller.authorization} size={20} />}
          closeLabel={t("system.notification.modal.close")}
        />
        <AppModalBody>
          {/* 标题、说明与图标由上面的 header 给，面板别再画一遍。 */}
          <NotificationPermissionPanel controller={controller} showHeading={false} />
        </AppModalBody>
        <AppModalFooter>
          <button
            type="button"
            onClick={close}
            data-testid={NOTIFICATION_PERMISSION_TESTID.DISMISS}
            className="rounded-xl bg-surface-active px-5 py-2.5 text-body text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg"
          >
            {t(
              controller.authorization === "authorized"
                ? "system.notification.modal.done"
                : "system.notification.modal.later",
            )}
          </button>
        </AppModalFooter>
      </div>
    </AppModal>
  );
}
