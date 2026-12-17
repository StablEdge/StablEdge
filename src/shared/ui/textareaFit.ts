/** AutoGrowTextarea 的纯函数：量高度、单行去换行。单独成文件，组件文件只导出组件。 */

/** 读不到行高（`normal`、jsdom）时的兜底：text-body 约 20px。 */
const FALLBACK_LINE_HEIGHT_PX = 20;
const LINE_HEIGHT_PER_FONT_SIZE = 1.5;
/** 浮点误差容差：内容高度超出上限不到半像素不出滚动条。 */
const OVERFLOW_EPSILON_PX = 0.5;
const NEWLINE_RE = /\r\n|\r|\n/g;

/** 单行模式：换行一律换成空格（粘贴、拖放进来的多行文本也一样）。 */
export function stripNewlines(text: string): string {
  return text.replace(NEWLINE_RE, " ");
}

function px(value: string): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * 按 scrollHeight 算高度，夹在 `minRows` 与 `maxRows` 行之间；超过上限出滚动条。
 * 不用 CSS `field-sizing: content`：jsdom 不支持，测试量不到高度。
 * 外层 class 另给 `max-h-*` 时由 CSS 封顶，是否滚动按实际是否装得下判断。
 */
export function fitTextareaHeight(el: HTMLTextAreaElement, minRows: number, maxRows?: number) {
  const style = window.getComputedStyle(el);
  const lineHeight =
    px(style.lineHeight) ||
    px(style.fontSize) * LINE_HEIGHT_PER_FONT_SIZE ||
    FALLBACK_LINE_HEIGHT_PX;
  const paddingY = px(style.paddingTop) + px(style.paddingBottom);
  const borderY = px(style.borderTopWidth) + px(style.borderBottomWidth);
  el.style.height = "auto";
  // Tailwind preflight 统一 border-box：scrollHeight 含内边距不含边框，补上边框才是外框高度。
  const content = el.scrollHeight + borderY;
  const min = minRows * lineHeight + paddingY + borderY;
  const max = maxRows ? maxRows * lineHeight + paddingY + borderY : Number.POSITIVE_INFINITY;
  el.style.height = `${Math.min(Math.max(content, min), max)}px`;
  const clipped = el.scrollHeight > el.clientHeight + 1 && el.clientHeight > 0;
  el.style.overflowY = content > max + OVERFLOW_EPSILON_PX || clipped ? "auto" : "hidden";
}
