/** 临时编辑器的几何与动效常量。 */

/**
 * 临时编辑器与对话之间的缝（px）。与工作区常驻分栏一致为 0：两侧严丝合缝、只留 1px 边线，
 * 否则缝里会露出工作区底色，看起来像多出一条空白。
 */
export const PEEK_DOCK_GAP_PX = 0;

/** 宽度展开 + 内容从滑入侧平移进场。 */
export const PEEK_DOCK_TRANSITION_MS = 480;
export const PEEK_DOCK_EASING = "cubic-bezier(.2,.8,.2,1)";
export const PEEK_ENTER_DISTANCE_PX = 48;
/** 动画结束后再多等一点，才通知面板「已就位」（挂 Monaco 等重活）。 */
export const PEEK_SETTLE_SLACK_MS = 40;
/** 宽度比例以整数百分比展示。 */
export const PERCENT_SCALE = 100;

export const CONVERSATION_PANE_SELECTOR = "[data-conversation-pane]";
export const APP_ROOT_ID = "root";
/** 分隔条不在预览窗内，但在它上面按下指针不算「点了外面」。 */
export const PEEK_SPLITTER_ATTR = "data-chat-peek-splitter";

/** 热区的定位、光标和悬停短条由 `SplitterHitArea` 给，这里只补浮层里接指针和角标居中。 */
export const PEEK_SPLITTER_CLASS = "pointer-events-auto flex items-center justify-center";
export const PEEK_RATIO_BADGE_CLASS =
  "pointer-events-none absolute top-[40%] z-10 whitespace-nowrap rounded-md bg-surface-overlay px-2 py-0.5 text-caption text-fg shadow-lg";
