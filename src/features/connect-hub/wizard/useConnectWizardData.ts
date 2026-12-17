/**
 * 向导打开时要先读到的东西：平台目录（列哪些平台、各项能力支不支持）、代码托管账号、
 * 任务同步的凭据状态、任务侧指定的账号。读齐了才知道从哪一步开始、登录能不能跳过。
 *
 * 平台目录读不到向导就没法用，显示失败与重试；指定的账号读不到只记日志（个人版没有接单设置），
 * 按没指定处理。账号列表和任务同步状态各自的仓库自己兜错。
 */
import { useEffect, useState } from "react";
import type { ConnectPlatformView } from "../../../generated/commands";
import {
  currentAccountScopeGeneration,
  isCurrentAccountScopeGeneration,
} from "../../../platform/accountScope";
import { logger } from "../../../platform/log";
import { useForgeStore } from "../../git-actions/forgeStore";
import { useIntakeStore } from "../../issues/intake/intakeStore";
import { useIssueSyncStore } from "../../issues/sync/issueSyncStore";
import { loadConnectHubOverview } from "../connectHubApi";

export type ConnectWizardData =
  | { status: "loading" }
  | { status: "failed" }
  | { status: "ready"; platforms: ConnectPlatformView[] };

const LOADING: ConnectWizardData = { status: "loading" };

export function useConnectWizardData(): { data: ConnectWizardData; retry: () => void } {
  const [data, setData] = useState<ConnectWizardData>(LOADING);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    const generation = currentAccountScopeGeneration();
    const current = () => alive && isCurrentAccountScopeGeneration(generation);
    const pinnedAccount = useIntakeStore
      .getState()
      .loadSettings()
      .catch((e: unknown) => logger.warn("[connect-wizard] 读取指定的 GitHub 账号失败:", e));
    Promise.all([
      loadConnectHubOverview(),
      useForgeStore.getState().loadAccounts(),
      useIssueSyncStore.getState().refresh(),
      pinnedAccount,
    ]).then(
      ([overview]) => {
        if (current()) setData({ status: "ready", platforms: overview.platforms });
      },
      (e: unknown) => {
        logger.warn("[connect-wizard] 读取平台目录失败:", e);
        if (current()) setData({ status: "failed" });
      },
    );
    return () => {
      alive = false;
    };
  }, [attempt]);

  const retry = () => {
    setData(LOADING);
    setAttempt((count) => count + 1);
  };

  return { data, retry };
}
