/**
 * Markdown 高亮备注的常量。备注写在文件末尾的 HTML 注释块里：任何 Markdown 渲染器
 * 都不会显示它，本应用预览时先剥掉再渲染正文。
 *
 * v1：每条备注一个 `<mark>`。
 * v2：用户的话是 `<mark-user>`，Agent 的回复是 `<response-agent>`；带 `data-quote` 的
 * `<mark-user>` 是一条对话串的开头（正文里有高亮），追问和回复用 `data-for` 挂到它上面。
 */

/** 注释块开头；后面跟一个版本号，读的时候 v1 / v2 都认。 */
export const ANNOTATION_BLOCK_PREFIX = "<!-- stabledge:annotations";
export const ANNOTATION_BLOCK_VERSION = 2;
export const ANNOTATION_BLOCK_BEGIN = `${ANNOTATION_BLOCK_PREFIX} v${ANNOTATION_BLOCK_VERSION}`;
export const ANNOTATION_BLOCK_END = "-->";

/** v1 的单条备注标签。 */
export const LEGACY_MARK_TAG = "mark";
/** v2 用户发言（开头的标注和追问）与 Agent 回复的标签；sidecar 规则里写的是同一组名字。 */
export const USER_MARK_TAG = "mark-user";
export const AGENT_RESPONSE_TAG = "response-agent";

export const ANNOTATION_COLORS = ["yellow", "green", "blue", "red"] as const;
export type AnnotationColor = (typeof ANNOTATION_COLORS)[number];
/** 新建标注默认用蓝色（品牌色系）；黄色只作为用户手动挑选的一档。 */
export const DEFAULT_ANNOTATION_COLOR: AnnotationColor = "blue";

/** CSS Custom Highlight 名称，需与 annotations.css 里的 `::highlight()` 一致。 */
export const HIGHLIGHT_NAME_PREFIX = "sd-annotation-";
export const HIGHLIGHT_FLASH_NAME = "sd-annotation-flash";

/** 前后文长度：同一句话在文中出现多次时，靠前后文挑出用户标的那一处。 */
export const ANCHOR_CONTEXT_CHARS = 32;

/** 选区浮条「已复制」提示停留时长，与对话区选区浮条一致。 */
export const COPIED_FEEDBACK_MS = 900;

/** 点击备注定位后，原文闪烁提示的时长。 */
export const FLASH_DURATION_MS = 1600;

/** 从列表点「编辑」时，等平滑滚动结束再挂编辑弹层的时间。 */
export const SCROLL_SETTLE_MS = 350;

/** 高亮离视口顶部不足这个距离时，悬停气泡改到下方显示。 */
export const HOVER_CARD_FLIP_PX = 96;

/** 定位滚动时，高亮离可视区顶部留出的比例，避免贴着边缘。 */
export const SCROLL_TARGET_RATIO = 0.3;

/** 列表 / 气泡里原文摘录的最大字数。 */
export const QUOTE_PREVIEW_CHARS = 80;

/**
 * 把预览里选中的文字对回源文件行号时，取选区开头 / 结尾各这么多字去源文件里找：
 * 渲染后的文字少了 Markdown 符号，整段原样匹配常常失败，首尾短片段更稳。
 */
export const SOURCE_PROBE_CHARS = 24;

export const ANNOTATION_ID_PREFIX = "a-";
/** 追问的 id 前缀；Agent 回复用 `r-`，由 sidecar 规则约定，前端只在缺 id 时补。 */
export const FOLLOW_UP_ID_PREFIX = "u-";
export const RESPONSE_ID_PREFIX = "r-";
export const ANNOTATION_ID_LENGTH = 8;

/** CSS Custom Highlight：已有 Agent 回复的标注下划线、挑选模式里被选中的标注。 */
export const HIGHLIGHT_REPLIED_NAME = "sd-annotation-replied";
export const HIGHLIGHT_PICKED_NAME = "sd-annotation-picked";

/** 发给 Agent 的引用标记：`<annotations:{...}>`，只带路径和行号。 */
export const ANNOTATION_MARKER_PREFIX = "<annotations:";
export const ANNOTATION_MARKER_SUFFIX = ">";
export const ANNOTATION_REF_ATTR = "data-annotation-ref";

/** 发送按钮上「已发送 / 已排队」提示停留时长。 */
export const SEND_FEEDBACK_MS = 1600;

/** 悬停气泡里 Agent 回复的最大字数。 */
export const REPLY_PREVIEW_CHARS = 160;
