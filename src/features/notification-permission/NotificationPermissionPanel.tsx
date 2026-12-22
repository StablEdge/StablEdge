import { Bell, BellOff, BellRing, ExternalLink, Loader2 } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";

import type { NotificationAuthorization } from "../../platform/notification";
import { NOTIFICATION_PERMISSION_TESTID } from "./constants";
import { notificationPermissionCopy } from "./copy";
import type { NotificationAuthorizationController } from "./useNotificationAuthorization";

/** 授权状态的图标，面板与弹窗头部共用，免得两处的视觉提示不一致。 */
export function NotificationStatusIcon({
  authorization,
  size = 24,
}: {
  authorization: NotificationAuthorization | null;
  size?: number;
}) {
  if (authorization === "authorized") return <BellRing size={size} className="text-success" />;
  if (authorization === "denied") return <BellOff size={size} className="text-warning" />;
  return <Bell size={size} className="text-brand-500" />;
}

/**
 * 通知授权引导面板：初始化向导的步骤与老用户弹窗共用同一份。
 *
 * 设置页不用它——那边有自己的 `SettingsControlRow` 行体系，共享的是
 * [`notificationPermissionCopy`] 的文案映射而非 DOM。
 */
export function NotificationPermissionPanel({
  controller,
  showHeading = true,
}: {
  controller: NotificationAuthorizationController;
  /**
   * 是否自绘标题与说明。
   *
   * 弹窗里关掉：`AppModalHeader` 已经给了同义的标题、说明和铃铛图标，面板再来一遍
   * 就是两层重复。向导步骤与设置页没有外层标题，需要自带。
   */
  showHeading?: boolean;
}) {
  const { t } = useTranslation("settings");
  const { authorization, requesting, request, openSettings } = controller;
  const copy = notificationPermissionCopy(authorization);

  return (
    <div className="space-y-5" data-testid={NOTIFICATION_PERMISSION_TESTID.CARD}>
      {showHeading ? (
        <div className="flex items-start gap-4">
          <div className="mt-0.5 flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-surface-active">
            <NotificationStatusIcon authorization={authorization} />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-subtitle font-medium text-fg">{t("system.notification.title")}</h2>
            <p className="mt-1 text-body text-fg-muted">{t("system.notification.desc")}</p>
          </div>
        </div>
      ) : null}

      <div className="rounded-2xl border border-line bg-surface-active/40 px-4 py-3">
        <p className="text-caption font-medium text-fg-subtle">
          {t("system.notification.statusLabel")}
          <span className="ml-1.5 text-fg">{t(copy.statusKey)}</span>
        </p>
        <p className="mt-1.5 text-body leading-relaxed text-fg-secondary">{t(copy.hintKey)}</p>
      </div>

      {copy.action === "request" ? (
        <button
          type="button"
          disabled={requesting}
          onClick={() => void request()}
          data-testid={NOTIFICATION_PERMISSION_TESTID.ENABLE}
          className="flex w-full items-center justify-center gap-2 rounded-xl bg-brand-500 px-4 py-3 text-body font-medium text-on-accent transition-colors hover:bg-brand-600 disabled:cursor-wait disabled:opacity-70"
        >
          {requesting ? <Loader2 size={16} className="animate-spin" /> : <Bell size={16} />}
          {t(requesting ? "system.notification.requesting" : "system.notification.enable")}
        </button>
      ) : null}

      {copy.action === "openSettings" ? (
        <button
          type="button"
          onClick={() => void openSettings()}
          data-testid={NOTIFICATION_PERMISSION_TESTID.OPEN_SETTINGS}
          className="flex w-full items-center justify-center gap-2 rounded-xl bg-surface-active px-4 py-3 text-body font-medium text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg"
        >
          <ExternalLink size={16} />
          {t("system.notification.openSettings")}
        </button>
      ) : null}
    </div>
  );
}
