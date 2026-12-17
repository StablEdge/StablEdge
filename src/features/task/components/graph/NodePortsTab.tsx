/**
 * 节点端口说明页：列出该节点吃什么、吐什么（id / 显示名 / 数据类型 / 是否必填）。
 *
 * 输出取 `getTaskEffectiveOutputs`，因此开始节点按 fields 动态生成的端口也会
 * 出现在这里——这是用户看懂「这张卡片能接什么」的唯一入口，过去只能靠连线
 * 时试探。
 */
import { useTranslation } from "react-i18next";
import type { PortDefinition, WorkflowNodeData } from "../../../../types/workflow";
import {
  getTaskEffectiveOutputs,
  getTaskNodeTypeDef,
  TASK_FLOW_REGISTRY,
} from "../../nodeRegistry";

function PortRow({ port }: { port: PortDefinition }) {
  const { t } = useTranslation("tasks");
  return (
    <div className="flex items-center gap-2 py-1">
      <span className="min-w-0 flex-1 truncate text-caption text-fg">
        {TASK_FLOW_REGISTRY.translateLabel(port.label)}
        {port.required && (
          <span className="ml-0.5 text-danger" title={t("panel.required")}>
            *
          </span>
        )}
      </span>
      <code className="shrink-0 text-micro text-fg-subtle">{port.id}</code>
      <span className="shrink-0 rounded bg-surface-elevated px-1 text-micro text-fg-muted">
        {port.dataType}
        {port.cardinality === "list" ? "[]" : ""}
      </span>
    </div>
  );
}

function PortSection({ title, ports }: { title: string; ports: PortDefinition[] }) {
  if (ports.length === 0) return null;
  return (
    <div>
      <p className="mb-0.5 text-micro text-fg-subtle">{title}</p>
      <div className="divide-y divide-line/60">
        {ports.map((port) => (
          <PortRow key={port.id} port={port} />
        ))}
      </div>
    </div>
  );
}

export function NodePortsTab({ data }: { data: WorkflowNodeData }) {
  const { t } = useTranslation("tasks");
  const inputs = getTaskNodeTypeDef(data.nodeType)?.inputs ?? [];
  const outputs = getTaskEffectiveOutputs(data.nodeType, data.config);

  if (inputs.length === 0 && outputs.length === 0) {
    return <p className="text-caption text-fg-subtle">{t("panel.noPorts")}</p>;
  }

  return (
    <div className="flex flex-col gap-3">
      <PortSection title={t("panel.inputs")} ports={inputs} />
      <PortSection title={t("panel.outputs")} ports={outputs} />
    </div>
  );
}
