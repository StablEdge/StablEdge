/** 产物窗口（入口、大窗口、收起小窗、产物行）的尺寸与样式；视觉细节与动画在 index.css。 */

export const ARTIFACT_PANEL_ICON_SIZE = 15;
export const ARTIFACT_ROW_ACTION_ICON_SIZE = 14;
export const ARTIFACT_SOURCE_ICON_SIZE = 12;
export const ARTIFACT_ENTRY_ICON_SIZE = 16;
export const ARTIFACT_STATUS_ICON_SIZE = 22;
/** 行首文件图标：大窗口的两行行与标题+来源两行等高居中；小窗单行更小。 */
export const ARTIFACT_ROW_FILE_ICON_SIZE = 20;
export const ARTIFACT_PEEK_FILE_ICON_SIZE = 15;

/** 入口距对话区上 / 右边的距离，与问题提纲的右边距对齐。 */
export const ARTIFACT_ENTRY_OFFSET_PX = 8;
/** 入口自身宽度；小窗贴在入口左侧，再留出这段间距。 */
export const ARTIFACT_ENTRY_SIZE_PX = 28;
export const ARTIFACT_PEEK_GAP_PX = 8;
/**
 * 入口左侧同款的对话图标（编辑器开关，见 features/chat/layout-toolbar）：
 * 个数与间距。收起小窗贴在这组图标左侧。
 */
export const ARTIFACT_ENTRY_SIBLING_COUNT = 1;
export const ARTIFACT_ENTRY_SIBLING_GAP_PX = 4;
export const ARTIFACT_ENTRY_SIBLINGS_PX =
  ARTIFACT_ENTRY_SIBLING_COUNT * (ARTIFACT_ENTRY_SIZE_PX + ARTIFACT_ENTRY_SIBLING_GAP_PX);

/**
 * 一级入口栏（[编辑器][待确定][产物]）在窗口展开后的摆法：
 * - `hide`：随窗口展开让位隐藏，关掉窗口后再点另一个；
 * - `header`：浮在窗口标题栏最右端（标题栏为它预留宽度），编辑器开关隐藏；
 * - `pinned`：整栏常驻原位，窗口顶边下移到入口栏下方。
 * 后两种都能直接切换面板 / 再点关闭。
 */
export type ArtifactEntryLayout = "hide" | "header" | "pinned";
export const ARTIFACT_ENTRY_LAYOUT: ArtifactEntryLayout = "pinned";
/** 入口栏当前是否显示：唯一的判断点。布局由调用方传入（取 `ARTIFACT_ENTRY_LAYOUT`）。 */
export function artifactEntryBarVisible(panelOpen: boolean, layout: ArtifactEntryLayout): boolean {
  return !panelOpen || layout !== "hide";
}
/** 编辑器开关是否随入口栏显示：只有常驻原位时展开后仍在（浮在标题栏时没有它的位置）。 */
export function artifactEntrySiblingsVisible(
  panelOpen: boolean,
  layout: ArtifactEntryLayout,
): boolean {
  return !panelOpen || layout === "pinned";
}
/** 入口栏里的入口个数：只有产物，或待确定 + 产物。 */
export const ARTIFACT_ENTRY_COUNT_ARTIFACTS_ONLY = 1;
export const ARTIFACT_ENTRY_COUNT_WITH_QUESTIONS = 2;
/** 入口栏宽度：n 个入口加中间的间距。 */
export function artifactEntryBarWidthPx(count: number): number {
  return count * ARTIFACT_ENTRY_SIZE_PX + Math.max(0, count - 1) * ARTIFACT_ENTRY_SIBLING_GAP_PX;
}

/** 窗口与对话区四边的距离；宽度规则见 drawerSizing.ts。 */
export const ARTIFACT_DRAWER_INSET_PX = 12;
/**
 * 浮层窗口的底边距：与输入框卡片底边对齐，取 ChatComposerFrame 非紧凑态的底部内边距
 * （`p-6`）。窗口只在非紧凑的对话视图里渲染，所以不必区分紧凑态。
 */
export const ARTIFACT_DRAWER_FLOATING_BOTTOM_PX = 24;
/** 写在对话视图根节点上、供 index.css 给同级元素让位的变量。 */
export const ARTIFACT_DRAWER_RESERVE_VAR = "--artifact-drawer-reserve";
/** 收起小窗占掉的高度，写在对话视图根节点上，问题提纲据此下移到小窗下方。 */
export const ARTIFACT_PEEK_RESERVE_VAR = "--artifact-peek-reserve";

