/**
 * 折纸燕子标志（`FoldSwallowMark`）的品牌常量：形状、配色、悬停扫色的节奏。
 *
 * 依据 `logo-design/final/titlebar-v2/titlebar-fold-hover.html` 方案 3「柔和地扫过去」：
 * 平时是黑白灰折纸（随主题换一套），鼠标放上去从左往右一列一列淡入成 D 版三色蓝，
 * 移开后同一套列延迟从左往右变回去。
 *
 * 色值是品牌素材色，只在这里写成具名常量：不进主题 token，也不进 token 基线。
 */

/** 折纸的三块：左半边翅膀、中间折痕、右半边与尾巴。顺序即原 D 版三条路径的顺序。 */
export type FoldPart = "left" | "crease" | "right";

export const FOLD_PARTS: readonly FoldPart[] = ["left", "crease", "right"];

/**
 * 8×8 像素格，坐标 x=0..7、y=0..7，列号 c 从图形最左一格算 0（与落地说明第 3 节一致）。
 * L=左半 `l`，M=中间折线 `m`，D=右半 `d`，`.`=空。与稿里的 FOLD 逐字一致。
 */
export const FOLD_GRID: readonly string[] = [
  "....LM..",
  "..LLM...",
  "..LLMD..",
  "LLLMMDDD",
  ".LMMMDD.",
  "...MMD..",
  "....MDD.",
  "......DD",
];

/** 格子字母到折纸块的对应。 */
export const FOLD_GRID_PART: Readonly<Record<string, FoldPart>> = {
  L: "left",
  M: "crease",
  D: "right",
};

/**
 * 两种画布（落地说明第 3 节），图形相同：
 * - PADDED：四周各留一格，标题栏用（10 格 × 2px = 20px）；
 * - TIGHT：不留边，新建对话页用（8 格 × 8px = 64px）。
 */
export const FOLD_VIEWBOX = {
  PADDED: "-1 -1 10 10",
  TIGHT: "0 0 8 8",
} as const;

export type FoldViewBox = (typeof FOLD_VIEWBOX)[keyof typeof FOLD_VIEWBOX];

/** 悬停后的 D 版三色蓝，两种主题共用。 */
export const FOLD_BLUE_COLORS: Readonly<Record<FoldPart, string>> = {
  left: "#4DA6FF",
  crease: "#0077FF",
  right: "#0055D4",
};

/** 平时的黑白灰：深色主题白灰、浅色主题灰黑（与官网导航两份折纸同值）。 */
export const FOLD_REST_COLORS: Readonly<Record<"dark" | "light", Record<FoldPart, string>>> = {
  dark: { left: "#FFFFFF", crease: "#DDE3EC", right: "#AEB7C4" },
  light: { left: "#454C58", crease: "#262A32", right: "#0C0C0C" },
};

/** 每一列比左边一列晚开始的毫秒数（稿里默认「中」档）。 */
export const FOLD_SWEEP_STEP_MS = 35;

/**
 * 单列淡入 / 淡出时长（毫秒）。缓动是 CSS 关键字 ease-out，即 cubic-bezier(0,0,0.58,1)，
 * 写在组件类上（Tailwind 的 `ease-out` 类是另一条曲线 (0,0,0.2,1)，不用它）。
 */
export const FOLD_SWEEP_DURATION_MS = 200;

/**
 * 两种动效（落地说明第 4 节、6.3）：
 * - HOVER_SWEEP：平时黑白灰，悬停扫成蓝、移开扫回去（标题栏小燕子）；
 * - ENTRY：出现时走一遍黑白灰→蓝的进入动画后一直是蓝色，鼠标移上去再走一遍（新建对话页大燕子）。
 */
export const FOLD_VARIANT = {
  HOVER_SWEEP: "hover-sweep",
  ENTRY: "entry",
} as const;

export type FoldVariant = (typeof FOLD_VARIANT)[keyof typeof FOLD_VARIANT];

/** ENTRY 进入动画开始前先停的毫秒数（这段时间显示黑白灰）。全程 200 + 7×35 + 200 = 645ms。 */
export const FOLD_ENTRY_WAIT_MS = 200;

/**
 * ENTRY 悬停重播每列先退回黑白灰的毫秒数，之后用 FOLD_SWEEP_DURATION_MS 变回蓝色。
 * 关键帧里退回黑白灰的位置 37.5% = 120 / 320，改这两个数时同步改 index.css 的 sd-fold-replay-a/b。
 */
export const FOLD_REPLAY_DIP_MS = 120;

/** ENTRY 悬停重播每列总时长：120 + 200 = 320ms；全程 7×35 + 320 = 565ms。 */
export const FOLD_REPLAY_DURATION_MS = FOLD_REPLAY_DIP_MS + FOLD_SWEEP_DURATION_MS;

/** 标题栏尺寸：20px，悬停热区四周各多 4px（共 28px）。 */
export const FOLD_TITLEBAR_SIZE_PX = 20;
export const FOLD_TITLEBAR_HIT_SLOP_PX = 4;

/**
 * 新建对话页欢迎语上方的大标志：64px、不留边画布，每格 8px，125% / 150% 下 10 / 12 个设备像素。
 * 以后改大小只有 32、64、96 三档能在 100%、125%、150% 下都保持整数格。
 */
export const FOLD_EMPTY_STATE_SIZE_PX = 64;

/**
 * 新建对话页横排（落地说明 6.1）里燕子和文字之间要不要那条竖线。用户还没最终确认：
 * 改成 false 就去掉线，燕子到文字仍是一个 FOLD_EMPTY_STATE_GAP_PX（24px），不会变成 48px。
 */
export const FOLD_EMPTY_STATE_SHOW_DIVIDER = true;

/**
 * 新建对话页横排里燕子、竖线、文字之间的间距（像素）。燕子和竖线都是固定像素，
 * 间距也固定，不用 rem 类（gap-6 会跟着用户字号变，默认 15px 字号下只有 22.5px）。
 */
export const FOLD_EMPTY_STATE_GAP_PX = 24;
