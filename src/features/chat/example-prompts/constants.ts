/**
 * 新对话示例卡 v2（11-18 用户定，进 0.4.5）：卡位、布局档位和样式。
 * 动画参数见 motionConstants.ts，预置内容见 presets.ts。
 */

export const EXAMPLE_PROMPTS_TITLE_KEY = "empty.examplesTitle";
export const EXAMPLE_MORE_PILL_KEY = "empty.examples.morePill";
export const EXAMPLE_MENU_LABEL_KEY = "empty.examples.menu";
export const EXAMPLE_MENU_HIDE_KEY = "empty.examples.hideCard";

/** 布局档位：常规 4 列 × 4 排；分屏窄栏 2 列 × 4 排；栏宽不到 360px 时 1 列最多 3 张，不模糊。 */
export type ExampleLayoutTier = "regular" | "compact" | "narrow";

export interface ExampleLayout {
  tier: ExampleLayoutTier;
  cols: number;
  /** 打开「显示更多示例」时最多几张。 */
  maxCards: number;
  /** 这一档能不能折叠（模糊 + 下滑展开）。 */
  foldable: boolean;
  /** 待办卡（或待办摞）占几列：分屏窄栏横跨两列。 */
  todoSpan: number;
  /** 待办能不能叠成一摞；一列的窄档太窄，只放顶上那件。 */
  stackable: boolean;
}

export const EXAMPLE_LAYOUTS: Record<ExampleLayoutTier, ExampleLayout> = {
  regular: { tier: "regular", cols: 4, maxCards: 16, foldable: true, todoSpan: 1, stackable: true },
  compact: { tier: "compact", cols: 2, maxCards: 8, foldable: true, todoSpan: 2, stackable: true },
  narrow: { tier: "narrow", cols: 1, maxCards: 3, foldable: false, todoSpan: 1, stackable: false },
};

/** 卡片区内宽低于这个值就排成一列（太窄了，展开会把输入框挤没）。 */
export const EXAMPLE_NARROW_MAX_WIDTH_PX = 360;

/** 插件卡上限（Q6）：总数不超过全部卡位的一半、单个插件最多 3 张；第一排至少留一张应用自己的卡。 */
export const EXAMPLE_PLUGIN_SHARE_DIVISOR = 2;
export const EXAMPLE_PLUGIN_MAX_PER_PLUGIN = 3;
export const EXAMPLE_FIRST_ROW_APP_MIN = 1;

/** 折叠时第一排下面露出的高度（px），盖在渐进模糊下面。 */
export const EXAMPLE_PEEK_HEIGHT_PX = 96;

/** 行距（px），和网格的 gap-y-4、EXAMPLE_REST_CLASS 的 pt-4 一致。 */
export const EXAMPLE_REST_GAP_PX = 16;

/**
 * 卡片区根节点上的标记：展开中 / 已展开时挂上，对话视图根节点据此变成可滚动。
 * exampleCards.css 里写的是同一个属性名，改名要两边一起改。
 */
export const EXAMPLE_REVEAL_ATTR = "data-example-reveal";

export const EXAMPLE_CARD_ICON_SIZE = 16;
export const EXAMPLE_PILL_ICON_SIZE = 14;

export const EXAMPLE_PROMPTS_WRAP_CLASS = "shrink-0 px-6 pb-6";
/** 卡片区外层的 data-testid；居中布局按它量卡片区高度（见 useEmptyCenterBalance）。 */
export const EXAMPLE_PROMPTS_TEST_ID = "chat-example-prompts";
export const EXAMPLE_PROMPTS_WRAP_COMPACT_CLASS = "shrink-0 px-4 pb-4";
export const EXAMPLE_PROMPTS_INNER_CLASS = "max-w-chat mx-auto space-y-3";
export const EXAMPLE_PROMPTS_INNER_COMPACT_CLASS = "max-w-none space-y-3";

