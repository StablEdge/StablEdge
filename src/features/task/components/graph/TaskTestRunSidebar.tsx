/**
 * 任务编辑器右侧「测试运行」侧栏（对齐 Dify Debug & Preview）：
 * 点顶栏「测试运行」后盖住卡片配置 / 任务设置，展示开始节点输入、
 * 步骤 / 日志 / 变量。关掉侧栏后恢复配置栏。
 *
 * 数据来自 `useTaskRunTraceStore`——由 `runTaskNow` 的轨迹收集器实时喂进来。
 */
import { useEffect, useMemo, useState } from "react";
import { Loader2, Play, X } from "../../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { StartFieldDef } from "../../../../types/workflow";
import { ExecutionLogList } from "../../../flow/components/ExecutionLogList";
import { useTaskRunTraceStore, type TaskRunPanelTab } from "../../observability/taskRunTraceStore";
import { initialStartInputValues, startFieldIsValid } from "../startInputs";
import { TaskStartInputsForm } from "../TaskStartInputsForm";
import { RunStepList } from "./RunStepList";
import { RunVariableList } from "./RunVariableList";

const TABS: { key: TaskRunPanelTab; labelKey: string }[] = [
  { key: "steps", labelKey: "runPanel.steps" },
  { key: "logs", labelKey: "runPanel.logs" },
  { key: "variables", labelKey: "runPanel.variables" },
];

export function TaskTestRunSidebar({
  fields,
  running,
  onStart,
  onSelectNode,
  onClose,
}: {
  fields: StartFieldDef[];
  running: boolean;
  onStart: (values: Record<string, unknown>) => void;
  onSelectNode?: (nodeId: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation("tasks");
  const tab = useTaskRunTraceStore((s) => s.tab);
  const setTab = useTaskRunTraceStore((s) => s.setTab);
  const steps = useTaskRunTraceStore((s) => s.steps);
  const logs = useTaskRunTraceStore((s) => s.logs);
  const [values, setValues] = useState(() => initialStartInputValues(fields));

  useEffect(() => {
    setValues(initialStartInputValues(fields));
  }, [fields]);

  const valid = useMemo(
    () => fields.every((field) => startFieldIsValid(field, values[field.id])),
    [fields, values],
  );

  return (
    <aside className="flex w-96 shrink-0 flex-col border-l border-line bg-surface">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-line px-3">
        {running ? (
          <Loader2 size={14} className="animate-spin text-info" />
        ) : (
          <Play size={14} className="text-fg-muted" />
        )}
        <p className="min-w-0 flex-1 truncate text-body font-medium text-fg">
          {t("testRun.title")}
        </p>
        <button
          type="button"
          onClick={onClose}
          className="rounded-md p-1 text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg"
          title={t("action.close")}
          aria-label={t("action.close")}
        >
          <X size={14} />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="border-b border-line px-3 py-3">
          {fields.length > 0 && (
            <>
              <p className="mb-2 text-caption font-medium text-fg-muted">{t("testRun.inputs")}</p>
              <TaskStartInputsForm
                fields={fields}
                values={values}
                onChange={(id, value) => setValues((current) => ({ ...current, [id]: value }))}
              />
            </>
          )}
          <button
            type="button"
            disabled={running || !valid}
            onClick={() => valid && onStart(values)}
            className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-lg bg-task-accent px-3 py-1.5 text-caption font-medium text-on-accent hover:bg-task-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
          >
            {running ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />}
            {running ? t("action.testRunning") : t("testRun.start")}
          </button>
        </div>

        <div className="flex items-center gap-3 border-b border-line px-3 py-2">
          {TABS.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key)}
              className={`text-caption transition-colors ${
                tab === item.key ? "font-medium text-info" : "text-fg-muted hover:text-fg-secondary"
              }`}
            >
              {t(item.labelKey)}
            </button>
          ))}
          <span className="flex-1" />
          <span className="text-micro text-fg-subtle">
            {t("runPanel.stepCount", { count: steps.length })}
          </span>
        </div>

        <div className="px-3 py-2">
          {tab === "steps" && <RunStepList steps={steps} onSelectNode={onSelectNode} />}
          {tab === "logs" && (
            <div className="text-caption">
              <ExecutionLogList logs={logs} emptyLabel={t("runPanel.noLogs")} />
            </div>
          )}
          {tab === "variables" && <RunVariableList steps={steps} />}
        </div>
      </div>
    </aside>
  );
}
