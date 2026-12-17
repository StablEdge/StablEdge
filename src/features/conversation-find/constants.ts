/** 对话内查找（Ctrl/Cmd+F）常量：高亮名、DOM 属性、动画时长与胶囊尺寸。 */

/** CSS Custom Highlight 注册名；与 conversationFind.css 的 `::highlight()` 一致。 */
export const FIND_HIGHLIGHT_MATCH = "sd-find-match";
export const FIND_HIGHLIGHT_CURRENT = "sd-find-current";
/** 当前命中压过其它命中（两者范围不重叠，priority 只为保险）。 */
export const FIND_CURRENT_PRIORITY = 1;

/** 可搜索正文的根节点属性（用户气泡、助手正文块、提示条）。 */
export const FIND_SEGMENT_ATTR = "data-conversation-find-segment";
/**
 * 只供一次性跳转定位、不参与查找的锚点属性（提问卡、确认卡）：提醒条「查看」/ 镜像定位按段 id
 * 找到这张卡并闪现，卡片文字不进 Ctrl+F 的命中与高亮。
 */
export const REVEAL_ANCHOR_ATTR = "data-conversation-reveal-segment";
/**
 * 命中所在根节点：NoticeStrip 等据此自动展开。不支持 Highlight API 或没有关键词时（全局搜索 /
 * 通知 / 问题卡等一次性跳转），落点改用公共的跳转高亮（features/jump-highlight）闪现底色。
 */
export const FIND_ACTIVE_ATTR = "data-conversation-find-active";
/** 正文里不参与匹配的界面文字：按钮、装饰、代码块标题条、公式的 MathML 副本。 */
export const FIND_SKIP_SELECTOR = [
  "button",
  "[aria-hidden='true']",
  "[data-find-skip]",
  "[class*='codeHighlighter-header']",
  ".katex-mathml",
].join(",");
/** 块级元素：跨块的文本之间补一个分隔符，避免把两段首尾拼成假命中。 */
export const FIND_BLOCK_SELECTOR =
  "p,div,li,pre,blockquote,h1,h2,h3,h4,h5,h6,td,th,tr,table,ul,ol,dl,dt,dd,section,article";
export const FIND_BLOCK_SEPARATOR = "\n";

/** 目标轮次 / 折叠内容要几帧才挂载出来；超过即放弃定位到关键词，退回段落。 */
export const FIND_REVEAL_MAX_FRAMES = 30;
/** 折叠展开动画结束后再校正一次位置（Collapse 220ms + 余量）。 */
export const FIND_REVEAL_SETTLE_MS = 280;
/** DOM 变化（流式出字、折叠挂载）后的重绘节流：合并到下一帧。 */
export const FIND_REPAINT_OBSERVER_OPTIONS: MutationObserverInit = {
  childList: true,
  subtree: true,
  characterData: true,
};

/** 胶囊进入 / 退出动画时长；该停动效（shared/ui/motion）或低图形模式下不播。 */
export const FIND_CAPSULE_ENTER_MS = 180;
export const FIND_CAPSULE_EXIT_MS = 140;
export const FIND_CAPSULE_ENTER_CLASS = "sd-find-capsule-enter";
export const FIND_CAPSULE_EXIT_CLASS = "sd-find-capsule-exit";

/** 胶囊理想宽度；右侧空白不够时盖住标签栏右段。 */
export const FIND_CAPSULE_WIDTH_PX = 320;
/** 可用宽度低于它就进入紧凑形态：盖住整条标签栏（含右侧按钮）。 */
export const FIND_CAPSULE_COMPACT_BELOW_PX = 240;
/** 紧凑形态下与标签栏两端的留白。 */
export const FIND_CAPSULE_EDGE_GAP_PX = 4;
export const FIND_ICON_SIZE = 14;

/** 快捷键提示（键名不翻译）。 */
export const FIND_KEY_HINT_NEXT = "Enter";
export const FIND_KEY_HINT_PREV = "Shift+Enter";
export const FIND_KEY_HINT_CLOSE = "Esc";
