/**
 * Word 查找替换的模型层接口（属主：写回会话；查找线只调 DocxFindReplacing）。
 * 替换走跨段编辑同一条路（applyRangeEdit → 保存时回放 docx_replace_range），所以直接改、修订模式、
 * 锁定段落、受保护文档的口径和跨段编辑完全一致。
 */
import type { OfficeFindOptions } from "../../office-find/officeFindMatch";
import type { DocxBlockKey, DocxPoint, DocxRangeEditError } from "../selection/docxSelectionTypes";

/** 查找词、选项（与查找条同口径，见 officeFindMatch）和替换词。替换词里的换行会拆成新段落。 */
export interface DocxReplaceQuery {
  query: string;
  options: OfficeFindOptions;
  replacement: string;
}

/**
 * 要替换的那一个命中：正文顶层段落的 key（页面上的 data-docx-block-id）+ 段内第几个命中
 * （从 0 数，按段落当前最终版文字重新数，不依赖防抖后的旧命中清单）。
 */
export interface DocxReplaceTarget {
  paragraphId: DocxBlockKey;
  ordinalInParagraph: number;
}

/** 替换一个：成功给光标（替换词末尾）；被拒给拒绝码，口径同跨段编辑（DOCX_RANGE_EDIT_ERROR）。 */
export type DocxReplaceOneOutcome =
  | { ok: true; caret: DocxPoint }
  | { ok: false; code: DocxRangeEditError; blockIds: DocxBlockKey[] };

export interface DocxReplaceAllOutcome {
  /** 实际换掉的处数（替换词与原文相同的也算）。 */
  replaced: number;
  /** 找到了但没换的处数，按拒绝码分：outsideBody = 表格里的，locked = 带修订或批注的段落，readOnly = 受保护。 */
  skipped: Partial<Record<DocxRangeEditError, number>>;
  /** 数到上限（OFFICE_FIND_SCAN_LIMIT）就停了，后面还有没换的。 */
  truncated: boolean;
}

/** 编辑器交给查找条的替换口：每次调用整体算一步撤销；写入中（立即写入、保存）返回 null。 */
export interface DocxFindReplacing {
  replaceOne(target: DocxReplaceTarget, query: DocxReplaceQuery): DocxReplaceOneOutcome | null;
  replaceAll(query: DocxReplaceQuery): DocxReplaceAllOutcome | null;
}
