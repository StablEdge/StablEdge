/**
 * 调度的人读文案（列表卡片 / 对话草稿卡 / 设置面板共用）。
 *
 * daily expr 带 `monthly:` 前缀时显示「每月 X 号，提前 N 天」，不能显示成「每天」。
 */
import { formatHhmm, parseMonthlyExpr } from "./scheduleRule";

type Translate = (key: string, options?: Record<string, unknown>) => string;

export function scheduleText(
  t: Translate,
  kind: "none" | "interval" | "daily" | null,
  expr: string,
): string {
  if (kind === "interval") return t("schedule.interval", { minutes: expr });
  if (kind === "daily") {
    const monthly = parseMonthlyExpr(expr);
    if (monthly) {
      const time = formatHhmm(monthly.hour, monthly.minute);
      return monthly.leadDays > 0
        ? t("schedule.monthlyLead", { day: monthly.day, lead: monthly.leadDays, time })
        : t("schedule.monthly", { day: monthly.day, time });
    }
    return t("schedule.daily", { time: expr });
  }
  return t("schedule.manual");
}
