import { useTranslation } from "react-i18next";

/**
 * 内嵌 HTML 预览顶部的提示条：文件已更新但因正在评论而暂缓刷新。脚本相关的状态和提示
 * 在预览条 `HtmlScriptPreviewBar` 与 `HtmlScriptIssues` 里。
 *
 * 渲染在 iframe 与注释覆盖层所在容器的上方（兄弟节点），不占用那个容器的高度，
 * 也不注入 srcdoc —— 注释层的命中、高亮、截图都假定覆盖层与 iframe 完全重合。
 */
export function HtmlPreviewNotices({ refreshHeld }: { refreshHeld: boolean }) {
  const { t } = useTranslation("editor");
  if (!refreshHeld) return null;
  return (
    <div className="flex shrink-0 flex-col border-b border-line bg-surface-elevated text-caption text-fg-muted">
      <div data-testid="html-preview-refresh-held" className="px-3 py-1.5">
        {t("file.htmlRefreshHeld")}
      </div>
    </div>
  );
}
