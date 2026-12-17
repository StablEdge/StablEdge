import { Bot, ChevronLeft, LayoutGrid, Loader2, Play } from "../../../../shared/ui/icons";
import { useTranslation } from "react-i18next";

import type { TaskGraphEditorSession } from "../../taskGraphStore";
import {
  GRAPH_TOOLBAR_BUTTON_CLASS,
  GRAPH_TOOLBAR_BUTTON_IDLE_CLASS,
  GRAPH_TOOLBAR_BUTTON_ON_CLASS,
  GRAPH_TOOLBAR_CANCEL_CLASS,
  GRAPH_TOOLBAR_FOCUS_CLASS,
} from "./graphChromeConstants";

const IDLE_BUTTON_CLASS = `${GRAPH_TOOLBAR_BUTTON_CLASS} ${GRAPH_TOOLBAR_BUTTON_IDLE_CLASS}`;

interface TaskGraphEditorToolbarProps {
  meta: TaskGraphEditorSession["meta"];
  saving: boolean;
  running: boolean;
  nodeCount: number;
  /** 「AI 搭建」面板开着（停靠或浮动）：按钮显示打开态。 */
  builderOpen: boolean;
  parentLabel: string | null;
  onMetaChange: (patch: Partial<TaskGraphEditorSession["meta"]>) => void;
  onExitSubgraph: () => void;
  onRequestRun: () => void;
  onAutoLayout: () => void;
  onToggleBuilder: () => void;
  onSave: () => void;
  onClose: () => void;
}

export function TaskGraphEditorToolbar({
  meta,
  saving,
  running,
  nodeCount,
  builderOpen,
  parentLabel,
  onMetaChange,
  onExitSubgraph,
  onRequestRun,
  onAutoLayout,
  onToggleBuilder,
  onSave,
  onClose,
}: TaskGraphEditorToolbarProps) {
  const { t } = useTranslation("tasks");
  return (
    <div className="flex items-center justify-between border-b border-line px-4 py-2.5 shrink-0">
      <div className="flex min-w-0 items-center gap-2">
        {parentLabel && (
          <button
            type="button"
            onClick={onExitSubgraph}
            className="rounded-md p-1 text-fg-muted hover:bg-surface-hover"
            title={t("graph.backTaskGraph")}
          >
            <ChevronLeft size={16} />
          </button>
        )}
        <input
          value={meta.name}
          onChange={(event) => onMetaChange({ name: event.target.value })}
          placeholder={t("form.namePlaceholder")}
          className="w-64 rounded-lg border border-transparent bg-transparent px-2 py-1
                     text-body font-medium text-fg outline-none transition-colors
                     hover:border-line focus:border-task-accent-focus"
        />
        <span className="shrink-0 text-caption text-fg-subtle">{t("graph.title")}</span>
        {parentLabel && (
          <span className="truncate text-caption text-fg-muted">/ {parentLabel}</span>
        )}
      </div>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onRequestRun}
          disabled={saving || running}
          className={IDLE_BUTTON_CLASS}
        >
          {running ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />}
          {running ? t("action.testRunning") : t("action.testRun")}
        </button>
        <button
          type="button"
          onClick={onAutoLayout}
          disabled={nodeCount === 0}
          className={IDLE_BUTTON_CLASS}
          title={t("graph.autoLayout")}
        >
          <LayoutGrid size={13} />
          {t("graph.relayout")}
        </button>
        <button
          type="button"
          onClick={onToggleBuilder}
          aria-pressed={builderOpen}
          data-testid="graph-builder-toggle"
          className={`${GRAPH_TOOLBAR_BUTTON_CLASS} ${
            builderOpen ? GRAPH_TOOLBAR_BUTTON_ON_CLASS : GRAPH_TOOLBAR_BUTTON_IDLE_CLASS
          }`}
        >
          <Bot size={13} />
          {t("builder.open")}
        </button>
        <button
          type="button"
          onClick={onSave}
          disabled={saving || parentLabel !== null}
          // 「保存」用任务强调色（--task-accent，与 brand 分开）。
          className={`flex items-center gap-1.5 rounded-lg bg-task-accent px-3.5 py-1.5 text-caption
                     font-medium text-on-accent hover:bg-task-accent-hover transition-colors
                     disabled:opacity-50 disabled:cursor-not-allowed ${GRAPH_TOOLBAR_FOCUS_CLASS}`}
        >
          {saving && <Loader2 size={13} className="animate-spin" />}
          {saving ? t("action.saving") : t("action.save")}
        </button>
        <button type="button" onClick={onClose} className={GRAPH_TOOLBAR_CANCEL_CLASS}>
          {t("action.cancel")}
        </button>
      </div>
    </div>
  );
}
