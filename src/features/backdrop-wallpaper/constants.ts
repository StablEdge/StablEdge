/** Linux 壁纸垫底（`backdropWallpaper.css` 与控制器共用的契约值）。 */

/** 挂在 `<html>` 上的开关；`backdropWallpaper.css` 与 index.css 的实色兜底规则只认它。 */
export const BACKDROP_WALLPAPER_ATTR = "data-backdrop-wallpaper";
export const BACKDROP_WALLPAPER_ON = "on";

/** 模糊壁纸图层的 CSS 变量，值形如 `url("data:image/jpeg;base64,...")`。 */
export const BACKDROP_WALLPAPER_IMAGE_VAR = "--backdrop-wallpaper-image";

/**
 * 两次取图的最短间隔。聚焦、系统明暗切换都会要求刷新；宿主按文件摘要缓存，
 * 但每次仍要跑 gsettings，所以节流，间隔内的请求合并成间隔末尾的一次。
 */
export const BACKDROP_WALLPAPER_REFRESH_THROTTLE_MS = 3000;

/** `ThemeBridge` 把宿主 `window_set_backdrop` 的结果写在这两个属性上。 */
export const NATIVE_BACKDROP_ATTR = "data-native-backdrop";
export const NATIVE_BACKDROP_REASON_ATTR = "data-native-backdrop-reason";
/** 没有任何原生背板。 */
export const NATIVE_BACKDROP_NONE = "none";
/** Linux 宿主恒返回的原因码：平台不支持原生背板（不是故障，也不是用户设置）。 */
export const NATIVE_BACKDROP_REASON_UNSUPPORTED = "unsupported";

/** 宿主返回体 `status` 中唯一可以上图的值。 */
export const BACKDROP_WALLPAPER_STATUS_READY = "ready";

/** 只接受宿主编出来的 JPEG Data URL；拼进 `url("...")` 前先校验，不让任何引号或括号混进 CSS。 */
export const BACKDROP_WALLPAPER_DATA_URL_RE = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/;

export const BACKDROP_WALLPAPER_LOG_TAG = "[backdrop-wallpaper]";
