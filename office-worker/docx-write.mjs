import JSZip from "jszip";
import {
  CONTENT_TYPES,
  DEFAULT_MARGIN_TWIPS,
  DEFAULT_PAGE_HEIGHT_TWIPS,
  DEFAULT_PAGE_WIDTH_TWIPS,
  DOCUMENT_XML,
  DOCX_MIME,
  SETTINGS_XML,
} from "./docx-constants.mjs";
import { assertChangeSetAllowed } from "./docx-protection.mjs";
import { escapeXml, toBuffer } from "./docx-xml.mjs";
import { scanBlocks } from "./docx-nested.mjs";
import { rewriteDocxParagraphText } from "./docx-run-text.mjs";
import { createReviewWriter, isReviewOp } from "./docx-review-write.mjs";
import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";
import { ZIP_GENERATE_OPTIONS, ZIP_PART_OPTIONS } from "./zip-options.mjs";

const OP_REPLACE_PARAGRAPH_TEXT = "docx_replace_paragraph_text";
const PARAGRAPH_ID_RE = /^p(\d+)$/;

function findParagraph(docXml, paragraphId) {
  const index = Number(String(paragraphId ?? "").match(PARAGRAPH_ID_RE)?.[1]);
  // 段落 id 按 inspect 的顶层块扫描顺序编号（含自闭合空段 <w:p/>），替换时必须用同一扫描。
  let paragraphIndex = 0;
  if (Number.isInteger(index)) {
    for (const match of scanBlocks(docXml)) {
      if (match.tag !== "p") continue;
      if (paragraphIndex === index) return match;
      paragraphIndex += 1;
    }
  }
  throw new OfficeWorkerError(
    OFFICE_WORKER_ERROR.TARGET_NOT_FOUND,
    `paragraph_id ${paragraphId} not found (top-level paragraph ids are p0..p${Math.max(paragraphIndex - 1, 0)})`,
  );
}

/** 按 run 改写段落文本：只动变化区间所在的 run，其余 run 的格式原样保留。 */
function replaceParagraphText(docXml, op) {
  const target = findParagraph(docXml, op.paragraph_id);
  const start = target.index ?? 0;
  const next = rewriteDocxParagraphText(target.xml, op.text ?? "");
  return `${docXml.slice(0, start)}${next}${docXml.slice(start + target.xml.length)}`;
}

/**
 * 全有或全无：任何 op 定位失败或不支持都抛 OfficeWorkerError，整批不产出新文件。
 *
 * 空 ChangeSet 原样返回输入字节：重新打包会改 zip 时间戳和压缩方式，字节每次都不同；
 * 编辑器的版本点和撤销 / 重做靠「写空 ChangeSet」把某份字节逐字节写回。
 * 输入仍先按 docx 校验（不是 zip、缺 document.xml 照常报错），坏数据不会被原样落盘。
 */
export async function applyDocxChangeSet(params) {
  const input = toBuffer(params.docx_base64);
  const zip = await JSZip.loadAsync(input);
  let docXml = await zip.file(DOCUMENT_XML)?.async("string");
  if (!docXml) throw new Error("DOCX document.xml not found");
  const ops = params.change_set?.ops ?? [];
  if (ops.length === 0) return { docx_base64: input.toString("base64") };
  // 文档编辑保护：整批 op 先按保护规则查一遍，任何一个不允许就整批拒绝（OFFICE_DOC_PROTECTED）。
  assertChangeSetAllowed(await zip.file(SETTINGS_XML)?.async("string"), ops);
  // 批注 / 修订类 op（含带 tracked 的改段落文字）与跨段替换 docx_replace_range 走 DOM 路径；
  // 没有这类 op 时与改动前字节级一致。
  const review = createReviewWriter(zip);
  for (const op of ops) {
    if (isReviewOp(op)) {
      docXml = await review.apply(docXml, op);
      continue;
    }
    if (op?.kind !== OP_REPLACE_PARAGRAPH_TEXT) {
      throw new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_UNSUPPORTED, `unsupported docx op kind: ${op?.kind}`);
    }
    docXml = replaceParagraphText(docXml, op);
  }
  if (review.used) await review.commit(docXml);
  else zip.file(DOCUMENT_XML, docXml, ZIP_PART_OPTIONS);
  const out = await zip.generateAsync(ZIP_GENERATE_OPTIONS);
  return { docx_base64: out.toString("base64") };
}

export async function createBlankDocx(params) {
  const zip = new JSZip();
  zip.file(CONTENT_TYPES, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`, ZIP_PART_OPTIONS);
  zip.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`, ZIP_PART_OPTIONS);
  zip.file("word/_rels/document.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>`, ZIP_PART_OPTIONS);
  zip.file("word/document.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${escapeXml(params?.title || "")}</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="${DEFAULT_PAGE_WIDTH_TWIPS}" w:h="${DEFAULT_PAGE_HEIGHT_TWIPS}"/><w:pgMar w:top="${DEFAULT_MARGIN_TWIPS}" w:right="${DEFAULT_MARGIN_TWIPS}" w:bottom="${DEFAULT_MARGIN_TWIPS}" w:left="${DEFAULT_MARGIN_TWIPS}"/></w:sectPr></w:body></w:document>`, ZIP_PART_OPTIONS);
  const out = await zip.generateAsync(ZIP_GENERATE_OPTIONS);
  return { docx_base64: out.toString("base64"), mime: DOCX_MIME };
}
