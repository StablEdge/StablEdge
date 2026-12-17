import type { QuotaModelUsage } from "../../entities/quota/desktopEntitlement";
import { formatQuotaAmount, quotaAmountPercent } from "../../entities/quota/quotaDisplay";
import { interpolateLabel, modelSegmentClass } from "./modelUsageFormat";

export interface ModelUsageLabels {
  quotaPercent: string;
  quotaTokens: string;
  quotaNoModels: string;
}

export interface ModelUsageListProps {
  budget: string;
  models: QuotaModelUsage[];
  labels: ModelUsageLabels;
  formatTokens: (count: number) => string;
}

/** 「当月用量」按模型逐行列出：模型名、占比 · 金额、token 数。 */
export function ModelUsageList({ budget, models, labels, formatTokens }: ModelUsageListProps) {
  if (models.length === 0) {
    return <div className="text-caption text-fg-muted">{labels.quotaNoModels}</div>;
  }
  return (
    <ul className="space-y-1.5">
      {models.map((item, index) => {
        const percent = quotaAmountPercent(item.amount, budget);
        return (
          <li key={item.modelKey} className="min-w-0">
            {/* 不用 items-baseline：圆点没有文字基线，按边框合成基线会把这一行撑高约 2px，
                行高就和限高公式（caption 行高 + micro 行高）对不上。两侧字号相同，居中即对齐。 */}
            <div className="flex items-center justify-between gap-2 text-caption text-fg">
              <span className="flex min-w-0 items-center gap-1.5">
                <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${modelSegmentClass(index)}`} />
                <span className="min-w-0 truncate">{item.modelName}</span>
              </span>
              <span className="shrink-0 tabular-nums text-fg-muted">
                {percent === null
                  ? formatQuotaAmount(item.amount)
                  : `${interpolateLabel(labels.quotaPercent, { percent: String(percent) })} · ${formatQuotaAmount(item.amount)}`}
              </span>
            </div>
            <div className="tabular-nums text-micro text-fg-subtle">
              {interpolateLabel(labels.quotaTokens, { count: formatTokens(item.totalTokens) })}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
