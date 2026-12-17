/**
 * 能力页插件栏底部的「去设置」：跳到 设置 › 系统 › 插件（跨插件的开关与运维收在那一页），
 * 复用 open_settings 深链。
 */
import { emitUiEvent } from "../../platform/emit";
import { EVENT } from "../../platform/events";
import { logger } from "../../platform/log";
import type { SettingsTab } from "../settings/navigation";

export const PLUGIN_SETTINGS_TAB: SettingsTab = "system.plugins";

export function openPluginSettings(): void {
  emitUiEvent(EVENT.UI.OPEN_SETTINGS, { tab: PLUGIN_SETTINGS_TAB }).catch((error: unknown) =>
    logger.warn("[plugins] 打开插件设置失败:", error),
  );
}
