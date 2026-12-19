/**
 * 「窗口背景」三档（设置 › 通用），wire 值与宿主 `window_backdrop_style` 一致：
 * - `clear` 透明：0.5 / 0.55 半透明层 + 系统背板；
 * - `soft` 弱透明：0.88 半透明层 + 系统背板（引入本设置前的外观）；
 * - `solid` 纯色：实色底，宿主摘掉 Acrylic/Mica（status.reason = `style_solid`）。
 *
 * - `glass` 液态玻璃：macOS 26+ 宿主套 `NSGlassEffectView`，旧系统宿主退回 vibrancy。
 *   **仅 macOS 分支**（合并保护清单 §25）；非 macOS 读到它按默认档处理，设置页也不列出。
 */
export const BACKDROP_STYLES = ["clear", "soft", "solid", "glass"] as const;
export type BackdropStyle = (typeof BACKDROP_STYLES)[number];

export const BACKDROP_STYLE_SOLID: BackdropStyle = "solid";

/** 默认弱透明：老用户升级后外观不变；存储里没有该字段或值损坏时也落到这里。 */
export const DEFAULT_BACKDROP_STYLE: BackdropStyle = "soft";

/**
 * macOS 默认透明（mac 分支引入三档时的默认值，0.4.3 起的 mac 老用户外观不变）。
 * 平台由调用方传入，本模块不依赖 `platform/os`。
 */
export const MAC_DEFAULT_BACKDROP_STYLE: BackdropStyle = "clear";

/** 只在 macOS 可选的档位。 */
export const MAC_ONLY_BACKDROP_STYLES: ReadonlySet<BackdropStyle> = new Set(["glass"]);

/** 当前平台的默认档位。 */
export function defaultBackdropStyle(macOS = false): BackdropStyle {
  return macOS ? MAC_DEFAULT_BACKDROP_STYLE : DEFAULT_BACKDROP_STYLE;
}

/** 当前平台设置页可选的档位。 */
export function availableBackdropStyles(macOS = false): readonly BackdropStyle[] {
  return macOS ? BACKDROP_STYLES : BACKDROP_STYLES.filter((s) => !MAC_ONLY_BACKDROP_STYLES.has(s));
}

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

/**
 * 持久化值 → 档位；旧版本没有该字段 / 值非法 / 本平台不提供该档时回落平台默认
 * （Windows 弱透明，macOS 透明）。
 */
export function resolveBackdropStyle(value: unknown, macOS = false): BackdropStyle {
  if (!isBackdropStyle(value)) return defaultBackdropStyle(macOS);
  if (!macOS && MAC_ONLY_BACKDROP_STYLES.has(value)) return defaultBackdropStyle(macOS);
  return value;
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
