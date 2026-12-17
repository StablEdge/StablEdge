import { useTranslation } from "react-i18next";
import { emitUiEvent } from "../../../platform/emit";
import { EVENT } from "../../../platform/events";
import { logger } from "../../../platform/log";
import {
  settingsGroupTitleKey,
  settingsPageInfo,
  settingsPageTitleKey,
  type SettingsPageId,
} from "../navigation";

/**
 * 设置页内跳到另一页：和外部入口一样走 `open_settings` 深链（`AppLayout` 监听后切页，
 * 设置页已开着时 `onTabChange` 让两边的目标保持一致，同一页也能再次跳过去）。
 */
export function openSettingsPage(page: SettingsPageId): void {
  emitUiEvent(EVENT.UI.OPEN_SETTINGS, { tab: page }).catch((error: unknown) =>
    logger.warn("[settings] 跳转设置页失败:", error),
  );
}

/** 「分组 › 页」，再带上页里的小节名（可选）。 */
export function useSettingsPagePath(page: SettingsPageId, section?: string): string {
  const { t } = useTranslation("settings");
  const group = settingsPageInfo(page).group;
  const parts = [t(settingsGroupTitleKey(group)), t(settingsPageTitleKey(page))];
  if (section) parts.push(section);
  return parts.join(" › ");
}