/** 收起小窗：每行高度、最多直接显示的行数，以及头部与底部留白（用于算提纲的下移量）。 */
export const ARTIFACT_PEEK_ROW_PX = 32;
export const ARTIFACT_PEEK_MAX_ROWS = 5;
export const ARTIFACT_PEEK_CHROME_PX = 40;
export const ARTIFACT_PEEK_WIDTH_PX = 272;
/** 「待确定新问题」与「本对话新产物」两个小窗同时出现时上下叠放的间距（待确定在上）。 */
export const ARTIFACT_PEEK_STACK_GAP_PX = 8;
/** 小窗问题行里来源对话名的最大宽度，给标题留出空间。 */
export const QUESTION_PEEK_SOURCE_CLASS = "max-w-24 shrink-0 truncate text-caption text-fg-subtle";
/** 对话列表给吸顶用户气泡打的标记；小窗与它重叠时下移到它下方（见 usePeekTopAvoidingPinned）。 */
export const ARTIFACT_PEEK_AVOID_ATTR = "data-chat-pinned-lead";

/** 行入场逐条错开的间隔与上限：只给前几条错开，长列表不至于等很久。 */
export const ARTIFACT_ROW_STAGGER_MS = 30;
export const ARTIFACT_ROW_STAGGER_MAX = 10;
export const ARTIFACT_PANEL_SKELETON_COUNT = 4;

/** 去掉鼠标点击留下的焦点框，只给键盘焦点画环。 */
const FOCUS_RING = "focus:outline-none focus-visible:ring-2 focus-visible:ring-focus";

/** 入口图标本身的样式（不含定位），同款的对话图标共用。 */
export const ARTIFACT_ENTRY_BUTTON_CLASS = `sd-artifact-entry group grid h-7 w-7 place-items-center rounded-lg text-fg-muted transition-[background-color,color,opacity,transform] duration-200 ease-out hover:bg-surface-hover hover:text-fg active:scale-90 ${FOCUS_RING}`;
export const ARTIFACT_ENTRY_CLASS = `${ARTIFACT_ENTRY_BUTTON_CLASS} relative`;
/** 一级入口栏（[待确定][产物]）：叠在窗口之上，展开时浮在标题栏右端。 */
export const ARTIFACT_ENTRY_BAR_CLASS = "absolute z-40 flex items-center gap-1";
/** 入口对应的面板正开着：按下态。 */
export const ARTIFACT_ENTRY_PRESSED_CLASS = "bg-surface-active text-fg hover:bg-surface-active";
/** 入口右上角的数量徽标位置（外观是共用的 UnreadBadge）。 */
export const ARTIFACT_ENTRY_BADGE_POSITION_CLASS = "pointer-events-none absolute -right-1 -top-1";
export const ARTIFACT_ENTRY_UNREAD_CLASS = "text-brand hover:text-brand";
export const ARTIFACT_ENTRY_HIDDEN_CLASS = "pointer-events-none scale-75 opacity-0";
export const ARTIFACT_ENTRY_TIP_CLASS =
  "sd-artifact-entry-tip pointer-events-none absolute right-full top-1/2 mr-2 whitespace-nowrap rounded-md bg-fg px-2 py-0.5 text-caption text-surface";

export const ARTIFACT_DRAWER_CLASS =
  "sd-system-ui sd-artifact-drawer absolute z-30 flex flex-col overflow-hidden rounded-2xl text-fg";
export const ARTIFACT_DRAWER_FLOATING_CLASS = "sd-artifact-glass shadow-2xl";
export const ARTIFACT_DRAWER_CLOSED_CLASS = "is-closed pointer-events-none";

export const ARTIFACT_PANEL_HEADER_CLASS =
  "flex shrink-0 items-center gap-1 pb-1.5 pl-3 pr-2.5 pt-3";
