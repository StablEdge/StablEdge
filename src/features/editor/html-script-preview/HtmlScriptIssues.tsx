/**
 * 脚本预览里有资源没加载时的提示条（界面稿第 5 帧）：不弹窗，点「详情」展开列表；
 * 目录之外的引用在浏览器标签里能加载（它的根是工作区），所以给「用浏览器标签打开」。
 *
 * 列表里的地址是页面上报的数据，只当文本显示。
 */
import { useState } from "react";
import { AlertTriangle } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { previewHtmlInBrowserTab } from "../../../components/editor/htmlOpen";
import { SCRIPT_ISSUE_KIND, type ScriptIssue, type ScriptIssueKind } from "./useScriptFrame";

const KIND_KEY: Record<ScriptIssueKind, string> = {
  [SCRIPT_ISSUE_KIND.BLOCKED]: "file.htmlRunIssueBlocked",
  [SCRIPT_ISSUE_KIND.FAILED]: "file.htmlRunIssueFailed",
};
const BUTTON_CLASS = "shrink-0 rounded-md px-2 py-0.5 text-fg hover:bg-surface-hover";

export function HtmlScriptIssues({
  path,
  issues,
}: {
  path: string;
  issues: readonly ScriptIssue[];
}) {
  const { t } = useTranslation("editor");
  const [open, setOpen] = useState(false);
  if (issues.length === 0) return null;
  const name = path.split(/[\\/]/).pop() ?? path;
  return (
    <div
      data-testid="html-preview-issues"
      className="shrink-0 border-b border-line bg-warning-soft text-caption text-fg-secondary"
    >
      <div className="flex items-center gap-2 px-3 py-1.5">
        <AlertTriangle size={13} className="shrink-0 text-warning" />
        <span className="min-w-0 flex-1 truncate">
          {t("file.htmlRunIssues", { n: issues.length })}
        </span>
        <button
          type="button"
          data-testid="html-preview-issues-details"
          aria-expanded={open}
          className={BUTTON_CLASS}
          onClick={() => setOpen((v) => !v)}
        >
          {t("file.htmlRunIssuesDetails")}
        </button>
        <button
          type="button"
          data-testid="html-preview-issues-open-browser"
          className={`${BUTTON_CLASS} border border-line`}
          onClick={() => previewHtmlInBrowserTab(path, name)}
        >
          {t("file.htmlRunOpenInBrowserTab")}
        </button>
      </div>
      {open && (
        <ul className="max-h-32 overflow-y-auto px-3 pb-1.5">
          {issues.map((issue) => (
            <li key={issue.url} className="flex min-w-0 gap-2 py-0.5">
              <span className="shrink-0 text-fg-muted">{t(KIND_KEY[issue.kind])}</span>
              <span className="min-w-0 truncate font-mono" title={issue.url}>
                {issue.url || "—"}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
