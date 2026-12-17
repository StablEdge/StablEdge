/** 文本知识库编辑器的语法与行为常量（Markdown 子集见方案 3.2）。 */
import type { EditableHeadingLevel } from "./blockTypes";

export const EDITABLE_HEADING_LEVELS: readonly EditableHeadingLevel[] = [3, 4, 5, 6];
export const MIN_EDITABLE_HEADING_LEVEL: EditableHeadingLevel = 3;
/** 原文中 1、2 级标题由知识库名与文档名承载（方案 2.2），正文里出现时锁定为只读。 */
export const MAX_RESERVED_HEADING_LEVEL = 2;

export const HEADING_MARK = "#";
export const DEFAULT_BULLET_MARKER = "-";
export const DEFAULT_ORDERED_MARKER = "1.";
export const CODE_FENCE_CHAR = "`";
/** CommonMark 围栏最短 3 个字符；正文里含同样长度的反引号串时加长。 */
export const MIN_CODE_FENCE_LENGTH = 3;
/** 列表标记与正文之间的空格数；子项缩进到父项正文起点。 */
export const LIST_CONTENT_GAP = 1;
/** CommonMark：缩进 ≥ 4 的普通行是缩进代码块，生成段落时去掉行首空白。 */
export const INDENTED_CODE_MIN_SPACES = 4;
/** 撤销栈上限（步数）；超出后丢弃最早的记录。 */
export const HISTORY_LIMIT = 100;

export const ATX_HEADING_RE = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
export const FENCE_OPEN_RE = /^( {0,3})(`{3,}|~{3,})(.*)$/;
export const LIST_ITEM_RE = /^( *)([-*+]|\d{1,9}[.)])(?:[ \t]+(.*))?$/;
export const BLANK_LINE_RE = /^[ \t]*$/;
export const SETEXT_UNDERLINE_RE = /^ {0,3}(=+|-+)[ \t]*$/;
export const THEMATIC_BREAK_RE = /^ {0,3}([-*_])[ \t]*(\1[ \t]*){2,}$/;
/** 编辑器不认识、需整块保留的块起始：引用、HTML、表格、分隔线、缩进代码。 */
export const RAW_BLOCK_START_RE = /^( {0,3}(>|<|\|)| {0,3}([-*_])[ \t]*(\3[ \t]*){2,}$| {4,}\S|\t)/;
/** 段落行首会被误识别为块语法的写法，生成时在首个字符前加反斜杠。 */
export const PARAGRAPH_LINE_ESCAPE_RE =
  /^(#{1,6}(\s|$)|[-+*](\s|$)|>|`{3,}|~{3,}|=+\s*$|[-*_](\s*[-*_]){2,}\s*$|<|\|)/;
export const ORDERED_LINE_ESCAPE_RE = /^(\d{1,9})([.)])(\s|$)/;
