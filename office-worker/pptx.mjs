/**
 * PPTX 入口：inspect（带 shape_id / paragraph_id / run_id）、按 id 应用 ChangeSet、空白文档。
 * 写入是全有或全无：任何 op 定位失败都抛 OfficeWorkerError，整批不产出新文件。
 * 批注 op 在文字 / 样式 op 之后执行（pptx-comments-write.mjs），inspect 每页附 comments。
 * 空 ChangeSet 原样返回输入字节（同 docx）：版本点与撤销 / 重做靠它把某份字节逐字节写回。
 */
import JSZip from "jszip";
import PptxGenJS from "pptxgenjs";
import { PPTX_MIME, PPTX_SHAPE_KIND } from "./pptx-constants.mjs";
import { shapeParagraphs, slideNames, slidePart, slideShapes } from "./pptx-locate.mjs";
import { applyOp, orderOps } from "./pptx-ops.mjs";
import { PART } from "./pptx-comments-constants.mjs";
import { readPptxComments } from "./pptx-comments-read.mjs";
import { applyCommentOps, isCommentOp } from "./pptx-comments-write.mjs";
import { createPackageSession } from "./pptx-package.mjs";
import { paragraphRuns, paragraphText } from "./pptx-text.mjs";
import { ZIP_GENERATE_OPTIONS, ZIP_PART_OPTIONS } from "./zip-options.mjs";

const TEXT_RE = /<a:t(?:\s[^>]*)?>[\s\S]*?<\/a:t>/g;

function toBuffer(base64) {
  return Buffer.from(String(base64), "base64");
}

async function applyChangeSet(params) {
  const input = toBuffer(params.pptx_base64);
  // 先解包再短路：坏输入照样报错，不原样回显。
  const zip = await JSZip.loadAsync(input);
  const names = slideNames(zip);
  const all = params.change_set?.ops ?? [];
  if (all.length === 0) {
    if (!zip.file(PART.PRESENTATION)) throw new Error(`PPTX ${PART.PRESENTATION} not found`);
    return { pptx_base64: input.toString("base64") };
  }
  const ops = orderOps(all.filter((op) => !isCommentOp(op)));
  const slides = new Map();
  for (const op of ops) {
    const part = slidePart(names, op?.slide_index);
    const xml = slides.get(part) ?? (await zip.file(part).async("string"));
    slides.set(part, applyOp(xml, op));
  }
  for (const [part, xml] of slides) zip.file(part, xml, ZIP_PART_OPTIONS);
  await applyCommentOps(zip, names, all.filter(isCommentOp));
  const out = await zip.generateAsync(ZIP_GENERATE_OPTIONS);
  return { pptx_base64: out.toString("base64") };
}

async function createBlank(params) {
  const pptx = new PptxGenJS();
  pptx.layout = "LAYOUT_WIDE";
  const slide = pptx.addSlide();
  slide.addText(params?.title || "", { x: 1, y: 1, w: 11.33, h: 0.8, fontSize: 28, objectName: "title" });
  // pptxgenjs 4.0.1 只在 outputType=STREAM 时认 compression（同样返回 nodebuffer），其余输出类型一律 STORE。
  const data = await pptx.write({ outputType: "STREAM", compression: true });
  const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
  return { pptx_base64: buffer.toString("base64"), mime: PPTX_MIME };
}

function inspectShapes(slideXml) {
  return slideShapes(slideXml)
    .filter((shape) => shape.id !== null)
    .map((shape) => ({
      shape_id: shape.id,
      name: shape.name,
      kind: shape.isTable ? PPTX_SHAPE_KIND.TABLE : PPTX_SHAPE_KIND.TEXT,
      paragraphs: shapeParagraphs(shape).map((p) => ({
        paragraph_id: p.id,
        text: paragraphText(p.xml),
        runs: paragraphRuns(p.xml, p.id),
      })),
    }))
    .filter((shape) => shape.paragraphs.length > 0);
}

async function inspect(params) {
  const zip = await JSZip.loadAsync(toBuffer(params.pptx_base64));
  const names = slideNames(zip);
  const slides = [];
  for (let i = 0; i < names.length; i += 1) {
    const xml = await zip.file(names[i])?.async("string");
    const texts = xml ? [...xml.matchAll(TEXT_RE)].map((m) => m[0].replace(/<\/?a:t[^>]*>/g, "")) : [];
    slides.push({ index: i, part_name: names[i], texts, shapes: xml ? inspectShapes(xml) : [] });
  }
  const comments = await readPptxComments(createPackageSession(zip), names);
  slides.forEach((slide, i) => {
    slide.comments = comments.slides[i];
  });
  return { slide_count: names.length, comment_format: comments.format, slides };
}

export { applyChangeSet as applyPptxChangeSet, createBlank as createBlankPptx, inspect as inspectPptx };
