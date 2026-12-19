import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

import { isTauriRuntime } from "../../platform/invoke";
import { setLidAwakeTrayItem, type LidAwakeStatus } from "../../platform/lidAwake";
import { logger } from "../../platform/log";
import { sendDesktopNotification } from "../../platform/notification";
import { isMacOS } from "../../platform/os";
import { isMainWindow } from "../../platform/windowIdentity";
import { lidTransitionNotice, lidTrayStatusLine } from "./lidStatusText";
import { useLidAwake } from "./useLidAwake";

/**
 * macOS 主窗口生效（保护清单 §47；放在 AppShell，其它窗口是 no-op）：
 * - 把「合盖继续工作」勾选项和状态行同步到菜单栏托盘（宿主不做 i18n，文案由这里下发）；
 * - 电量低 / 过热暂停、以及恢复时发一条系统通知。
 * 本机不支持时托盘里不出现该项。
 */
export function useLidAwakeTraySync(): void {
  const { t } = useTranslation("settings");
  const { status } = useLidAwake();
  const previous = useRef<LidAwakeStatus | null>(null);
  // 只在主窗口做：工作区窗口也挂着同一个壳，避免通知发好几遍。
  const active = isTauriRuntime() && isMacOS() && isMainWindow();

  const trayLine = status ? lidTrayStatusLine(status) : null;
  const label = status?.supported ? t("macLid.title") : "";
  const statusLine = trayLine ? t(trayLine.key, trayLine.values) : "";
  const checked = Boolean(status?.config.enabled);

  useEffect(() => {
    if (!active || !status) return;
    void setLidAwakeTrayItem({ label, statusLine, checked }).catch((error) =>
      logger.warn(`同步菜单栏「合盖继续工作」失败（不阻断使用）: ${String(error)}`),
    );
  }, [active, status, label, statusLine, checked]);

  useEffect(() => {
    if (!active || !status) return;
    const notice = lidTransitionNotice(previous.current, status);
    previous.current = status;
    if (!notice) return;
    void sendDesktopNotification(
      t(notice.title.key, notice.title.values),
      t(notice.body.key, notice.body.values),
      undefined,
      { kind: "info", dedupeKey: `lid-awake:${status.state}` },
    );
  }, [active, status, t]);
}
