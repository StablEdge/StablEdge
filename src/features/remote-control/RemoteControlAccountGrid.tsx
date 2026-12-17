import type { ReactNode } from "react";
import type { ConnectorAccountConfig } from "../../generated/commands";
import { ABILITY_CATALOG_GRID_CLASS } from "../skills/AbilityCatalogPrimitives";
import { healthOf, needsAction, type AccountHealthContext } from "./accountHealth";
import { RemoteControlAccountCard, type CardIntent } from "./RemoteControlAccountCard";

/** 网格上方的筛选：全部 / 要处理 / 已停用。 */
export type AccountFilter = "all" | "issue" | "off";

export function filterAccounts(
  filter: AccountFilter,
  context: AccountHealthContext,
): ConnectorAccountConfig[] {
  const accounts = context.config.accounts ?? [];
  if (filter === "issue") {
    return accounts.filter((account) => needsAction(healthOf(account, context)));
  }
  if (filter === "off") return accounts.filter((account) => account.enabled === false);
  return accounts;
}

/**
 * 一级页的卡片网格：「全部」下第一张是手机卡（`leading`）；筛选「要处理 / 已停用」时只列账号卡。
 * 网格里不再放「添加渠道」虚线卡（unslop 稿 11-07，Q391）：入口只留页头的主按钮。
 * 卡片上的按钮与「⋯」菜单统一交给 `onIntent`，由页面接到已有入口（详情页签、扫码、重启连接器、改配置）。
 */
export function RemoteControlAccountGrid({
  context,
  filter,
  busy = false,
  leading,
  onOpen,
  onIntent,
  onRetry,
}: {
  context: AccountHealthContext;
  filter: AccountFilter;
  busy?: boolean;
  leading?: ReactNode;
  onOpen: (accountId: string) => void;
  onIntent: (account: ConnectorAccountConfig, intent: CardIntent) => void;
  onRetry?: () => void;
}) {
  return (
    <div className={ABILITY_CATALOG_GRID_CLASS} data-testid="rc-grid">
      {filter === "all" && leading}
      {filterAccounts(filter, context).map((account) => (
        <RemoteControlAccountCard
          key={`${account.provider}:${account.account_id}`}
          account={account}
          health={healthOf(account, context)}
          busy={busy}
          onOpen={() => onOpen(account.account_id)}
          onAction={(intent) => onIntent(account, intent)}
          onRetry={onRetry}
        />
      ))}
    </div>
  );
}
