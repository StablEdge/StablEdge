/**
 * 状态条（远端控制页 UI 稿 v4）：现在只有设置 › 接入在用；一级页「远端控制」已去掉状态条，
 * 开关在标题行、异常写在卡片上（开关与重试两边共用 `useConnectorControl`）。
 *
 * 只有一行：运行情况 +「N 个账号要处理」+ 开关。哪个账号出了什么问题写在那张卡片的提示条里，
 * 这里不再逐条列。连接器整体出错（不是某个账号的问题）时，下方才多一条人话提示，原码进「复制详情」。
 */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Loader2 } from "../../shared/ui/icons";
import type { ConnectorStatus } from "../../generated/commands";
import { StatusTag } from "../../shared/ui/StatusTag";
import { Switch } from "../../shared/ui/Switch";
import { ChannelErrorNotice } from "./ChannelErrorNotice";
import { ATTENTION_LABEL_KEY, connectorSummary } from "./connectorOverview";

const RETRY_BUTTON_CLASS =
  "rounded-md px-1.5 py-0.5 text-caption font-medium text-fg-secondary transition-colors hover:bg-surface-hover disabled:opacity-50";

export function ConnectorStatusBar({
  status,
  enabled,
  attention,
  startBlocked,
  accountErrorCodes,
  busy,
  onToggle,
  onRetry,
  trailing,
}: {
  status: ConnectorStatus | null;
  enabled: boolean;
  /** 要处理的账号数。 */
  attention: number;
  /** 宿主报了账号「这次没跑起来」，见 `accountHealth.startBlocked`。 */
  startBlocked: boolean;
  /** 已经写在账号卡片上的码：整体错误码和它们相同时不再在这里重复一遍。 */
  accountErrorCodes: ReadonlySet<string>;
  busy: boolean;
  onToggle: (enabled: boolean) => void;
  onRetry: () => void;
  /** 状态行右侧的额外入口（「设置」/「打开远端控制」）。 */
  trailing?: ReactNode;
}) {
  const { t } = useTranslation("kb");
  const summary = connectorSummary(status, enabled, attention, startBlocked);
  const globalError = enabled ? (status?.error_code ?? null) : null;

  return (
    <div className="overflow-hidden rounded-xl border border-line bg-surface-elevated">
      <div className="flex items-center gap-3 px-4 py-3">
        <span className="text-body font-medium text-fg">{t("channel.statusBar.title")}</span>
        {summary && (
          <span className="flex min-w-0 items-center gap-2" data-testid="connector-summary">
            <StatusTag tone={summary.tone} title={status?.error_code ?? undefined}>
              {t(summary.labelKey)}
            </StatusTag>
            {summary.attention > 0 && (
              <span className="truncate text-caption text-warning">
                {t(ATTENTION_LABEL_KEY, { count: summary.attention })}
              </span>
            )}
          </span>
        )}
        {busy && <Loader2 size={14} className="animate-spin text-fg-muted" />}
        <span className="flex-1" />
        {summary?.retry && (
          <button type="button" disabled={busy} onClick={onRetry} className={RETRY_BUTTON_CLASS}>
            {t("channel.statusBar.retry")}
          </button>
        )}
        {trailing}
        <Switch
          checked={enabled}
          disabled={busy}
          onChange={onToggle}
          ariaLabel={t("channel.statusBar.enable")}
        />
      </div>
      {globalError && !accountErrorCodes.has(globalError) && (
        <div className="px-4 pb-3">
          <ChannelErrorNotice failure={{ code: globalError, message: "" }} />
        </div>
      )}
    </div>
  );
}
