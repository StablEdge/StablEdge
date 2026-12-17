import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import type { MeUsageDay } from "./meUsageDays";
import { usageAmountParts, usageAmountPartsCompact } from "./meUsageFormat";

/**
 * 金额：几种币种用灰色「+」连起来；没有定价金额时按零调用的币种规则写 0（如 ¥0）。
 * 当天有未定价的调用时前面加「未定价 +」，全部未定价时只写「未定价」。
 * `compact`（收起的用量框）：未定价只在金额末尾加「+」，全部未定价时不写金额。
 */
export function MeUsageAmount({
  day,
  fallbackCurrency,
  className,
  compact = false,
}: {
  day: Pick<MeUsageDay, "amounts"> & { unpriced?: number };
  fallbackCurrency: string;
  className: string;
  compact?: boolean;
}) {
  const { t, i18n } = useTranslation("shell");
  const parts = compact
    ? usageAmountPartsCompact(day, fallbackCurrency, i18n.language)
    : usageAmountParts(day, fallbackCurrency, i18n.language, t("meUsage.unpricedModel"));
  if (parts.length === 0) return null;
  return (
    <span className={`tabular-nums ${className}`}>
      {parts.map((part, index) => (
        <Fragment key={`${index}-${part}`}>
          {index > 0 ? <span className="px-1 font-normal text-fg-subtle">+</span> : null}
          {part}
        </Fragment>
      ))}
    </span>
  );
}

/** 「今天 $0」：标签小号灰字，和金额同一行；还没取到时写「—」，取数失败时写失败提示。 */
export function MeUsageToday({
  day,
  failed = false,
  fallbackCurrency,
  amountClassName,
}: {
  day: MeUsageDay | null;
  failed?: boolean;
  fallbackCurrency: string;
  amountClassName: string;
}) {
  const { t } = useTranslation("shell");
  return (
    <div className="flex shrink-0 items-baseline gap-2">
      <span className="text-caption text-fg-subtle">{t("meUsage.today")}</span>
      {day ? (
        <MeUsageAmount day={day} fallbackCurrency={fallbackCurrency} className={amountClassName} />
      ) : failed ? (
        <span className="truncate text-caption text-fg-subtle">{t("meUsage.loadFailed")}</span>
      ) : (
        <span className={`${amountClassName} text-fg-subtle`}>—</span>
      )}
    </div>
  );
}
