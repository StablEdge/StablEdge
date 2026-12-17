import { useCallback, useEffect, useState } from "react";
import { getAccountInboundStatus } from "../../api/channel";
import { logger } from "../../platform/log";
import { useFocusedInterval } from "../../shared/hooks/useFocusedInterval";

/** 卡片按 `provider:account_id` 对账；account_id 在不同渠道之间可能重名。 */
export const accountInboundKey = (provider: string, accountId: string) =>
  `${provider}:${accountId}`;

/**
 * 宿主按账号给出的问题码，键为 `accountInboundKey`，值为 `error_code`。
 *
 * 两类来源走同一个命令 `channel_account_inbound_status`：上次启动时没带上的账号和原因
 * （缺少凭据 / 要重新授权 / 启动失败，见 `platform/channelAccountErrorCodes.ts`），以及运行中
 * 收消息连接没建立的账号（Q148，码由连接器上报）。这些事实是**按账号**的，所以放在账号卡片上。
 * 查询失败时保留上一次结果，只记日志：卡片上的提示不该因为一次轮询失败闪烁。
 */
export function useAccountStatusCodes(pollMs: number): {
  codes: ReadonlyMap<string, string>;
  refresh: () => void;
} {
  const [codes, setCodes] = useState<ReadonlyMap<string, string>>(() => new Map());

  const refresh = useCallback(() => {
    getAccountInboundStatus()
      .then((entries) =>
        setCodes(
          new Map(
            entries.map((entry) => [
              accountInboundKey(entry.provider, entry.account_id),
              entry.error_code,
            ]),
          ),
        ),
      )
      .catch((reason) => logger.error("[remote-control] account status failed", reason));
  }, []);

  useEffect(refresh, [refresh]);
  useFocusedInterval(refresh, pollMs);
  return { codes, refresh };
}
