/**
 * 低图形模式的默认值。主线默认关闭；Win10 专版只改这一处为 `true` 即默认开启
 * （已经手动切过开关的用户以持久化值为准）。
 */
export const LOW_GRAPHICS_DEFAULT = false;

/**
 * 宿主图形性能判定对低图形模式的锁定状态（仅 Linux 会离开 `none`，见
 * `features/graphics-capability`）。`pending`：判定未返回，先按低图形渲染但不在设置里锁开关；
 * `locked`：判为低性能，低图形模式固定开启、用户关不掉。
 */
export const LOW_GRAPHICS_LOCK = {
  NONE: "none",
  PENDING: "pending",
  LOCKED: "locked",
} as const;
export type LowGraphicsLock = (typeof LOW_GRAPHICS_LOCK)[keyof typeof LOW_GRAPHICS_LOCK];

/** 挂在 `<html>` 上的标记属性，index.css 的低图形规则块只认它。 */
export const LOW_GRAPHICS_ATTR = "data-low-graphics";

/** 挂在 `<html>` 上的窗口圆角开关（Linux 专用），index.css 的「Linux 窗口圆角」规则块只认它。 */
export const WINDOW_CORNERS_ATTR = "data-window-corners";
export const WINDOW_CORNERS_ROUNDED = "rounded";

/**
 * 几何变化停下后再回查一次展开态：宿主的最大化 / 全屏标记可能比尺寸事件晚到一拍，
 * 只按帧查会停在旧值上。
 */
export const WINDOW_CORNERS_SETTLE_MS = 150;

/** 岛形态标记（`islandController` / `IslandShell` 写入），岛形态的形状由小球 / 胶囊自己画。 */
export const APP_FORM_ATTR = "data-app-form";
export const APP_FORM_ISLAND = "island";

/**
 * 把 --density 钉回 1 的类（index.css）：按像素对齐的区块（编辑器、终端、画布、表格、
 * 侧栏对齐网格、按行高定位的菜单）挂在根上，主题调密度时内部间距不跟着缩放。
 */
export const DENSITY_FIXED_CLASS = "density-fixed";

/**
 * AI 回复底板（主题 token `--assistant-message-*`）：只挂在对话区助手轮的 TurnBlock 根上。
 * 样式见 features/chat/render-window/assistantMessagePanel.css；毛玻璃规则由 themeTokenCss 按需生成。
 */
export const ASSISTANT_MESSAGE_CLASS = "se-assistant-message";
