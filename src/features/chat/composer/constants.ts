/** 输入框编辑区的交互常量（chip 拖拽放大镜、chip 光标边界、Tab 缩进）。 */

/** 放大镜倍率。 */
export const LOUPE_ZOOM = 1.6;
/** 放大镜窗孔尺寸（胶囊）。 */
export const LOUPE_WIDTH_PX = 132;
export const LOUPE_HEIGHT_PX = 46;
/** 窗孔下沿与插入点所在行上沿的间距。 */
export const LOUPE_LINE_GAP_PX = 10;
/** 窗孔贴近视口边缘时留的边距。 */
export const LOUPE_VIEWPORT_EDGE_PX = 8;

/** 选中文字拖动的放大气泡里，插入竖线左右各显示几个字。 */
export const TEXT_LOUPE_SIDE_CHARS = 4;
/** 选中文字拖动的跟手预览（chip 样式）最多显示几个字，其余由 CSS 截断成省略号。 */
export const TEXT_DRAG_PREVIEW_MAX_CHARS = 40;
/** 跟手预览挂在指针右下方这么远，不挡住落点和插入光标。 */
export const TEXT_DRAG_PREVIEW_OFFSET_PX = 12;

/** 跟手 chip 拖动中的放大比例。 */
export const DRAG_GHOST_SCALE = 1.06;
/** 松手落位 / 取消回位的滑动时长；兜底定时器在其后再等一点，防止 transitionend 丢失。 */
export const DRAG_SETTLE_MS = 160;
export const DRAG_SETTLE_FALLBACK_MS = DRAG_SETTLE_MS + 60;

/**
 * 输入框之间复制粘贴 chip 用的剪贴板格式，值是带 marker 的消息原文。
 * 同时写一份可读的 text/plain，粘到别的应用里不会出现 marker 或关闭按钮的 ×。
 */
export const COMPOSER_CLIPBOARD_MIME = "application/x-stabledge-composer";
/**
 * 与 {@link COMPOSER_CLIPBOARD_MIME} 同时写入：选区里技能 / 提及 chip 的名字（JSON 的
 * ChipHints）。只有复制时确实是 chip 的 `#name` / `@name` 粘贴后才还原成 chip。
 */
export const COMPOSER_CLIPBOARD_HINTS_MIME = "application/x-stabledge-composer-hints";

/** 整段粘贴内容是一条这些协议的链接时落成网页引用 chip。 */
export const LINK_CHIP_PROTOCOLS: readonly string[] = ["http:", "https:"];
/** 去掉展示名里的 `www.` 前缀。 */
export const LINK_TITLE_WWW_PREFIX = "www.";
/** Ctrl+Shift+V（粘贴为纯文本）按下后，在这么久内到达的 paste 事件不做任何 chip 转换。 */
export const PLAIN_PASTE_WINDOW_MS = 1000;

/**
 * 粘贴文本超过这么多行就不交给原生 insertText：Blink 会逐行插段落，上千行能卡死主线程。
 * 字符数阈值复用发送时的长文本转存阈值（`LONG_TEXT_THRESHOLD`）。
 */
export const LARGE_PASTE_LINE_THRESHOLD = 300;
/** `URL.createObjectURL` 产出的地址前缀：只有这种缩略图要由输入框负责 revoke。 */
export const OBJECT_URL_PREFIX = "blob:";
/** 超长粘贴存成附件时的文件名前缀与扩展名。 */
export const PASTED_TEXT_FILE_PREFIX = "pasted-text-";
export const PASTED_TEXT_FILE_EXT = ".txt";
/**
 * 粘贴图片从放出占位到「编码完成 + Host 确认剪贴板不是文件列表」最多等这么久；超时撤掉占位并提示重新粘贴，
 * 不让发送按钮一直被未落盘的图片挡住。落盘本身（`CHAT_ATTACHMENT_SAVE_PASTE`）不计入。
 */
export const PASTED_IMAGE_TIMEOUT_MS = 10_000;

/**
 * chip 光标锚点：行首 / 行尾的 chip 旁边缺少同一行的文本节点时补一个只含它的文本节点。
 * Chromium 在「行尾 chip 之后」没有文本可落，输入法组字会把光标挪进 chip 内部、吞掉组字结果，
 * 点在 chip 右侧也落不到可输入的位置；行首 chip 之前同理（点击会落到上一行末尾）。
 * 选 U+FEFF 而不是 U+200B：`String.prototype.trim()` 与正则 `\s` 都把它当空白，已有的判空、
 * 触发词判断不会被它干扰；序列化时整体剥掉，不进消息正文。
 */
export const CHIP_CARET_ANCHOR = "\uFEFF";
/** 编辑区文本里的换行（`white-space: pre-wrap` 下与 `<br>` 等效）。 */
export const COMPOSER_LINE_BREAK = "\n";
/** 编辑区里的换行元素与块级行元素（标签名）。 */
export const LINE_BREAK_TAG = "BR";
export const BLOCK_LINE_TAGS: readonly string[] = ["DIV", "P"];

/** Tab 缩进单位：一个制表符（显示宽度见 `COMPOSER_TAB_SIZE_CLASS`）。 */
export const INDENT_UNIT = "\t";
/** Shift+Tab 时，行首没有制表符也按这么多个空格算一级缩进（兼容贴进来的空格缩进）。 */
export const OUTDENT_SPACE_COUNT = 4;
