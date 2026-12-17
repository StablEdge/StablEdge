import { TYPE_SCALE_LEADING_PX, TYPE_SCALE_VAR } from "../../stores/typeScale";

/** 账户菜单宿主插件扩展槽：单菜单最多贡献项。 */
export const ACCOUNT_MENU_CONTRIBUTION_LIMIT = 8;

/** 弹层面板宽度（与侧栏展开态对齐）。 */
export const ACCOUNT_MENU_PANEL_WIDTH_CLASS = "w-72";

/** 面板与窗口上下边缘的安全边距（px）：定位留白与面板限高共用一个值。 */
export const ACCOUNT_MENU_VIEWPORT_MARGIN_PX = 12;

/**
 * 面板最大高度。`--overlay-available-height` 由 useOverlayPosition 按同一边距算出；
 * 首帧还没算出来时按视口高度减上下边距兜底，任何时候都不超出窗口。
 */
export const ACCOUNT_MENU_PANEL_MAX_HEIGHT = `min(var(--overlay-available-height, 100vh), calc(100vh - ${ACCOUNT_MENU_VIEWPORT_MARGIN_PX * 2}px))`;

/**
 * 「当月用量」分模型列表完整露出的行数。再往下只露下一行的模型名和半截 token 数，
 * 一眼能看出还能往下滚；超出在列表内滚动，大窗口下也不铺满整屏。
 */
export const ACCOUNT_MENU_MODEL_LIST_FULL_ROWS = 6;

/**
 * 分模型列表行间距，与 ModelUsageList 的 `space-y-1.5` 一致。tailwind 间距是 rem，
 * 根字号 15px 时实际是 5.625px，按 6px 算会每行累积误差，所以这里也写 rem。
 */
export const ACCOUNT_MENU_MODEL_ROW_GAP = "0.375rem";

/** 露出的那一行里 token 数（micro）一行可见的比例：裁掉下半截，渐隐也只盖这半截。 */
export const ACCOUNT_MENU_MODEL_PEEK_TOKEN_RATIO = 0.5;

/** 每行两行文字的行高，与 tailwind `text-caption` / `text-micro` 的 lineHeight 同一公式。 */
export const ACCOUNT_MENU_MODEL_NAME_LINE = `(var(${TYPE_SCALE_VAR.caption}) + ${TYPE_SCALE_LEADING_PX.caption}px)`;
export const ACCOUNT_MENU_MODEL_TOKEN_LINE = `(var(${TYPE_SCALE_VAR.micro}) + ${TYPE_SCALE_LEADING_PX.micro}px)`;

/** 行距 = 模型名行 + token 行 + 行间距。 */
const MODEL_ROW_PITCH = `(${ACCOUNT_MENU_MODEL_NAME_LINE} + ${ACCOUNT_MENU_MODEL_TOKEN_LINE} + ${ACCOUNT_MENU_MODEL_ROW_GAP})`;

/** 露出那一行的 token 数可见部分：渐隐只盖这一段，碰不到上面的模型名。 */
const MODEL_PEEK_TOKEN = `${ACCOUNT_MENU_MODEL_TOKEN_LINE} * ${ACCOUNT_MENU_MODEL_PEEK_TOKEN_RATIO}`;

/** 分模型列表限高：整行 × 行距 + 下一行的模型名 + 半截 token 数，随显示设置的字号档缩放。 */
export const ACCOUNT_MENU_MODEL_LIST_MAX_HEIGHT = `calc(${ACCOUNT_MENU_MODEL_LIST_FULL_ROWS} * ${MODEL_ROW_PITCH} + ${ACCOUNT_MENU_MODEL_NAME_LINE} + ${MODEL_PEEK_TOKEN})`;

/** 分模型列表的渐隐高度：正好是露出的半截 token 数。 */
export const ACCOUNT_MENU_MODEL_LIST_FADE = `calc(${MODEL_PEEK_TOKEN})`;

/** 滚动区上下渐隐遮罩的默认高度（px）；分模型列表另用 ACCOUNT_MENU_MODEL_LIST_FADE。 */
export const ACCOUNT_MENU_SCROLL_FADE_PX = 16;

/** 判断「已到顶 / 到底」时容忍的亚像素误差（px）：缩放下 scrollTop 可能是小数。 */
export const ACCOUNT_MENU_SCROLL_EDGE_EPSILON_PX = 1;

/** 滚动区经内联样式下发的 CSS 变量：遮罩高度与可选限高。 */
export const SCROLL_FADE_TOP_VAR = "--account-scroll-fade-top";
export const SCROLL_FADE_BOTTOM_VAR = "--account-scroll-fade-bottom";
export const SCROLL_AREA_MAX_HEIGHT_VAR = "--account-scroll-max-height";

/**
 * 滚动区样式：细滚动条（悬停显露）、滚轮不穿透到底下页面、上下渐隐遮罩。
 * 类名必须是字面量 Tailwind 才能扫描生成；遮罩只取 alpha，`--mask-opaque` 是不透明填充 token。
 * 限高变量未下发时 `max-height` 计算值无效，回落为 none。
 */
export const ACCOUNT_MENU_SCROLL_AREA_CLASS =
  "sd-hover-scroll overflow-y-auto overflow-x-hidden overscroll-contain max-h-[var(--account-scroll-max-height)] [mask-image:linear-gradient(to_bottom,transparent,var(--mask-opaque)_var(--account-scroll-fade-top),var(--mask-opaque)_calc(100%_-_var(--account-scroll-fade-bottom)),transparent)]";

/** 宿主扩展槽允许的 lucide 图标名（封闭枚举，禁止插件自带 SVG）。 */
export const ACCOUNT_MENU_ICON_NAMES = [
  "puzzle",
  "scan",
  "file-text",
  "settings-2",
  "external-link",
  "layers",
] as const;

export type AccountMenuIconName = (typeof ACCOUNT_MENU_ICON_NAMES)[number];
