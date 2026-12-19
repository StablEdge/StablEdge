import { useTranslation } from "react-i18next";
import { AppWindow, FilePlus2 } from "../../shared/ui/icons";
import { localizeModKeyText } from "../../i18n/modKey";

export function HomeActionSection({
  onCreateFile,
  onOpenBlankTab,
}: {
  onCreateFile: () => void;
  onOpenBlankTab: () => void;
}) {
  const { t } = useTranslation("editor");
  return (
    <section className="w-full">
      <div className="mb-3">
        <h3 className="text-body font-semibold text-fg">{t("home.actionsTitle")}</h3>
        <p className="mt-1 text-micro text-fg-muted">{t("home.actionsDesc")}</p>
      </div>
      {/* 同上：按容器宽度而非视口宽度切列数。 */}
      <div className="grid grid-cols-1 gap-3 @md:grid-cols-2">
        <button
          type="button"
          onClick={onCreateFile}
          className="group flex items-center gap-3 rounded-xl border border-line bg-surface px-4 py-3.5 text-left shadow-sm transition-colors hover:border-line-strong hover:bg-surface-hover"
        >
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-brand-500/20 bg-brand-500/10 text-brand-500">
            <FilePlus2 size={18} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-body font-medium text-fg">{t("home.createFileTitle")}</span>
            <span className="block mt-0.5 text-micro text-fg-muted">
              {localizeModKeyText(t("home.createFileDesc"))}
            </span>
          </span>
        </button>
        <button
          type="button"
          onClick={onOpenBlankTab}
          className="group flex items-center gap-3 rounded-xl border border-line bg-surface px-4 py-3.5 text-left shadow-sm transition-colors hover:border-line-strong hover:bg-surface-hover"
        >
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-info-border bg-info-soft text-info">
            <AppWindow size={18} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-body font-medium text-fg">{t("home.blankTabTitle")}</span>
            <span className="block mt-0.5 text-micro text-fg-muted">{t("home.blankTabDesc")}</span>
          </span>
        </button>
      </div>
    </section>
  );
}
