/**
 * 远端控制一级页的数据层：配置、待放行会话、凭据存在性、按账号问题码、总开关，以及改配置的
 * 统一入口。页面组件只管布局和弹窗开关，读写都走这里。
 *
 * 状态本身在全局 `remoteControlStatusStore` 里（侧栏角标也读它），由 `AppLayout` 的常驻取数负责轮询；
 * 这里只登记「页面开着」让它切快档，不再自己轮询。
 */
import { useCallback, useState } from "react";
import type { ChannelConfig, ConnectorAccountConfig, PendingPeer } from "../../generated/commands";
import {
  approvePeer,
  deleteChannelAccount,
  ignorePeer,
  setChannelConfig,
  setChannelSecret,
} from "../../api/channel";
import { logger } from "../../platform/log";
import { channelFailureOf, type ChannelFailure } from "./channelErrorHuman";
import {
  refreshRemoteControlStatus,
  remoteControlHealthContext,
  useRemoteControlStatusStore,
} from "./remoteControlStatusStore";
import { useConnectorControlWith } from "./useConnectorControl";
import { useRemoteControlPagePresence } from "./useRemoteControlStatusSync";

export function useRemoteControlData() {
  useRemoteControlPagePresence();
  const store = useRemoteControlStatusStore();
  const { config, loadFailure, pending, secretPresence, accountCodes, connector } = store;
  // store 里的动作引用是稳定的（`create` 时定义一次），可以放心进依赖数组。
  const { setConfig, setPending, setSecretPresence, setConnector } = store;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ChannelFailure | null>(null);

  const fetchPending = store.refreshPending;
  const fetchCodes = store.refreshAccountCodes;
  const fetchConnector = store.refreshConnector;
  const refreshPending = useCallback(() => void fetchPending(), [fetchPending]);
  const refreshAccountCodes = useCallback(() => void fetchCodes(), [fetchCodes]);
  const accountStatus = { codes: accountCodes, refresh: refreshAccountCodes };
  const control = useConnectorControlWith(
    { status: connector, setStatus: setConnector, refresh: () => void fetchConnector() },
    { config, onConfig: setConfig, onAccountsChanged: refreshAccountCodes },
  );

  /** 跑一个改动；成功返回 true，失败把人话错误留在 `error`。 */
  const run = useCallback(<T>(action: () => Promise<T>, apply: (value: T) => void) => {
    setBusy(true);
    setError(null);
    return action()
      .then((value) => {
        apply(value);
        return true;
      })
      .catch((reason) => {
        logger.error("[remote-control] action failed", reason);
        setError(channelFailureOf(reason));
        return false;
      })
      .finally(() => setBusy(false));
  }, []);

  // 向导建号、重新扫码之后：先把实际保存的配置写进来，再全量对一次账（凭据、问题码、角标）。
  const onConfigured = useCallback(
    (saved: ChannelConfig) => {
      setConfig(saved);
      refreshRemoteControlStatus();
    },
    [setConfig],
  );

  const patchAccount = (accountId: string, patch: Partial<ConnectorAccountConfig>) => {
    if (!config) return Promise.resolve(false);
    return run(
      () =>
        setChannelConfig({
          ...config,
          accounts: (config.accounts ?? []).map((account) =>
            account.account_id === accountId ? { ...account, ...patch } : account,
          ),
        }),
      onConfigured,
    );
  };

  const saveSecret = (accountId: string, secret: string) =>
    run(
      () => setChannelSecret(accountId, secret),
      () =>
        setSecretPresence((previous) => ({ ...previous, [accountId]: secret.trim().length > 0 })),
    );

  const approve = (peer: PendingPeer) =>
    run(
      () => approvePeer(peer.account_id, peer.peer_id),
      (saved) => {
        setConfig(saved);
        setPending((previous) =>
          previous.filter(
            (item) => item.account_id !== peer.account_id || item.peer_id !== peer.peer_id,
          ),
        );
      },
    );

  const ignore = (peer: PendingPeer) =>
    run(() => ignorePeer(peer.account_id, peer.peer_id), setPending);

  const remove = (account: ConnectorAccountConfig) =>
    run(
      () => deleteChannelAccount(account.provider, account.account_id),
      (saved) => {
        setConfig(saved);
        setPending((previous) => previous.filter((peer) => peer.account_id !== account.account_id));
        setSecretPresence((previous) => {
          const next = { ...previous };
          delete next[account.account_id];
          return next;
        });
        refreshRemoteControlStatus();
      },
    );

  const context = remoteControlHealthContext(store);

  return {
    config,
    context,
    loadFailure,
    reload: refreshRemoteControlStatus,
    pending,
    secretPresence,
    accountStatus,
    control,
    busy,
    error,
    clearError: () => setError(null),
    refreshPending,
    onConfigured,
    patchAccount,
    saveSecret,
    approve,
    ignore,
    remove,
  };
}

export type RemoteControlData = ReturnType<typeof useRemoteControlData>;
