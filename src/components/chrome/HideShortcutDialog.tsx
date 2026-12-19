import { useTranslation } from "react-i18next";
import { EyeOff, Minus } from "../../shared/ui/icons";
import {
  hideShortcutMinimizeDescKey,
  hideShortcutText,
  type HideShortcutBehavior,
} from "./hideShortcut";
import { AppModal, AppModalBody, AppModalFooter, AppModalHeader } from "../../shared/ui/AppModal";

/** 首次按隐藏快捷键（Windows Ctrl+H / macOS ⌃⌘H）时选择它的行为；选择即记住，之后在 设置 → 通用 里可改。 */
export function HideShortcutDialog({
  onChoose,
  onCancel,
}: {
  onChoose: (behavior: Exclude<HideShortcutBehavior, "ask">) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation("shell");
  const shortcut = hideShortcutText(t);
  const optionClassName =
    "flex w-full items-center gap-3 rounded-xl border border-line px-4 py-3 text-left transition-colors hover:border-brand-500 hover:bg-surface-hover";

  return (
    <AppModal variant="compact" onClose={onCancel}>
      <AppModalHeader
        title={t("hideShortcut.title", { shortcut })}
        closeLabel={t("hideShortcut.cancel")}
      />
      <AppModalBody className="space-y-2">
        <button
          type="button"
          autoFocus
          data-testid="hide-shortcut-minimize"
          onClick={() => onChoose("minimize")}
          className={optionClassName}
        >
          <Minus size={18} className="shrink-0 text-brand-500" />
          <span className="min-w-0">
            <span className="block text-body font-medium text-fg">
              {t("hideShortcut.minimize.title")}
            </span>
            <span className="mt-0.5 block text-caption text-fg-muted">
              {t(hideShortcutMinimizeDescKey())}
            </span>
          </span>
        </button>
        <button
          type="button"
          data-testid="hide-shortcut-clean"
          onClick={() => onChoose("clean")}
          className={optionClassName}
        >
          <EyeOff size={18} className="shrink-0 text-brand-500" />
          <span className="min-w-0">
            <span className="block text-body font-medium text-fg">
              {t("hideShortcut.clean.title")}
            </span>
            <span className="mt-0.5 block text-caption text-fg-muted">
              {t("hideShortcut.clean.desc", { shortcut })}
            </span>
          </span>
        </button>
      </AppModalBody>
      <AppModalFooter align="between">
        <span className="text-caption text-fg-muted">{t("hideShortcut.settingsHint")}</span>
        <button
          type="button"
          onClick={onCancel}
          className="rounded-lg px-3 py-1.5 text-body text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
        >
          {t("hideShortcut.cancel")}
        </button>
      </AppModalFooter>
    </AppModal>
  );
}
