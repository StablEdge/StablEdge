import type { DocxBlockKey } from "../selection/docxSelectionTypes";
import type { DocxReplaceRangeOpOf } from "./docxRangeConstants";
import type { DocxModel, DocxRangeLogEntry } from "./docxModel";

/**
 * 跨段替换的操作日志（编辑时记录，保存时由 docxRangeSave 回放）。段落文字的改动平时按
 * 「当前 model 对比基线」算出来；跨段替换改变了段落的个数和位置，所以每次替换记一条：
 * 替换前、替换后的快照，按 key 记的 op，以及顶替那几段的块。
 * 日志放在 model 里，撤销 / 重做恢复 model 快照时一并回到当时的状态，一步撤销整次替换。
 */

const withoutLog = (model: DocxModel): DocxModel => ({ ...model, rangeLog: undefined });

/**
 * prev 上做了一次替换、得到 next（已换好块与分节）之后的 model：日志追加一条，修订人登记清空
 * （替换前的登记留在 before 快照里，保存时随那一段改动发出）。
 */
export function appendRangeEntry(
  prev: DocxModel,
  next: DocxModel,
  op: DocxReplaceRangeOpOf,
  replaced: readonly DocxBlockKey[],
): DocxModel {
  const after = withoutLog({ ...next, trackedEdits: undefined });
  const entry: DocxRangeLogEntry = { before: withoutLog(prev), after, op, replaced };
  return { ...after, rangeLog: [...(prev.rangeLog ?? []), entry] };
}
