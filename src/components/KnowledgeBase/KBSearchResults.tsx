import { useTranslation } from "react-i18next";
import { FileText } from "../../shared/ui/icons";
import type { SidecarGet } from "./kbApi";

type KBSearchHit = SidecarGet<"/api/v1/kb/search">["hits"][number];

/** 本地知识库检索结果：每条命中显示文件名（点开只读详情）、行号范围和片段。 */
export function KBSearchResults({
  results,
  onOpen,
}: {
  results: readonly KBSearchHit[];
  onOpen: (path: string) => void;
}) {
  const { t } = useTranslation("kb");
  if (results.length === 0) {
    return (
      <div className="text-center py-10 text-body text-fg-subtle">{t("search.noResults")}</div>
    );
  }
  return (
    <div className="space-y-3">
      {results.map((r) => (
        <div key={r.chunk_id} className="rounded-xl border border-line bg-surface p-4">
          <div className="flex items-center gap-2 mb-2">
            <FileText size={14} className="text-brand-500" />
            <button
              onClick={() => onOpen(r.file_path)}
              className="min-w-0 truncate text-body font-medium text-fg-secondary hover:text-brand-500 transition-colors"
              title={t("detail.open")}
            >
              {r.file_path}
            </button>
            <span className="text-caption text-fg-subtle">
              {t("search.lineRange", { start: r.start_line, end: r.end_line })}
            </span>
          </div>
          <pre className="text-caption text-fg-muted whitespace-pre-wrap line-clamp-6">
            {r.content}
          </pre>
        </div>
      ))}
    </div>
  );
}
