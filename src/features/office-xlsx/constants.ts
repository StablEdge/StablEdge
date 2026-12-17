export const XLSX_EXT = "xlsx";
export const XLSX_DOC_KIND = "xlsx";

/** 渲染行/列的硬上限（防止异常大表把 DOM 撑爆；正常表格全部渲染）。 */
export const XLSX_MAX_RENDER_ROWS = 3000;
export const XLSX_MAX_RENDER_COLS = 120;
export const XLSX_MIN_VISIBLE_ROWS = 20;
export const XLSX_MIN_VISIBLE_COLS = 10;

export const XLSX_ROW_HEADER_WIDTH_PX = 48;
export const XLSX_CELL_WIDTH_PX = 120;
export const XLSX_CELL_HEIGHT_PX = 32;
/** XLSX 行/列表头背景必须是不透明色，避免 sticky 表头滚动时透出单元格内容。 */
export const XLSX_HEADER_BACKGROUND_COLOR = "var(--xlsx-header-bg)";
/** XLSX 选区用单元格底色区分，避免只靠蓝色 ring 在深色表格上不可见。 */
export const XLSX_CELL_SELECTED_BACKGROUND_COLOR = "var(--xlsx-cell-selected-bg)";
export const XLSX_CELL_ACTIVE_BACKGROUND_COLOR = "var(--xlsx-cell-active-bg)";
/**
 * 表格区画在文档纸面上（--doc-paper-*）：没填充色的格子白纸深字，深色主题也不反转，照 Office；
 * 文件里的填充色、字色由内联样式覆盖。行列表头不在此列，仍跟主题。
 */
export const XLSX_CELL_CLASS =
  "h-full w-full overflow-hidden border-b border-r px-2 text-left text-body text-doc-paper-ink transition-colors hover:bg-doc-paper-hover";
/** 未选中格子的网格线与纸面底。 */
export const XLSX_CELL_IDLE_CLASS = "border-doc-paper-gridline bg-doc-paper";
/** 格内编辑框：同样在纸面上。 */
export const XLSX_CELL_EDITOR_CLASS =
  "h-full w-full resize-none border-b border-r border-brand-400 bg-doc-paper px-2 py-1 text-body text-doc-paper-ink outline-none";

/** Canvas 开关关着时，超过这么多格的表用 Canvas 只读打开（带「切回旧编辑器」按钮）。 */
export const XLSX_CANVAS_READONLY_MIN_CELLS = 40_000;

/**
 * Canvas 开关的默认值（甲方案，用户 11-23 定）：开 = 所有 xlsx 走 Canvas 可编辑，关 = 只有大表走只读 Canvas。
 * 本机存了开 / 关就以本机为准（xlsxCanvasDevSwitch.ts）。整体回退只改这一处；0.4.7 删旧编辑器时连开关一起收掉。
 * XLSX_LEGACY_EDITOR_ENABLED 为 false 时本机存的值不再生效，一律走 Canvas。
 */
export const XLSX_CANVAS_DEFAULT_ON = true;

/**
 * 用户能不能回到旧编辑器（用户 11-24 定）。false：界面上没有任何回旧编辑器的入口——编辑栏、错误面板、
 * 大表只读提示条里的「切回旧编辑器」都不显示，开发版调试开关也藏起来，本机存的 Canvas 开关不再生效。
 * 远端 SSH 工作区和受限模式下工作区外的 xlsx 仍静默用旧编辑器兜底（XlsxEditorBody.tsx），界面上不提旧编辑器。
 * 旧代码这一版一行不删；0.4.7 删旧编辑器时连这个常量一起删。
 */
export const XLSX_LEGACY_EDITOR_ENABLED: boolean = false;

/** PointerEvent.button 的右键值：右键点在已选区域里不改选区（同 Excel），好对整块弹右键菜单。 */
export const XLSX_SECONDARY_BUTTON = 2;

export const XLSX_MANUAL_THREAD_ID = "office-manual";
export const XLSX_APPLY_ACTION = "apply_changes";
