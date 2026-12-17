import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowDownToLine, Power } from "../../shared/ui/icons";
import type { CloseBehavior } from "./closeBehavior";
import { closeToTrayTextKeys } from "../../platform/closeToTrayText";
import { DISPLAY_NAME } from "../../platform/buildFlavor";
import { AppModal, AppModalBody, AppModalFooter, AppModalHeader } from "../../shared/ui/AppModal";

/**
 * 关闭主窗口时的确认弹窗（关闭行为 = 每次询问）：
 * 「最小化到托盘」/「直接退出」二选一，可勾选「记住我的选择」后
 * 不再询问（之后可在 设置 → 系统 里改回）。
 * Linux 上第一项换一句话，并留一行说明没有托盘时会退出（`platform/closeToTrayText.ts`）；选了以后的动作和设置值不变。
 */
export function CloseConfirmDialog({
  onChoose,
  onCancel,
}: {
  onChoose: (action: Exclude<CloseBehavior, "ask">, remember: boolean) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation("shell");
  const [remember, setRemember] = useState(false);
  const trayText = closeToTrayTextKeys();

  return (
    <AppModal variant="compact" onClose={onCancel}>
      <AppModalHeader
        title={t("closeDialog.title", { brand: DISPLAY_NAME })}
        closeLabel={t("closeDialog.cancel")}
      />
      {/* 两个选项并排，各一行字，不加说明（用户 12-17 Q-615）。 */}
      <AppModalBody className="grid grid-cols-2 gap-2">
        <button
          type="button"
          autoFocus
          onClick={() => onChoose("tray", remember)}
          className="flex items-center justify-center gap-2 rounded-xl border border-line px-4 py-3 transition-colors hover:border-brand-500 hover:bg-surface-hover"
        >
          <ArrowDownToLine size={18} className="shrink-0 text-brand-500" />
          {trayText.dialogDesc ? (
            <span className="min-w-0">
              <span className="block text-body font-medium text-fg">{t(trayText.dialogTitle)}</span>
              <span className="mt-0.5 block text-caption text-fg-muted">
                {t(trayText.dialogDesc)}
              </span>
            </span>
          ) : (
            <span className="text-body font-medium text-fg">{t(trayText.dialogTitle)}</span>
          )}
        </button>
        <button
          type="button"
          onClick={() => onChoose("exit", remember)}
          className="flex items-center justify-center gap-2 rounded-xl border border-line px-4 py-3 transition-colors hover:border-danger hover:bg-surface-hover"
        >
          <Power size={18} className="shrink-0 text-danger" />
          <span className="text-body font-medium text-fg">{t("closeDialog.exit.title")}</span>
        </button>
      </AppModalBody>
      <AppModalFooter align="between">
        <label className="flex cursor-pointer select-none items-center gap-2 text-caption text-fg-muted">
          <input
            type="checkbox"
            checked={remember}
            onChange={(e) => setRemember(e.target.checked)}
            className="h-3.5 w-3.5 accent-brand-500"
          />
          {t("closeDialog.remember")}
        </label>
        <button
          type="button"
          onClick={onCancel}
          className="rounded-lg px-3 py-1.5 text-body text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
        >
          {t("closeDialog.cancel")}
        </button>
      </AppModalFooter>
    </AppModal>
  );
}
