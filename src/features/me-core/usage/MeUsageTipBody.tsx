import { useTranslation } from "react-i18next";
import type { MeUsageDay } from "./meUsageDays";
import { formatUsageHitRate, formatUsageTokens, usageDateText } from "./meUsageFormat";
import { hasUsageCalls, usageHitRate } from "./meUsageMetrics";
import { MeUsageAmount } from "./MeUsageSummary";

/**
 * 悬停提示（Q-555，用户 12-15 定）：日期、金额，下面一行横排「调用、输入、输出、命中率」，只写当天合计；
 * 要看每个模型就点那一天，看弹层里的表。没有调用的日子只写日期。
 */
export function MeUsageTipBody({
  day,
  fallbackCurrency,
}: {
  day: MeUsageDay;
  fallbackCurrency: string;
}) {
  const { t, i18n } = useTranslation("shell");
  const locale = i18n.language;
  const rate = usageHitRate(day);
  const stats: [string, string][] = [
    [t("meUsage.colCalls"), String(day.calls)],
    [t("meUsage.colInput"), formatUsageTokens(day.input, locale)],
    [t("meUsage.colOutput"), formatUsageTokens(day.output, locale)],
    [t("meUsage.hitRateShort"), rate === null ? "—" : formatUsageHitRate(rate, locale)],
  ];
  return (
    <div
      role="tooltip"
      className="flex min-w-44 flex-col gap-1 whitespace-nowrap rounded-lg bg-surface-overlay px-4 py-3 shadow-tooltip"
      data-testid="me-usage-tip"
    >
      <div className="text-caption text-fg-subtle">{usageDateText(day.date, locale)}</div>
      {hasUsageCalls(day) ? (
        <>
          <MeUsageAmount
            day={day}
            fallbackCurrency={fallbackCurrency}
            className="text-subtitle font-semibold text-fg"
          />
          <div className="flex gap-3 text-caption text-fg-subtle" data-testid="me-usage-tip-stats">
            {stats.map(([label, value]) => (
              <span key={label} className="tabular-nums">
                {label} <span className="text-fg">{value}</span>
              </span>
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}
