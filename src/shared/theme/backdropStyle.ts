/**
 * 「窗口背景」三档（设置 › 通用），wire 值与宿主 `window_backdrop_style` 一致：
 * - `clear` 透明：0.5 / 0.55 半透明层 + 系统背板；
 * - `soft` 弱透明：0.88 半透明层 + 系统背板（引入本设置前的外观）；
 * - `solid` 纯色：实色底，宿主摘掉 Acrylic/Mica（status.reason = `style_solid`）。
 *
 * mac 分支另有 `glass` 液态玻璃档（macOS 26+ 专属），主线不提供。
 */
export const BACKDROP_STYLES = ["clear", "soft", "solid"] as const;
export type BackdropStyle = (typeof BACKDROP_STYLES)[number];

export const BACKDROP_STYLE_SOLID: BackdropStyle = "solid";

/** 默认弱透明：老用户升级后外观不变；存储里没有该字段或值损坏时也落到这里。 */
export const DEFAULT_BACKDROP_STYLE: BackdropStyle = "soft";

/** 挂在 `<html>` 上的档位属性，index.css 的「窗口背景」规则块只认它。 */
export const BACKDROP_STYLE_ATTR = "data-backdrop-style";

/** 宿主主动按「纯色」不套背板时的诊断码，不算故障。 */
export const BACKDROP_REASON_STYLE_SOLID = "style_solid";
/** 岛的小球 / 提示条要全透明，宿主主动清掉背板。 */
export const BACKDROP_REASON_SUPPRESSED = "suppressed";
/**
 * Win10 专版宿主固定关闭 Acrylic/Mica 时返回的诊断码。主线宿主不会返回它；
 * 收到时前端隐藏「窗口背景」并按纯色处理（Win10 本来就是不透明窗口）。
 */
export const BACKDROP_REASON_DISABLED = "disabled";

export function isBackdropStyle(value: unknown): value is BackdropStyle {
  return BACKDROP_STYLES.some((style) => style === value);
}

/** 持久化值 → 档位；旧版本没有该字段 / 值非法时回落默认弱透明。 */
export function resolveBackdropStyle(value: unknown): BackdropStyle {
  return isBackdropStyle(value) ? value : DEFAULT_BACKDROP_STYLE;
}

/**
 * 实际生效的档位。`forceSolid`：低图形模式（没有模糊托底，半透明层就是透出桌面），
 * 或宿主固定关闭了系统背板（Win10 专版）。
 */
export function effectiveBackdropStyle(style: BackdropStyle, forceSolid: boolean): BackdropStyle {
  return forceSolid ? BACKDROP_STYLE_SOLID : style;
}

/** 这些诊断码是宿主按设置 / 形态主动不套背板，前端不报警。 */
export function isExpectedBackdropReason(reason: string | null | undefined): boolean {
  return (
    reason === BACKDROP_REASON_SUPPRESSED ||
    reason === BACKDROP_REASON_STYLE_SOLID ||
    reason === BACKDROP_REASON_DISABLED
  );
}
