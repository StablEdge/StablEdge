import type { OfficeChangeSet, OfficeOp } from "../../../generated/commands";
import { DOCX_DOC_KIND } from "../constants";
import type { DocxBlockKey } from "../selection/docxSelectionTypes";
import {
  DECIMAL_RADIX,
  DOCX_REPLACE_RANGE_KIND,
  DOCX_REPLACE_TEXT_KIND,
  WIRE_PARAGRAPH_ID,
  WIRE_PARAGRAPH_PREFIX,
  type DocxReplaceRangeOpOf,
  type DocxReplaceTextOpOf,
} from "./docxRangeConstants";
import { toWireId } from "./docxIdentity";
import type { DocxModel, DocxRangeLogEntry } from "./docxModel";
import { hasTrackedOps } from "./docxTrackedEdit";

/**
 * 保存时把本地编辑翻成 ChangeSet（接口 §3.0「保存」）。model 里的块 id 是 key，编辑后不变；
 * worker 认的是位置号 `p<n>`，同一批里后面的 op 按前面 op 写完后的文档解析。所以这里从基线
 * 字节的位置号出发，按顺序回放：每条跨段替换先发它之前落定的段落改动，再发替换本身，然后把
 * 位置表改成替换后的样子，后面的 op 就用那一刻的位置号。只改了单段文字时只有最后一步，
 * 写出来的 op 与原来一样。
 */

/** 位置表：下标是正文顶层段落位置号，值是 key；界面不显示的段落（空分节段）是 null。 */
type WireSlots = (DocxBlockKey | null)[];

function wireSlotsOf(original: DocxModel): WireSlots {
  const slots: WireSlots = [];
  for (const block of original.blocks) {
    if (block.kind !== "paragraph") continue;
    const match = WIRE_PARAGRAPH_ID.exec(toWireId(original, block.id) ?? "");
    if (match) slots[Number.parseInt(match[1], DECIMAL_RADIX)] = block.id;
  }
  return Array.from(slots, (key) => key ?? null);
}

/** 位置表里找不到 key 是本地日志与块对不上：宁可保存失败，也不悄悄丢掉改动或写错段。 */
function slotOf(slots: WireSlots, key: DocxBlockKey): number {
  const index = slots.indexOf(key);
  if (index < 0) throw new Error(`docx save: paragraph ${key} has no position in the document`);
  return index;
}

const wireIdAt = (index: number) => `${WIRE_PARAGRAPH_PREFIX}${index}`;

/** base → current 之间各段（按 key 对）的文字改动；修订模式改的带修订人。 */
function paragraphEditOps(
  base: DocxModel,
  current: DocxModel,
  slots: WireSlots,
): DocxReplaceTextOpOf[] {
  const baseText = new Map(
    base.blocks.flatMap((block) => (block.kind === "paragraph" ? [[block.id, block.text]] : [])),
  );
  const ops: DocxReplaceTextOpOf[] = [];
  for (const block of current.blocks) {
    if (block.kind !== "paragraph" || baseText.get(block.id) === block.text) continue;
    const tracked = current.trackedEdits?.[block.id];
    ops.push({
      kind: DOCX_REPLACE_TEXT_KIND,
      paragraph_id: wireIdAt(slotOf(slots, block.id)),
      text: block.text,
      ...(tracked ? { tracked: { author: tracked.author } } : {}),
    });
  }
  return ops;
}

/** 跨段替换 op 换成位置号，并把位置表改成替换后的样子（两种模式都是 start…end 换成 replaced）。 */
function replayRange(slots: WireSlots, entry: DocxRangeLogEntry): DocxReplaceRangeOpOf {
  const { op } = entry;
  const from = slotOf(slots, op.start.paragraph_id);
  const to = slotOf(slots, op.end.paragraph_id);
  // 直接改时中间不显示的空分节段也一并没了；修订模式不会跨节，中间没有这种段。
  slots.splice(from, to - from + 1, ...entry.replaced);
  return {
    ...op,
    start: { ...op.start, paragraph_id: wireIdAt(from) },
    end: { ...op.end, paragraph_id: wireIdAt(to) },
  };
}

/** 最后一次跨段替换后的模型（之后的段落改动对比它）；没做过就是磁盘版。 */
export function diffBaseOf(model: DocxModel, original: DocxModel): DocxModel {
  return model.rangeLog?.at(-1)?.after ?? original;
}

/** 保存的 op 序列：位置号按每条 op 执行那一刻的文档换算。 */
function rangeAwareOps(original: DocxModel, current: DocxModel): OfficeOp[] {
  const slots = wireSlotsOf(original);
  const ops: OfficeOp[] = [];
  let base = original;
  for (const entry of current.rangeLog ?? []) {
    ops.push(...paragraphEditOps(base, entry.before, slots));
    ops.push(replayRange(slots, entry));
    base = entry.after;
  }
  ops.push(...paragraphEditOps(base, current, slots));
  return ops;
}

/**
 * 保存的 ChangeSet：段落文字改动与跨段替换按发生顺序发，段落 id 换成每条 op 执行那一刻的位置号。
 * 没做过跨段替换时就是「文字变了的段落各发一条 docx_replace_paragraph_text」，与原来一样。
 * 放在这里而不是 docxModel：docxModel 不反向依赖 range 系列和 docxIdentity（不成环）。
 */
export function buildDocxChangeSet(original: DocxModel, current: DocxModel): OfficeChangeSet {
  return { doc_kind: DOCX_DOC_KIND, ops: rangeAwareOps(original, current) };
}

/** ChangeSet 里有跨段替换：段落个数、位置号都变了，保存后必须按磁盘重新解析。 */
export function hasRangeOps(ops: OfficeChangeSet["ops"]): boolean {
  return ops.some((op) => op.kind === DOCX_REPLACE_RANGE_KIND);
}

/** 保存后要不要按磁盘重新解析：有修订式改段落（换掉本地模拟的修订）或有跨段替换。 */
export function shouldReloadAfterSave(changeSet: OfficeChangeSet): boolean {
  return hasTrackedOps(changeSet.ops) || hasRangeOps(changeSet.ops);
}
