/**
 * 设置 › 接入顶部的状态条容器：取状态、数要处理的账号，开关和重试走 `useConnectorControl`。
 *
 * 远端控制一级页已不再用状态条（开关和「设置」在标题行，异常写在各张卡片上），这里只给设置页；
 * `variant="page"` 仍保留「设置」入口以兼容旧调用，新代码只用 `variant="settings"`。
 */
import { useTranslation } from "react-i18next";
import { ArrowUpRight, Settings } from "../../shared/ui/icons";
import type { ChannelConfig } from "../../generated/commands";
import { attentionCount, startBlocked } from "./accountHealth";
import { ChannelErrorNotice } from "./ChannelErrorNotice";
import { ConnectorStatusBar } from "./ConnectorStatusBar";
import { requestRemoteControlPage } from "./remoteControlPageRequestStore";
import { openAccessSettings, useConnectorControl } from "./useConnectorControl";

const LINK_CLASS =
  "inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-caption text-fg-secondary transition-colors hover:bg-surface-hover";
const LINK_ICON_SIZE = 13;
const NO_CODES: ReadonlyMap<string, string> = new Map();

export function RemoteControlOverview({
  config,
  presence,
  onConfig,
  variant = "page",
  accountCodes = NO_CODES,
  onAccountsChanged,
}: {
  config: ChannelConfig;
  presence: Readonly<Record<string, boolean>>;
  onConfig: (config: ChannelConfig) => void;
  variant?: "page" | "settings";
  /** 宿主按账号给的问题码（`useAccountStatusCodes`），由调用方轮询后传入，避免重复请求。 */
  accountCodes?: ReadonlyMap<string, string>;
  /** 启动过连接器后让调用方重新取按账号的问题码。 */
  onAccountsChanged?: () => void;
}) {
  const { t } = useTranslation("kb");
  const control = useConnectorControl({ config, onConfig, onAccountsChanged });
  // 连接器整体降级（没带账号）也算进「N 个账号要处理」，与一级页卡片同一口径。
  const attention = attentionCount({
    config,
    secretPresence: presence,
    accountCodes,
    connector: control.status,
  });

  const trailing =
    variant === "page" ? (
      <button type="button" onClick={openAccessSettings} className={LINK_CLASS}>
        <Settings size={LINK_ICON_SIZE} />
        {t("channel.statusBar.settings")}
      </button>
    ) : (
      <button type="button" onClick={() => requestRemoteControlPage()} className={LINK_CLASS}>
        {t("channel.statusBar.openPage")}
        <ArrowUpRight size={LINK_ICON_SIZE} />
      </button>
    );

  return (
    <div className="space-y-2">
      <ConnectorStatusBar
        status={control.status}
        enabled={control.enabled}
        attention={attention}
        startBlocked={startBlocked(accountCodes)}
        accountErrorCodes={new Set(accountCodes.values())}
        busy={control.busy}
        trailing={trailing}
        onToggle={control.toggle}
        onRetry={control.retry}
      />
      {control.failure && <ChannelErrorNotice failure={control.failure} />}
    </div>
  );
}
