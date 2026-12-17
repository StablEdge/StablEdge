/**
 * 任务可用的远端渠道账号（remote 节点配置与模板通知目标共用）。
 *
 * 过滤口径统一在 `remote-control/ingress/ingressAccounts`：接入总开关 + 账号启用 + provider
 * 支持无会话主动发送；会话候选取 `outbound_peer_allowlist`。
 */
import type { ConnectorAccountConfig } from "../../../generated/commands";
import {
  PROACTIVE_SEND,
  useIngressAccounts,
  type IngressAccountsState,
} from "../../remote-control/ingress/ingressAccounts";
import { REMOTE_ACCOUNT_KEY_SEPARATOR } from "../templates/constants";

export type RemoteAccountsState = IngressAccountsState;

export function remoteAccountKey(account: { provider: string; account_id: string }): string {
  return `${account.provider}${REMOTE_ACCOUNT_KEY_SEPARATOR}${account.account_id}`;
}

export function parseRemoteAccountKey(
  value: string,
): { provider: string; accountId: string } | null {
  const split = value.indexOf(REMOTE_ACCOUNT_KEY_SEPARATOR);
  if (split <= 0) return null;
  return { provider: value.slice(0, split), accountId: value.slice(split + 1) };
}

export function remoteAccountLabel(account: ConnectorAccountConfig): string {
  return `${account.provider} · ${account.account_id}`;
}

export function useRemoteAccounts(): RemoteAccountsState {
  return useIngressAccounts(PROACTIVE_SEND);
}
