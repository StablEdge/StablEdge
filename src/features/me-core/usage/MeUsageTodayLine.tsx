import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { buildUsageYear, dateFromDayKey, latestUsageCurrency } from "./meUsageDays";
import { fallbackUsageCurrency, formatUsageTokens } from "./meUsageFormat";
import { MeUsageAmount } from "./MeUsageSummary";
import { useMeUsageYear } from "./useMeUsageYear";

/**
 * 用量框里的一行「今天 124K tokens ¥0.38」（P-048，借团队版个人信息框的名称位，自带 flex-1）。
 * 还没取到写「—」，取数失败写失败提示。放不下时 tokens 整数保留，金额那段省略。
 */
export function MeUsageTodayLine() {
  const { t, i18n } = useTranslation("shell");
  const locale = i18n.language;
  const usage = useMeUsageYear();
  const today = useMemo(() => {
    if (usage.status !== "ready") return null;
    const days = buildUsageYear(dateFromDayKey(usage.todayKey), usage.groups, usage.retentionDays);
    return {
      day: days[days.length - 1],
      currency: latestUsageCurrency(days) ?? fallbackUsageCurrency(locale),
    };
  }, [usage.status, usage.groups, usage.retentionDays, usage.todayKey, locale]);

  return (
    <span className="flex min-w-0 flex-1 items-baseline gap-1.5 overflow-hidden whitespace-nowrap">
      <span className="shrink-0 text-caption text-fg-subtle">{t("meUsage.today")}</span>
      {today ? (
        <>
          <span className="shrink-0 text-body font-medium tabular-nums text-fg">
            {t("meUsage.todayTokens", { value: formatUsageTokens(today.day.tokens, locale) })}
          </span>
          <MeUsageAmount
            day={today.day}
            fallbackCurrency={today.currency}
            compact
            className="min-w-0 truncate text-caption text-fg-muted"
          />
        </>
      ) : usage.status === "failed" ? (
        <span className="truncate text-caption text-fg-subtle">{t("meUsage.loadFailed")}</span>
      ) : (
        <span className="text-body text-fg-subtle">—</span>
      )}
    </span>
  );
}
