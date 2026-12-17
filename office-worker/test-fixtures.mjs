// 单测夹具：用 JSZip 拼最小 pptx / docx 包，并提供读回 XML 的工具。不随运行期加载。
import JSZip from "jszip";

const P_NS =
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

export function textShape(id, paragraphsXml, name = `Shape ${id}`) {
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${paragraphsXml}</p:txBody></p:sp>`;
}

export function tableFrame(id, rows) {
  const cell = (paras) => `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/>${paras}</a:txBody><a:tcPr/></a:tc>`;
  const trs = rows.map((row) => `<a:tr h="370840">${row.map(cell).join("")}</a:tr>`).join("");
  return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Table ${id}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblGrid><a:gridCol w="1"/></a:tblGrid>${trs}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
}

export function slideXml(shapesXml) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld ${P_NS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${shapesXml}</p:spTree></p:cSld></p:sld>`;
}

export async function buildPptx(slides) {
  const zip = new JSZip();
  slides.forEach((xml, i) => zip.file(`ppt/slides/slide${i + 1}.xml`, xml));
  zip.file("ppt/presentation.xml", "<p:presentation/>");
  const buffer = await zip.generateAsync({ type: "nodebuffer" });
  return buffer.toString("base64");
}

export async function readPart(base64, part) {
  const zip = await JSZip.loadAsync(Buffer.from(base64, "base64"));
  return zip.file(part).async("string");
}

const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const W14_NS = 'xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"';
const W15_NS = 'xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"';
const W16CID_NS = 'xmlns:w16cid="http://schemas.microsoft.com/office/word/2016/wordml/cid"';

/** 批注相关部件的根元素与命名空间：parts 里只给子元素即可。 */
const REVIEW_PARTS = {
  "word/comments.xml": ["w:comments", `${W_NS} ${W14_NS} ${W15_NS}`],
  "word/commentsExtended.xml": ["w15:commentsEx", `${W_NS} ${W15_NS}`],
  "word/commentsIds.xml": ["w16cid:commentsIds", W16CID_NS],
  "word/people.xml": ["w15:people", `${W_NS} ${W15_NS}`],
};

/**
 * stylesBodyXml 非空时同时写 word/styles.xml（内容为 w:styles 的子元素）。
 * parts：额外部件 { 路径: xml }；comments / commentsExtended / commentsIds / people 只需给子元素，
 * 其余路径按完整 XML 原样写入。options.bodySectPr 替换文末的 `<w:sectPr/>`。
 */
export async function buildDocx(bodyXml, stylesBodyXml = "", parts = {}, options = {}) {
  const zip = new JSZip();
  const sectPr = options.bodySectPr ?? "<w:sectPr/>";
  zip.file(
    "word/document.xml",
    `${XML_DECL}<w:document ${W_NS} ${W15_NS} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${bodyXml}${sectPr}</w:body></w:document>`,
  );
  if (stylesBodyXml) {
    zip.file("word/styles.xml", `${XML_DECL}<w:styles ${W_NS}>${stylesBodyXml}</w:styles>`);
  }
  for (const [path, xml] of Object.entries(parts)) {
    const root = REVIEW_PARTS[path];
    zip.file(path, root ? `${XML_DECL}<${root[0]} ${root[1]}>${xml}</${root[0]}>` : xml);
  }
  const buffer = await zip.generateAsync({ type: "nodebuffer" });
  return buffer.toString("base64");
}

export const DOCUMENT_PART = "word/document.xml";
export const SLIDE1 = "ppt/slides/slide1.xml";

/** 断言用：取出 xml 里第 index 个（0 起）`<tag ...>…</tag>` 或自闭合元素。 */
export function nth(xml, tag, index = 0) {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?/>|<${tag}(?:\\s[^>]*)?>[\\s\\S]*?</${tag}>`, "g");
  return [...xml.matchAll(re)][index]?.[0] ?? null;
}
