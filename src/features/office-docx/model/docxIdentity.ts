/**
 * 段落 / 表格的稳定 key 与线上位置 id（worker / 智能体用的 p<n>、tbl<n>）之间的对照。属主：稳定 id 会话。
 *
 * key 怎么发（接口.md §1）：
 * - 正文段落有合法且唯一的 w14:paraId（inspect 的 block.paraId）→ `w` + paraId；保存、删段、改字都不变。
 * - 没有 paraId 的段落 → 首次加载时就用线上 id（p<n>）；之后靠 hint 对位把 key 接回去。
 * - 表格的 key 始终是这份字节里的线上 id（tbl<n>）：单元格 / 行的嵌套 id 以它为前缀（tbl0-r0c1-p0），不能分家。
 * - 本地新拆出的段落 → newBlockKey：`n` + 序号，比 model 里已有的最大序号大 1。
 * - 字符只用 [A-Za-z0-9_]（分页按冒号拆单元 id，嵌套 / 拆页片段 id 用 "-" 拼接）。
 *
 * hint 对位：hint 与 parsed 顶层块一样多、逐个种类相同，且每个段落最终版文字相同（或 paraId 相同）时，
 * 段落沿用 hint 的 key（保存后写回给新段写的新 paraId 也因此接回本地 newBlockKey 发的 key）；
 * 有一处对不上就整份重新发 key（部分沿用可能和重新发的 key 撞车）。
 */
import type { DocxBlockKey } from "../selection/docxSelectionTypes";
import type { DocxModel } from "./docxModel";

const NEW_KEY_PREFIX = "n";
const PARA_ID_KEY_PREFIX = "w";
const NEW_KEY_RE = new RegExp(`^${NEW_KEY_PREFIX}(\\d+)$`);

type DocxBlockOf = DocxModel["blocks"][number];
type WireTable = Readonly<Record<DocxBlockKey, string>>;

function own(table: WireTable, key: string): string | null {
  return Object.prototype.hasOwnProperty.call(table, key) ? (table[key] ?? null) : null;
}

function freshKey(block: DocxBlockOf): DocxBlockKey {
  return block.kind === "paragraph" && block.paraId
    ? `${PARA_ID_KEY_PREFIX}${block.paraId}`
    : block.id;
}

function sameBlock(parsed: DocxBlockOf, hint: DocxBlockOf): boolean {
  if (parsed.kind === "table" || hint.kind === "table") return parsed.kind === hint.kind;
  if (parsed.paraId && parsed.paraId === hint.paraId) return true;
  return parsed.text === hint.text;
}

function hintKeys(parsed: DocxModel, hint: DocxModel | null): DocxBlockKey[] | null {
  if (!hint || hint.blocks.length !== parsed.blocks.length) return null;
  const keys: DocxBlockKey[] = [];
  for (const [index, block] of parsed.blocks.entries()) {
    const previous = hint.blocks[index];
    if (!previous || !sameBlock(block, previous)) return null;
    keys.push(block.kind === "table" ? block.id : previous.id);
  }
  return new Set(keys).size === keys.length ? keys : null;
}

/** 把修订、批注锚点里的顶层线上 id 翻成 key；嵌套 id（单元格、文本框里的段落）原样保留。 */
function translateReview(parsed: DocxModel, keyOf: (wireId: string) => string): DocxModel {
  const at = <T extends { blockId: string; paragraphId: string }>(position: T): T => ({
    ...position,
    blockId: keyOf(position.blockId),
    paragraphId: keyOf(position.paragraphId),
  });
  const revisions = parsed.revisions?.map((revision) => ({
    ...revision,
    ...(revision.blockId != null ? { blockId: keyOf(revision.blockId) } : {}),
    ...(revision.paragraphId != null ? { paragraphId: keyOf(revision.paragraphId) } : {}),
  }));
  const comments = parsed.comments?.map((comment) =>
    comment.anchor
      ? {
          ...comment,
          anchor: {
            ...comment.anchor,
            start: at(comment.anchor.start),
            end: at(comment.anchor.end),
            ...(comment.anchor.reference ? { reference: at(comment.anchor.reference) } : {}),
          },
        }
      : comment,
  );
  return {
    ...parsed,
    ...(revisions ? { revisions } : {}),
    ...(comments ? { comments } : {}),
  };
}

/** inspect 结果（含每次 rebase）的顶层块 id 换成 key；hint 是结构与这份字节相同的上一个 model。 */
export function assignDocxKeys(parsed: DocxModel, hint: DocxModel | null): DocxModel {
  const keys = hintKeys(parsed, hint) ?? parsed.blocks.map(freshKey);
  const keyByWire = new Map(parsed.blocks.map((block, index) => [block.id, keys[index]!]));
  const blockWireIds: Record<DocxBlockKey, string> = {};
  parsed.blocks.forEach((block, index) => {
    blockWireIds[keys[index]!] = block.id;
  });
  const translated = translateReview(parsed, (wireId) => keyByWire.get(wireId) ?? wireId);
  return {
    ...translated,
    blocks: parsed.blocks.map((block, index) => ({ ...block, id: keys[index]! })),
    blockWireIds,
  };
}

/** key → 这份基线字节里的线上 id；本地新建、未保存的块返回 null。没经过 assignDocxKeys 的 model 里 key 就是线上 id。 */
export function toWireId(base: DocxModel, key: DocxBlockKey): string | null {
  if (base.blockWireIds) return own(base.blockWireIds, key);
  return base.blocks.some((block) => block.id === key) ? key : null;
}

/** 线上 id → key；找不到返回 null。 */
export function fromWireId(base: DocxModel, wireId: string): DocxBlockKey | null {
  if (!base.blockWireIds) return base.blocks.some((block) => block.id === wireId) ? wireId : null;
  const table = base.blockWireIds;
  return Object.keys(table).find((key) => table[key] === wireId) ?? null;
}

/**
 * 换基线后旧的编辑态还能不能接着用：model 里除本地新段（n<k>）以外的每个 key 都在 base 里。
 * 不满足说明 base 重新发了 key（hint 没对上），按旧 key 记的撤销条目要作废。各处判断都调这一个。
 */
export function docxKeysFit(base: DocxModel, model: DocxModel): boolean {
  return model.blocks.every(
    (block) => NEW_KEY_RE.test(block.id) || toWireId(base, block.id) !== null,
  );
}

/** 本地新拆出的段落用的新 key（model 内不重复）。连发多个时，每次都要传加入上一个新段之后的 model。 */
export function newBlockKey(model: DocxModel): DocxBlockKey {
  let max = -1;
  for (const block of model.blocks) {
    const index = NEW_KEY_RE.exec(block.id)?.[1];
    if (index !== undefined) max = Math.max(max, Number(index));
  }
  return `${NEW_KEY_PREFIX}${max + 1}`;
}
