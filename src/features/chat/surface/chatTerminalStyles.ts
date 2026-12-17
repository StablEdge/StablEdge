/**
 * 对话里的终端：只有一个区域，命令是输出的第一行；四周留白与终端画布同为 --chat-terminal-bg，
 * 输出比周围文字大一档（body）。颜色读 token，主题自定义不改这里。
 */

export const CHAT_TERMINAL_CLASS = "overflow-hidden rounded-chat-block bg-chat-terminal";

export const CHAT_TERMINAL_HEADER_CLASS =
  "flex w-full cursor-pointer select-none items-center gap-2 px-4 py-2.5 text-left text-caption text-fg-muted";

export const CHAT_TERMINAL_HEADER_ACTION_CLASS =
  "inline-flex items-center gap-1 rounded-chat-control px-1.5 py-0.5 text-micro text-fg-muted transition-colors hover:bg-chat-hover";

export const CHAT_TERMINAL_BODY_CLASS =
  "space-y-0.5 px-4 pb-4 font-mono text-body text-fg-secondary";

/** 只读 xterm 宿主：与外层终端雾块同底色（见 index.css 的 .terminal-canvas-host--chat）。 */
export const CHAT_TERMINAL_CANVAS_CLASS = "terminal-canvas-host--chat";

/** xterm 用 body 档字号，与静态输出一致。 */
export const CHAT_TERMINAL_FONT_TIER = "body";

/** 卡片默认只露出最后几行输出（尾部预览），点头部才展开全部。 */
export const CHAT_TERMINAL_TAIL_LINES = 4;

/**
 * 尾部预览里 xterm 的裁切高度：宿主在 body 档文字里，`4lh` 与静态输出 4 行（同为 body 行高）
 * 等高。须与 CHAT_TERMINAL_TAIL_LINES 一致。展开全部时高度改由 xterm 已输出行数决定
 * （LiveTerminalView 的 fitContent），这里只作测量前的占位。
 */
export const CHAT_TERMINAL_LIVE_TAIL_HEIGHT_CLASS = "h-[4lh]";

/**
 * 展开全部时的静态输出：不限高，展开到内容真实高度；万一有超宽内容，横向滚动条也只在
 * 悬停时出现（.sd-hover-scroll）。
 */
export const CHAT_TERMINAL_OUTPUT_FULL_CLASS = "sd-hover-scroll overflow-x-auto";

/** 输出超过这么多字符（按折行估算会超出预览行数）时顶部渐隐。 */
export const CHAT_TERMINAL_TAIL_FADE_MIN_CHARS = 320;
