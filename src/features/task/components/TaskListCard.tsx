/**
 * 任务列表卡片（展示组件只收 props，F3；文案走 `tasks` namespace）。
 *
 * 点卡片本体进入节点图画布；操作区全部为 icon 按钮（启停 / 运行 /
 * 运行记录 / 删除），不展示流程节点链。
 */
import { History, Pause, Play, Square, Timer, Trash2 } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { TASK_CARD_FRAME_CLASS } from "../constants";
import { runStatusMeta } from "../runStatusMeta";
import { scheduleText } from "../templates/scheduleText";
import type { TaskListItem, TaskRunIndexEntry, TaskSchedule } from "../types";

function scheduleSummary(
  t: (key: string, options?: Record<string, unknown>) => string,
  schedule: TaskSchedule | null,
  enabled: boolean,
): string {
  if (!schedule) return t("schedule.manual");
  const text = scheduleText(t, schedule.kind, schedule.expr);
  return enabled ? text : `${text} · ${t("schedule.paused")}`;
}

const ICON_BTN =
  "inline-flex items-center justify-center rounded-lg p-2 text-fg-secondary " +
  "transition-colors hover:bg-surface-hover hover:text-fg " +
  "disabled:cursor-not-allowed disabled:opacity-50";

export function TaskListCard({
  task,
  lastRun,
  running,
  selected,
  onOpen,
  onRun,
  onCancel,
  onToggleEnabled,
  onToggleRuns,
  onDelete,
}: {
  task: TaskListItem;
  lastRun: TaskRunIndexEntry | undefined;
  running: boolean;
  selected: boolean;
  onOpen: () => void;
  onRun: () => void;
  onCancel: () => void;
  onToggleEnabled: () => void;
  onToggleRuns: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation("tasks");
  const lastRunMeta = lastRun ? runStatusMeta(lastRun.status) : null;

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen();
        }
      }}
      className={`${TASK_CARD_FRAME_CLASS} cursor-pointer transition-colors hover:bg-surface-hover
                  focus:outline-none focus-visible:ring-2 focus-visible:ring-line-strong
                  ${selected ? "ring-2 ring-task-accent-focus" : ""}`}
    >
      <div className="space-y-3">
        <div className="flex items-start justify-between gap-3">
          <span className="min-w-0 truncate text-body font-medium text-fg-secondary">
            {task.name}
          </span>
          <span className="shrink-0 rounded-full bg-surface-active px-2 py-0.5 text-micro font-medium text-fg-subtle">
            {task.schedule ? t("trigger.schedule") : t("trigger.manual")}
          </span>
        </div>
        <div className="space-y-1.5 text-caption text-fg-muted">
          <div className="flex items-center gap-1.5">
            <Timer size={12} />
            <span>{scheduleSummary(t, task.schedule, task.enabled)}</span>
          </div>
          {lastRunMeta && lastRun ? (
            <div className={lastRunMeta.className}>
              {t(lastRunMeta.labelKey)} {new Date(lastRun.startedAt).toLocaleString()}
            </div>
          ) : (
            <div className="text-fg-subtle">{t("lastRun.none")}</div>
          )}
        </div>
      </div>

      <div
        className="mt-4 flex flex-wrap items-center justify-end gap-1"
        onClick={(event) => event.stopPropagation()}
      >
        {task.schedule && (
          <button
            type="button"
            onClick={onToggleEnabled}
            title={task.enabled ? t("toggle.disable") : t("toggle.enable")}
            aria-label={task.enabled ? t("toggle.disable") : t("toggle.enable")}
            className={`${ICON_BTN} mr-auto ${task.enabled ? "text-success" : "text-fg-muted"}`}
          >
            {task.enabled ? <Pause size={16} /> : <Play size={16} />}
          </button>
        )}
        {running ? (
          <button
            type="button"
            onClick={onCancel}
            title={t("action.cancel")}
            aria-label={t("action.cancel")}
            className={`${ICON_BTN} text-danger`}
          >
            <Square size={16} />
          </button>
        ) : (
          <button
            type="button"
            onClick={onRun}
            title={t("action.run")}
            aria-label={t("action.run")}
            className={ICON_BTN}
          >
            <Play size={16} />
          </button>
        )}
        <button
          type="button"
          onClick={onToggleRuns}
          title={t("runs.title")}
          aria-label={t("runs.title")}
          className={`${ICON_BTN} ${selected ? "bg-surface-active text-fg" : ""}`}
        >
          <History size={16} />
        </button>
        <button
          type="button"
          onClick={onDelete}
          title={t("action.delete")}
          aria-label={t("action.delete")}
          className={`${ICON_BTN} hover:bg-danger-soft hover:text-danger`}
        >
          <Trash2 size={16} />
        </button>
      </div>
    </div>
  );
}
