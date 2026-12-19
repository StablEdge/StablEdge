import { useState } from "react";
import { useTranslation } from "react-i18next";

import { logger } from "../../../../platform/log";
import { isUpdaterEnabled } from "../../../../platform/updater";
import {
  isAutoUpdateEnabled,
  isBackgroundUpdateSupported,
  setAutoUpdateEnabled,
} from "../../../updates/autoUpdatePreference";
import { SettingsToggleRow } from "../../ui/SettingsRows";

/**
 * 「自动更新」开关：开着时新版本在后台下载、下好后提示重启；关掉回到手动下载安装。
 * 没配更新通道的构建（本地构建 / fork）根本不会检查更新，不显示这个开关。
 * 改动从下一次检查更新起生效，不会中断已经在进行的下载。
 * macOS 宿主不支持后台下载与退出时静默安装，文案的承诺做不到，整行不显示。
 */
export function AutoUpdateRow() {
  const { t } = useTranslation("settings");
  const [enabled, setEnabled] = useState(isAutoUpdateEnabled);

  if (!isUpdaterEnabled() || !isBackgroundUpdateSupported()) return null;

  const toggle = (next: boolean) => {
    if (!setAutoUpdateEnabled(next)) {
      // 没存下就不改界面：开关显示的必须是下次检查真正会用的值。
      logger.warn("保存自动更新开关失败，保持原设置");
      return;
    }
    setEnabled(next);
  };

  return (
    <SettingsToggleRow title={t("about.autoUpdate.title")} checked={enabled} onChange={toggle} />
  );
}
