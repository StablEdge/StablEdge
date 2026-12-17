import {
  BookOpen,
  ExternalLink,
  Keyboard,
  LayoutTemplate,
  SquareTerminal,
  SplitSquareHorizontal,
} from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { useEditorStore } from "../../stores/editorStore";
import { openExternal } from "../../platform/shell";
import { getModKeyLabel } from "../../i18n/modKey";
import { HELP_DOC_URL } from "./constants";

function HelpSection({
  icon,
  title,
  body,
}: {
  icon: React.ReactNode;
  title: string;
  body: string;
}) {
  return (
    <section className="rounded-xl border border-line bg-surface px-5 py-4">
      <h3 className="mb-2 flex items-center gap-2 text-body font-medium text-fg-secondary">
        {icon}
        {title}
      </h3>
      <p className="whitespace-pre-line text-body leading-relaxed text-fg-muted">{body}</p>
    </section>
  );
}

/** 一级「帮助」页：静态使用说明与可选外链文档入口。 */
export function HelpPage() {
  const { t } = useTranslation("help");
  const openBrowserTab = useEditorStore((s) => s.openBrowserTab);
  const mod = getModKeyLabel();

  const openDocs = () => {
    if (!HELP_DOC_URL) return;
    void openExternal(HELP_DOC_URL).catch(() => {
      openBrowserTab({ url: HELP_DOC_URL, title: t("openDocs"), forceNew: true });
    });
  };

  return (
    <div className="flex-1 overflow-y-auto bg-surface-app p-8 text-fg transition-colors duration-300">
      <div className="mx-auto max-w-3xl space-y-6">
        <div>
          <h2 className="text-title font-semibold text-fg">{t("page.title")}</h2>
          <p className="mt-2 text-body text-fg-muted">{t("page.intro")}</p>
        </div>

        <div className="space-y-4">
          <HelpSection
            icon={<LayoutTemplate size={16} />}
            title={t("section.workspace.title")}
            body={t("section.workspace.body")}
          />
          <HelpSection
            icon={<SplitSquareHorizontal size={16} />}
            title={t("section.editor.title")}
            body={t("section.editor.body")}
          />
          <HelpSection
            icon={<SquareTerminal size={16} />}
            title={t("section.terminal.title")}
            body={t("section.terminal.body")}
          />
          <HelpSection
            icon={<Keyboard size={16} />}
            title={t("section.shortcuts.title")}
            body={`${t("shortcut.search", { mod })}\n${t("shortcut.newFile", { mod })}`}
          />
        </div>

        {HELP_DOC_URL && (
          <button
            type="button"
            onClick={openDocs}
            className="inline-flex items-center gap-2 rounded-lg border border-line px-4 py-2 text-body text-fg-secondary transition-colors hover:border-brand-500 hover:text-brand-600 dark:hover:text-brand-400"
          >
            <BookOpen size={16} />
            {t("openDocs")}
            <ExternalLink size={14} className="opacity-70" />
          </button>
        )}
      </div>
    </div>
  );
}
