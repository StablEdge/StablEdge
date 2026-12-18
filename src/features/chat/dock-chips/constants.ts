/**
 * 输入框上方停靠胶囊的全部尺寸、时长与排序数据（交互说明 §1～§6）。
 * 根字号是 15px，Tailwind 的 rem 刻度对不上 6 / 10 / 30 这类整数，所以几何量一律在这里给像素，
 * 由宿主和胶囊按内联样式写入；颜色仍走 Tailwind 语义类。
 */

/** 12 种胶囊；每种在一个停靠条里最多一个（同类合并计数）。 */
export type DockChipKind =
  | "decision"
  | "changes"
  | "integration"
  | "subagent"
  | "terminal"
  | "ci"
  | "schedRun"
  | "sleep"
  | "compact"
  | "plan"
  | "todo"
  | "schedList";

/**
 * 0 = 固定排最前（待确认，用户 12-09 定：这一行的第一个，换行时在第一行第一个），
 * 1 = 要你操作，2 = 运行中，3 = 只展示；同档按首次出现先后。要改待确认的位置只改这张表。
 */
export type DockChipPriority = 0 | 1 | 2 | 3;

export const DOCK_CHIP_PRIORITY: Readonly<Record<DockChipKind, DockChipPriority>> = {
  decision: 0,
  changes: 1,
  integration: 1,
  subagent: 2,
  terminal: 2,
  ci: 2,
  schedRun: 2,
  sleep: 2,
  compact: 2,
  plan: 3,
  todo: 3,
  schedList: 3,
};

/** 胶囊的读屏名称（dock.kind.*；待确认复用卡片状态「待确认」，不另加键）。 */
export const DOCK_CHIP_KIND_LABEL_KEY: Readonly<Record<DockChipKind, string>> = {
  decision: "decision.status.waiting",
  changes: "dock.kind.changes",
  integration: "dock.kind.integration",
  subagent: "dock.kind.subagent",
  terminal: "dock.kind.terminal",
  ci: "dock.kind.ci",
  schedRun: "dock.kind.schedRun",
  sleep: "dock.kind.sleep",
  compact: "dock.kind.compact",
  plan: "dock.kind.plan",
  todo: "dock.kind.todo",
  schedList: "dock.kind.schedList",
};

// ---- 排布 ----
export const DOCK_CHIPS_PER_ROW = 4;
export const DOCK_MAX_ROWS = 3;
/** 胶囊之间、行与行之间。 */
export const DOCK_CHIP_GAP = 6;
export const DOCK_CHIP_HEIGHT = 30;

// ---- 胶囊内部 ----
/** 左右内边距：图标 x = 10，文字起点 x = 10 + 14 + 6 = 30。 */
export const DOCK_CHIP_PAD = 10;
export const DOCK_CHIP_ICON_SIZE = 14;
/** 图标与文字、分段与分段之间。 */
export const DOCK_CHIP_ICON_GAP = 6;
/** 快捷操作与左侧内容之间。 */
export const DOCK_CHIP_ACTION_GAP = 8;
/** 快捷操作贴胶囊右端、上端的内缩。 */
export const DOCK_CHIP_ACTION_INSET = 4;
/** 次要文字至少能露这么宽才显示，否则整段藏起。 */
export const DOCK_CHIP_SECONDARY_MIN = 48;
/** 可见宽度小于 min(标题宽, 这个值) 时只留图标。 */
export const DOCK_CHIP_ICON_ONLY_MIN = 24;
/** 量出来的段宽向上多留 1px，避免亚像素取整把末字挤掉。 */
export const DOCK_CHIP_MEASURE_SLACK = 1;
/** 比较宽度时的容差。 */
export const DOCK_LAYOUT_EPSILON = 0.5;

// ---- 悬停让位 ----
/** 叠压时最窄：只剩图标。 */
export const DOCK_CHIP_STACK_MIN = 34;
/** 叠压时每张露出的宽度，正好一个图标。 */
export const DOCK_CHIP_STACK_PEEK = 30;
/** 同一行里被悬停 / 打开的胶囊压在其他胶囊之上；打开的那个还要盖过别的行。 */
export const DOCK_CHIP_Z_OPEN = 20;

// ---- 泡泡 ----
export const DOCK_BUBBLE_WIDTH_DEFAULT = 400;
/** 泡泡铺满停靠条（左右和输入框对齐，随对话列变宽变窄）。 */
export const DOCK_BUBBLE_FILL = "fill";
type DockBubbleWidth = number | typeof DOCK_BUBBLE_FILL;
export const DOCK_BUBBLE_WIDTH: Readonly<Partial<Record<DockChipKind, DockBubbleWidth>>> = {
  decision: DOCK_BUBBLE_FILL,
  changes: DOCK_BUBBLE_FILL,
  schedList: 560,
  plan: 460,
};
export const DOCK_BUBBLE_BODY_MAX_HEIGHT = 280;
/** 泡泡正文按种类加高：待确认里放整张提问卡 / 确认卡。 */
export const DOCK_BUBBLE_BODY_MAX_HEIGHT_BY_KIND: Readonly<Partial<Record<DockChipKind, number>>> =
  {
    decision: 440,
  };
