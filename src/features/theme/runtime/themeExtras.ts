/**
 * SkinBridge 铺主题时顺带要做的 P7 部分：区块背景、品牌标志、窗口图标、首帧缓存、启动崩溃保护。
 * SkinBridge 只在几处调这里的入口，逻辑都在本文件与同目录的模块里。
 *
 * - 窗口图标只由主窗口发起（宿主一次换掉全部窗口、任务栏与托盘），崩溃计数也只在主窗口记。
 * - 首帧缓存：挂载时先同步套上次的变量（`applyFirstFrameCache`），load 回来后按真值更新。
 */
import type { ThemePayload } from "../../../generated/commands";
import { i18n } from "../../../i18n";
import { logger } from "../../../platform/log";
import { scopedLocalStorage } from "../../../platform/scopedStorage";
import { STORAGE_KEY } from "../../../platform/storage";
import { isMainWindow } from "../../../platform/windowIdentity";
import { setBrandLogo } from "../../../shared/ui/brandLogo";
import { showUndoToast } from "../../../shared/ui/undoToastStore";
import { resetTheme } from "../actions/themeActions";
import { themeApi } from "../api/themeApi";
import { useUserThemeStore } from "../store/userThemeStore";
import { applyThemeRegions, clearThemeRegions } from "./applyThemeRegions";
import { createCrashGuard } from "./crashGuard";
import type { ThemeAssetPool } from "./themeAssetUrls";
import {
  forgetThemeFirstFrameCache,
  readThemeFirstFrameCache,
  writeThemeFirstFrameCache,
} from "./themeFirstFrameCache";
import { buildThemeTokenCss, writeThemeStyle } from "./themeTokenCss";

const CRASH_RESET_TOAST_MS = 10_000;

const crashGuard = createCrashGuard({
  get: () => scopedLocalStorage.getItem(STORAGE_KEY.SE_UI_THEME_CRASH_GUARD_V1),
  set: (value) => scopedLocalStorage.setItem(STORAGE_KEY.SE_UI_THEME_CRASH_GUARD_V1, value),
  remove: () => scopedLocalStorage.removeItem(STORAGE_KEY.SE_UI_THEME_CRASH_GUARD_V1),
});

/** 本次挂载的崩溃判定（undefined = 还没判）。 */
let startupTripped: boolean | undefined;
/** 宿主当前套着哪个主题的窗口图标（本窗口发起的）。 */
let windowIconThemeId: string | null = null;

function evaluateStartup(): boolean {
  if (startupTripped === undefined) {
    startupTripped = isMainWindow() ? crashGuard.evaluate() : false;
  }
  return startupTripped;
}

/**
 * 挂载时同步套首帧缓存；套上了返回 true（SkinBridge 就先不铺「空主题」，等 load 回来）。
 * 崩溃保护触发时不套。
 */
export function applyFirstFrameCache(): boolean {
  if (evaluateStartup()) return false;
  const cached = readThemeFirstFrameCache();
  if (!cached) return false;
  writeThemeStyle(buildThemeTokenCss(cached.tokens));
  useUserThemeStore.getState().setRuntime({ typeOffset: cached.typeOffset });
  return true;
}

/** 挂载后、第一次 load 之前：崩溃保护触发就先回官方主题并提示。 */
export async function prepareThemeStartup(): Promise<void> {
  if (!evaluateStartup()) return;
  logger.warn("theme crash guard tripped; resetting to the official theme");
  writeThemeFirstFrameCache(null);
  await resetTheme().catch((error) => logger.warn("crash-guard theme reset failed", error));
  showUndoToast({
    message: i18n.t("settings:theme.crashGuard.reset"),
    durationMs: CRASH_RESET_TOAST_MS,
    testId: "theme-crash-reset-toast",
  });
}

function syncWindowIcon(payload: ThemePayload | null): void {
  if (!isMainWindow()) return;
  const next = payload?.manifest.brand?.windowIcon ? payload.themeId : null;
  if (next === windowIconThemeId) return;
  windowIconThemeId = next;
  themeApi.applyWindowIcon(next).catch((error) => {
    logger.warn("apply theme window icon failed", error);
  });
}

/** 铺一份主题（null = 官方）的 P7 部分；`loaded` 为 false 时不动首帧缓存与计数。 */
export async function applyThemeExtras(
  payload: ThemePayload | null,
  pool: ThemeAssetPool | null,
  loaded: boolean,
): Promise<void> {
  if (loaded) {
    writeThemeFirstFrameCache(payload);
    if (isMainWindow()) {
      if (payload) crashGuard.arm();
      else crashGuard.disarm();
    }
  }
  syncWindowIcon(payload);
  const logoHash = payload?.manifest.brand?.logo;
  const [logoUrl] = await Promise.all([
    pool && logoHash ? pool.url(logoHash) : Promise.resolve(null),
    applyThemeRegions(payload?.manifest ?? null, pool),
  ]);
  if (pool?.revoked) return;
  setBrandLogo("account", logoUrl);
}

/** SkinBridge 卸载（换账号 / 退出登录）：全部还原。宿主切账号时也会自己还原窗口图标。 */
export function clearThemeExtras(): void {
  clearThemeRegions();
  setBrandLogo("account", null);
  forgetThemeFirstFrameCache();
  startupTripped = undefined;
  if (windowIconThemeId !== null) {
    windowIconThemeId = null;
    themeApi.applyWindowIcon(null).catch(() => {});
  }
}
