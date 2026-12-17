/** Office 编辑器（PPT / Word / Excel）共用查找条的常量。 */

/** 命中计数上限：数到就停，计数显示「999+」。三个编辑器共用，保持一致。 */
export const OFFICE_FIND_MATCH_CAP = 999;

/** 父容器窄于它时查找条进紧凑形态（隐藏放大镜，计数缩成「N/M」）。 */
export const OFFICE_FIND_COMPACT_BELOW_PX = 520;
/** 正常形态的宽度；父容器更窄时按父容器收缩。 */
export const OFFICE_FIND_BAR_WIDTH_PX = 452;
/** 浮在编辑区右上角时与上边、右边的距离。 */
export const OFFICE_FIND_EDGE_GAP_PX = 12;
/** 查找条的高度（与 BAR_CLASS 里的 h-[34px] 一致）；替换行贴在它下面。 */
export const OFFICE_FIND_BAR_HEIGHT_PX = 34;
/** 查找条与替换行之间的距离。 */
export const OFFICE_FIND_ROW_GAP_PX = 6;
export const OFFICE_FIND_ICON_SIZE = 14;
export const OFFICE_FIND_TOGGLE_ICON_SIZE = 15;

/**
 * 收集命中（用于跳转和缩略图角标）的硬上限：比计数上限大，999 之后的命中也能跳到；
 * 再多就停，防止极端文档里输一个字母卡住界面。
 */
export const OFFICE_FIND_SCAN_LIMIT = 5000;

/** 编辑文档后重新数命中的防抖时长。 */
export const OFFICE_FIND_RECOUNT_DEBOUNCE_MS = 150;

/** 编辑区里有选中文字时自动填进查找框的上限；更长或多行就不填。 */
export const OFFICE_FIND_PREFILL_MAX_CHARS = 100;

/** 查找条外壳上的标记属性：快捷键 hook 据此判断事件是否来自查找条自身。 */
export const OFFICE_FIND_BAR_ATTR = "data-office-find-bar";

/**
 * 声明了替换能力的 Office 编辑器根节点上的标记（useOfficeFindHotkeys 传了 onOpenReplace 时自动加）。
 * 窗口级 Ctrl+H（隐藏窗口）遇到焦点在这样的编辑器里就让位。
 */
export const OFFICE_FIND_REPLACE_ATTR = "data-office-find-replace";

/** CSS Custom Highlight 的 owner 前缀（与对话查找共用同一组高亮名，按 owner 合并）。 */
export const OFFICE_FIND_HIGHLIGHT_OWNER_PREFIX = "office-find:";

/** 快捷键提示（键名不翻译）。 */
export const OFFICE_FIND_KEY_HINT_NEXT = "Enter / F3";
export const OFFICE_FIND_KEY_HINT_PREV = "Shift+Enter / Shift+F3";
export const OFFICE_FIND_KEY_HINT_CLOSE = "Esc";
export const OFFICE_FIND_KEY_HINT_MATCH_CASE = "Alt+C";
export const OFFICE_FIND_KEY_HINT_WHOLE_WORD = "Alt+W";
export const OFFICE_FIND_KEY_HINT_REPLACE = "Enter";
export const OFFICE_FIND_KEY_HINT_REPLACE_ALL = "Ctrl+Alt+Enter";

/** 键名（KeyboardEvent.key / code）。 */
export const KEY_ENTER = "Enter";
export const KEY_ESCAPE = "Escape";
export const KEY_F3 = "F3";
export const KEY_FIND = "f";
export const CODE_REPLACE = "KeyH";
export const OFFICE_FIND_KEY_HINT_OPEN_REPLACE = "Ctrl+H";
export const CODE_MATCH_CASE = "KeyC";
export const CODE_WHOLE_WORD = "KeyW";
