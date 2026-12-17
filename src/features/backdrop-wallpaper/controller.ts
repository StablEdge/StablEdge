/**
 * Linux 壁纸垫底控制器（linux/gui 分支专用）。
 *
 * Linux 上没有 Mica / Acrylic，窗口又是 transparent:true，半透明底色直接透出后面的窗口，
 * 所以 index.css 原本一律切成实色。这里换一种做法：宿主把当前桌面壁纸缩小、模糊后交过来，
 * 作为不透明的最底层垫在 `bg-system-backdrop` 下面，上面照旧盖半透明底色——
 * 窗口透出的是模糊的壁纸色调，而不是后面的其他窗口。
 *
 * 这里只管 `<html>` 上的开关与图片变量，外观全部由 `backdropWallpaper.css` 承担：
 * - 窗口身份不符（非 Linux、插件窗口壳页、非主窗口 / 工作区窗口）时什么都不装，也不发 IPC；
 * - 条件不满足时不取图，并撤掉开关，页面回到实色兜底；
 * - 聚焦与系统明暗切换时刷新（用户可能换了壁纸），节流 + 在途合并；摘要不变就不改 DOM；
 * - IPC 失败记 warn，按「没有壁纸」处理。
 */
import { fetchBackdropWallpaper, type BackdropWallpaper } from "../../platform/backdropWallpaper";
import { isLinuxHost } from "../../platform/hostPlatform";
import { logger } from "../../platform/log";
import { isPluginWindowShell } from "../../platform/pluginWindows";
import { currentWindowLabel } from "../../platform/windowIdentity";
import { APP_FORM_ATTR } from "../../shared/theme/constants";
import { useThemeStore } from "../../stores/themeStore";
import {
  BACKDROP_WALLPAPER_ATTR,
  BACKDROP_WALLPAPER_IMAGE_VAR,
  BACKDROP_WALLPAPER_LOG_TAG,
  BACKDROP_WALLPAPER_ON,
  BACKDROP_WALLPAPER_REFRESH_THROTTLE_MS,
  NATIVE_BACKDROP_ATTR,
  NATIVE_BACKDROP_REASON_ATTR,
} from "./constants";
import {
  isWallpaperWindow,
  readThemeInputs,
  readyWallpaper,
  wallpaperConditionsMet,
  type ReadyWallpaper,
  type WallpaperThemeInputs,
  type WallpaperWindowIdentity,
} from "./eligibility";

type TimerHandle = ReturnType<typeof setTimeout>;

/** 装控制器所需的环境；测试直接传对象。 */
export interface BackdropWallpaperEnv extends WallpaperWindowIdentity {
  root: HTMLElement;
  fetchWallpaper: () => Promise<BackdropWallpaper>;
  readTheme: () => WallpaperThemeInputs;
  /** 主题变化时回调；返回退订函数。 */
  subscribeTheme: (listener: () => void) => () => void;
  /** 窗口获得焦点时回调；返回退订函数。 */
  subscribeFocus: (listener: () => void) => () => void;
  now: () => number;
  setTimer: (callback: () => void, ms: number) => TimerHandle;
  clearTimer: (handle: TimerHandle) => void;
}

const NOOP = () => {};

/** `<html>` 上的属性只认这三个；其余属性变化（主题 class、字号变量等）不必重判。 */
const OBSERVED_ATTRS = [NATIVE_BACKDROP_ATTR, NATIVE_BACKDROP_REASON_ATTR, APP_FORM_ATTR];

/**
 * 把结果写到 `<html>`，返回写完后生效的摘要。摘要不变就不碰 DOM：
 * 换 data URL 会让 WebKit 重新解码整张图并重绘全窗。
 * 上图先写变量再挂开关，撤图先摘开关再清变量——任何时刻开关在，图就已经在。
 */
export function applyWallpaper(
  root: HTMLElement,
  next: ReadyWallpaper | null,
  appliedKey: string | null,
): string | null {
  if (next) {
    if (next.sourceKey === appliedKey) return appliedKey;
    root.style.setProperty(BACKDROP_WALLPAPER_IMAGE_VAR, `url("${next.dataUrl}")`);
    root.setAttribute(BACKDROP_WALLPAPER_ATTR, BACKDROP_WALLPAPER_ON);
    return next.sourceKey;
  }
  if (appliedKey === null) return null;
  root.removeAttribute(BACKDROP_WALLPAPER_ATTR);
  root.style.removeProperty(BACKDROP_WALLPAPER_IMAGE_VAR);
  return null;
}

/** 非 Linux 宿主直接返回 `null`：Windows / macOS 上连窗口身份都不读，行为与之前完全一致。 */
function linuxBackdropWallpaperEnv(): BackdropWallpaperEnv | null {
  if (typeof document === "undefined" || typeof window === "undefined" || !isLinuxHost()) {
    return null;
  }
  return {
    root: document.documentElement,
    linuxHost: true,
    windowLabel: currentWindowLabel(),
    pluginWindowShell: isPluginWindowShell(),
    fetchWallpaper: fetchBackdropWallpaper,
    readTheme: () => readThemeInputs(useThemeStore.getState()),
    subscribeTheme: (listener) => useThemeStore.subscribe(listener),
    subscribeFocus: (listener) => {
      window.addEventListener("focus", listener);
      return () => window.removeEventListener("focus", listener);
    },
    now: () => Date.now(),
    setTimer: (callback, ms) => setTimeout(callback, ms),
    clearTimer: (handle) => clearTimeout(handle),
  };
}

