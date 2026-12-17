/**
 * 任务画布的节点渲染件：注入任务域注册表后复用 Flow 通用节点卡片
 * （`BaseFlowNode`），不 fork 渲染逻辑（F1/F2）。
 */
import type { Node, NodeProps } from "@xyflow/react";
import { Check, X } from "../../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { WorkflowNodeData } from "../../../../types/workflow";
import { BaseFlowNode } from "../../../flow/canvas/BaseFlowNode";
import { DropdownShell } from "../../../../shared/ui/overlay";
import { FlowNodeRegistryProvider } from "../../../flow/canvas/registryContext";
import { resolveHumanReview } from "../../../flow/nodes/runners/humanReview";
import { TASK_FLOW_REGISTRY } from "../../nodeRegistry";

type TaskCanvasNode = Node<WorkflowNodeData, "workflowNode">;

const REVIEW_BUTTON_CLASS =
  "flex flex-1 items-center justify-center gap-1 rounded-md border px-2 py-1.5 text-caption font-medium transition-colors";
/** 通过：与对话审批卡主按钮同一组颜色（CHAT_BUTTON_PRIMARY_CLASS）。 */
const REVIEW_APPROVE_CLASS = `${REVIEW_BUTTON_CLASS} border-transparent bg-brand text-on-accent hover:bg-brand-hover`;
/** 拒绝：中性描边，悬停才转 danger；12px 字不用浅色底配语义色字（对比度不达 AA）。 */
const REVIEW_REJECT_CLASS = `${REVIEW_BUTTON_CLASS} border-line bg-transparent text-fg-secondary hover:border-danger-border hover:bg-danger-soft hover:text-danger`;

export function TaskFlowNode(props: NodeProps<TaskCanvasNode>) {
  const { t } = useTranslation("tasks");
  const waiting =
    props.data.nodeType === "human_review" && props.data.runStatus === "waiting_approval";
  const subgraph = props.data.config.subgraph as { nodes?: unknown[] } | undefined;
  return (
    <FlowNodeRegistryProvider value={TASK_FLOW_REGISTRY}>
      <DropdownShell
        open={waiting}
        onOpenChange={() => undefined}
        placement="bottom-start"
        offset={4}
        role="dialog"
        matchTriggerWidth
        // 节点被平移 / 缩放出画布可视区时一并隐藏；层级走浮层默认档，不再用 z-10 压在别的浮层下面。
        hideWhenDetached
        className="nodrag flex gap-1 rounded-lg border border-line bg-surface-elevated p-1 shadow-lg"
        trigger={({ ref, getReferenceProps }) => (
          <div {...getReferenceProps()} ref={ref} className="relative">
            <BaseFlowNode {...props} />
            {subgraph && (
              <span className="pointer-events-none absolute right-2 top-2 rounded bg-surface-hover px-1.5 py-0.5 text-micro text-fg-muted">
                {t("graph.nodeCount", { count: subgraph.nodes?.length ?? 0 })}
              </span>
            )}
          </div>
        )}
      >
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            resolveHumanReview(props.id, true);
          }}
          className={REVIEW_APPROVE_CLASS}
        >
          <Check size={13} />
          {t("review.approve")}
        </button>
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            resolveHumanReview(props.id, false);
          }}
          className={REVIEW_REJECT_CLASS}
        >
          <X size={13} />
          {t("review.reject")}
        </button>
      </DropdownShell>
    </FlowNodeRegistryProvider>
  );
}
