/**
 * 一次 ChangeSet 内批注 / 修订写入的会话：部件读写缓存、全文唯一的 w:id 分配、写后校验。
 *
 * w:id：取包内 word/ 下所有 XML 部件里已有 w:id 的最大值 + 1，之后单调递增——
 * 修订、批注、批注锚点共用一个号段，不会与现有任何修订或批注撞号。
 */
import { DOCUMENT_RELS, DOCUMENT_XML } from "./docx-constants.mjs";
import { reviewPartPaths } from "./docx-parts.mjs";
import { validateWrittenParts } from "./docx-write-validate.mjs";
import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";
import { ZIP_PART_OPTIONS } from "./zip-options.mjs";

const ID_RE = /\bw:id="(\d+)"/g;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/;

/** 当前 UTC 时间，ISO 秒级（Word 写 w:date 的格式）。 */
export function nowIsoSeconds() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** 作者 / 日期校验：作者必须是非空串（原样写入，不裁剪）；日期缺省用当前 UTC。 */
export function revisionStamp(input, what = "tracked") {
  const author = input?.author;
  if (typeof author !== "string" || !author.trim()) {
    throw new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, `${what}.author must be a non-empty string`);
  }
  const date = input.date ?? nowIsoSeconds();
  if (typeof date !== "string" || !ISO_DATE_RE.test(date)) {
    throw new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, `${what}.date must be an ISO 8601 date-time, got ${JSON.stringify(date)}`);
  }
  return { author, date };
}

function maxId(xmls) {
  let max = -1;
  for (const xml of xmls) {
    for (const m of String(xml ?? "").matchAll(ID_RE)) max = Math.max(max, Number(m[1]));
  }
  return max;
}

/**
 * zip：JSZip 实例；docXml：调用方手上 document.xml 的当前内容（同批前面的旧 op 可能已改过）。
 * 部件按需读取；write 后 read 读到新内容。document.xml 由调用方持有，不经 read / write。
 */
export async function createReviewSession(zip, docXml) {
  const names = Object.keys(zip.files).filter((n) => n.startsWith("word/") && n.endsWith(".xml"));
  const original = new Map();
  for (const name of names) original.set(name, await zip.file(name).async("string"));
  let nextId = maxId([...original.values(), docXml]) + 1;
  const current = new Map();
  const originalOf = async (path) => {
    if (!original.has(path)) {
      const file = zip.file(path);
      original.set(path, file ? await file.async("string") : null);
    }
    return original.get(path);
  };
  return {
    /** word/ 下全部 XML 部件路径（建会话时的）。 */
    names,
    ids: { next: () => String(nextId++) },
    /** 部件当前内容；不存在返回 null。 */
    async read(path) {
      return current.has(path) ? current.get(path) : originalOf(path);
    },
    write(path, xml) {
      current.set(path, xml);
    },
    /**
     * 写后校验通过才把改过的部件（含 document.xml，由调用方传入最终串）写回 zip。
     * 批注部件没改时也放进校验：正文里的锚点要对照它查。
     */
    async commit(docXml) {
      const after = new Map(current);
      after.set(DOCUMENT_XML, docXml);
      const commentsPath = reviewPartPaths(await this.read(DOCUMENT_RELS)).comments;
      if (!after.has(commentsPath)) after.set(commentsPath, await this.read(commentsPath));
      const before = new Map();
      for (const path of after.keys()) before.set(path, await originalOf(path));
      validateWrittenParts(before, after);
      for (const [path, xml] of after) if (xml !== null && xml !== before.get(path)) zip.file(path, xml, ZIP_PART_OPTIONS);
    },
  };
}
