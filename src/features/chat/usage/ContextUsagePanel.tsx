import { useTranslation } from "react-i18next";
import { Shrink } from "../../../shared/ui/icons";
import { formatNumber, getLocale } from "../../../i18n";
import type { ContextUsageView, RoleUsageRow, UsageTone } from "./useContextUsage";

const TONE_TEXT: Record<UsageTone, string> = {
  normal: "text-fg",
  warn: "text-warning",
  danger: "text-danger",
};

const TONE_BAR: Record<UsageTone, string> = {
  normal: "bg-brand",
  warn: "bg-warning",
  danger: "bg-danger",
};

/** 已知角色给出可读名；其余（插件、harness_* 等）原样显示。 */
const ROLE_LABEL_KEY: Record<string, string> = {
  agent: "usage.role.agent",
  "agent/executor": "usage.role.executor",
  compact: "usage.role.compact",
  subagent: "usage.role.subagent",
};

const PERCENT = 100;

export type CompactAvailability = "ready" | "streaming" | "background" | "nothing";

/** 压缩按钮下方的说明文案。 */
const COMPACT_HINT_KEY: Record<CompactAvailability, string> = {
  ready: "usage.compactHint",
  streaming: "usage.compactStreaming",
  background: "usage.compactBackground",
  nothing: "usage.compactNothing",
};

interface ContextUsagePanelProps {
  view: ContextUsageView;
  compact: CompactAvailability;
  onCompact: () => void;
}

function RoleTable({ rows }: { rows: RoleUsageRow[] }) {
  const { t } = useTranslation("chat");
  const locale = getLocale();
  if (rows.length === 0) return null;
  return (
    <div className="mt-1.5 grid grid-cols-[1fr_auto_auto] gap-x-3 gap-y-0.5 tabular-nums">
      <span className="text-fg-subtle">{t("usage.col.source")}</span>
      <span className="text-right text-fg-subtle">{t("usage.col.current")}</span>
      <span className="text-right text-fg-subtle">{t("usage.col.total")}</span>
      {rows.map((row) => (
        <div key={row.role} className="contents">
          <span className="truncate text-fg-secondary" title={row.role}>
            {ROLE_LABEL_KEY[row.role] ? t(ROLE_LABEL_KEY[row.role]) : row.role}
          </span>
          <span className="text-right text-fg-secondary">
            {formatNumber(row.contextTokens, locale)}
          </span>
          <span className="text-right text-fg-secondary">
            {formatNumber(row.cumulativeTokens, locale)}
          </span>
        </div>
      ))}
    </div>
  );
}

function StatRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="shrink-0 text-fg-muted">{label}</span>
      <span className="min-w-0 truncate text-right tabular-nums text-fg" title={value}>
        {value}
      </span>
    </div>
  );
}

/**
 * 上下文用量详情：顶部是占用（大号百分比 + 进度条 + 绝对值），中间是本分段的累计、
 * 分角色明细与模型，底部是主动压缩入口。分区用细线隔开，次要信息降一档颜色但保持可读。
 */
export function ContextUsagePanel({ view, compact, onCompact }: ContextUsagePanelProps) {
  const { t } = useTranslation("chat");
  const locale = getLocale();
  const tokensLabel = t("usage.tokens");

  return (
    <div className="w-72 max-w-full text-caption text-fg" data-testid="context-usage-panel">
      <div className="flex items-baseline justify-between">
        <span className="font-medium text-fg-secondary">{t("usage.contextTooltip")}</span>
        <span className={`text-subtitle font-semibold tabular-nums ${TONE_TEXT[view.tone]}`}>
          {view.percent}%
        </span>
      </div>
      <div className="relative mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-active">
        <div
          className={`h-full rounded-full ${TONE_BAR[view.tone]}`}
          style={{ width: `${view.percent}%` }}
        />
        {[view.thresholds.soft, view.thresholds.hard].map((ratio) => (
          <span
            key={ratio}
            data-testid="usage-bar-tick"
            className="absolute inset-y-0 w-px bg-fg-muted"
            style={{ left: `${ratio * PERCENT}%` }}
          />
        ))}
      </div>
      <div className="mt-1.5 tabular-nums text-fg-muted">
        {t("usage.ratioPlain", {
          used: formatNumber(view.contextTokens, locale),
          total: formatNumber(view.contextWindow, locale),
          tokensLabel,
        })}
      </div>
      <div className="mt-0.5 text-fg-subtle" data-testid="usage-thresholds">
        {t("usage.thresholds", {
          soft: Math.round(view.thresholds.soft * PERCENT),
          hard: Math.round(view.thresholds.hard * PERCENT),
        })}
      </div>

      <div className="mt-3 border-t border-line pt-2.5">
        <div className="mb-1.5 font-medium text-fg-secondary">{t("usage.currentSegment")}</div>
        <div className="space-y-1">
          <StatRow
            label={t("usage.windowTotal")}
            value={`${formatNumber(view.cumulativeTokens, locale)} ${tokensLabel}`}
          />
          {view.modelName && <StatRow label={t("usage.modelLabel")} value={view.modelName} />}
        </div>
        <RoleTable rows={view.roles} />
        {view.lifetime && (
          <details className="mt-2">
            <summary className="cursor-pointer select-none text-fg-muted hover:text-fg">
              {t("usage.showHistory")}
            </summary>
            <div className="mt-1.5">
              <StatRow
                label={t("usage.lifetimeLabel")}
                value={`${formatNumber(view.lifetime.cumulativeTokens, locale)} ${tokensLabel}`}
              />
              <RoleTable rows={view.lifetime.roles} />
            </div>
          </details>
        )}
      </div>

      <div className="mt-3 border-t border-line pt-2.5">
        <button
          type="button"
          disabled={compact !== "ready"}
          onClick={onCompact}
          className="flex h-8 w-full items-center justify-center gap-1.5 rounded-md bg-surface-hover text-caption font-medium text-fg transition-colors hover:bg-surface-active disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Shrink size={14} />
          {t("usage.compact")}
        </button>
        <p className="mt-1.5 text-center text-fg-subtle">{t(COMPACT_HINT_KEY[compact])}</p>
      </div>
    </div>
  );
}
