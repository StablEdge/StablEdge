import { useTranslation } from "react-i18next";
import { formatBytes } from "../../shared/format/bytes";
import type { SkillInstallFileRow } from "./skillInstallModel";

interface SkillInstallFilesProps {
  files: readonly SkillInstallFileRow[];
  /** 文件总数；宿主预览只列出前若干个时大于 `files.length`（Q-75）。 */
  total: number;
}

/** 所选候选的文件清单（可折叠）；列表被截断时注明总数与已列出的个数。 */
export function SkillInstallFiles({ files, total }: SkillInstallFilesProps) {
  const { t } = useTranslation("skills");
  const summary =
    total > files.length
      ? t("install.filesTruncated", { count: total, shown: files.length })
      : t("install.files", { count: files.length });
  return (
    <details className="rounded-lg bg-surface-active p-3">
      <summary className="cursor-pointer text-caption font-medium text-fg-secondary">
        {summary}
      </summary>
      <ul className="mt-2 max-h-36 space-y-1 overflow-y-auto text-caption text-fg-muted">
        {files.map((file) => (
          <li key={file.path} className="flex gap-3">
            <span className="min-w-0 flex-1 truncate">{file.path}</span>
            <span className="shrink-0">{formatBytes(file.size, "—")}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}
