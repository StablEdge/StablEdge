/**
 * 关查找条时把 Word 的当前命中交给跨段选区（用户 11-19 定：只在关闭时设，上一个 / 下一个不设）。
 *
 * 查找的偏移含看得见的删除字，选区用最终版口径：这里不传偏移，直接用命中的 DOM Range 两端
 * 经 pointFromDom 换算。命中不在正文顶层段落里（页眉页脚、批注卡、删除字气泡），或碰到
 * 删除字，都不设选区，只把焦点还给编辑器。
 */
import type { DocxReplaceTarget } from "../../office-docx/model/docxReplaceTypes";
import { DOCX_PARAGRAPH_SELECTOR } from "../../office-docx/selection/docxSelectionConstants";
import { pointFromDom } from "../../office-docx/selection/docxSelectionDom";
import {
  DOCX_RANGE_EDIT_ERROR,
  type DocxRange,
  type DocxRangeEditError,
  type DocxSelectionController,
} from "../../office-docx/selection/docxSelectionTypes";
import { readEditableText } from "../../office-docx/ui/docxEditableText";
import { findMatchOffsets } from "../officeFindMatch";
import type { OfficeFindQuery } from "../useOfficeFindState";
import { focusOfficeEditorHome } from "../../office-save/officeEditorFocus";
import { DOCX_FIND_AREA, type DocxFindMatch } from "./docxFindScan";

const DELETED_SELECTOR = "[data-docx-deleted]";

function insideDeleted(node: Node): boolean {
  const element = node instanceof Element ? node : node.parentElement;
  return element?.closest(DELETED_SELECTOR) != null;
}

function touchesDeleted(range: Range): boolean {
  if (insideDeleted(range.startContainer) || insideDeleted(range.endContainer)) return true;
  return range.cloneContents().querySelector(DELETED_SELECTOR) !== null;
}

/** 命中对应的选区（最终版偏移）；不能作为选区时为 null。 */
export function docxMatchSelectionRange(match: DocxFindMatch | null): DocxRange | null {
  if (match?.kind !== "dom" || match.area !== DOCX_FIND_AREA.BODY) return null;
  const { range } = match;
  if (touchesDeleted(range)) return null;
  const start = pointFromDom(range.startContainer, range.startOffset);
  const end = pointFromDom(range.endContainer, range.endOffset);
  if (!start || !end) return null;
  return { start, end };
}

/**
 * 命中对应的替换目标（写回线 DocxFindReplacing 的口径）：段落 key + 在段落最终版文字里是第几个命中。
 * 最终版文字用 readEditableText（和模型里的 block.text 同口径）；不能替换时为 null。
 */
export function docxMatchReplaceTarget(
  match: DocxFindMatch | null,
  query: OfficeFindQuery | null,
): DocxReplaceTarget | null {
  const range = docxMatchSelectionRange(match);
  if (!range || !query || match?.kind !== "dom") return null;
  if (range.start.paragraphId !== range.end.paragraphId) return null;
  const node = match.range.startContainer;
  const element = node instanceof Element ? node : node.parentElement;
  const paragraph = element?.closest<HTMLElement>(DOCX_PARAGRAPH_SELECTOR);
  if (!paragraph) return null;
  const offsets = findMatchOffsets(readEditableText(paragraph), query.query, query.options);
  const ordinal = offsets.indexOf(range.start.offset);
  if (ordinal < 0) return null;
  return { paragraphId: range.start.paragraphId, ordinalInParagraph: ordinal };
}

/** 命中不能替换时的拦截码（口径同跨段编辑）；能替换为 null。 */
export function docxMatchReplaceBlocked(
  match: DocxFindMatch,
  query: OfficeFindQuery | null,
): DocxRangeEditError | null {
  if (docxMatchReplaceTarget(match, query)) return null;
  if (match.kind === "dom" && match.area === DOCX_FIND_AREA.BODY && touchesDeleted(match.range)) {
    return DOCX_RANGE_EDIT_ERROR.IN_DELETED_TEXT;
  }
  return DOCX_RANGE_EDIT_ERROR.OUTSIDE_BODY;
}

/** 关闭时只用到选区控制口的 set（控制口其他成员增删不影响这里）。 */
export type DocxFindSelectionSetter = Pick<DocxSelectionController, "set">;

/**
 * 关闭查找条后的焦点：能设成选区就设（选区会把焦点放进编辑器），否则回编辑器落脚点。
 * editor 要在查找条卸载前取。
 */
export function handOffDocxFindClose(
  editor: HTMLElement | null,
  selection: DocxFindSelectionSetter | null,
  match: DocxFindMatch | null,
): void {
  const range = selection ? docxMatchSelectionRange(match) : null;
  if (selection && range && selection.set(range, { focus: true }) === null) return;
  focusOfficeEditorHome(editor);
}