/** 泡泡底边到胶囊所在行顶边。 */
export const DOCK_BUBBLE_GAP = 10;
export const DOCK_BUBBLE_ARROW_SIZE = 10;
/** 尖角离泡泡左右边的最小距离。 */
export const DOCK_BUBBLE_ARROW_EDGE = 16;
/** 表头右侧内边距（按钮贴右，比左侧 10 窄）。 */
export const DOCK_BUBBLE_HEADER_PAD_END = 6;

/**
 * 泡泡衍生的浮层（打开方式菜单、确认框等）portal 到 body，不在泡泡 DOM 里；
 * 在这些浮层里按下鼠标或按 Esc，不算点到泡泡外面。
 */
export const DOCK_BUBBLE_OVERLAY_SELECTOR = [
  ".ant-dropdown",
  ".ant-popover",
  ".ant-select-dropdown",
  ".ant-modal-root",
  "[role=menu]",
  "[role=listbox]",
  "[role=dialog]",
  "[role=alertdialog]",
].join(",");

// ---- tooltip ----
export const DOCK_TIP_DELAY_MS = 250;
/** tooltip 底边到图标顶边。 */
export const DOCK_TIP_OFFSET = 6;

// ---- 动画（时长写进 Tailwind 类，和上面的数值一一对应） ----
/** 宽度、位移：180ms cubic-bezier(0.2, 0, 0, 1)；减少动态效果时不过渡。 */
export const DOCK_STRETCH_TRANSITION_CLASS =
  "transition-[left,top,width] duration-[180ms] ease-[cubic-bezier(0.2,0,0,1)] reduce-motion:transition-none";
/** 分段显隐、快捷操作淡入、底色与描边：150ms 默认缓动。 */
export const DOCK_FADE_TRANSITION_CLASS =
  "transition-opacity duration-150 reduce-motion:transition-none";
export const DOCK_COLOR_TRANSITION_CLASS =
  "transition-[background-color,box-shadow,color] duration-150 reduce-motion:transition-none";

// ---- 胶囊分段的默认颜色 ----
export const DOCK_CHIP_SEGMENT_TONE = {
  title: "text-fg-secondary",
  meta: "text-fg-muted",
  secondary: "text-fg-subtle",
} as const;

// ---- 醒目提醒（待确认） ----
/** 品牌主色实底、无描边，字和图标用主色上的前景色（12-09 用户定，取代琥珀与蓝描边）。 */
export const DOCK_CHIP_ATTENTION_CLASS = "bg-brand";
export const DOCK_CHIP_ATTENTION_ICON_CLASS = "text-on-accent";
/** 刚清零、隐身占着原位（不让输入区和消息列表跳动），到下一轮开始才卸载。 */
export const DOCK_CHIP_RESERVED_CLASS = "invisible pointer-events-none";
/** 主色实底上主次文字都用前景白，副文字靠字重区分，不降透明度以保对比度。 */
export const DOCK_CHIP_ATTENTION_TONE = {
  title: "font-medium text-on-accent",
  other: "text-on-accent",
} as const;
/**
 * 新出现 / 件数变多时外圈光晕闪 3 次就停（index.css `sd-dockAttention`）：只动 box-shadow，
 * 是盖在胶囊上的独立层，不改尺寸、不引起重排；减少动态效果时不闪。
 */
export const DOCK_CHIP_FLASH_CLASS =
  "sd-dockAttention pointer-events-none absolute inset-x-0 top-0 rounded-full";

// ---- 按钮：只有主 / 次 / 危险 / 图标四种，固定 22px 高，放在 30px 胶囊或表头里上下各留 4px ----
const DOCK_BUTTON_BASE =
  "inline-flex h-dock-button shrink-0 items-center gap-1 whitespace-nowrap rounded-chat-control px-2 text-caption leading-none transition-colors disabled:opacity-40";
export const DOCK_BUTTON = {
  primary: `${DOCK_BUTTON_BASE} bg-chat-inset font-medium text-fg hover:bg-chat-hover`,
  secondary: `${DOCK_BUTTON_BASE} text-fg-muted hover:bg-chat-inset hover:text-fg`,
  danger: `${DOCK_BUTTON_BASE} text-danger hover:bg-danger-soft`,
  icon: "grid size-dock-button shrink-0 place-items-center rounded-chat-control text-fg-muted transition-colors hover:bg-chat-inset hover:text-fg disabled:opacity-40",
} as const;
