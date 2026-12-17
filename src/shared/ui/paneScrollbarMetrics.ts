/**
 * 贴着分界线的主滚动区用的宽滚动条（方案 C）。
 *
 * 同一组值有两份：`index.css` `:root` 的 CSS 变量给 `::-webkit-scrollbar` 和 Monaco / xterm
 * 的覆盖规则用，这里的常量给 Monaco 选项用；两份由 `paneScrollbarCss.test.ts` 锁成一致。
 */

/** 滚动条占位，也就是能点到的宽度（px）。 */
export const PANE_SCROLLBAR_SIZE_PX = 12;
/** 滑块平时的可见粗细（px），在占位里居中。 */
export const PANE_SCROLLBAR_THUMB_PX = 4;
/** 鼠标在滑块上或正在拖时的粗细（px）。 */
export const PANE_SCROLLBAR_THUMB_HOVER_PX = 8;

/** 与上面三个常量一一对应的 CSS 变量名。 */
export const PANE_SCROLLBAR_CSS_VAR = {
  SIZE: "--pane-scrollbar-size",
  THUMB: "--pane-scrollbar-thumb",
  THUMB_HOVER: "--pane-scrollbar-thumb-hover",
} as const;

/** 原生滚动区的宽滚动条类；与 `sd-hover-scroll` 叠用时仍是悬停才出现。 */
export const PANE_SCROLL_CLASS = "sd-pane-scroll";
/** Monaco 宿主元素的类：主编辑器与并排 diff 的滑块悬停变粗只对它生效。 */
export const PANE_MONACO_CLASS = "sd-pane-monaco";
/** 终端工作区 xterm 宿主的类；对话里的终端卡片不带它，仍是 6px。 */
export const PANE_TERMINAL_CLASS = "terminal-canvas-host--pane";
