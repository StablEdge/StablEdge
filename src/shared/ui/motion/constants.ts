/** 系统「减少动态效果」的媒体查询。全仓只在这里写一次（motionSingleSource.test.ts 拦其他写法）。 */
export const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

/**
 * 用户在设置里选了「动效：始终开启」时挂在 `<html>` 上的属性。CSS 的 reduce 块、Tailwind 的
 * `reduce-motion:` 变体和 `prefersReducedMotion()` 都认它：有它就不按系统设置停动效。
 */
export const MOTION_FORCED_ATTR = "data-motion-forced";

/** 窗口重新拿到焦点时补读一次系统设置（有的程序改了系统动画却不广播 WM_SETTINGCHANGE）。 */
export const MOTION_RECHECK_EVENTS = ["focus", "visibilitychange"] as const;
