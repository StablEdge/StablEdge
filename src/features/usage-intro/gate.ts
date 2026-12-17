import { VITE_ENV_SKIP_USAGE_INTRO } from "./constants";

/** E2E / CI：构建时注入 `VITE_STABLEDGE_SKIP_USAGE_INTRO=1` 跳过导览激活。 */
export function isUsageIntroSkippedByEnv(): boolean {
  return import.meta.env[VITE_ENV_SKIP_USAGE_INTRO] === "1";
}

export interface UsageIntroGateInput {
  prefsLoaded: boolean;
  setupCompleted: boolean;
  introCompleted: boolean;
  skippedByEnv: boolean;
  alreadyActivated: boolean;
}

export interface ReturningUserInput {
  /** 公告的首装版本偏好（`announce.firstInstallVersion`，0.3.3 起每次安装都会记）。 */
  firstInstallVersion: string | undefined;
  /** 当前应用版本；取不到时为 null。 */
  currentVersion: string | null;
  /** 本地登记的项目数。 */
  localProjectCount: number;
}

/**
 * 是不是用过旧版的老用户（纯函数）：本地已有项目，或首装版本早于当前版本。
 * 新装时公告初始化会把首装版本记成当前版本，和它相等不算老用户；版本取不到时只看项目。
 */
export function isReturningUser(input: ReturningUserInput): boolean {
  if (input.localProjectCount > 0) return true;
  return Boolean(
    input.firstInstallVersion &&
    input.currentVersion &&
    input.firstInstallVersion !== input.currentVersion,
  );
}

/** 判断老用户时要不要先去取当前版本：没有首装记录、也没有项目时，必定是新用户。 */
export function needsVersionForReturningCheck(
  firstInstallVersion: string | undefined,
  localProjectCount: number,
): boolean {
  return localProjectCount === 0 && Boolean(firstInstallVersion);
}

/** 是否应激活导览（纯函数，便于单测）。 */
export function shouldActivateUsageIntro(input: UsageIntroGateInput): boolean {
  return (
    input.prefsLoaded &&
    input.setupCompleted &&
    !input.introCompleted &&
    !input.skippedByEnv &&
    !input.alreadyActivated
  );
}
