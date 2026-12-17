import { useState, type ReactNode } from "react";
import type { AccountAffiliation, AccountQuota } from "../../entities/auth";
import type { QuotaModelUsage } from "../../entities/quota/desktopEntitlement";
import { DropdownShell } from "../../shared/ui/overlay/DropdownShell";
import {
  formatQuotaAmount,
  isNegativeQuotaAmount,
  isQuotaAmountGreater,
  maxQuotaAmount,
  quotaAmountPercent,
  quotaBarSharePercent,
  quotaAmountsPercent,
  sumQuotaAmounts,
} from "../../entities/quota/quotaDisplay";
import { ACCOUNT_MENU_MODEL_LIST_FADE, ACCOUNT_MENU_MODEL_LIST_MAX_HEIGHT } from "./constants";
import { ModelUsageList } from "./ModelUsageList";
import { interpolateLabel, modelSegmentClass } from "./modelUsageFormat";
import { ScrollFadeArea } from "./ScrollFadeArea";

export interface AccountSummarySectionProps {
  quota: AccountQuota;
  affiliation: AccountAffiliation;
  labels: {
    quotaTitle: string;
    quotaLoading: string;
    quotaUnavailable: string;
    quotaUnlimited: string;
    quotaUnit: string;
    quotaMonthly: string;
    quotaPercent: string;
    quotaTokens: string;
    quotaNoModels: string;
    affiliationTitle: string;
    department: string;
  };
  formatTokens?: (count: number) => string;
  quotaRefresh?: ReactNode;
  quotaApply?: ReactNode;
  /** 排在归属之后、同在可滚动区里的内容（宿主 / 插件扩展项）。 */
  children?: ReactNode;
}

function formatQuotaValue(
  quota: Extract<AccountQuota, { status: "available" }>,
  labels: AccountSummarySectionProps["labels"],
): string {
  const unit = quota.unit?.trim() || labels.quotaUnit;
  if (quota.unlimited) {
    const consumed = consumedAmount(quota.byModel ?? [], quota.used);
    if (!consumed) return labels.quotaUnlimited;
    return `${labels.quotaUnlimited} · ${labels.quotaMonthly} ${formatQuotaAmount(consumed)} ${unit}`.trim();
  }
  if (quota.total !== undefined) {
    return `${formatQuotaAmount(quota.remaining)} / ${formatQuotaAmount(quota.total)} ${unit}`.trim();
  }
  const remaining = formatQuotaAmount(quota.remaining);
  return unit ? `${remaining} ${unit}` : remaining;
}

function affiliationPrimary(affiliation: AccountAffiliation): string | null {
  if (affiliation.kind !== "enterprise") return null;
  const company = affiliation.companyName?.trim();
  return company || null;
}

function consumedAmount(models: QuotaModelUsage[], used?: string): string | null {
  if (models.length > 0) return sumQuotaAmounts(models.map((item) => item.amount));
  return used ?? null;
}

function MonthlyUsageBar({
  budget,
  used,
  models,
  labels,
  formatTokens,
}: {
  budget: string;
  used?: string;
  models: QuotaModelUsage[];
  labels: AccountSummarySectionProps["labels"];
  formatTokens: (count: number) => string;
}) {
  const [hover, setHover] = useState(false);
  const consumed = consumedAmount(models, used);
  const scale = consumed ? maxQuotaAmount(consumed, budget) : budget;
  const overallPercent =
    models.length > 0
      ? quotaAmountsPercent(
          models.map((item) => item.amount),
          budget,
        )
      : used
        ? quotaAmountPercent(used, budget)
        : 0;
  if (overallPercent === null || !scale) return null;
  const overspent = Boolean(consumed && isQuotaAmountGreater(consumed, budget));
  const budgetMark = overspent ? quotaAmountPercent(budget, scale) : null;
  const filled = Math.min(100, Math.max(0, overallPercent));

  return (
    <DropdownShell
      open={hover}
      onOpenChange={setHover}
      placement="bottom-start"
      offset={4}
      role="tooltip"
      matchTriggerWidth
      // 账户菜单面板是 z-50；详情跟它同挂 body，必须更高，否则会被归属/设置行盖住。
      className="z-[60] max-h-40 max-w-full overflow-y-auto rounded-md border border-line bg-surface p-2 shadow-lg"
      trigger={({ ref, getReferenceProps }) => (
        <div
          {...getReferenceProps()}
          ref={ref}
          className="mt-1 min-w-0"
          data-testid="quota-usage-bar"
          onPointerEnter={() => setHover(true)}
          onPointerLeave={() => setHover(false)}
        >
          <div
            className="relative h-2 min-w-0 cursor-help overflow-hidden rounded-full bg-surface-muted"
            role="meter"
            aria-label={labels.quotaMonthly}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={filled}
            aria-expanded={hover}
          >
            <div className="absolute inset-0 flex overflow-hidden rounded-full">
              {models.length > 0
                ? models.map((item, index) => {
                    const width = quotaBarSharePercent(item.amount, scale);
                    if (width <= 0) return null;
                    return (
                      <div
                        key={item.modelKey}
                        data-testid="quota-usage-segment"
                        className={`h-full shrink-0 ${modelSegmentClass(index)}`}
                        style={{ width: `${width}%` }}
                      />
                    );
                  })
                : consumed
                  ? (() => {
                      const width = quotaBarSharePercent(consumed, scale);
                      return width > 0 ? (
                        <div
                          data-testid="quota-usage-segment"
                          className="h-full shrink-0 bg-brand-500"
                          style={{ width: `${width}%` }}
                        />
                      ) : null;
                    })()
                  : null}
            </div>
            {budgetMark !== null ? (
              <div
                data-testid="quota-budget-mark"
                className="pointer-events-none absolute inset-y-0 bg-fg/20"
                style={{ left: `${budgetMark}%`, right: 0 }}
              />
            ) : null}
          </div>
        </div>
      )}
    >
      <div className="mb-1.5 text-caption text-fg-muted">{labels.quotaMonthly}</div>
      <ModelUsageList budget={budget} models={models} labels={labels} formatTokens={formatTokens} />
    </DropdownShell>
  );
}

