import { WORKSPACE_PANE_KIND } from "../../../stores/workspaceLayoutTree";

/** 编辑页与工作区边框之间、各区块之间的距离。 */
export const LAYOUT_EDITOR_PADDING_PX = 16;
export const LAYOUT_EDITOR_SECTION_GAP_PX = 12;

/** 顶部预设条里的缩略图：只要能看出分栏，尽量矮，给画布让位置。 */
export const LAYOUT_PRESET_THUMB_WIDTH_PX = 40;
export const LAYOUT_PRESET_THUMB_HEIGHT_PX = 26;

export const LAYOUT_EDITOR_ICON_SIZE = 14;

/** 撤销栈上限：编辑页是一次性的，留够反复试几种排法即可。 */
export const LAYOUT_DRAFT_HISTORY_LIMIT = 50;

/** 指针移动超过该距离才进入拖拽，避免轻点误触发重排。 */
export const TILE_DRAG_THRESHOLD_PX = 6;

/** 画布里分隔条的可点宽度；磁贴之间的缝隙就是它。 */
export const LAYOUT_BOARD_SPLITTER_PX = 8;

/** 比例标签显示整数百分比。 */
export const PERCENT_SCALE = 100;

/**
 * 缩略图里各类板块的底色。
 *
 * 全部用中性灰阶，靠深浅区分；对话区稍亮，让人一眼找到主区域。
 */
export const LAYOUT_THUMB_KIND_CLASS: Record<string, string> = {
  [WORKSPACE_PANE_KIND.CONVERSATION]: "bg-line-strong",
  [WORKSPACE_PANE_KIND.EDITOR]: "bg-surface-active",
  [WORKSPACE_PANE_KIND.FILE]: "bg-surface-active",
  [WORKSPACE_PANE_KIND.TERMINAL]: "bg-surface-active",
  [WORKSPACE_PANE_KIND.PLUGIN]: "bg-surface-active",
};

/**
 * 按钮与 chip。高亮一律靠整块底色稍稍提亮（叠一层极淡前景色），不加描边；
 * 蓝色（品牌色）只给主按钮「应用」。
 */
export const LAYOUT_EDITOR_SECONDARY_BUTTON_CLASS =
  "rounded-lg px-4 py-2 text-body text-fg-muted transition-colors hover:bg-fg/[0.05] hover:text-fg";
export const LAYOUT_EDITOR_PRIMARY_BUTTON_CLASS =
  "rounded-lg bg-brand-500 px-4 py-2 text-body text-on-accent transition-colors hover:bg-brand-600";
export const LAYOUT_EDITOR_ICON_BUTTON_CLASS =
  "flex h-8 w-8 items-center justify-center rounded-lg text-fg-muted transition-colors hover:bg-fg/[0.05] hover:text-fg disabled:pointer-events-none disabled:opacity-40";

export const LAYOUT_PRESET_CHIP_CLASS =
  "flex shrink-0 items-center gap-2 rounded-lg py-1 pl-1 pr-3 text-caption transition-colors";
export const LAYOUT_PRESET_CHIP_ACTIVE_CLASS = "bg-fg/[0.06] text-fg";
export const LAYOUT_PRESET_CHIP_IDLE_CLASS = "text-fg-secondary hover:bg-fg/[0.03]";
export const LAYOUT_PRESET_ADD_CLASS =
  "flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-caption text-fg-muted transition-colors hover:bg-fg/[0.05] hover:text-fg";

export const LAYOUT_TRAY_CHIP_CLASS =
  "flex h-8 shrink-0 cursor-grab touch-none select-none items-center gap-2 rounded-lg bg-fg/[0.03] px-3 text-caption text-fg-secondary transition-colors hover:bg-fg/[0.06] hover:text-fg active:cursor-grabbing";

/** 板块标识小方点：低饱和中性色，靠名称区分。 */
export const LAYOUT_KIND_DOT_CLASS = "h-2 w-2 shrink-0 rounded-sm bg-fg-subtle";

/**
 * 画布磁贴。底色是在画布上叠一层极淡的前景色，提亮时只把这层加深一点点；
 * 浅色主题下前景色是深色，同一套类名就变成「稍稍压暗」，两种主题都成立。
 */
export const LAYOUT_TILE_CLASS =
  "relative flex h-full w-full min-h-0 min-w-0 flex-col overflow-hidden rounded-lg transition-[background-color,opacity] duration-150";
