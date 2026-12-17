/**
 * 低图形模式的默认值。主线默认关闭；Win10 专版只改这一处为 `true` 即默认开启
 * （已经手动切过开关的用户以持久化值为准）。
 */
export const LOW_GRAPHICS_DEFAULT = false;

/** 挂在 `<html>` 上的标记属性，index.css 的低图形规则块只认它。 */
export const LOW_GRAPHICS_ATTR = "data-low-graphics";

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
