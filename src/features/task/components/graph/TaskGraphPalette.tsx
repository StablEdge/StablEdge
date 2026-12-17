/**
 * 任务画布左侧节点库（展示组件只收 props，F3）。
 *
 * 拖拽采用 pointer 事件自定义状态机（不是 HTML5 dataTransfer——
 * Tauri WebView 会拦截原生 DnD 出现禁止符。pointerdown 通知编辑器开始拖拽，编辑器负责跟随预览、
 * 落点换算与点击（未移动即释放）追加。
 */
import { useTranslation } from "react-i18next";
import { getIcon } from "../../../flow/canvas/iconMap";
import { isTaskNodeExecutionBlocked, TASK_NODE_LABEL_KEYS } from "../../constants";
import { TASK_NODE_TYPES, TASK_PALETTE_GROUPS } from "../../nodeRegistry";

export function TaskGraphPalette({
  onDragStart,
  excludedTypes,
}: {
  onDragStart: (nodeType: string, e: React.PointerEvent) => void;
  excludedTypes?: ReadonlySet<string>;
}) {
  const { t } = useTranslation("tasks");

  return (
    <div className="w-48 shrink-0 overflow-y-auto border-r border-line bg-surface p-3">
      <p className="mb-2 text-caption font-medium text-fg-muted">{t("graph.palette")}</p>
      {TASK_PALETTE_GROUPS.filter((group) =>
        group.types.some((type) => !excludedTypes?.has(type)),
      ).map((group) => (
        <div key={group.labelKey} className="mb-3">
          <p className="mb-1 text-micro uppercase tracking-wide text-fg-subtle">
            {t(group.labelKey)}
          </p>
          <div className="flex flex-col gap-1">
            {group.types
              .filter((type) => !excludedTypes?.has(type))
              .map((type) => {
                const def = TASK_NODE_TYPES[type];
                const Icon = getIcon(def?.icon);
                return (
                  <div
                    key={type}
                    onPointerDown={(e) => {
                      if (e.button !== 0) return;
                      e.preventDefault();
                      onDragStart(type, e);
                    }}
                    className="flex items-center gap-2 rounded-lg border border-line bg-surface-elevated
                             px-2.5 py-1.5 text-caption text-fg hover:border-task-accent-focus
                             hover:bg-surface-hover transition-colors text-left select-none
                             cursor-grab active:cursor-grabbing"
                  >
                    {Icon && <Icon size={14} className="shrink-0 text-fg-muted" />}
                    <span className="truncate">
                      {TASK_NODE_LABEL_KEYS[type] ? t(TASK_NODE_LABEL_KEYS[type]) : type}
                    </span>
                    {isTaskNodeExecutionBlocked(type) && (
                      <span className="ml-auto shrink-0 rounded bg-warning-soft px-1 py-0.5 text-micro text-warning">
                        {t("graph.mediaNodePending")}
                      </span>
                    )}
                  </div>
                );
              })}
          </div>
        </div>
      ))}
      <p className="mt-2 text-micro text-fg-subtle">{t("graph.deleteHint")}</p>
    </div>
  );
}
