import {
  CalendarClock,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  ToggleLeft,
  ToggleRight,
} from "../../shared/ui/icons";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { KnowledgePlugin } from "../../entities/knowledge-plugin/model";
import { ACTION_BTN_CLASS } from "../../components/Skills/SkillCatalogCard";
import {
  listPluginSchedules,
  retryPluginSchedule,
  setPluginScheduleEnabled,
  setPluginSchedulePaused,
} from "./api";
import { CHIP_CLASS, permissionFailureContext } from "./pluginPanelShared";
import type { PluginScheduleStatus } from "../../generated/commands";
import { logger } from "../../platform/log";

export function PluginBackgroundTasks({
  plugin,
  disabled,
}: {
  plugin: KnowledgePlugin;
  disabled: boolean;
}) {
  const { t, i18n } = useTranslation("kb");
  const [tasks, setTasks] = useState<PluginScheduleStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [changing, setChanging] = useState<string | null>(null);
  const activeRef = useRef(true);
  const controlsDisabled = disabled || plugin.status !== "enabled";

  const refresh = useCallback(async () => {
    try {
      const next = await listPluginSchedules(plugin.pluginId);
      if (activeRef.current) {
        setTasks(next);
        setFailed(false);
      }
    } catch (reason) {
      logger.error("plugin background task status load failed", {
        pluginId: plugin.pluginId,
        ...permissionFailureContext(reason),
      });
      if (activeRef.current) setFailed(true);
    } finally {
      if (activeRef.current) setLoading(false);
    }
  }, [plugin.pluginId]);

  useEffect(() => {
    activeRef.current = true;
    setLoading(true);
    void refresh();
    return () => {
      activeRef.current = false;
    };
  }, [refresh]);

  const update = async (task: PluginScheduleStatus, action: "enable" | "pause" | "retry") => {
    setChanging(task.trigger_id);
    try {
      if (action === "enable") {
        await setPluginScheduleEnabled(plugin.pluginId, task.trigger_id, !task.enabled);
      } else if (action === "pause") {
        await setPluginSchedulePaused(plugin.pluginId, task.trigger_id, !task.paused);
      } else {
        await retryPluginSchedule(plugin.pluginId, task.trigger_id);
      }
      await refresh();
    } catch (reason) {
      logger.error("plugin background task update failed", {
        pluginId: plugin.pluginId,
        triggerId: task.trigger_id,
        action,
        ...permissionFailureContext(reason),
      });
      if (activeRef.current) setFailed(true);
    } finally {
      if (activeRef.current) setChanging(null);
    }
  };

  const formatTime = (value: number | null) =>
    value
      ? new Intl.DateTimeFormat(i18n.language, {
          dateStyle: "short",
          timeStyle: "medium",
        }).format(new Date(value * 1000))
      : t("plugins.tasks.notScheduled");

  return (
    <section className="space-y-2 rounded-lg border border-border-subtle p-3">
      <div className="flex items-center gap-2 text-caption font-medium text-fg">
        <CalendarClock size={14} />
        {t("plugins.tasks.title")}
      </div>
      <p className="text-micro text-fg-subtle">{t("plugins.tasks.hint")}</p>
      {plugin.status !== "enabled" && (
        <p className="rounded-md bg-warning-soft px-2 py-1.5 text-micro text-warning">
          {t("plugins.tasks.pluginDisabled")}
        </p>
      )}
      {loading ? (
        <Loader2 size={14} className="animate-spin text-fg-muted" />
      ) : failed && tasks.length === 0 ? (
        <p className="text-caption text-danger">{t("plugins.tasks.loadError")}</p>
      ) : (
        <div className="space-y-2">
          {tasks.map((task) => {
            const pending = changing === task.trigger_id;
            const stateLabel = !task.enabled
              ? t("plugins.tasks.status.disabled")
              : task.paused
                ? t("plugins.tasks.status.paused")
                : task.last_error_code
                  ? t("plugins.tasks.status.failed")
                  : t("plugins.tasks.status.enabled");
            const stateClass = !task.enabled
              ? "bg-surface-active text-fg-subtle"
              : task.paused
                ? "bg-warning-soft text-warning"
                : task.last_error_code
                  ? "bg-danger-soft text-danger"
                  : "bg-success-soft text-success";
            const kindLabel =
              task.kind === "interval"
                ? t("plugins.tasks.kind.interval")
                : task.kind === "startup"
                  ? t("plugins.tasks.kind.startup")
                  : t("plugins.tasks.kind.resume");
            return (
              <article
                key={task.trigger_id}
                className="space-y-2 rounded-md border border-line bg-surface px-2.5 py-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-caption font-medium text-fg">{task.operation}</p>
                    <p className="truncate font-mono text-micro text-fg-subtle">
                      {task.trigger_id} · {task.worker_id}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <span className={CHIP_CLASS}>{kindLabel}</span>
                    <span className={`rounded px-1.5 py-0.5 text-micro font-medium ${stateClass}`}>
                      {stateLabel}
                    </span>
                  </div>
                </div>
                <dl className="grid grid-cols-1 gap-x-3 gap-y-0.5 text-micro text-fg-subtle sm:grid-cols-2">
                  <div className="flex justify-between gap-2">
                    <dt>{t("plugins.tasks.nextRun")}</dt>
                    <dd className="text-right text-fg-muted">{formatTime(task.next_run_at)}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt>{t("plugins.tasks.lastRun")}</dt>
                    <dd className="text-right text-fg-muted">{formatTime(task.last_run_at)}</dd>
                  </div>
                  {task.interval_seconds && (
                    <div className="flex justify-between gap-2">
                      <dt>{t("plugins.tasks.interval")}</dt>
                      <dd className="text-right text-fg-muted">
                        {t("plugins.tasks.intervalSeconds", { count: task.interval_seconds })}
                      </dd>
                    </div>
                  )}
                  {task.backoff_until && (
                    <div className="flex justify-between gap-2">
                      <dt>{t("plugins.tasks.retryAfter")}</dt>
                      <dd className="text-right text-fg-muted">{formatTime(task.backoff_until)}</dd>
                    </div>
                  )}
                </dl>
                {task.last_error_code && (
                  <p className="break-all rounded bg-danger-soft px-2 py-1 text-micro text-danger">
                    {t("plugins.tasks.lastError")}{" "}
                    <span className="font-mono">{task.last_error_code}</span>
                    {task.failure_count > 0 &&
                      ` · ${t("plugins.tasks.failureCount", { count: task.failure_count })}`}
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className={ACTION_BTN_CLASS}
                    disabled={controlsDisabled || changing !== null}
                    onClick={() => void update(task, "enable")}
                  >
                    {pending ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : task.enabled ? (
                      <ToggleRight size={14} />
                    ) : (
                      <ToggleLeft size={14} />
                    )}
                    {task.enabled ? t("plugins.tasks.disable") : t("plugins.tasks.enable")}
                  </button>
                  {task.enabled && (
                    <button
                      type="button"
                      className={ACTION_BTN_CLASS}
                      disabled={controlsDisabled || changing !== null}
                      onClick={() => void update(task, "pause")}
                    >
                      {task.paused ? <Play size={14} /> : <Pause size={14} />}
                      {task.paused ? t("plugins.tasks.resume") : t("plugins.tasks.pause")}
                    </button>
                  )}
                  {task.enabled && !task.paused && task.last_error_code && (
                    <button
                      type="button"
                      className={ACTION_BTN_CLASS}
                      disabled={controlsDisabled || changing !== null}
                      onClick={() => void update(task, "retry")}
                    >
                      <RefreshCw size={14} />
                      {t("plugins.tasks.retryNow")}
                    </button>
                  )}
                </div>
              </article>
            );
          })}
          {failed && <p className="text-caption text-danger">{t("plugins.tasks.updateError")}</p>}
        </div>
      )}
    </section>
  );
}
