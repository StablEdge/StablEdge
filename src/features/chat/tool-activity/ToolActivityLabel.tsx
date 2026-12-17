import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useToolLabel } from "../../../entities/tool-label";
import { toolAction } from "../../../components/Chat/chatCards/toolCallLabels";
import { ActivityShimmer } from "../../../shared/ui/ActivityShimmer";
import { TOOL_ACTIVITY_LEAD_CLASS } from "./constants";

export interface ToolActivityLabelProps {
  icon?: ReactNode;
  label?: string;
  running: boolean;
  /** 给了工具名时，进行中改显示工具的正式显示名（而不是模型起的 action_name）。 */
  toolName?: string;
  input?: string;
  iconClassName: string;
  labelClassName: string;
}

/**
 * 工具步骤行的「图标 + 名称」。进行中与「正在编辑 registry.py」同一版式：
 * 图标与「正在调用」流光，后接工具正式名称；结束后回到原来的图标 + 标题。
 */
export function ToolActivityLabel({
  icon,
  label,
  running,
  toolName,
  input = "",
  iconClassName,
  labelClassName,
}: ToolActivityLabelProps) {
  const { t } = useTranslation("chat");
  const formalLabel = useToolLabel();
  const iconNode = icon ? <span className={iconClassName}>{icon}</span> : null;
  if (!running) {
    return (
      <>
        {iconNode}
        {label && <span className={labelClassName}>{label}</span>}
      </>
    );
  }
  const name = (toolName && formalLabel(toolName, toolAction(input))) || label;
  return (
    <>
      <ActivityShimmer active className={TOOL_ACTIVITY_LEAD_CLASS}>
        {iconNode}
        <span>{t("tool.invoking")}</span>
      </ActivityShimmer>
      {name && <span className={labelClassName}>{name}</span>}
    </>
  );
}
