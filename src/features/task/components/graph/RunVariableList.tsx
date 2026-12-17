/**
 * 本次运行产出的变量清单：一行一个 `{{nodeId.portId}}`，带类型与值预览，
 * 可一键复制引用直接粘进节点配置。回答的是「这张图到底有哪些可用变量」，
 * 不必再翻端口定义或猜引用写法。
 */
import { Copy } from "../../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { TaskRunStep } from "../../observability/runTrace";
import { traceVariables } from "../../observability/runTraceFormat";

export function RunVariableList({ steps }: { steps: TaskRunStep[] }) {
  const { t } = useTranslation("tasks");
  const variables = traceVariables(steps);

  if (variables.length === 0) {
    return <p className="py-2 text-caption text-fg-subtle">{t("runPanel.noVariables")}</p>;
  }

  return (
    <div className="divide-y divide-line/60">
      {variables.map((variable) => (
        <div key={variable.ref} className="flex items-center gap-2 py-1">
          <code className="shrink-0 text-micro text-info">{variable.ref}</code>
          <span className="shrink-0 rounded bg-surface-elevated px-1 text-micro text-fg-subtle">
            {variable.type}
          </span>
          <span
            className="min-w-0 flex-1 truncate text-micro text-fg-muted"
            title={variable.preview}
          >
            {variable.preview}
          </span>
          <button
            type="button"
            onClick={() => navigator.clipboard.writeText(variable.ref).catch(() => {})}
            className="shrink-0 rounded p-1 text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg"
            title={t("runPanel.copyRef")}
            aria-label={t("runPanel.copyRef")}
          >
            <Copy size={12} />
          </button>
        </div>
      ))}
    </div>
  );
}
