import { useTranslation } from "react-i18next";

import { getIcon } from "../../../flow/canvas/iconMap";
import { TASK_NODE_LABEL_KEYS } from "../../constants";
import { getTaskNodeTypeDef } from "../../nodeRegistry";

export interface PaletteDragState {
  nodeType: string;
  pos: { x: number; y: number };
}

/** 拖拽中的幽灵卡片（Dify 风格跟随预览，pointer-events 关闭不挡落点检测）。 */
export function PaletteDragPreview({ nodeType, pos }: PaletteDragState) {
  const { t } = useTranslation("tasks");
  const def = getTaskNodeTypeDef(nodeType);
  const Icon = getIcon(def?.icon);
  const labelKey = TASK_NODE_LABEL_KEYS[nodeType];

  return (
    <div
      className="fixed z-[70] pointer-events-none"
      style={{
        left: pos.x,
        top: pos.y,
        transform: "translate(-50%, -50%) scale(0.9)",
        opacity: 0.6,
      }}
    >
      <div
        className="flex items-center gap-2 rounded-xl border border-task-accent-focus/70 bg-surface-elevated
                   px-3 py-2 shadow-xl backdrop-blur-sm"
      >
        {Icon && <Icon size={14} className="shrink-0 text-fg-muted" />}
        <span className="text-caption font-medium text-fg">
          {labelKey ? t(labelKey) : nodeType}
        </span>
      </div>
    </div>
  );
}
