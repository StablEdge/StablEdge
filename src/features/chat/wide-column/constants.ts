/**
 * 对话区排版（0.4.5 §三十五）：消息列宽度分档，以及只作用在对话视图的字体。
 *
 * 宽度：「自动」按对话栏自身宽度在标准与宽之间切换（侧栏、编辑器、分组、常驻抽屉占掉宽度后
 * 自动退档），标准 / 宽 / 铺满三档固定。列宽落在 CSS 变量上（index.css 按 `data-chat-tier`
 * 覆盖），实际宽度仍受对话栏可用宽度限制；问题导航可见时两侧再各让出刻度的位置。
 * 字体由 useChatTypography 写在对话视图根节点上，不改全局；字号就是全局字号，不单独覆盖。
 */
import {
  CHAT_COLUMN_WIDTH_WIDE,
  type ChatColumnWidth,
  type ChatFontFamilyOverride,
} from "../../../shared/theme/chatLayout";
import { MONO_FONT_STACK } from "../../../stores/typeScale";

/** 自动模式下按宽度进入的档位，从窄到宽；都不够宽时为标准档。自动档不会选到铺满。 */
export type ChatAutoTier = typeof CHAT_COLUMN_WIDTH_WIDE;
export const CHAT_AUTO_TIERS: readonly ChatAutoTier[] = [CHAT_COLUMN_WIDTH_WIDE];

/**
 * 对话栏宽度（px，消息列表滚动容器的外框宽，含两侧内边距）达到这里就进入该档。
 * 不扣问题导航的让位：导航在第二个问题出现时才显示，扣了的话临界宽度下发第二条消息
 * 就会换档；让位已经在 CSS 的列宽夹取里算进去了。
 */
export const CHAT_COLUMN_TIER_MIN_WIDTH_PX: Record<ChatAutoTier, number> = {
  wide: 1080,
};

/** 滞回：已在某档时，宽度要比断点再窄这么多才退档，拖动分栏时不会在断点附近来回跳。 */
export const CHAT_COLUMN_TIER_HYSTERESIS_PX = 24;

/** 有固定上限的档位；铺满不设上限，自定义的上限是用户设的像素值（`--chat-column-custom`）。 */
export type ChatCappedColumnWidth = Exclude<ChatColumnWidth, "fill" | "custom">;

/**
 * 消息列与输入框的最大宽度上限（rem）。标准档 48rem 与原先的 `max-w-3xl` 相同。
 * 值写在 index.css（`--chat-column-cap`），这里是对照表，单测校验两边一致。
 */
export const CHAT_COLUMN_MAX_REM: Record<ChatCappedColumnWidth, number> = {
  standard: 48,
  wide: 72,
};

/**
 * 铺满档每侧的留白（在消息列表两侧内边距之外再加）：`clamp(最小, 可用宽 × 比例, 最大)`。
 * 问题导航可见时取它和导航让位中较大的一个。
 */
export const CHAT_FILL_MARGIN = { minPx: 24, ratio: 0.03, maxPx: 64 } as const;

/**
 * 消息列表滚动容器、输入框外框每侧的内边距（rem，`px-6` / `p-6`；中断卡片的
 * `calc(100% - 3rem)` 就是两侧各一份）。随全局字号变，所以用 rem 不用 px。
 */
export const CHAT_COLUMN_INLINE_PAD_REM = 1.5;

/**
 * 问题导航收起时的刻度宽度与刻度离对话区边缘的间距（px），与 index.css `.sd-questionNav` 的
 * `--question-nav-collapsed-width` / `--question-nav-inline-gap` 一致（单测校验）。
 */
export const QUESTION_NAV_COLLAPSED_WIDTH_PX = 22;
export const QUESTION_NAV_INLINE_GAP_PX = 8;

/** 问题导航可见时，可用宽度每侧再让出的宽度：刻度宽 + 间距，刻度不会压到正文。 */
export const CHAT_NAV_GUTTER_PX = QUESTION_NAV_COLLAPSED_WIDTH_PX + QUESTION_NAV_INLINE_GAP_PX;

/** 铺满档的轮次高度缓存按对话栏宽度分桶（px），宽度变化跨桶才作废。 */
export const CHAT_FILL_WIDTH_BUCKET_PX = 8;

/**
 * 量 `cqw` 的容器（`container-type: inline-size`）的类名，只挂在消息列表外层与输入框外层
 * （提示条、中断卡片在输入框外层里）。不能给根节点的所有子元素都挂：inline-size containment
 * 让元素宽度不再由内容决定，靠内容撑宽的元素会塌掉。这两层都是拉伸或 inset-x-0 定宽的。
 */
export const CHAT_COLUMN_CONTAINER_CLASS = "chat-column-container";

/** 对话视图根节点上的宽度档属性；标准档不挂。 */
export const CHAT_TIER_ATTR = "data-chat-tier";

/** 问题导航可见时挂在对话视图根节点上的属性，index.css 据此打开列宽让位。 */
export const CHAT_NAV_GUTTER_ATTR = "data-chat-nav-gutter";

/** 消息列与输入框最大宽度的 CSS 变量（tailwind 的 `max-w-chat` 读它）。 */
export const CHAT_COLUMN_MAX_VAR = "--chat-column-max";

/** 有上限档位的上限变量。 */
export const CHAT_COLUMN_CAP_VAR = "--chat-column-cap";

/**
 * 自定义列宽的变量（带 px 单位），写在对话视图根节点的行内样式上：平时由 useChatColumnTier 按
 * store 写，拖动手柄时逐帧直接写（不走 React、不写持久化）。`custom` 档把它当上限。
 */
export const CHAT_COLUMN_CUSTOM_VAR = "--chat-column-custom";

/**
 * 对话栏可用宽度：容器宽（`cqw`，容器是消息列表与输入框外层两个块）减两侧内边距。
 * 用容器单位而不是百分比，是因为 `max-w-chat` 的使用处父元素不一样（内容列的父元素带内边距，
 * 提示条、中断卡片的父元素不带），百分比会算出不同的列宽。
 */
export const CHAT_COLUMN_AVAIL_VAR = "--chat-column-avail";

/** 每侧内边距的变量。 */
export const CHAT_COLUMN_PAD_VAR = "--chat-column-pad";

/** 问题导航让位的变量：导航不可见时为 0。 */
export const CHAT_NAV_GUTTER_VAR = "--chat-nav-gutter";

/** 对话字体覆盖时挂在根节点上的属性；index.css 只在带属性的子树里替换字体。 */
export const CHAT_FONT_FAMILY_ATTR = "data-chat-font-family";

/** 对话字体栈的变量。 */
export const CHAT_FONT_FAMILY_VAR = "--chat-font-family";

/** 对话字体三类的字体栈；「系统默认」不覆盖，跟随显示设置里的字体。 */
export const CHAT_FONT_STACKS: Record<ChatFontFamilyOverride, readonly string[]> = {
  sans: ["Inter", "Microsoft YaHei UI", "PingFang SC", "Noto Sans SC", "system-ui", "sans-serif"],
  serif: ["Source Han Serif SC", "Noto Serif SC", "Songti SC", "SimSun", "serif"],
  mono: MONO_FONT_STACK,
};
