import { useTranslation } from "react-i18next";
import { ChevronDown } from "../../shared/ui/icons";

import { useEditorStore } from "../../stores/editorStore";
import { baseName } from "../../stores/editorTabs";
import { openWith } from "../open-with/openWith";
import type { FileSearchFileGroup, ReplacePreviewFile } from "./fileSearchStore";

/** 去掉文件名后的目录部分，作为次要信息弱化显示。 */
function dirNameOf(path: string): string {
  const name = baseName(path);
  return path.slice(0, Math.max(0, path.length - name.length)).replace(/[\\/]$/, "");
}

function ResultStatus({
  matchCount,
  fileCount,
  status,
  degraded,
}: {
  matchCount: number;
  fileCount: number;
  status: string | null;
  degraded: boolean;
}) {
  const { t } = useTranslation("workspace");
  const notes = [
    status === "truncated" ? t("fileSearch.truncated") : null,
    status === "cancelled" ? t("fileSearch.cancelled") : null,
    degraded ? t("fileSearch.degraded") : null,
  ].filter(Boolean);
  return (
    <div className="flex shrink-0 items-center justify-between gap-3 border-b border-line px-3 py-1.5 text-micro text-fg-muted">
      <span>{t("fileSearch.matchCount", { count: matchCount, files: fileCount })}</span>
      {notes.length > 0 && <span className="truncate text-warning">{notes.join(" · ")}</span>}
    </div>
  );
}

export function FileSearchResults({
  files,
  matchCount,
  status,
  degraded,
}: {
  files: FileSearchFileGroup[];
  matchCount: number;
  status: string | null;
  degraded: boolean;
}) {
  const { t } = useTranslation("workspace");
  const revealRange = useEditorStore((s) => s.revealRange);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <ResultStatus
        matchCount={matchCount}
        fileCount={files.length}
        status={status}
        degraded={degraded}
      />
      <div className="min-h-0 flex-1 overflow-y-auto py-1">
        {files.length === 0 ? (
          <p className="px-3 py-3 text-caption text-fg-muted">{t("fileSearch.empty")}</p>
        ) : (
          files.map((group) => (
            <section key={group.path} className="mb-1">
              <button
                type="button"
                className="flex w-full items-center gap-1.5 px-3 py-1 text-left hover:bg-surface-hover"
                title={group.path}
                onClick={() =>
                  void openWith({ path: group.path, source: "searchResult" }).catch(() => undefined)
                }
              >
                <ChevronDown size={13} className="shrink-0 text-fg-subtle" />
                <span className="shrink-0 text-caption font-medium text-fg">
                  {baseName(group.path)}
                </span>
                <span className="min-w-0 flex-1 truncate text-micro text-fg-subtle">
                  {dirNameOf(group.path)}
                </span>
                <span className="shrink-0 rounded-full bg-surface-hover px-1.5 text-micro text-fg-muted">
                  {group.matches.length}
                </span>
              </button>
              <ul>
                {group.matches.map((hit, idx) => (
                  <li key={`${group.path}:${hit.line}:${hit.column}:${idx}`}>
                    <button
                      type="button"
                      className="flex w-full items-baseline gap-3 py-0.5 pr-3 pl-8 text-left hover:bg-surface-hover"
                      onClick={() => revealRange(group.path, hit.line, hit.line)}
                    >
                      <span className="w-10 shrink-0 text-right font-mono text-micro text-fg-subtle">
                        {hit.line}
                      </span>
                      <span className="min-w-0 flex-1 truncate font-mono text-micro text-fg-secondary">
                        {hit.preview}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    </div>
  );
}

export function ReplacePreviewList({
  files,
  onToggle,
  onApply,
  applying,
}: {
  files: ReplacePreviewFile[];
  onToggle: (path: string, selected: boolean) => void;
  onApply: () => void;
  applying: boolean;
}) {
  const { t } = useTranslation("workspace");
  const selectedCount = files.filter((f) => f.selected).length;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* 应用动作贴在预览列表上方而非工具条里：它作用于下面这批勾选的文件，
          且只有预览存在时才可执行，放在工具条会一直占位且看不出作用对象。 */}
      <div className="flex shrink-0 items-center gap-2 border-b border-line px-2 py-1.5">
        <span className="min-w-0 flex-1 truncate text-micro text-fg-muted">
          {t("fileSearch.matchCount", {
            count: files.reduce<number>((sum, f) => sum + f.matchCount, 0),
            files: files.length,
          })}
        </span>
        <button
          type="button"
          onClick={onApply}
          disabled={applying || selectedCount === 0}
          className="shrink-0 rounded-md bg-danger px-2 py-1 text-caption font-medium text-on-accent transition-opacity hover:opacity-90 disabled:opacity-40"
        >
          {applying ? t("fileSearch.applying") : t("fileSearch.applyReplace")}
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {files.length === 0 ? (
          <p className="text-caption text-fg-muted">{t("fileSearch.empty")}</p>
        ) : (
          files.map((file) => (
            <label
              key={file.path}
              className="mb-1.5 flex cursor-pointer flex-col gap-1 rounded-md border border-line px-2 py-1.5"
            >
              <div className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={file.selected}
                  onChange={(e) => onToggle(file.path, e.target.checked)}
                />
                <span className="shrink-0 text-caption font-medium text-fg">
                  {baseName(file.path)}
                </span>
                <span
                  className="min-w-0 flex-1 truncate text-micro text-fg-subtle"
                  title={file.path}
                >
                  {dirNameOf(file.path)}
                </span>
                <span className="shrink-0 text-micro text-fg-muted">
                  {t("fileSearch.replaceHits", { count: file.matchCount })}
                </span>
              </div>
              <pre className="max-h-48 overflow-auto rounded bg-surface-elevated px-2 py-1.5 font-mono text-micro leading-relaxed whitespace-pre text-fg-secondary">
                {file.previewDiffLines.join("\n")}
              </pre>
            </label>
          ))
        )}
      </div>
    </div>
  );
}
