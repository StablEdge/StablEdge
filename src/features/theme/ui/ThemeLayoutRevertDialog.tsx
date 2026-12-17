/**
 * 退回 / 恢复官方主题时的布局询问框（P0 设计图 4）。只在「应用时一起换了布局、之后用户
 * 又改过布局」的手动退回时出现；询问由 `themeLayoutPromptStore` 发起。
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ModalShell } from "../../../shared/ui/ModalShell";
import { pickLocalizedText } from "../themeText";
import { useUserThemeStore } from "../store/userThemeStore";
import {
  CHAT_BUTTON_GHOST_CLASS,
  CHAT_BUTTON_PRIMARY_CLASS,
} from "../../chat/surface/chatSurfaceStyles";
import {
  answerLayoutChoice,
  registerLayoutPromptHost,
  useThemeLayoutPromptStore,
  type ThemeLayoutChoice,
  type ThemeLayoutPromptKind,
} from "../store/themeLayoutPromptStore";

const TITLE_KEY: Record<ThemeLayoutPromptKind, string> = {
  revert: "theme.layoutRevert.title",
  reset: "theme.layoutRevert.titleReset",
  delete: "theme.layoutRevert.titleDelete",
};
const CONFIRM_KEY: Record<ThemeLayoutPromptKind, string> = {
  revert: "theme.layoutRevert.confirm",
  reset: "theme.layoutRevert.confirmReset",
  delete: "theme.layoutRevert.confirmDelete",
};

const OPTIONS: ReadonlyArray<{ value: ThemeLayoutChoice; label: string; hint: string }> = [
  {
    value: "restore",
    label: "theme.layoutRevert.restore",
    hint: "theme.layoutRevert.restoreHint",
  },
  { value: "keep", label: "theme.layoutRevert.keep", hint: "theme.layoutRevert.keepHint" },
];

function optionClass(selected: boolean): string {
  const state = selected ? "border-brand bg-brand-soft" : "border-line hover:bg-surface-hover";
  return `flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 transition-colors ${state}`;
}

export function ThemeLayoutRevertDialog() {
  const { t, i18n } = useTranslation("settings");
  const pending = useThemeLayoutPromptStore((s) => s.pending);
  const themeName = useUserThemeStore((s) => s.payload?.manifest.name);
  const [choice, setChoice] = useState<ThemeLayoutChoice>("restore");

  useEffect(() => registerLayoutPromptHost(), []);
  useEffect(() => {
    if (pending) setChoice("restore");
  }, [pending]);

  if (!pending) return null;
  const cancel = () => answerLayoutChoice(null);
  const name = pickLocalizedText(themeName ?? {}, i18n.language, t("theme.unnamed"));

  return (
    <ModalShell
      title={t(TITLE_KEY[pending.kind], { name })}
      onClose={cancel}
      maxWidthClass="max-w-md"
      footer={
        <>
          <button type="button" className={CHAT_BUTTON_GHOST_CLASS} onClick={cancel}>
            {t("theme.layoutRevert.cancel")}
          </button>
          <button
            type="button"
            className={CHAT_BUTTON_PRIMARY_CLASS}
            onClick={() => answerLayoutChoice(choice)}
          >
            {t(CONFIRM_KEY[pending.kind])}
          </button>
        </>
      }
    >
      <p className="mb-3 text-body text-fg-muted">{t("theme.layoutRevert.desc")}</p>
      <div role="radiogroup" className="space-y-2">
        {OPTIONS.map((option) => (
          <label key={option.value} className={optionClass(choice === option.value)}>
            <input
              type="radio"
              name="theme-layout-revert"
              className="mt-1"
              checked={choice === option.value}
              onChange={() => setChoice(option.value)}
            />
            <span className="min-w-0">
              <span className="block text-body text-fg">{t(option.label)}</span>
              <span className="block text-caption text-fg-muted">{t(option.hint)}</span>
            </span>
          </label>
        ))}
      </div>
    </ModalShell>
  );
}
