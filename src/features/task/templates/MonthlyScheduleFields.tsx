/**
 * 每月定点调度的三个字段（几号 / 提前天数 / 时间），读写 `monthly:` 前缀 expr。
 *
 * 任务设置面板对带前缀的 daily 任务渲染它，避免把每月任务当成「每天 HH:mm」编辑坏。
 */
import { useTranslation } from "react-i18next";
import { INPUT_CLASS, LABEL_CLASS } from "../components/fieldStyles";
import { MONTHLY_MAX_DAY, MONTHLY_MAX_LEAD_DAYS } from "./constants";
import {
  DEFAULT_MONTHLY_RULE,
  buildMonthlyExpr,
  formatHhmm,
  parseMonthlyExpr,
  type MonthlyRule,
} from "./scheduleRule";

export function MonthlyScheduleFields({
  expr,
  onChange,
}: {
  expr: string;
  onChange: (expr: string) => void;
}) {
  const { t } = useTranslation("tasks");
  const rule = parseMonthlyExpr(expr) ?? DEFAULT_MONTHLY_RULE;
  const update = (patch: Partial<MonthlyRule>) => {
    const next = { ...rule, ...patch };
    if (Number.isInteger(next.day) && Number.isInteger(next.leadDays)) {
      onChange(buildMonthlyExpr(next));
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div>
        <label className={LABEL_CLASS}>{t("template.param.monthDay")}</label>
        <input
          type="number"
          min={1}
          max={MONTHLY_MAX_DAY}
          value={rule.day}
          onChange={(e) => update({ day: Number(e.target.value) })}
          className={INPUT_CLASS}
        />
      </div>
      <div>
        <label className={LABEL_CLASS}>{t("template.param.leadDays")}</label>
        <input
          type="number"
          min={0}
          max={MONTHLY_MAX_LEAD_DAYS}
          value={rule.leadDays}
          onChange={(e) => update({ leadDays: Number(e.target.value) })}
          className={INPUT_CLASS}
        />
      </div>
      <div>
        <label className={LABEL_CLASS}>{t("template.param.remindTime")}</label>
        <input
          type="time"
          value={formatHhmm(rule.hour, rule.minute)}
          onChange={(e) => {
            const [hour, minute] = e.target.value.split(":").map(Number);
            if (Number.isInteger(hour) && Number.isInteger(minute)) update({ hour, minute });
          }}
          className={INPUT_CLASS}
        />
      </div>
    </div>
  );
}
