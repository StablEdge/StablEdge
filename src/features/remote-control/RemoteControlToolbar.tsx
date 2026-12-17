/**
 * 网格上方的一行（unslop 稿 11-07，Q390）：左边筛选「全部 N · 要处理 N · 已停用 N」，
 * 右边一行安静的 meta「连接服务 · 运行中 · N 台手机在线」。原来的统计条和「连接」小节标题
 * 合到这一行里。计数口径见 `accountFilterCounts`，和网格里实际显示的卡片一一对应。
 */
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { getMobileStatus } from "../../api/mobile";
import type { ConnectorStatus, MobileStatus } from "../../generated/commands";
import { EVENT } from "../../platform/events";
import { listenHostEvent } from "../../platform/listen";
import { logger } from "../../platform/log";
import { PageFilterChips } from "../../shared/ui/PageHeader";
import type { AccountHealthContext } from "./accountHealth";
import { accountFilterCounts, visibleFilters } from "./accountFilterCounts";
import type { AccountFilter } from "./RemoteControlAccountGrid";
import { RC_META_SEP_CLASS } from "./remoteControlStyles";

const RUNNING_STATES = new Set(["starting", "healthy", "degraded", "backoff"]);
const FILTER_LABEL_KEY: Record<AccountFilter, string> = {
  all: "channel.filter.all",
  issue: "channel.filter.needsWork",
  off: "channel.filter.disabled",
};

/**
 * 手机状态：和手机卡（`MobileEntryCard`）读同一个宿主查询、听同一个设备变化事件。
 * 读到了 = 网格里有手机卡；读失败或还没读到 = 没有手机卡（手机卡那时也不渲染）。
 */
function useMobileStatus(): MobileStatus | null {
  const [status, setStatus] = useState<MobileStatus | null>(null);
  const refresh = useCallback(() => {
    getMobileStatus()
      .then(setStatus)
      .catch((reason) => logger.warn("[remote-control] mobile status failed", reason));
  }, []);
  useEffect(() => {
    refresh();
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listenHostEvent(EVENT.HOST.MOBILE_DEVICES_CHANGED, refresh).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [refresh]);
  return status;
}

export function RemoteControlToolbar({
  context,
  connector,
  filter,
  onFilter,
}: {
  context: AccountHealthContext;
  connector: ConnectorStatus | null;
  filter: AccountFilter;
  onFilter: (filter: AccountFilter) => void;
}) {
  const { t } = useTranslation("kb");
  const mobile = useMobileStatus();
  const master = context.config.enabled ?? false;
  const counts = accountFilterCounts(context, mobile !== null);
  const running = master && connector !== null && RUNNING_STATES.has(connector.state);
  const online =
    master && mobile?.beta_enabled ? mobile.devices.filter((device) => device.online).length : 0;
  const items = visibleFilters(counts, filter).map((id) => ({
    id,
    label: (
      <span className="inline-flex items-center gap-1.5">
        {t(FILTER_LABEL_KEY[id])}
        <span className="tabular-nums text-fg-subtle" data-testid={`rc-filter-count-${id}`}>
          {counts[id]}
        </span>
      </span>
    ),
  }));
  return (
    <div
      data-testid="rc-toolbar"
      className="mb-4 flex min-h-8 flex-wrap items-center gap-x-4 gap-y-2"
    >
      <PageFilterChips
        label={t("channel.connections.filter")}
        items={items}
        value={filter}
        onChange={onFilter}
      />
      <span
        data-testid="rc-toolbar-meta"
        className="ml-auto flex items-center gap-2 whitespace-nowrap text-caption tabular-nums text-fg-muted"
      >
        <span>{t("channel.toolbar.service")}</span>
        <span aria-hidden className={RC_META_SEP_CLASS}>
          ·
        </span>
        <span>{t(running ? "channel.toolbar.running" : "channel.toolbar.stopped")}</span>
        <span aria-hidden className={RC_META_SEP_CLASS}>
          ·
        </span>
        <span>{t("channel.toolbar.phonesOnline", { count: online })}</span>
      </span>
    </div>
  );
}
