/**
 * 向导第 2 步的「保存」：建号，或把已建好的号改成当前填写的样子。
 *
 * 「测试连接」在宿主补上按账号测试的命令之前只能先保存再看连接状态（`useConnectionTest`），
 * 所以测试前就要落盘。测完不通、改了表单再测，不能每次都新建一个：
 *
 * - 还没建过 → 原子建号（账号与凭据同进同退）；
 * - 渠道或账号 ID 变了 → 删掉向导自己刚建的那个，再按新的建（凭据在 keyring 里按账号 ID 存，
 *   改 ID 不能原地改）；
 * - 同一个号 → 凭据变了才重写凭据，其余字段变了才改配置，什么都没变就不动。
 *
 * 扫码渠道（微信）只建一次：凭据来自扫码，之后只补改权限档和模型。
 */
import { useCallback, useRef, useState } from "react";
import type {
  ChannelConfig,
  ConnectorAccountConfig,
  RemotePermission,
} from "../../generated/commands";
import {
  createChannelAccount,
  createWechatAccount,
  deleteChannelAccount,
  getChannelConfig,
  setChannelConfig,
  setChannelSecret,
} from "../../api/channel";
import type { ChannelEntry } from "./channelCatalog";

export interface WizardDraft {
  entry: ChannelEntry;
  /** 非扫码渠道的待建账号；扫码渠道为 `null`。 */
  account: ConnectorAccountConfig | null;
  /** 扫码渠道：扫码确认时宿主给的机器人 ID。 */
  scannedId: string;
  secret: string;
  permission: RemotePermission;
  modelKey: string;
}

const sameAccount = (
  a: ConnectorAccountConfig,
  b: Pick<ConnectorAccountConfig, "provider" | "account_id">,
) => a.provider === b.provider && a.account_id === b.account_id;

/** 只比较向导会改的字段：名单、放行时间这些由宿主维护，不算「改过」。 */
function changedFields(
  saved: ConnectorAccountConfig,
  next: Partial<ConnectorAccountConfig>,
): Partial<ConnectorAccountConfig> | null {
  const patch: Partial<ConnectorAccountConfig> = {};
  for (const key of ["permission", "model_key", "proxy_url", "peer_approval"] as const) {
    if (key in next && (next[key] ?? null) !== (saved[key] ?? null)) {
      Object.assign(patch, { [key]: next[key] });
    }
  }
  return Object.keys(patch).length > 0 ? patch : null;
}

export function useWizardSave(onConfigured: (config: ChannelConfig) => void) {
  const [saved, setSaved] = useState<ConnectorAccountConfig | null>(null);
  const savedSecret = useRef("");

  const patchSaved = useCallback(
    async (target: ConnectorAccountConfig, patch: Partial<ConnectorAccountConfig>) => {
      // 现读一份：向导开着的这段时间，页面上可能已经放行过会话，旧快照写回去会把它冲掉。
      const fresh = await getChannelConfig();
      return setChannelConfig({
        ...fresh,
        accounts: (fresh.accounts ?? []).map((account) =>
          sameAccount(account, target) ? { ...account, ...patch } : account,
        ),
      });
    },
    [],
  );

  /** 保存当前填写；返回落盘后的账号（测试连接要它的真实 ID），以及这次有没有真的写东西。 */
  const persist = useCallback(
    async (draft: WizardDraft): Promise<{ account: ConnectorAccountConfig; changed: boolean }> => {
      let secretChanged = false;
      let config: ChannelConfig | null = null;
      let target: Pick<ConnectorAccountConfig, "provider" | "account_id">;

      if (draft.entry.qrLogin) {
        const provider = draft.entry.provider!;
        target = { provider, account_id: draft.scannedId };
        if (!saved || !sameAccount(saved, target)) {
          // 扫码这条路的账号由宿主用扫码结果拼出来（含扫码人的会话名单），前端只交权限档。
          config = await createWechatAccount(draft.permission, draft.modelKey);
        } else {
          const patch = changedFields(saved, {
            permission: draft.permission,
            model_key: draft.modelKey,
          });
          if (patch) config = await patchSaved(saved, patch);
        }
      } else {
        const account = draft.account!;
        target = account;
        if (!saved) {
          config = await createChannelAccount(account, draft.secret);
          savedSecret.current = draft.secret;
        } else if (!sameAccount(saved, account)) {
          await deleteChannelAccount(saved.provider, saved.account_id);
          config = await createChannelAccount(account, draft.secret);
          savedSecret.current = draft.secret;
        } else {
          if (draft.secret !== savedSecret.current) {
            await setChannelSecret(account.account_id, draft.secret);
            savedSecret.current = draft.secret;
            secretChanged = true;
          }
          const patch = changedFields(saved, account);
          if (patch) config = await patchSaved(saved, patch);
        }
      }

      if (config) {
        onConfigured(config);
        const stored = (config.accounts ?? []).find((account) => sameAccount(account, target));
        const next = stored ?? draft.account ?? { ...target, enabled: true };
        setSaved(next);
        return { account: next, changed: true };
      }
      return { account: saved!, changed: secretChanged };
    },
    [onConfigured, patchSaved, saved],
  );

  return { saved, persist };
}
