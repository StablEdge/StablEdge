import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { formatUsageHitRate, formatUsageTokens } from "./meUsageFormat";
import { usageHitRate, type MeUsageMetrics } from "./meUsageMetrics";
import { isUnpricedOnly, useMeUsageModelLabels, type MeUsageModel } from "./meUsageModels";
import { MeUsageAmount } from "./MeUsageSummary";

export type MeUsageRange = "today" | "year" | "day";

const COLUMN = "whitespace-nowrap pl-4 text-right first:pl-0 first:text-left";
const CELL = `${COLUMN} py-2`;
/** 表头吸顶时用弹层同一个底色（`MODAL_SURFACE_CLASS` 是 bg-surface）。 */
const HEAD = "sticky top-0 bg-surface py-1.5 font-normal text-caption text-fg-subtle";

/** 「今天 / 近一年 / 12月10日」：点了热力图上某一天才有第三项。 */
export function MeUsageRangeTabs({
  value,
  dayLabel,
  onChange,
}: {
  value: MeUsageRange;
  dayLabel: string | null;
  onChange: (value: MeUsageRange) => void;
}) {
  const { t } = useTranslation("shell");
  const options: [MeUsageRange, string][] = [
    ["today", t("meUsage.today")],
    ["year", t("meUsage.year")],
  ];
  if (dayLabel) options.push(["day", dayLabel]);
  return (
    <div
      role="radiogroup"
      aria-label={t("meUsage.title")}
      className="inline-flex gap-0.5 rounded-lg bg-fg/[0.06] p-0.5"
      data-testid="me-usage-range"
    >
      {options.map(([key, label]) => (
        <button
          key={key}
          type="button"
          role="radio"
          aria-checked={key === value}
          onClick={() => onChange(key)}
          className={`rounded-md px-3 py-0.5 text-body transition-colors ${
            key === value ? "bg-surface-active text-fg" : "text-fg-muted hover:text-fg"
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function Row({
  name,
  metrics,
  total = false,
  fallbackCurrency,
}: {
  name: ReactNode;
  metrics: MeUsageMetrics;
  total?: boolean;
  fallbackCurrency: string;
}) {
  const { t, i18n } = useTranslation("shell");
  const locale = i18n.language;
  const rate = usageHitRate(metrics);
  const faint = (text: string) => <span className="font-normal text-fg-subtle">{text}</span>;
  const amount =
    metrics.calls === 0 && !total ? (
      faint("—")
    ) : isUnpricedOnly(metrics) ? (
      faint(t("meUsage.unpricedModel"))
    ) : (
      <MeUsageAmount day={metrics} fallbackCurrency={fallbackCurrency} className="" />
    );
  return (
    <tr
      className={`border-t border-line first:border-t-0 ${total ? "font-semibold text-fg" : "text-fg-secondary"}`}
      data-usage-row={total ? "total" : "model"}
    >
      <td className={CELL}>{name}</td>
      <td className={CELL}>{amount}</td>
      <td className={CELL}>{formatUsageTokens(metrics.input, locale)}</td>
      <td className={CELL}>{formatUsageTokens(metrics.output, locale)}</td>
      <td className={CELL}>{rate === null ? faint("—") : formatUsageHitRate(rate, locale)}</td>
      <td className={CELL}>
        {metrics.calls}
        {metrics.errors > 0 ? (
          <span className="ml-1.5">{faint(t("meUsage.failed", { n: metrics.errors }))}</span>
        ) : null}
      </td>
    </tr>
  );
}

/**
 * 用量表（Q-555）：第一行合计，下面每个模型一行（已按金额、tokens 排好）。
 * 删掉的模型名字后面标灰字「已删除」。超过约 10 行在表里滚动，表头不动。
 */
export function MeUsageTable({
  total,
  models,
  fallbackCurrency,
}: {
  total: MeUsageMetrics;
  models: readonly MeUsageModel[];
  fallbackCurrency: string;
}) {
  const { t } = useTranslation("shell");
  const labels = useMeUsageModelLabels()(models);
  const heads = ["colModel", "colAmount", "colInput", "colOutput", "colHitRate", "colCalls"];
  return (
    <div
      className="h-[22rem] overflow-y-auto pr-3 [scrollbar-gutter:stable]"
      data-testid="me-usage-table"
    >
      <table className="w-full border-collapse text-body tabular-nums">
        <thead>
          <tr className="border-b border-line">
            {heads.map((key) => (
              <th key={key} className={`${COLUMN} ${HEAD}`}>
                {t(`meUsage.${key}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <Row
            name={t("meUsage.total")}
            metrics={total}
            total
            fallbackCurrency={fallbackCurrency}
          />
          {models.map((model, index) => {
            const label = labels[index];
            const name = (
              <span title={model.purpose ? undefined : model.modelId}>
                {label.name}
                {label.hint ? <span className="ml-1.5 text-fg-subtle">{label.hint}</span> : null}
                {label.deleted ? (
                  <span className="ml-1.5 text-fg-subtle">{t("meUsage.deleted")}</span>
                ) : null}
              </span>
            );
            return (
              <Row
                key={model.modelId}
                name={name}
                metrics={model}
                fallbackCurrency={fallbackCurrency}
              />
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
