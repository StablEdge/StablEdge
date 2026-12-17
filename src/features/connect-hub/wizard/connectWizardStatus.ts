/**
 * 把三处仓库里的数据（代码托管账号、任务同步的凭据状态、任务侧指定的账号）合成向导登录步的状态。
 *
 * 渲染时用订阅到的值（`loginStatusFrom`）；刚连上账号、要立刻决定去哪一步时，订阅的值还是上一次
 * 渲染的，这时直接读仓库的当前值（`currentLoginStatus`）。
 */
import type {
  ConnectCapabilityKind,
  ConnectPlatformId,
  ForgeAccountInfo,
  IntakeSettings,
  IssueSyncPlatformInfo,
} from "../../../generated/commands";
import { useForgeStore } from "../../git-actions/forgeStore";
import { useIntakeStore } from "../../issues/intake/intakeStore";
import { ISSUE_SYNC_PLATFORM } from "../../issues/sync/constants";
import { hasCredential } from "../../issues/sync/issueSyncLogic";
import { useIssueSyncStore } from "../../issues/sync/issueSyncStore";
import {
  pinnedAccountKey,
  UNPINNED_ACCOUNT_KEY,
} from "../../settings/tabs/access/githubTaskAccount";
import {
  trackerSyncPlatform,
  wizardLoginStatus,
  type WizardLoginStatus,
} from "./connectWizardModel";

export interface WizardStatusSources {
  accounts: readonly ForgeAccountInfo[];
  syncPlatforms: readonly IssueSyncPlatformInfo[];
  /** 接单设置；没读到（个人版没有）为 `null`，按没指定账号处理。 */
  intakeSettings: IntakeSettings | null;
}

/** 任务同步里 GitHub 这个平台的状态。 */
export function githubSyncInfo(
  syncPlatforms: readonly IssueSyncPlatformInfo[],
): IssueSyncPlatformInfo | null {
  return syncPlatforms.find((info) => info.platform === ISSUE_SYNC_PLATFORM.GITHUB) ?? null;
}

/**
 * 任务平台（飞书项目）在任务同步里的状态，凭据表单要用。没接进任务同步、当前版本不提供
 *（个人版）或还没读到时为 `null`，向导退回到「去任务同步里填写」。
 */
export function trackerSyncInfo(
  platform: ConnectPlatformId,
  syncPlatforms: readonly IssueSyncPlatformInfo[],
): IssueSyncPlatformInfo | null {
  const id = trackerSyncPlatform(platform);
  if (!id) return null;
  return syncPlatforms.find((info) => info.platform === id && info.available) ?? null;
}

export function loginStatusFrom(
  platform: ConnectPlatformId,
  capability: ConnectCapabilityKind | undefined,
  sources: WizardStatusSources,
): WizardLoginStatus {
  const syncInfo = githubSyncInfo(sources.syncPlatforms);
  return wizardLoginStatus({
    platform,
    capability,
    accounts: sources.accounts,
    syncConnected: syncInfo !== null && hasCredential(syncInfo),
    pinnedAccountKey: sources.intakeSettings
      ? pinnedAccountKey(sources.intakeSettings.github)
      : UNPINNED_ACCOUNT_KEY,
  });
}

/** 用仓库此刻的值算（不等下一次渲染）。 */
export function currentLoginStatus(
  platform: ConnectPlatformId,
  capability: ConnectCapabilityKind | undefined,
): WizardLoginStatus {
  return loginStatusFrom(platform, capability, {
    accounts: useForgeStore.getState().accounts,
    syncPlatforms: useIssueSyncStore.getState().platforms,
    intakeSettings: useIntakeStore.getState().view?.settings ?? null,
  });
}
