/**
 * 「拿哪个渠道账号收发」的统一口径（接入 v3 第 7 步，对应 docs/messaging 的 IngressAccountPicker）。
 *
 * 专注远程投送、任务 remote 节点 / 通知目标、任务搭建 Agent 的投递目标都从这里取：
 * 接入总开关关着就一个都没有；账号停用的不列；需要先对话的渠道（微信）发不出主动消息，
 * 按调用方要求过滤。以前三处各写一份，后两处漏了总开关。
 */
import { useEffect, useState } from "react";
import { getChannelConfig } from "../../../api/channel";
import type { ChannelConfig, ConnectorAccountConfig } from "../../../generated/commands";
import { logger } from "../../../platform/log";
import { sendsWithoutConversation } from "../channelCatalog";

export interface IngressAccountFilter {
  /** 只要不等对方先开口就能发的渠道（任务投送、定时通知、专注远程投送）。 */
  proactiveSendOnly: boolean;
}

export interface IngressAccounts {
  accounts: ConnectorAccountConfig[];
  /** 有启用账号因「需先对话」被过滤掉。 */
  hiddenReplyOnly: boolean;
}

export const PROACTIVE_SEND: IngressAccountFilter = { proactiveSendOnly: true };

export function usableIngressAccounts(
  config: ChannelConfig | null | undefined,
  filter: IngressAccountFilter,
): IngressAccounts {
  if (!config?.enabled) return { accounts: [], hiddenReplyOnly: false };
  const enabled = (config.accounts ?? []).filter((account) => account.enabled !== false);
  const accounts = filter.proactiveSendOnly
    ? enabled.filter((account) => sendsWithoutConversation(account.provider))
    : enabled;
  return { accounts, hiddenReplyOnly: accounts.length < enabled.length };
}

/** 读一次渠道配置再按统一口径过滤；读失败给空列表。 */
export async function loadIngressAccounts(filter: IngressAccountFilter): Promise<IngressAccounts> {
  try {
    return usableIngressAccounts(await getChannelConfig(), filter);
  } catch (error) {
    logger.warn("ingress accounts: channel config unavailable:", error);
    return { accounts: [], hiddenReplyOnly: false };
  }
}

export interface IngressAccountsState extends IngressAccounts {
  loaded: boolean;
}

export function useIngressAccounts(filter: IngressAccountFilter): IngressAccountsState {
  const [state, setState] = useState<IngressAccountsState>({
    accounts: [],
    hiddenReplyOnly: false,
    loaded: false,
  });
  const proactive = filter.proactiveSendOnly;
  useEffect(() => {
    let cancelled = false;
    void loadIngressAccounts({ proactiveSendOnly: proactive }).then((result) => {
      if (!cancelled) setState({ ...result, loaded: true });
    });
    return () => {
      cancelled = true;
    };
  }, [proactive]);
  return state;
}
