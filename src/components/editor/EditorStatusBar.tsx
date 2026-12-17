import { useTranslation } from "react-i18next";
import type { OfficeVersionRecord } from "../../generated/commands";
import type { EditorTab } from "../../stores/editorStore";
import {
  isFileTab,
  isBrowserTab,
  isSubAgentTab,
  isHomeTab,
  isCicdRunTab,
} from "../../stores/editorTabs";
import { useDocxViewStore } from "../../stores/docxViewStore";
import { formatNumber, getLocale } from "../../i18n";
import { isOfficeDocumentPath } from "./fileKind";
import { OfficeVersionDropdown } from "./office/OfficeVersionDropdown";

function lineCount(content: string): number {
  if (!content) return 0;
  return content.split(/\r\n|\r|\n/).length;
}

/** 编辑器底部状态条：按当前激活标签类型展示行/字符/选中、URL、标题或文件大小等。 */
export function EditorStatusBar({
  active,
  selectedChars,
  officeVersionsOpen,
  officeVersions,
  officeVersionError,
  officeVersionLoading,
  onToggleOfficeVersions,
  onRestoreOfficeVersion,
}: {
  active: EditorTab | null;
  selectedChars: number;
  officeVersionsOpen: boolean;
  officeVersions: OfficeVersionRecord[];
  officeVersionError: string;
  officeVersionLoading: boolean;
  onToggleOfficeVersions: () => void;
  onRestoreOfficeVersion: (version: OfficeVersionRecord) => void;
}) {
  const { t } = useTranslation("editor");
  const locale = getLocale();
  const fileActive = active && isFileTab(active) ? active : null;
  const browserActive = active && isBrowserTab(active) ? active : null;
  const subAgentActive = active && isSubAgentTab(active) ? active : null;
  const cicdActive = active && isCicdRunTab(active) ? active : null;
  const homeActive = active ? isHomeTab(active) : false;
  const content = fileActive?.content ?? "";
  const showTextStats = fileActive?.fileKind === "text";
  const byteSize = fileActive?.byteSize ?? 0;
  const officeActive = fileActive && isOfficeDocumentPath(fileActive.path) ? fileActive : null;
  const docxPageCount = useDocxViewStore((s) =>
    officeActive ? s.pageCountByPath[officeActive.path] : undefined,
  );

  const formatKb = (bytes: number) =>
    t("status.sizeKb", {
      value: formatNumber(bytes / 1024, locale, {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      }),
    });

  return (
    <div className="shrink-0 h-8 flex items-center gap-3 border-t border-line bg-surface-elevated/60 px-2 text-caption text-fg-muted">
      <div className="min-w-0 flex-1 flex items-center gap-3 overflow-hidden">
        {showTextStats ? (
          <>
            <span className="shrink-0 tabular-nums text-fg-secondary">
              {lineCount(content)} {t("status.lines")}
            </span>
            <span className="shrink-0 tabular-nums">
              {content.length} {t("status.chars")}
            </span>
            <span className="shrink-0 tabular-nums">
              {selectedChars} {t("status.selected")}
            </span>
          </>
        ) : browserActive ? (
          <span className="truncate font-medium text-fg-secondary" title={browserActive.url}>
            {browserActive.url}
          </span>
        ) : subAgentActive ? (
          <span className="truncate font-medium text-fg-secondary" title={subAgentActive.title}>
            {subAgentActive.title}
          </span>
        ) : cicdActive ? (
          <span className="truncate font-medium text-fg-secondary" title={cicdActive.rootPath}>
            {cicdActive.title}
          </span>
        ) : homeActive ? (
          <span className="truncate font-medium text-fg-secondary">{t("home.title")}</span>
        ) : officeActive ? (
          <>
            <span className="min-w-0 truncate text-fg-muted" title={officeActive.path}>
              {officeActive.path}
            </span>
            <span className="shrink-0 tabular-nums text-fg-secondary">{formatKb(byteSize)}</span>
            {docxPageCount !== undefined && docxPageCount > 0 && (
              <span className="shrink-0 tabular-nums text-fg-secondary">
                {t("status.pages", { count: docxPageCount })}
              </span>
            )}
          </>
        ) : fileActive ? (
          <span className="truncate tabular-nums text-fg-secondary">{formatKb(byteSize)}</span>
        ) : (
          <span className="truncate">{t("file.empty")}</span>
        )}
        {fileActive?.readOnly && (
          <span className="shrink-0 rounded-full bg-warning-soft px-2 py-0.5 text-micro font-medium text-warning">
            {t("file.tooLarge")}
          </span>
        )}
      </div>
      {officeActive && (
        <OfficeVersionDropdown
          open={officeVersionsOpen}
          loading={officeVersionLoading}
          records={officeVersions}
          error={officeVersionError}
          onToggle={onToggleOfficeVersions}
          onRestore={onRestoreOfficeVersion}
        />
      )}
    </div>
  );
}
