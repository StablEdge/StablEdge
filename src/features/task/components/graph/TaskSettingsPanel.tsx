/**
 * 画布右侧「任务设置」面板（无选中节点时显示，展示组件只收 props，F3）。
 *
 * 编辑任务级元信息：名称 / 描述 / 调度（不定时 · 按间隔 · 每天定点）
 * / 启停。字段语义与 `TaskMetaForm` 一一对应，校验在
 * `taskGraphStore.validateTaskMeta`（保存前单点）。
 */
import { useTranslation } from "react-i18next";
import type { ScheduleFormKind, TaskMetaForm } from "../../types";
import { INPUT_CLASS, LABEL_CLASS } from "../fieldStyles";
import { MonthlyScheduleFields } from "../../templates/MonthlyScheduleFields";
import {
  DEFAULT_MONTHLY_RULE,
  buildMonthlyExpr,
  isMonthlyExpr,
} from "../../templates/scheduleRule";

/** 设置面板下拉里的「每月」：wire 上仍是 daily + monthly: 前缀。 */
const MONTHLY_OPTION = "monthly";

export function TaskSettingsPanel({
  meta,
  onChange,
}: {
  meta: TaskMetaForm;
  onChange: (patch: Partial<TaskMetaForm>) => void;
}) {
  const { t } = useTranslation("tasks");
  const monthly = meta.scheduleKind === "daily" && isMonthlyExpr(meta.scheduleExpr);

  return (
    <div className="w-80 shrink-0 overflow-y-auto border-l border-line bg-surface p-4">
      <p className="mb-3 text-body font-medium text-fg">{t("graph.settings")}</p>
      <div className="flex flex-col gap-3">
        <div>
          <label className={LABEL_CLASS}>{t("form.name")}</label>
          <input
            value={meta.name}
            onChange={(e) => onChange({ name: e.target.value })}
            placeholder={t("form.namePlaceholder")}
            className={INPUT_CLASS}
          />
        </div>
        <div>
          <label className={LABEL_CLASS}>{t("form.description")}</label>
          <textarea
            value={meta.description}
            onChange={(e) => onChange({ description: e.target.value })}
            placeholder={t("form.descriptionPlaceholder")}
            rows={2}
            className={`${INPUT_CLASS} resize-y`}
          />
        </div>
        <div>
          <label className={LABEL_CLASS}>{t("form.schedule")}</label>
          <select
            value={monthly ? MONTHLY_OPTION : meta.scheduleKind}
            onChange={(e) =>
              onChange(
                e.target.value === MONTHLY_OPTION
                  ? { scheduleKind: "daily", scheduleExpr: buildMonthlyExpr(DEFAULT_MONTHLY_RULE) }
                  : { scheduleKind: e.target.value as ScheduleFormKind, scheduleExpr: "" },
              )
            }
            className={INPUT_CLASS}
          >
            <option value="none">{t("form.scheduleNone")}</option>
            <option value="interval">{t("form.scheduleInterval")}</option>
            <option value="daily">{t("form.scheduleDaily")}</option>
            <option value={MONTHLY_OPTION}>{t("form.scheduleMonthly")}</option>
          </select>
        </div>
        {monthly && (
          <MonthlyScheduleFields
            expr={meta.scheduleExpr}
            onChange={(scheduleExpr) => onChange({ scheduleExpr })}
          />
        )}
        {meta.scheduleKind === "interval" && (
          <div>
            <label className={LABEL_CLASS}>{t("form.intervalMinutes")}</label>
            <input
              type="number"
              min={1}
              value={meta.scheduleExpr}
              onChange={(e) => onChange({ scheduleExpr: e.target.value })}
              className={INPUT_CLASS}
            />
          </div>
        )}
        {meta.scheduleKind === "daily" && !monthly && (
          <div>
            <label className={LABEL_CLASS}>{t("form.dailyTime")}</label>
            <input
              type="time"
              value={meta.scheduleExpr}
              onChange={(e) => onChange({ scheduleExpr: e.target.value })}
              className={INPUT_CLASS}
            />
          </div>
        )}
        {meta.scheduleKind !== "none" && (
          <label className="flex items-center gap-2 text-caption text-fg">
            <input
              type="checkbox"
              checked={meta.enabled}
              onChange={(e) => onChange({ enabled: e.target.checked })}
            />
            {t("form.enabled")}
          </label>
        )}
      </div>
    </div>
  );
}