export const LAYOUT_TILE_IDLE_CLASS = "bg-fg/[0.03] hover:bg-fg/[0.05]";
export const LAYOUT_TILE_LIFT_CLASS = "bg-fg/[0.05]";
/** 被拖起的磁贴只降不透明度。 */
export const LAYOUT_TILE_DRAGGING_CLASS = "bg-fg/[0.03] opacity-40";
export const LAYOUT_TILE_HEADER_CLASS =
  "flex h-8 shrink-0 cursor-grab touch-none select-none items-center gap-2 bg-fg/[0.03] pl-2 pr-1 text-caption text-fg-secondary active:cursor-grabbing";
export const LAYOUT_TILE_CLOSE_CLASS =
  "flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-fg-subtle transition-colors hover:bg-fg/[0.06] hover:text-fg";
/** 落点预览：目标磁贴里对应的那一半（或整块）稍稍提亮。 */
export const LAYOUT_DROP_PREVIEW_CLASS =
  "pointer-events-none absolute z-10 rounded-lg bg-fg/[0.05]";
export const LAYOUT_SKELETON_LINE_CLASS = "h-1.5 rounded-full bg-fg/[0.05]";
/** 磁贴内容骨架几行的宽度（百分比），只为看出「这里有内容」。 */
export const LAYOUT_SKELETON_LINE_WIDTHS = [72, 54, 63] as const;

export const LAYOUT_SPLITTER_CLASS =
  "group relative flex shrink-0 items-center justify-center touch-none";
export const LAYOUT_SPLITTER_GRIP_CLASS =
  "rounded-full bg-transparent transition-colors group-hover:bg-fg/[0.08]";
export const LAYOUT_RATIO_BADGE_CLASS =
  "pointer-events-none absolute z-30 whitespace-nowrap rounded-md bg-surface-overlay px-2 py-0.5 text-caption text-fg shadow-lg";

export const LAYOUT_TRAY_CLASS =
  "flex min-w-0 flex-1 items-center gap-2 overflow-x-auto rounded-lg px-2 py-1 transition-colors";
export const LAYOUT_TRAY_LIFT_CLASS = "bg-fg/[0.04]";
export const LAYOUT_DRAG_GHOST_CLASS =
  "pointer-events-none fixed z-50 flex items-center gap-2 rounded-lg bg-surface-overlay px-3 py-1.5 text-caption text-fg shadow-xl";
/** 拖动时跟手标签相对指针的偏移，避免挡住指针下的落点判断。 */
export const LAYOUT_DRAG_GHOST_OFFSET_PX = 12;

/** 编辑器已显示时点了对话里的文件：编辑器磁贴提亮这么久，示意「会在这里打开」。 */
export const LAYOUT_FLASH_MS = 900;

/** 临时编辑器预览：宽度展开 + 内容从滑入侧平移进场，约 480ms。 */
export const PEEK_PREVIEW_TRANSITION_CLASS =
  "transition-[flex-basis,width,opacity] duration-[480ms] ease-[cubic-bezier(.2,.8,.2,1)] reduce-motion:transition-none";
export const PEEK_PREVIEW_SLIDE_CLASS =
  "transition-transform duration-[480ms] ease-[cubic-bezier(.2,.8,.2,1)] reduce-motion:transition-none";
export const PEEK_PREVIEW_ENTER_OFFSET_PX = 48;
export const PEEK_PREVIEW_PANEL_CLASS =
  "flex min-h-0 min-w-0 overflow-hidden rounded-lg bg-fg/[0.06] shadow-lg";
export const PEEK_PREVIEW_HEADER_CLASS =
  "flex h-8 shrink-0 items-center gap-2 bg-fg/[0.04] px-2 text-caption text-fg-secondary";
export const PEEK_PREVIEW_TAG_CLASS =
  "shrink-0 rounded px-1.5 text-caption text-fg-muted bg-fg/[0.06]";
/** 对话磁贴里那枚「文件」：点它像在真实对话里点文件一样唤出临时编辑器。 */
export const PEEK_TRIGGER_CLASS =
  "flex w-fit max-w-full items-center gap-1.5 rounded-md bg-fg/[0.04] px-2 py-1 text-caption text-fg-secondary transition-colors hover:bg-fg/[0.07] hover:text-fg";
/** 示例文件名不随语言变化。 */
export const PEEK_SAMPLE_FILE_NAME = "readme.md";

export const LAYOUT_SEGMENT_CLASS = "flex shrink-0 items-center rounded-lg bg-fg/[0.03] p-0.5";
export const LAYOUT_SEGMENT_BUTTON_CLASS = "rounded-md px-2.5 py-1 text-caption transition-colors";
export const LAYOUT_SEGMENT_ON_CLASS = "bg-fg/[0.07] text-fg";
export const LAYOUT_SEGMENT_OFF_CLASS = "text-fg-secondary hover:text-fg";
export const LAYOUT_PEEK_SLIDER_CLASS = "w-24 accent-fg-muted";