/** 额度 + 归属信息区（纯 props，不订阅 store）。 */
export function AccountSummarySection({
  quota,
  affiliation,
  labels,
  formatTokens = (count) => String(count),
  quotaRefresh,
  quotaApply,
  children,
}: AccountSummarySectionProps) {
  const quotaValue =
    quota.status === "loading"
      ? labels.quotaLoading
      : quota.status === "unavailable"
        ? labels.quotaUnavailable
        : formatQuotaValue(quota, labels);
  const quotaNegative =
    quota.status === "available" && !quota.unlimited && isNegativeQuotaAmount(quota.remaining);
  const budget = quota.status === "available" && typeof quota.total === "string" ? quota.total : "";
  const used =
    quota.status === "available" && typeof quota.used === "string" ? quota.used : undefined;
  const models = quota.status === "available" ? (quota.byModel ?? []) : [];
  const overallPercent =
    quota.status === "available" && !quota.unlimited && budget
      ? models.length > 0
        ? quotaAmountsPercent(
            models.map((item) => item.amount),
            budget,
          )
        : used
          ? quotaAmountPercent(used, budget)
          : null
      : null;
  const showUsageBar =
    quota.status === "available" &&
    !quota.unlimited &&
    Boolean(budget) &&
    (models.length > 0 || Boolean(used));
  const showUnlimitedModelUsage =
    quota.status === "available" && Boolean(quota.unlimited) && models.length > 0;

  const companyName = affiliationPrimary(affiliation);
  const department =
    affiliation.kind === "enterprise" ? affiliation.departmentName?.trim() : undefined;

  const hasDetails = showUnlimitedModelUsage || Boolean(companyName);

  // 竖向三段里的前两段：额度总览固定在顶部；分模型用量、归属和扩展项放进可滚动区，
  // 面板被窗口高度压矮时只压缩这一段，底部「设置 / 退出登录」始终可见。
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col border-b border-line">
      <div className="shrink-0 px-3 py-2" data-testid="account-menu-header">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1">
            <div className="text-caption text-fg-muted">{labels.quotaTitle}</div>
            {quotaRefresh}
          </div>
          {quotaApply}
        </div>
        <div className="mt-0.5 flex items-baseline justify-between gap-2">
          <div className={`min-w-0 text-body ${quotaNegative ? "text-danger" : "text-fg"}`}>
            {quotaValue}
          </div>
          {overallPercent !== null ? (
            <span className="shrink-0 text-caption tabular-nums text-fg-muted">
              {interpolateLabel(labels.quotaPercent, { percent: String(overallPercent) })}
            </span>
          ) : null}
        </div>
        {showUsageBar ? (
          <MonthlyUsageBar
            budget={budget}
            used={used}
            models={models}
            labels={labels}
            formatTokens={formatTokens}
          />
        ) : null}
      </div>
      <ScrollFadeArea className="min-h-0 flex-1" testId="account-menu-scroll">
        {hasDetails ? (
          <div className="space-y-2 px-3 pb-2">
            {showUnlimitedModelUsage ? (
              <div data-testid="quota-unlimited-usage">
                <div className="mb-1.5 text-caption text-fg-muted">{labels.quotaMonthly}</div>
                <ScrollFadeArea
                  maxHeight={ACCOUNT_MENU_MODEL_LIST_MAX_HEIGHT}
                  fadeSize={ACCOUNT_MENU_MODEL_LIST_FADE}
                  testId="quota-model-list"
                >
                  <ModelUsageList
                    budget=""
                    models={models}
                    labels={labels}
                    formatTokens={formatTokens}
                  />
                </ScrollFadeArea>
              </div>
            ) : null}
            {companyName ? (
              <div>
                <div className="text-caption text-fg-muted">{labels.affiliationTitle}</div>
                <div className="mt-0.5 text-body text-fg">{companyName}</div>
                {department ? (
                  <div className="mt-1 text-caption text-fg-muted">
                    {labels.department}: {department}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
        {children}
      </ScrollFadeArea>
    </div>
  );
}
