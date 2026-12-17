/**
 * 「去代码托管账号」跳转（D10）：令牌只在代码托管账号里管理，其它地方只给说明和这个跳转。
 *
 * 目标是「连接与账号 › 代码托管账号」。只用于「管理已有账号」；还没连、要重新登录的入口
 * 改开连接向导（`openConnectWizard`），不走这里。
 */
import { emitUiEvent } from "../../../../platform/emit";
import { EVENT } from "../../../../platform/events";
import { logger } from "../../../../platform/log";
import type { SettingsPageId } from "../../navigation";

export const FORGE_ACCOUNTS_SETTINGS_TAB: SettingsPageId = "connect.forge";

export function openForgeAccountsSettings(): void {
  emitUiEvent(EVENT.UI.OPEN_SETTINGS, { tab: FORGE_ACCOUNTS_SETTINGS_TAB }).catch(
    (error: unknown) => logger.warn("[settings] open forge accounts failed", error),
  );
}
