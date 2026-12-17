/**
 * 待办页底部的「接入与研判设置」入口（v3 第二节：视图下方的设置入口）。复用现有的
 * `open_settings` 深链跳到设置 › 接入（任务接入与研判模型都在那一页），不另造设置页。
 */
import { Settings } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { emitUiEvent } from "../../../platform/emit";
import { EVENT } from "../../../platform/events";
import { logger } from "../../../platform/log";
import { ISSUE_I18N_NS } from "../constants";
import { INTAKE_SETTINGS_TAB } from "./columnConstants";
import { ISSUE_LIST_CHEVRON_SIZE, ISSUE_LIST_I18N_PREFIX } from "./constants";

function openIntakeSettings(): void {
  emitUiEvent(EVENT.UI.OPEN_SETTINGS, { tab: INTAKE_SETTINGS_TAB }).catch((error: unknown) =>
    logger.warn("[issues] 打开接入设置失败:", error),
  );
}

export function IntakeSettingsLink() {
  const { t } = useTranslation(ISSUE_I18N_NS);
  return (
    <div className="flex shrink-0 items-center border-t border-line px-4 py-1.5">
      <button
        type="button"
        onClick={openIntakeSettings}
        data-testid="intake-settings-link"
        className="inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-caption text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg"
      >
        <Settings size={ISSUE_LIST_CHEVRON_SIZE} aria-hidden />
        {t(`${ISSUE_LIST_I18N_PREFIX}.settings`)}
      </button>
    </div>
  );
}
