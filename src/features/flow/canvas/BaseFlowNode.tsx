import { useMemo } from "react";
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { formatList } from "../../../i18n/formatters";
import type { WorkflowNodeData } from "../../../types/workflow";
import { useFlowNodeRegistry } from "./registryContext";
import { PORT_BG, HANDLE_CLASS } from "./portColors";
import { getIcon } from "./iconMap";

type FlowNode = Node<WorkflowNodeData, "workflowNode">;

const STATUS_DOT: Record<string, string> = {
  idle: "bg-flow-status-idle",
  queued: "bg-flow-status-pending animate-pulse",
  running: "bg-flow-status-running animate-pulse",
  success: "bg-flow-status-success",
  error: "bg-flow-status-error",
  skipped: "bg-flow-status-skipped opacity-50",
  waiting_approval: "bg-flow-status-attention animate-pulse",
};

/** 阴影读变量后不能再用 shadow-<色> 着色：待处理 / 配置问题 / 出错各用一档具名阴影。 */
function nodeShadowClass(isError: boolean, needsAttention: boolean): string {
  if (isError) return "shadow-flow-error";
  if (needsAttention) return "shadow-flow-attention";
  return "shadow-md hover:shadow-lg";
}

export function BaseFlowNode({ data, selected }: NodeProps<FlowNode>) {
  const registry = useFlowNodeRegistry();
  const typeDef = registry.getDef(data.nodeType);
  const Icon = getIcon(typeDef?.icon);
  const showProgress = data.runStatus === "running" && data.progress > 0;
  const configIssues = data.configIssues ?? [];
  const isError = data.runStatus === "error";
  const needsAttention =
    data.runStatus === "waiting_approval" || (!isError && configIssues.length > 0);
  const effectiveOutputs = useMemo(
    () => registry.getEffectiveOutputs(data.nodeType, data.config),
    [registry, data.nodeType, data.config],
  );

  return (
    <div
      className={[
        "group w-[260px] overflow-hidden rounded-2xl border bg-surface transition-all duration-200",
        nodeShadowClass(isError, needsAttention),
        selected
          ? "border-flow-node-selected ring-1 ring-flow-node-selected"
          : "border-line hover:border-line-strong",
        data.runStatus === "waiting_approval" &&
          "border-flow-status-pending ring-1 ring-flow-status-pending",
        isError && "border-flow-status-error ring-1 ring-flow-status-error",
        !isError &&
          configIssues.length > 0 &&
          "border-flow-status-attention ring-1 ring-flow-status-attention",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <div className="flex items-center gap-2 border-b border-line bg-surface-elevated px-4 py-2.5">
        <div className="relative flex items-center justify-center">
          <span
            className={`w-2.5 h-2.5 rounded-full shrink-0 ${STATUS_DOT[data.runStatus] ?? STATUS_DOT.idle}`}
          />
          {data.runStatus === "running" && (
            <span className="absolute w-full h-full rounded-full bg-flow-status-running-ping animate-ping opacity-60" />
          )}
        </div>
        {Icon && <Icon size={14} className="text-fg-muted shrink-0" />}
        <span className="text-body font-semibold text-fg-secondary truncate flex-1 tracking-wide">
          {data.label}
        </span>
        {data.passCount > 1 && (
          <span className="text-micro text-brand font-mono font-medium">×{data.passCount}</span>
        )}
        {data.durationMs != null && (
          <span className="text-caption text-fg-subtle shrink-0 tabular-nums">
            {(data.durationMs / 1000).toFixed(1)}s
          </span>
        )}
      </div>

      <div className="px-4 py-3 min-h-[32px] text-caption text-fg-muted">
        {data.runStatus === "error" && data.error && (
          <p className="text-danger truncate font-medium">{data.error}</p>
        )}
        {data.runStatus === "waiting_approval" && (
          <p className="text-warning font-medium">
            {registry.translateLabel("node.waitingReview")}
          </p>
        )}
        {data.runStatus !== "error" && configIssues.length > 0 && (
          <p className="truncate text-warning font-medium" title={configIssues.join("\n")}>
            {registry.translateLabel("node.danglingRef", { ref: configIssues[0] })}
            {configIssues.length > 1 && ` +${configIssues.length - 1}`}
          </p>
        )}
        {data.runStatus === "idle" &&
        data.nodeType === "start" &&
        Array.isArray(data.config.fields) &&
        data.config.fields.length > 0 ? (
          <p className="truncate">
            {formatList(
              (data.config.fields as { label?: string; id: string }[]).map(
                (field) => field.label || field.id,
              ),
            )}
          </p>
        ) : data.runStatus === "idle" ? (
          <p className="truncate">
            {typeDef ? registry.translateLabel(typeDef.label) : data.nodeType}
          </p>
        ) : null}
      </div>

      {showProgress && (
        <div className="px-4 pb-3">
          <div className="h-1.5 overflow-hidden rounded-full bg-surface-active shadow-inner">
            <div
              className="h-full bg-flow-status-running rounded-full transition-all duration-300 shadow-flow-progress"
              style={{ width: `${data.progress}%` }}
            />
          </div>
        </div>
      )}

      {typeDef?.inputs.map((port, index) => (
        <Handle
          key={`in-${port.id}`}
          id={port.id}
          type="target"
          position={Position.Left}
          style={{ top: `${((index + 1) / (typeDef.inputs.length + 1)) * 100}%` }}
          className={`${HANDLE_CLASS} ${PORT_BG[port.dataType]}`}
          title={`${registry.translateLabel(port.label)} (${port.dataType})`}
        />
      ))}

      {effectiveOutputs.map((port, index) => (
        <Handle
          key={`out-${port.id}`}
          id={port.id}
          type="source"
          position={Position.Right}
          style={{ top: `${((index + 1) / (effectiveOutputs.length + 1)) * 100}%` }}
          className={`${HANDLE_CLASS} ${PORT_BG[port.dataType]}`}
          title={`${registry.translateLabel(port.label)} (${port.dataType})`}
        />
      ))}
    </div>
  );
}