/** 装上控制器，返回卸载函数；窗口身份不符时返回空卸载函数，不挂任何监听、不发 IPC。 */
export function installBackdropWallpaper(
  env: BackdropWallpaperEnv | null = linuxBackdropWallpaperEnv(),
): () => void {
  if (!env || !isWallpaperWindow(env)) return NOOP;
  // 收窄后的非空引用：下面的 requestRefresh 是会提升的函数声明，TS 不把上面的收窄带进去。
  const wallpaperEnv: BackdropWallpaperEnv = env;
  const { root } = env;
  let disposed = false;
  let theme = env.readTheme();
  let active = false;
  let latest: ReadyWallpaper | null = null;
  let appliedKey: string | null = null;
  let fetching = false;
  let refetchPending = false;
  let lastFetchAt: number | null = null;
  let trailingTimer: TimerHandle | null = null;
  let lastFailed = false;

  const conditionsMet = () =>
    wallpaperConditionsMet({
      ...theme,
      nativeBackdrop: root.getAttribute(NATIVE_BACKDROP_ATTR),
      nativeBackdropReason: root.getAttribute(NATIVE_BACKDROP_REASON_ATTR),
      appForm: root.getAttribute(APP_FORM_ATTR),
    });

  const render = () => {
    appliedKey = applyWallpaper(root, active ? latest : null, appliedKey);
  };

  const onResult = (result: BackdropWallpaper) => {
    lastFailed = false;
    // 不可用时丢掉旧图：用户换成了处理不了的壁纸，继续显示上一张反而不对。
    latest = readyWallpaper(result);
  };

  const onError = (error: unknown) => {
    // 连续失败只记一次，免得每次聚焦都刷一条。
    if (!lastFailed) {
      logger.warn(`${BACKDROP_WALLPAPER_LOG_TAG} fetch failed, solid fallback`, error);
    }
    lastFailed = true;
    latest = null;
  };

  const runFetch = () => {
    if (disposed || !active) return;
    fetching = true;
    lastFetchAt = env.now();
    let request: Promise<BackdropWallpaper>;
    try {
      request = env.fetchWallpaper();
    } catch (error: unknown) {
      request = Promise.reject(error);
    }
    void request.then(onResult, onError).then(() => {
      fetching = false;
      if (disposed) return;
      render();
      if (refetchPending) {
        refetchPending = false;
        requestRefresh();
      }
    });
  };

  function requestRefresh() {
    if (disposed || !active) return;
    if (fetching) {
      refetchPending = true;
      return;
    }
    if (trailingTimer !== null) return;
    const elapsed = lastFetchAt === null ? Infinity : wallpaperEnv.now() - lastFetchAt;
    if (elapsed >= BACKDROP_WALLPAPER_REFRESH_THROTTLE_MS) {
      runFetch();
      return;
    }
    trailingTimer = wallpaperEnv.setTimer(() => {
      trailingTimer = null;
      runFetch();
    }, BACKDROP_WALLPAPER_REFRESH_THROTTLE_MS - elapsed);
  }

  const cancelTrailing = () => {
    if (trailingTimer === null) return;
    env.clearTimer(trailingTimer);
    trailingTimer = null;
  };

  const sync = () => {
    if (disposed) return;
    const next = conditionsMet();
    if (next === active) return;
    active = next;
    if (!active) {
      cancelTrailing();
      refetchPending = false;
    }
    // 重新满足条件时先用缓存的上一张图顶上，再按节流去宿主确认有没有换壁纸。
    render();
    if (active) requestRefresh();
  };

  const onThemeChange = () => {
    const prev = theme;
    theme = env.readTheme();
    if (
      theme.effectiveLowGraphics === prev.effectiveLowGraphics &&
      theme.effectiveBackdropStyle === prev.effectiveBackdropStyle &&
      theme.systemPrefersDark === prev.systemPrefersDark
    ) {
      return;
    }
    sync();
    if (theme.systemPrefersDark !== prev.systemPrefersDark) requestRefresh();
  };

  const observer = new MutationObserver(sync);
  observer.observe(root, { attributes: true, attributeFilter: OBSERVED_ATTRS });
  const unsubscribeTheme = env.subscribeTheme(onThemeChange);
  const unsubscribeFocus = env.subscribeFocus(requestRefresh);
  sync();

  return () => {
    disposed = true;
    observer.disconnect();
    unsubscribeTheme();
    unsubscribeFocus();
    cancelTrailing();
    root.removeAttribute(BACKDROP_WALLPAPER_ATTR);
    root.style.removeProperty(BACKDROP_WALLPAPER_IMAGE_VAR);
  };
}
