/**
 * 写入路径的定位：用与 inspect 完全相同的块扫描（parseParagraph / parseTable + docx-review.mjs 上下文）
 * 重新生成修订汇总，额外记下每条修订和每个段落在 document.xml 里的偏移。
 *
 * 修订汇总的 key（rev<n>）每次 inspect 重新生成，w:id 也可能重复，所以逐条接受 / 拒绝时
 * 「key + 位置字段 + 类型 / 作者 / 日期」三者都要对上（verifyRevisionTarget），对不上就拒绝执行。
 */
import { scanBlocks } from "./docx-nested.mjs";
import { createNestedParser } from "./docx-blocks.mjs";
import { parseParagraph } from "./docx-paragraph.mjs";
import { parseTable } from "./docx-table.mjs";
import { parseStyles } from "./docx-styles.mjs";
import { parseTheme } from "./docx-theme.mjs";
import { parseNumbering } from "./docx-numbering.mjs";
import { createReviewContext } from "./docx-review.mjs";
import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";

/** 调用方可带的位置字段（snake_case，ChangeSet 口径）→ 修订汇总字段（camelCase，inspect 口径）。 */
const POSITION_FIELDS = [
  ["block_id", "blockId"],
  ["paragraph_id", "paragraphId"],
  ["row_id", "rowId"],
  ["cell_id", "cellId"],
  ["section_index", "sectionIndex"],
];
const CHECKED_FIELDS = [...POSITION_FIELDS, ["id", "id"], ["move_name", "moveName"], ["run_ids", "runIds"]];

function withoutEmpty(entry) {
  return Object.fromEntries(Object.entries(entry).filter(([, value]) => value !== undefined));
}

/**
 * 扫描 document.xml：{ revisions: [{ key, ...entry, pos }], paragraphs: Map<段落 id, { start, end }> }。
 * revisions 与 inspect 输出的 revisions 逐项一致（同序、同 key），pos 是修订元素（或其所在段落 / 行 / 单元格 /
 * 表格 / 节属性）在 docXml 里的偏移；段落标记类修订的 pos 是段末，定位时改用 paragraphs。
 */
export function scanReview(docXml) {
  const base = createReviewContext(docXml);
  const located = [];
  const paragraphs = new Map();
  const ctx = {
    ...base,
    addParagraph(entry) {
      paragraphs.set(entry.id, { start: entry.start, end: entry.end });
      base.addParagraph(entry);
    },
    addRevision(pos, entry) {
      located.push({ pos, order: located.length, entry });
      base.addRevision(pos, entry);
    },
  };
  const theme = parseTheme("");
  const styles = parseStyles("", theme);
  const numbering = parseNumbering("");
  const counters = new Map();
  const cellCounters = new Map();
  const nested = createNestedParser(styles, theme, numbering, cellCounters);
  let tableIndex = 0;
  let paragraphIndex = 0;
  for (const match of scanBlocks(docXml)) {
    if (match.tag === "tbl") {
      const opts = { absStart: match.index, review: ctx, numbering, cellNumberingCounters: cellCounters, nested };
      parseTable(match.xml, tableIndex, styles, theme, opts);
      tableIndex += 1;
    } else {
      const opts = { absStart: match.index, review: ctx, nested };
      parseParagraph(match.xml, paragraphIndex, styles, theme, numbering, counters, opts);
      paragraphIndex += 1;
    }
  }
  ctx.finish({});
  located.sort((a, b) => a.pos - b.pos || a.order - b.order);
  const revisions = located.map((r, index) => ({ key: `rev${index}`, ...withoutEmpty(r.entry), pos: r.pos }));
  return { revisions, paragraphs };
}

/** 段落 id（正文 `p<n>` 或单元格 `<单元格 id>-p<n>`）→ { start, end }；找不到抛 TARGET_NOT_FOUND。 */
export function paragraphSpan(scan, paragraphId) {
  const span = scan.paragraphs.get(String(paragraphId ?? ""));
  if (!span) {
    throw new OfficeWorkerError(OFFICE_WORKER_ERROR.TARGET_NOT_FOUND, `paragraph_id ${paragraphId} not found`);
  }
  return span;
}

function sameValue(expected, actual) {
  if (Array.isArray(expected)) return Array.isArray(actual) && expected.join("\u0000") === actual.join("\u0000");
  return String(expected ?? "") === String(actual ?? "") && (expected === null) === (actual === null || actual === undefined);
}

function mismatch(field, expected, actual, key) {
  return new OfficeWorkerError(
    OFFICE_WORKER_ERROR.REVISION_MISMATCH,
    `revision ${key}: ${field} expected ${JSON.stringify(expected)} but found ${JSON.stringify(actual ?? null)}; re-inspect the document`,
  );
}

/**
 * target：{ key, revision_kind, author, date?, id?, block_id?, paragraph_id?, row_id?, cell_id?, section_index?,
 * run_ids?, move_name? }（revision_kind 即修订汇总的 kind；op 自身的 kind 是 ChangeSet 标签，所以换了名）。
 * key、revision_kind、author 必填，位置字段至少给一个；date 给了（含 null）就校验。返回扫描里对应的修订。
 */
export function verifyRevisionTarget(scan, target) {
  const key = String(target?.key ?? "");
  const kind = target?.revision_kind;
  if (!key || !kind || typeof target.author !== "string") {
    throw new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, "revision target needs key, revision_kind and author");
  }
  if (!POSITION_FIELDS.some(([field]) => target[field] !== undefined)) {
    throw new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, `revision ${key}: give at least one position field (block_id / paragraph_id / row_id / cell_id / section_index)`);
  }
  const found = scan.revisions.find((r) => r.key === key);
  if (!found) {
    throw new OfficeWorkerError(OFFICE_WORKER_ERROR.REVISION_MISMATCH, `revision ${key} no longer exists; re-inspect the document`);
  }
  if (found.kind !== kind) throw mismatch("revision_kind", kind, found.kind, key);
  if (found.author !== target.author) throw mismatch("author", target.author, found.author, key);
  if (target.date !== undefined && !sameValue(target.date, found.date)) throw mismatch("date", target.date, found.date, key);
  for (const [field, model] of CHECKED_FIELDS) {
    if (target[field] === undefined) continue;
    if (!sameValue(target[field], found[model])) throw mismatch(field, target[field], found[model], key);
  }
  return found;
}