/** 标题栏的上 / 右内边距（与上面 pt-3 / pr-2.5 同值）：展开时入口栏据此对齐到标题栏右端。 */
export const ARTIFACT_PANEL_HEADER_TOP_PX = 12;
export const ARTIFACT_PANEL_HEADER_RIGHT_PX = 10;
/** 展开时入口栏的位置：窗口边距 + 标题栏内边距。 */
export const ARTIFACT_ENTRY_OPEN_TOP_PX = ARTIFACT_DRAWER_INSET_PX + ARTIFACT_PANEL_HEADER_TOP_PX;
export const ARTIFACT_ENTRY_OPEN_RIGHT_PX =
  ARTIFACT_DRAWER_INSET_PX + ARTIFACT_PANEL_HEADER_RIGHT_PX;
/** 入口栏常驻原位时，窗口顶边与入口栏底边之间的间距。 */
export const ARTIFACT_DRAWER_BELOW_ENTRY_GAP_PX = 8;
/** 入口栏底边（距对话区顶）。 */
export const ARTIFACT_ENTRY_BAR_BOTTOM_PX = ARTIFACT_ENTRY_OFFSET_PX + ARTIFACT_ENTRY_SIZE_PX;

export interface ArtifactEntryBarPosition {
  top: number;
  right: number;
}
/** 入口栏的位置：只有浮在标题栏时展开后挪到标题栏右端，其余都在原位。 */
export function artifactEntryBarPosition(
  panelOpen: boolean,
  layout: ArtifactEntryLayout,
): ArtifactEntryBarPosition {
  if (panelOpen && layout === "header") {
    return { top: ARTIFACT_ENTRY_OPEN_TOP_PX, right: ARTIFACT_ENTRY_OPEN_RIGHT_PX };
  }
  return { top: ARTIFACT_ENTRY_OFFSET_PX, right: ARTIFACT_ENTRY_OFFSET_PX };
}
/** 窗口顶边：入口栏常驻原位时让到入口栏下方，否则贴对话区上边距。 */
export function artifactDrawerTopPx(layout: ArtifactEntryLayout): number {
  return layout === "pinned"
    ? ARTIFACT_ENTRY_BAR_BOTTOM_PX + ARTIFACT_DRAWER_BELOW_ENTRY_GAP_PX
    : ARTIFACT_DRAWER_INSET_PX;
}

/** 入口上的提醒变多时轻跳一次；系统「减少动态效果」时不跳（index.css 里同样关掉）。 */
export const ARTIFACT_ENTRY_BUMP_CLASS = "sd-artifact-shake reduce-motion:animate-none";
/** 产物窗口顶部「新问题」横条无人理会时自动消失的时长。 */
export const ARTIFACT_NEW_QUESTION_NOTICE_MS = 8000;
export const ARTIFACT_NEW_QUESTION_NOTICE_CLASS = `mx-3 mb-1.5 flex min-w-0 items-center gap-1 rounded-lg bg-info-soft px-2.5 py-1 text-left text-caption text-info transition-colors hover:opacity-80 ${FOCUS_RING}`;
/** 窗口标题：当前面板的名字。 */
export const ARTIFACT_PANEL_TITLE_CLASS = "min-w-0 flex-1 truncate text-body font-semibold text-fg";
export const ARTIFACT_PANEL_ICON_BUTTON_CLASS = `grid h-7 w-7 place-items-center rounded-lg text-fg-subtle transition-[background-color,color,transform] duration-150 hover:bg-surface-hover hover:text-fg active:scale-90 disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent disabled:active:scale-100 ${FOCUS_RING}`;
/** 已固定：只把图标提亮到正文色并斜过来，不加底色和边框。 */
export const ARTIFACT_PANEL_PIN_ACTIVE_CLASS = "sd-artifact-pin-on text-fg hover:text-fg";
export const ARTIFACT_PANEL_NOTICE_CLASS = "mx-4 mb-1.5 text-caption text-fg-subtle";
export const ARTIFACT_SEGMENT_CLASS =
  "sd-artifact-segment flex min-w-0 max-w-44 flex-1 rounded-lg p-0.5";
export const ARTIFACT_SEGMENT_BUTTON_CLASS = `h-6 flex-1 rounded-md text-caption text-fg-muted transition-[background-color,color] duration-200 ${FOCUS_RING}`;
export const ARTIFACT_SEGMENT_ACTIVE_CLASS = "bg-surface text-fg shadow-sm";
export const ARTIFACT_PANEL_BODY_CLASS =
  "sd-hover-scroll min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-2 pb-3";
export const ARTIFACT_GROUP_HEADING_CLASS =
  "sd-artifact-group-heading sticky top-0 z-10 flex items-center gap-1.5 px-2 pb-1 pt-2.5 text-micro font-semibold text-fg-subtle";
