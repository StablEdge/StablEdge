/** 通用列表外壳：圆角描边容器，行之间用分隔线。 */
export const DATA_LIST_CLASS =
  "divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface-elevated";

/** 列表行：主区域与右侧附加槽横排，悬停高亮。 */
export const DATA_LIST_ROW_CLASS =
  "flex items-center gap-3 px-4 py-list-row transition-colors hover:bg-surface-hover";

/** 行主区域（可点按钮或静态容器）：占满剩余宽度，内容左对齐。 */
export const DATA_LIST_ROW_MAIN_CLASS = "flex min-w-0 flex-1 items-center gap-3 text-left";

/** 选中行的底色（可选 `selected`）。 */
export const DATA_LIST_ROW_SELECTED_CLASS = "bg-surface-active";

/** 附加槽的摆法：`inline` 排在行尾占宽度；`overlay` 浮在行右端，平时不占宽度、不挤动列。 */
export type DataListTrailingPlacement = "inline" | "overlay";
/**
 * 浮层模式下行要成为定位与 hover 分组的根；键盘聚焦在行内时同悬停一样高亮
 *（浮层底色同悬停色，键盘用户也看得出焦点在哪一行）。
 */
export const DATA_LIST_ROW_OVERLAY_HOST_CLASS = "group relative focus-within:bg-surface-hover";
/** 行主区域按钮不画默认焦点框（焦点高亮在整行上）。 */
export const DATA_LIST_ROW_OVERLAY_MAIN_CLASS = "focus:outline-none";
/**
 * 浮层本体：盖住下面的列；空的时候不画。可见性由浮层自己管，所以把直接子元素自带的
 * 淡入淡出强制为可见（`[&>*]:!opacity-100`）。
 */
export const DATA_LIST_TRAILING_OVERLAY_CLASS =
  "absolute inset-y-0 flex items-center transition-opacity empty:hidden [&>*]:!opacity-100";
/** 浮层不透明底色：同行悬停色；选中行用 `DATA_LIST_ROW_SELECTED_CLASS`，与行底色一致。 */
export const DATA_LIST_TRAILING_OVERLAY_BG_CLASS = "bg-surface-hover";
/** 浮层平时隐藏且不挡点击；悬停或行内有焦点时出现。 */
export const DATA_LIST_TRAILING_OVERLAY_IDLE_CLASS =
  "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100";
/** 浮层被钉住（行选中，焦点在浮层里或浮层里的弹层 / 菜单开着）时一直显示。 */
export const DATA_LIST_TRAILING_OVERLAY_PINNED_CLASS = "opacity-100";
/** 判断浮层里有弹层 / 菜单开着：触发器的 `aria-expanded="true"`。 */
export const DATA_LIST_EXPANDED_ATTR = "aria-expanded";
export const DATA_LIST_EXPANDED_SELECTOR = `[${DATA_LIST_EXPANDED_ATTR}="true"]`;

/** 小标题字样：同 MCP 页分组标题 `<h4>`；表头与分组组头共用。 */
export const DATA_LIST_TITLE_TEXT_CLASS = "text-caption font-medium text-fg-muted";

/**
 * 表头行（放在 `DataList` 外壳上方，MCP 无表头，字样取其分组标题）：同行的 `gap-3 px-4`，
 * 列才对得上；左右各留 1px 透明边抵消外壳描边。吸顶、底色同页面、无悬停效果。
 */
export const DATA_LIST_HEADER_CLASS = `sticky top-0 z-10 flex h-8 items-center gap-3 border-x border-b border-x-transparent border-b-line bg-surface px-4 ${DATA_LIST_TITLE_TEXT_CLASS}`;

/** 单元格里的字样（同 MCP 行：主文字 text-body、元信息 text-caption）。 */
export const DATA_LIST_CELL_TITLE_CLASS = "min-w-0 shrink truncate text-body font-medium text-fg";
/** 元信息字样（不含字色，便于和语气色搭配）；默认字色用 `DATA_LIST_CELL_SUBTLE_CLASS`。 */
export const DATA_LIST_CELL_META_CLASS = "truncate text-caption tabular-nums";
export const DATA_LIST_CELL_SUBTLE_CLASS = "text-fg-subtle";
export const DATA_LIST_CELL_SECONDARY_CLASS = "truncate text-caption text-fg-secondary";
/** 单元格里横排的一组内容（标题 + 标签，同 MCP 行名称那一行的写法）。 */
export const DATA_LIST_CELL_INLINE_CLASS = "flex min-w-0 items-center gap-2";
/** 标题后的一句说明：只占剩下的宽度，放不下就截断，标题优先。 */
export const DATA_LIST_CELL_HINT_CLASS =
  "min-w-0 flex-1 basis-0 truncate text-caption text-fg-muted";

/** 多段列表（表头 + 若干分组，每组一个外壳）：段间距与外边距。 */
export const DATA_LIST_STACK_CLASS = "flex flex-col gap-4 p-4";
/** 一个分组：组头在外壳上方（同 MCP 页按范围分组的写法）。 */
export const DATA_LIST_SECTION_CLASS = "space-y-2";
export const DATA_LIST_SECTION_HEAD_CLASS = `flex h-7 items-center gap-2 ${DATA_LIST_TITLE_TEXT_CLASS}`;
/** 组头里的收起开关（组名那一段）、件数、说明、右侧操作。 */
export const DATA_LIST_SECTION_TOGGLE_CLASS =
  "flex min-w-0 items-center gap-2 rounded-md text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-focus";
export const DATA_LIST_SECTION_NAME_CLASS = "shrink-0 text-fg";
export const DATA_LIST_SECTION_COUNT_CLASS = "tabular-nums text-fg-subtle";
export const DATA_LIST_SECTION_HINT_CLASS =
  "flex h-full min-w-0 flex-1 cursor-default items-center font-normal text-fg-subtle";
export const DATA_LIST_SECTION_HINT_TEXT_CLASS = "min-w-0 truncate";
export const DATA_LIST_SECTION_ACTIONS_CLASS = "ml-auto flex shrink-0 items-center gap-1";
export const DATA_LIST_SECTION_ICON_CLASS = "shrink-0 text-fg-subtle";

/** 空态：同列表外壳的卡片，内容居中（文案 + 一排按钮）。 */
export const DATA_LIST_EMPTY_CLASS =
  "flex flex-col items-center gap-3 rounded-xl border border-line bg-surface-elevated px-6 py-10 text-center";
export const DATA_LIST_EMPTY_TEXT_CLASS = "text-caption text-fg-muted";
export const DATA_LIST_EMPTY_ACTIONS_CLASS = "flex items-center gap-2";

/** 加载骨架：一行一根条。 */
export const DATA_LIST_SKELETON_BAR_CLASS = "h-3 animate-pulse rounded-md bg-surface-hover";

/** 单元格：定宽列不收缩，`grow` 列占满剩余宽度；三种对齐。 */
export type DataListCellAlign = "start" | "center" | "end";
export const DATA_LIST_CELL_FIXED_CLASS = "shrink-0";
export const DATA_LIST_CELL_GROW_CLASS = "min-w-0 flex-1";
export const DATA_LIST_CELL_ALIGN_CLASS: Readonly<Record<DataListCellAlign, string>> = {
  start: "text-left",
  center: "text-center",
  end: "text-right",
};
