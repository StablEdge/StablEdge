/**
 * 壁纸垫底的启用判定（纯函数）。两层条件：
 * - 窗口身份（装控制器时判一次）：Linux 宿主的主窗口 / 工作区窗口；插件窗口壳页一概不装，
 *   它除插件自绘内容外必须完全透明，宿主不能替它垫任何东西；
 * - 运行时条件（随主题与 `<html>` 属性变化）：原生背板因平台不支持而缺席、低图形模式没生效
 *   （含锁定与待定）、「窗口背景」不是纯色、不在岛形态。不满足时不取图，页面照旧走实色兜底。
 */
import type { BackdropWallpaper } from "../../platform/backdropWallpaper";
import { BACKDROP_STYLE_SOLID, type BackdropStyle } from "../../shared/theme/backdropStyle";
import { APP_FORM_ISLAND } from "../../shared/theme/constants";
import { isRoundedCornerWindowLabel } from "../../shared/theme/windowCorners";
import {
  selectEffectiveBackdropStyle,
  selectEffectiveLowGraphics,
  type useThemeStore,
} from "../../stores/themeStore";
import {
  BACKDROP_WALLPAPER_DATA_URL_RE,
  BACKDROP_WALLPAPER_STATUS_READY,
  NATIVE_BACKDROP_NONE,
  NATIVE_BACKDROP_REASON_UNSUPPORTED,
} from "./constants";

type ThemeState = ReturnType<typeof useThemeStore.getState>;

/** 装控制器时就能确定、之后不再变的窗口身份。 */
export interface WallpaperWindowIdentity {
  linuxHost: boolean;
  windowLabel: string;
  pluginWindowShell: boolean;
}

/** 主题里与壁纸垫底有关的部分。 */
export interface WallpaperThemeInputs {
  effectiveLowGraphics: boolean;
  effectiveBackdropStyle: BackdropStyle;
  /** 宿主按 GNOME 的 `color-scheme` 选亮 / 暗壁纸，系统明暗一变就要重新取图。 */
  systemPrefersDark: boolean;
}

/** 运行时条件：主题 + `<html>` 上的原生背板结果与形态。属性缺失时为 `null`。 */
export interface WallpaperConditions extends Omit<WallpaperThemeInputs, "systemPrefersDark"> {
  nativeBackdrop: string | null;
  nativeBackdropReason: string | null;
  appForm: string | null;
}

/** 校验通过、可以直接上图的结果。 */
export interface ReadyWallpaper {
  dataUrl: string;
  sourceKey: string;
}

export function isWallpaperWindow(identity: WallpaperWindowIdentity): boolean {
  return (
    identity.linuxHost &&
    !identity.pluginWindowShell &&
    isRoundedCornerWindowLabel(identity.windowLabel)
  );
}

/**
 * 只在「平台本来就没有原生背板」时垫壁纸：宿主还没回结果（属性缺失）、命令失败、
 * 用户主动选纯色都不算，照旧实色。
 */
export function wallpaperConditionsMet(conditions: WallpaperConditions): boolean {
  return (
    conditions.nativeBackdrop === NATIVE_BACKDROP_NONE &&
    conditions.nativeBackdropReason === NATIVE_BACKDROP_REASON_UNSUPPORTED &&
    !conditions.effectiveLowGraphics &&
    conditions.effectiveBackdropStyle !== BACKDROP_STYLE_SOLID &&
    conditions.appForm !== APP_FORM_ISLAND
  );
}

/** 宿主返回体 → 可上图的结果；状态不是 ready、Data URL 不合规或缺摘要时返回 `null`。 */
export function readyWallpaper(result: BackdropWallpaper): ReadyWallpaper | null {
  if (result.status !== BACKDROP_WALLPAPER_STATUS_READY) return null;
  const { dataUrl, sourceKey } = result;
  if (typeof dataUrl !== "string" || !BACKDROP_WALLPAPER_DATA_URL_RE.test(dataUrl)) return null;
  if (typeof sourceKey !== "string" || sourceKey.length === 0) return null;
  return { dataUrl, sourceKey };
}

export function readThemeInputs(state: ThemeState): WallpaperThemeInputs {
  return {
    effectiveLowGraphics: selectEffectiveLowGraphics(state),
    effectiveBackdropStyle: selectEffectiveBackdropStyle(state),
    systemPrefersDark: state.systemPrefersDark,
  };
}
