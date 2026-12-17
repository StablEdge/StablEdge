/**
 * 跨段编辑后选区收拢，回到现有的单段编辑，光标停在合并的位置（设计稿第 4 节）。
 * 对端点所在行露在页面上的那份段落副本发光标请求（useDocxCaretRequest），段落进编辑后自己放光标。
 */
import { caretParagraph } from "./docxSelectionGeometry";
import type { DocxPoint } from "./docxSelectionTypes";
import { requestDocxCaret } from "./useDocxCaretRequest";

/**
 * 让 point 所在段进入编辑并把光标放到 point。onFail：段落锁住（带修订或批注、合并视图段）
 * 进不了编辑时调用，调用方改用收拢的自建选区接住后续输入。
 */
export function landCaretAt(root: HTMLElement, point: DocxPoint, onFail: () => void): void {
  const paragraph = caretParagraph(root, point);
  if (!paragraph || !requestDocxCaret(paragraph, point.offset)) onFail();
}
