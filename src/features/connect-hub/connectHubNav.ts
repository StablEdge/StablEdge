/**
 * 总览页里的跳转。总览只负责「看全」，改动仍在各自的页面做：代码托管账号、任务同步、
 * 派任务进来各有一页设置，IM 渠道账号在一级页「远端控制」。
 */
import { emitUiEvent } from "../../platform/emit";
import { EVENT } from "../../platform/events";
import { logger } from "../../platform/log";
import type { ConnectBindingUsage } from "../../generated/commands";
import { isTeamOnlyHidden } from "../settings/edition";
import type { SettingsTab } from "../settings/navigation";

/** 「设置 › 连接与账号 › 总览」。 */
export const CONNECT_HUB_SETTINGS_TAB: SettingsTab = "connect.overview";

const BINDING_SETTINGS_TABS: Record<ConnectBindingUsage, SettingsTab> = {
  issue_sync: "connect.sync",
  issue_intake: "connect.intake",
};

export function openSettingsTab(tab: SettingsTab): void {
  emitUiEvent(EVENT.UI.OPEN_SETTINGS, { tab }).catch((error: unknown) =>
    logger.warn("[connect-hub] open settings failed", error),
  );
}

/** 某个用途在哪一页设置；那一页在当前版本被隐藏时返回 `null`，界面不给跳转。 */
export function bindingSettingsTab(usage: ConnectBindingUsage): SettingsTab | null {
  return isTeamOnlyHidden() ? null : BINDING_SETTINGS_TABS[usage];
}

export function openConnectHub(): void {
  openSettingsTab(CONNECT_HUB_SETTINGS_TAB);
}
