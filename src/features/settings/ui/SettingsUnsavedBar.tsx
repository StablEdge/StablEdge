import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { SETTINGS_GHOST_BUTTON_CLASS, SETTINGS_PRIMARY_BUTTON_CLASS } from "./settingsStyles";
import { useUnsavedChangesGuard } from "./useUnsavedChangesGuard";

/**
 * 成组表单 / 多行文本底部的保存条（X2）：「有未保存的修改 · 撤销 / 保存」。
 * 没改动时左侧显示 `idle`（可选的常驻说明），两个按钮置灰；`extra` 放在撤销左边
 * （如「清除我的补充」）。同时挂上离开提醒。
 */
export function SettingsUnsavedBar({
  dirty,
  saving = false,
  canSave = true,
  onUndo,
  onSave,
  saveLabel,
  idle,
  extra,
  testId,
}: {
  dirty: boolean;
  saving?: boolean;
  /** 额外的保存前置条件（如配置还没加载）。 */
  canSave?: boolean;
  onUndo: () => void;
  onSave: () => void;
  saveLabel?: string;
  idle?: ReactNode;
  extra?: ReactNode;
  testId?: string;
}) {
  const { t } = useTranslation("settings");
  useUnsavedChangesGuard(dirty);
  return (
    <div className="flex items-center justify-between gap-3" data-testid={testId}>
      <span className="min-w-0 flex-1 text-caption text-fg-subtle" aria-live="polite">
        {dirty ? <span className="font-medium text-fg-secondary">{t("page.unsaved")}</span> : idle}
      </span>
      <div className="flex shrink-0 items-center gap-2">
        {extra}
        <button
          type="button"
          className={SETTINGS_GHOST_BUTTON_CLASS}
          disabled={!dirty || saving}
          onClick={onUndo}
        >
          {t("page.undo")}
        </button>
        <button
          type="button"
          className={SETTINGS_PRIMARY_BUTTON_CLASS}
          disabled={!dirty || saving || !canSave}
          onClick={onSave}
        >
          {saveLabel ?? t("page.save")}
        </button>
      </div>
    </div>
  );
}
