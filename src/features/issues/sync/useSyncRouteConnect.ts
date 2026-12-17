/**
 * 「同步到」里没连接的平台旁边的「去连接」：打开连接向导（为任务同步来的），不再跳去设置页。
 *
 * 向导里选好并启用了仓库，回来就替用户选中这一项——走调用方自己的 `onChange`，所以任务详情里
 * 改掉已有远端对象的平台时照样先确认。向导只连了账号没启用仓库、或这一行已经不在界面上了，不动。
 */
import { useCallback, useEffect, useRef } from "react";
import type { ConnectCapabilityKind } from "../../../generated/commands";
import { openConnectWizard } from "../../connect-hub/wizard/connectWizardStore";
import type { IssueSyncPlatformId } from "./constants";
import { useIssueSyncStore } from "./issueSyncStore";
import { routeOptions, valueOfConnected, type SyncRouteOption } from "./syncRouteLogic";

const SYNC_CAPABILITY: ConnectCapabilityKind = "issue_sync";

export type SyncRouteChange = (value: string, options: SyncRouteOption[]) => void;

/**
 * @param onChange 与单选 / 下拉的 `onChange` 同一个。
 * @param repoHint 向导第三步预选的仓库（待接入卡片上 Agent 建议的那个）。
 * @returns 打开向导；`platform` 不给就从选平台开始。
 */
export function useSyncRouteConnect(
  onChange: SyncRouteChange,
  repoHint?: string,
): (platform?: IssueSyncPlatformId | null) => void {
  const latest = useRef(onChange);
  const mounted = useRef(false);

  useEffect(() => {
    latest.current = onChange;
  });
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  return useCallback(
    (platform) => {
      openConnectWizard({
        platform: platform ?? undefined,
        capability: SYNC_CAPABILITY,
        repoHint,
        returnTo: (outcome) => {
          if (!mounted.current || !outcome.target) return;
          // 向导保存绑定后已经重读过任务同步的状态，这里拿到的就是最新的。
          const options = routeOptions(useIssueSyncStore.getState().platforms);
          const value = valueOfConnected(options, outcome.platform, outcome.target);
          if (value !== null) latest.current(value, options);
        },
      });
    },
    [repoHint],
  );
}
