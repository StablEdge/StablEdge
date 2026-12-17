import { useTranslation } from "react-i18next";
import { TOOL_DIFF_FIELDS } from "./constants";
import { fieldOf, jsonDiffers, stableJson } from "./mcpView";

const PANE_CLASS =
  "max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-md px-2 py-1.5 font-mono text-micro";

/** 已变更工具的旧定义 / 新定义对照：只列变了的字段，左旧右新。 */
export function McpToolDiff({ previous, current }: { previous: unknown; current: unknown }) {
  const { t } = useTranslation("skills");
  const changed = TOOL_DIFF_FIELDS.filter((field) =>
    jsonDiffers(fieldOf(previous, field), fieldOf(current, field)),
  );
  if (changed.length === 0) {
    return <p className="text-caption text-fg-muted">{t("mcp.diff.none")}</p>;
  }
  return (
    <div className="space-y-2" data-testid="mcp-tool-diff">
      {changed.map((field) => (
        <div key={field} className="space-y-1">
          <p className="text-caption font-medium text-fg-secondary">
            {t(`mcp.diff.field.${field}`)}
          </p>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <p className="text-micro text-fg-subtle">{t("mcp.diff.before")}</p>
              <pre className={`${PANE_CLASS} bg-danger-soft text-danger`}>
                {stableJson(fieldOf(previous, field))}
              </pre>
            </div>
            <div>
              <p className="text-micro text-fg-subtle">{t("mcp.diff.after")}</p>
              <pre className={`${PANE_CLASS} bg-success-soft text-success`}>
                {stableJson(fieldOf(current, field))}
              </pre>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}