export const ARTIFACT_PANEL_STATUS_CLASS =
  "flex min-h-48 flex-col items-center justify-center gap-3 px-6 text-center text-body text-fg-muted";
export const ARTIFACT_PANEL_SKELETON_CLASS = "h-11 animate-pulse rounded-lg bg-surface-hover";
export const ARTIFACT_PANEL_LOAD_MORE_CLASS = `mx-auto mt-2 flex rounded-full px-4 py-1.5 text-caption text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg disabled:opacity-40 ${FOCUS_RING}`;
export const ARTIFACT_PANEL_INLINE_ERROR_CLASS = "mt-2 text-center text-caption text-danger";

export const ARTIFACT_ROW_CLASS = `sd-artifact-row group relative flex cursor-pointer items-start gap-2.5 rounded-lg px-2 py-1.5 ${FOCUS_RING}`;
export const ARTIFACT_ROW_TITLE_CLASS = "truncate text-body text-fg";
export const ARTIFACT_ROW_SOURCE_CLASS = `sd-artifact-source inline-flex min-w-0 items-center gap-1 rounded text-caption text-fg-subtle transition-colors hover:text-brand ${FOCUS_RING}`;
export const ARTIFACT_ROW_TIME_CLASS = "shrink-0 text-caption text-fg-subtle";
export const ARTIFACT_ROW_ACTIONS_CLASS =
  "sd-artifact-row-actions mr-1.5 flex shrink-0 gap-0.5 self-center";
export const ARTIFACT_ROW_ACTION_CLASS = `grid h-6 w-6 place-items-center rounded-md text-fg-subtle transition-[background-color,color,transform] duration-150 hover:bg-surface-hover hover:text-fg active:scale-90 disabled:opacity-40 ${FOCUS_RING}`;
export const ARTIFACT_UNSEEN_DOT_CLASS =
  "sd-artifact-unseen pointer-events-none absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-brand";

export const ARTIFACT_PEEK_CLASS =
  "sd-system-ui sd-artifact-glass sd-artifact-peek absolute z-20 flex flex-col rounded-2xl text-fg shadow-xl";
export const ARTIFACT_PEEK_HEADER_CLASS = "flex items-center gap-1.5 pb-1 pl-3 pr-1.5 pt-2";
/** 小窗标题旁的个数：只是灰字、不带底（设计稿 11-12 ⑲，原来的蓝底角标退役）。 */
export const ARTIFACT_PEEK_COUNT_CLASS = "text-caption tabular-nums text-fg-subtle";
export const ARTIFACT_PEEK_LIST_CLASS =
  "sd-hover-scroll overflow-y-auto overflow-x-hidden px-1 pb-1 transition-[height] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]";
export const ARTIFACT_PEEK_ROW_CLASS = `sd-artifact-row group relative flex h-8 cursor-pointer items-center gap-2 rounded-lg pl-2 pr-1.5 ${FOCUS_RING}`;
export const ARTIFACT_PEEK_DISMISS_CLASS = `sd-artifact-peek-dismiss grid h-5 w-5 place-items-center rounded-md text-fg-subtle hover:bg-surface-hover hover:text-fg ${FOCUS_RING}`;

export const ARTIFACT_SETTINGS_TRIGGER_CLASS = "sd-artifact-gear";
export const ARTIFACT_SETTINGS_MUTED_CLASS = "is-muted";
/** 弹层底板（不含宽度），产物设置弹层用。 */
export const ARTIFACT_POPOVER_SURFACE_CLASS = "rounded-xl bg-surface-overlay p-1 text-fg shadow-xl";
export const ARTIFACT_SETTINGS_MENU_CLASS = `w-60 ${ARTIFACT_POPOVER_SURFACE_CLASS}`;
export const ARTIFACT_SETTINGS_HEADING_CLASS =
  "px-2 pb-1 pt-1.5 text-micro font-semibold text-fg-subtle";
export const ARTIFACT_SETTINGS_ITEM_CLASS = `flex w-full items-center gap-2.5 rounded-lg p-2 text-left transition-colors hover:bg-surface-hover ${FOCUS_RING}`;

export const ARTIFACT_MENU_ICON_SIZE = 14;
export const ARTIFACT_MENU_ICON_CLASS = "shrink-0 text-fg-subtle";
