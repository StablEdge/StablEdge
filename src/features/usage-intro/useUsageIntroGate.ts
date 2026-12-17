import { useEffect } from "react";
import { getAppVersionInfo } from "../../api/appInfo";
import { tNs } from "../../i18n/t";
import { logger } from "../../platform/log";
import { showUndoToast } from "../../shared/ui/undoToastStore";
import { useConfigStore } from "../../stores/configStore";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { PREF_KEY_ANNOUNCE_FIRST_INSTALL_VERSION } from "../announcements/constants";
import {
  PREF_KEY_USAGE_INTRO_COMPLETED,
  PREF_KEY_USAGE_INTRO_POSTPONED,
  USAGE_INTRO_RETURNING_HINT_MS,
  USAGE_INTRO_RETURNING_HINT_TESTID,
} from "./constants";
import {
  isReturningUser,
  isUsageIntroSkippedByEnv,
  needsVersionForReturningCheck,
  shouldActivateUsageIntro,
} from "./gate";
import { useIntroStore } from "./introStore";
import { countLocalProjects } from "./localProjects";

export interface UseUsageIntroGateOptions {
  /** 导览需展示三栏工作区，激活时确保一级页在对话。 */
  onEnsureChatTab: () => void;
  /** 本地登记的项目数（判断老用户用）；默认读工作区状态。 */
  getLocalProjectCount?: () => number;
}

function readFirstInstallVersion(): string | undefined {
  return useUiPreferences.getState().values[PREF_KEY_ANNOUNCE_FIRST_INSTALL_VERSION];
}

async function readCurrentVersion(): Promise<string | null> {
  try {
    const info = await getAppVersionInfo();
    return info?.version ?? null;
  } catch (e) {
    logger.warn("[usage-intro] 读取当前版本失败，只按本地项目判断老用户", {
      error: e instanceof Error ? e.name : typeof e,
    });
    return null;
  }
}

/** 老用户：不弹导览，只在角落提示一次可以从帮助菜单重看。 */
function showReturningHint(onEnsureChatTab: () => void): void {
  const t = (key: string) => tNs("usage-intro", key);
  showUndoToast({
    message: t("returningHint.message"),
    durationMs: USAGE_INTRO_RETURNING_HINT_MS,
    testId: USAGE_INTRO_RETURNING_HINT_TESTID,
    actions: [
      {
        key: "open",
        label: t("returningHint.open"),
        onSelect: () => {
          onEnsureChatTab();
          useIntroStore.getState().replayIntro();
        },
      },
      { key: "dismiss", label: t("returningHint.dismiss"), onSelect: () => undefined },
    ],
  });
}

/**
 * 在 `AppLayout` 挂载且 UI 偏好已 load 后，判定是否激活首次功能介绍。
 * 必须在 `useUiPreferences.load()` 完成之后调用（与公告 init 同序约束）。
 * 偏好读取失败（`loadFailed`）时 `loaded` 保持 false，不激活：读不到「已完成」不等于没看过。
 *
 * - 老用户（本地已有项目，或首装版本早于当前版本）：不弹整套导览、不问布局，直接记成已看过，
 *   只给一条「帮助 › 使用引导 可随时重看」的轻提示。
 * - 新用户点过「稍后再说」：下次启动只再弹这一次，弹出时就记成已完成。
 */
export function useUsageIntroGate({
  onEnsureChatTab,
  getLocalProjectCount = countLocalProjects,
}: UseUsageIntroGateOptions): void {
  const prefsLoaded = useUiPreferences((s) => s.loaded);
  const setupCompleted = useConfigStore((s) => s.config?.setupCompleted ?? false);

  useEffect(() => {
    const prefs = useUiPreferences.getState().values;
    const introCompleted = prefs[PREF_KEY_USAGE_INTRO_COMPLETED] === "1";
    const { activated, gateClaimed } = useIntroStore.getState();

    if (
      !shouldActivateUsageIntro({
        prefsLoaded,
        setupCompleted,
        introCompleted,
        skippedByEnv: isUsageIntroSkippedByEnv(),
        alreadyActivated: activated || gateClaimed,
      })
    ) {
      return;
    }
    if (!useIntroStore.getState().claimGate()) return;

    const lastChance = prefs[PREF_KEY_USAGE_INTRO_POSTPONED] === "1";
    const localProjectCount = getLocalProjectCount();
    const decide = (currentVersion: string | null) => {
      const returning = isReturningUser({
        // 公告初始化是异步的，可能刚把首装版本写进去：读最新值，和当前版本相等就是新装。
        firstInstallVersion: readFirstInstallVersion(),
        currentVersion,
        localProjectCount,
      });
      if (returning) {
        useIntroStore.getState().settleReturning();
        showReturningHint(onEnsureChatTab);
        return;
      }
      onEnsureChatTab();
      useIntroStore.getState().activate({ lastChance });
    };

    if (!needsVersionForReturningCheck(readFirstInstallVersion(), localProjectCount)) {
      decide(null);
      return;
    }
    void readCurrentVersion().then(decide);
  }, [prefsLoaded, setupCompleted, onEnsureChatTab, getLocalProjectCount]);
}
