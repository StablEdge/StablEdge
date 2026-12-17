import { useTranslation } from "react-i18next";

/**
 * 「切回旧编辑器」按钮（甲方案的兜底入口）：大表只读提示条和可编辑视图的编辑栏共用。
 * blockedHint 有值时不能切（比如有未保存的修改），用 aria-disabled 而不是 disabled，
 * 这样鼠标悬停还能看到原因。
 */
export function XlsxUseLegacyButton({
  onClick,
  blockedHint = null,
}: {
  onClick: () => void;
  blockedHint?: string | null;
}) {
  const { t } = useTranslation("editor");
  const blocked = Boolean(blockedHint);
  return (
    <button
      type="button"
      aria-disabled={blocked || undefined}
      title={blockedHint ?? undefined}
      onClick={blocked ? undefined : onClick}
      className={`shrink-0 rounded-md border border-line px-2 py-1 text-caption text-fg ${
        blocked ? "cursor-not-allowed opacity-50" : "hover:bg-surface-hover"
      }`}
    >
      {t("office.xlsxCanvas.switchToLegacy")}
    </button>
  );
}
