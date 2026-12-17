/**
 * 节点本轮运行的实际输入 / 输出。
 *
 * 数据早就写进了 `node.data.inputData` / `outputData`（引擎每步都在更新），
 * 只是任务域一直没有面板去读它。这里按端口逐项展示值与推断类型。
 */
import { useTranslation } from "react-i18next";
import type { WorkflowNodeData } from "../../../../types/workflow";
import { inferValueType, stringifyValue } from "../../observability/runTraceFormat";

function ValueSection({ title, values }: { title: string; values: Record<string, unknown> }) {
  const entries = Object.entries(values);
  if (entries.length === 0) return null;
  return (
    <div>
      <p className="mb-0.5 text-micro text-fg-subtle">{title}</p>
      <div className="flex flex-col gap-1.5">
        {entries.map(([key, value]) => (
          <div key={key}>
            <div className="flex items-center gap-1.5">
              <code className="text-micro text-info">{key}</code>
              <span className="rounded bg-surface-elevated px-1 text-micro text-fg-subtle">
                {inferValueType(value)}
              </span>
            </div>
            <pre className="mt-0.5 max-h-40 overflow-auto rounded bg-surface-elevated p-2 text-micro text-fg-muted whitespace-pre-wrap break-all">
              {stringifyValue(value)}
            </pre>
          </div>
        ))}
      </div>
    </div>
  );
}

export function NodeIoTab({ data }: { data: WorkflowNodeData }) {
  const { t } = useTranslation("tasks");
  const inputs = data.inputData ?? {};
  const outputs = data.outputData ?? {};

  if (Object.keys(inputs).length === 0 && Object.keys(outputs).length === 0) {
    return <p className="text-caption text-fg-subtle">{t("panel.noOutput")}</p>;
  }

  return (
    <div className="flex flex-col gap-3">
      <ValueSection title={t("panel.inputs")} values={inputs} />
      <ValueSection title={t("panel.outputs")} values={outputs} />
    </div>
  );
}