export const EXAMPLE_PROMPTS_TITLE_CLASS =
  "pl-1 text-caption font-semibold uppercase tracking-wider text-fg-subtle";

/** 列数写全类名，Tailwind 才扫得到。行距 16px 给待办摞的堆叠层留位置。 */
export const EXAMPLE_GRID_COLS_CLASS: Record<ExampleLayoutTier, string> = {
  regular: "grid grid-cols-4 gap-x-3 gap-y-4",
  compact: "grid grid-cols-2 gap-x-3 gap-y-4",
  narrow: "grid grid-cols-1 gap-y-2",
};

/**
 * 第一排以下的几排：上内边距 = 行距。折叠时限高裁掉，只露一截。
 * 不能用绝对定位悬在外面：输入区是容器查询容器（带布局隔离），溢出的部分不算可滚动区域。
 */
export const EXAMPLE_REST_CLASS = "relative pt-4";
export const EXAMPLE_REST_FOLDED_CLASS = "overflow-hidden";
export const EXAMPLE_REST_GRID_CLASS = "sd-example-rest";
/** 折叠标记，exampleCards.css 据此把被盖住的卡片调淡。 */
export const EXAMPLE_FOLDED_ATTR = "data-folded";

export const EXAMPLE_CARD_SHELL_CLASS =
  "group relative rounded-2xl border border-transparent bg-surface-elevated transition-colors hover:border-line hover:bg-surface-hover focus-within:border-line";
export const EXAMPLE_CARD_SHELL_NARROW_CLASS =
  "group relative rounded-xl border border-transparent bg-surface-elevated transition-colors hover:border-line hover:bg-surface-hover focus-within:border-line";
export const EXAMPLE_CARD_BUTTON_CLASS =
  "flex h-full min-h-28 w-full flex-col justify-between gap-2 rounded-2xl p-4 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-focus";
export const EXAMPLE_CARD_BUTTON_NARROW_CLASS =
  "flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-focus";
/** 悬停菜单让出右上角，文字不压在「⋯」上。 */
export const EXAMPLE_CARD_TEXT_CLASS = "line-clamp-2 pr-6 text-body leading-snug text-fg-muted";
export const EXAMPLE_CARD_TEXT_NARROW_CLASS =
  "min-w-0 flex-1 truncate pr-6 text-body text-fg-muted";
export const EXAMPLE_CARD_ICON_CLASS = "shrink-0 text-fg-subtle group-hover:text-fg-muted";
export const EXAMPLE_CARD_MENU_CLASS =
  "absolute right-2 top-2 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 has-[[aria-expanded=true]]:opacity-100";
export const EXAMPLE_CARD_MENU_NARROW_CLASS =
  "absolute right-1.5 top-1/2 -translate-y-1/2 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 has-[[aria-expanded=true]]:opacity-100";

/** 渐进模糊：三层 backdrop-filter + 底色渐变，见 exampleCards.css。 */
export const EXAMPLE_FOG_CLASS = "sd-example-fog";
export const EXAMPLE_PILL_CLASS =
  "sd-example-pill pointer-events-auto absolute bottom-3 left-1/2 inline-flex h-7 -translate-x-1/2 items-center gap-1 rounded-full border border-line bg-surface-elevated px-3 text-caption text-fg-muted shadow-sm transition-colors hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-focus";

/** 卡片上的稳定 id（藏卡、FLIP 补位按它对应）；exampleCards.css 里用了同一个属性名。 */
export const EXAMPLE_CARD_KEY_ATTR = "data-example-card";

/** 待办卡在卡位里的 id：一件还是一摞都只占第一张。 */
export const EXAMPLE_TODO_SLOT_ID = "todo";
/** 分屏窄栏里待办卡横跨两列（写全类名，Tailwind 才扫得到）。 */
export const EXAMPLE_TODO_SPAN_CLASS: Record<ExampleLayoutTier, string> = {
  regular: "",
  compact: "col-span-2",
  narrow: "",
};
