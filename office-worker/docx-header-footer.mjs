/**
 * 页眉 / 页脚：只为版面服务——页眉 / 页脚比页边距高时会挤占正文区（WPS 实测 y47）：
 *   正文区顶 = max(上边距, 页眉距边界 + 页眉高)，正文区底 = 页高 − max(下边距, 页脚距边界 + 页脚高)。
 * 这里把各节用到的页眉 / 页脚部件解析成块（与正文同一套段落 / 表格模型），高度由前端按同一套排版量。
 * - 部件按 document.xml.rels 的关系取；一节没写某种引用时沿用上一节的（OOXML 的继承规则）。
 * - 图文框段落（w:framePr，常见的居中页码）不占高度（y47_hf_border_frame），不在 blocks 里，
 *   另外输出到 frames（docx-frames.mjs）。
 * - 页码域标在 run.field 上（docx-page-fields.mjs；nested 须是带 pageFields 的解析器）。
 * - id 前缀 `hf<部件序号>-`（图文框里是 `hf<部件序号>-f<框序号>-`），不与正文冲突；
 *   不登记批注修订、不可编辑（同文本框里的块）。
 * 输出：
 *   parts    [{ kind: "header" | "footer", blocks, frames?, images? }]
 *            frames：[{ before, blocks, widthTwips?, heightTwips?, heightRule?, hAnchor?, vAnchor?,
 *                      xTwips?, yTwips?, xAlign?, yAlign?, wrap? }]
 *            images：部件自己的关系里的图片（结构同正文 images，id 为 `hf<部件序号>-img<n>`；
 *                    relationshipId 只在本部件内有效）。
 *   sections 与 inspect 的 sections 一一对应：{ headerTwips, footerTwips, titlePage?, pageNumberStart?,
 *            pageNumberFormat?, topFixed?, bottomFixed?, header: { primary?, first?, even? }, footer: {…} }
 *            （header / footer 的值是 parts 的序号）
 *            topFixed / bottomFixed：上 / 下边距写成负数，正文区固定、不被挤占（y47_hf_negative）。
 *            pageNumberStart：w:pgNumType/@w:start，奇偶页按页码算（y47_hf_restart）。
 *            pageNumberFormat：w:pgNumType/@w:fmt 原值。
 * 一个部件都没有时返回 null（inspect 不输出相关字段，版面与改动前相同）。
 */
import { attr, boolProp, emptyNodeXml, numAttr } from "./docx-xml.mjs";
import { maskAlternateContent } from "./docx-nested.mjs";
import { splitFrames } from "./docx-frames.mjs";
import { parseDocumentImages } from "./docx-images.mjs";
import { resolveRelTarget } from "./docx-parts.mjs";
import { resolveParagraphBorders } from "./docx-paragraph-borders.mjs";
import { resolveParagraphSpacing } from "./docx-paragraph-spacing.mjs";

const REL_TYPES = Object.freeze({
  header: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/header",
  footer: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer",
});
/** w:type → 输出里的键（default 是保留字味道太重，输出叫 primary）。 */
const VARIANT_KEYS = Object.freeze({ default: "primary", first: "first", even: "even" });
const KINDS = Object.freeze(["header", "footer"]);

/** document.xml.rels 里的页眉 / 页脚关系：Id → zip 内路径。 */
function partTargets(relsXml) {
  const targets = new Map();
  for (const m of String(relsXml ?? "").matchAll(/<Relationship\b[^>]*>/g)) {
    const type = attr(m[0], "Type");
    if (type !== REL_TYPES.header && type !== REL_TYPES.footer) continue;
    if (attr(m[0], "TargetMode") === "External") continue;
    targets.set(attr(m[0], "Id"), resolveRelTarget(attr(m[0], "Target")));
  }
  return targets;
}

/** 一个 sectPr 里某种引用：{ primary?, first?, even? } → 关系 id。 */
function referencesOf(sectPr, kind) {
  const refs = {};
  for (const m of sectPr.matchAll(new RegExp(`<w:${kind}Reference\\b[^>]*>`, "g"))) {
    const key = VARIANT_KEYS[attr(m[0], "type") || "default"];
    const id = m[0].match(/\br:id="([^"]*)"/)?.[1];
    if (key && id) refs[key] = id;
  }
  return refs;
}

/** 部件自己的关系文件（word/header1.xml → word/_rels/header1.xml.rels）里引用到的图片。 */
async function partImages(zip, path, xml, partIndex) {
  const relsXml = await zip.file(path.replace(/([^/]+)$/, "_rels/$1.rels"))?.async("string");
  if (!relsXml) return [];
  const images = await parseDocumentImages(zip, relsXml, maskAlternateContent(xml));
  return images.map((image, index) => ({ ...image, id: `hf${partIndex}-img${index}` }));
}

/**
 * sectPrs：与 inspect 的 sections 对应的 sectPr 原文（已去掉修订前的旧属性）。
 * nested：createNestedParser 的解析器。返回 { parts, sections, evenAndOdd } 或 null。
 */
export async function parseHeaderFooters({ zip, relsXml, sectPrs, settingsXml, nested }) {
  const targets = partTargets(relsXml);
  if (targets.size === 0) return null;
  const parts = [];
  const indexByPath = new Map();
  const load = async (relId, kind) => {
    const path = targets.get(relId);
    if (!path) return null;
    if (indexByPath.has(path)) return indexByPath.get(path);
    const xml = await zip.file(path)?.async("string");
    if (!xml) return null;
    const partIndex = parts.length;
    const parse = (source, idPrefix) => {
      const blocks = nested.parseBlocks(source, { idPrefix });
      // 段距的「自动」/ 按行数、段落边框的成组：与正文同一套结算（页眉页脚不对齐行网格，行数按缺省一行算）。
      resolveParagraphSpacing(blocks, settingsXml, []);
      resolveParagraphBorders(blocks);
      return blocks;
    };
    const split = splitFrames(xml);
    const blocks = parse(split.flowXml, `hf${partIndex}-`);
    const frames = split.frames.map((frame, index) => ({
      before: frame.before,
      ...frame.layout,
      blocks: parse(frame.xml, `hf${partIndex}-f${index}-`),
    }));
    const images = await partImages(zip, path, xml, partIndex);
    indexByPath.set(path, partIndex);
    parts.push({ kind, blocks, ...(frames.length ? { frames } : {}), ...(images.length ? { images } : {}) });
    return partIndex;
  };
  const inherited = { header: {}, footer: {} };
  const sections = [];
  for (const sectPr of sectPrs) {
    const pgMar = emptyNodeXml(sectPr, "pgMar");
    const pgNumType = emptyNodeXml(sectPr, "pgNumType");
    const pageStart = numAttr(pgNumType, "start");
    const pageFormat = attr(pgNumType, "fmt");
    const entry = {
      headerTwips: Number(attr(pgMar, "header")) || 0,
      footerTwips: Number(attr(pgMar, "footer")) || 0,
      ...(boolProp(sectPr, "titlePg") === true ? { titlePage: true } : {}),
      ...(pageStart === undefined ? {} : { pageNumberStart: pageStart }),
      ...(pageFormat ? { pageNumberFormat: pageFormat } : {}),
      ...(Number(attr(pgMar, "top")) < 0 ? { topFixed: true } : {}),
      ...(Number(attr(pgMar, "bottom")) < 0 ? { bottomFixed: true } : {}),
    };
    for (const kind of KINDS) {
      inherited[kind] = { ...inherited[kind], ...referencesOf(sectPr, kind) };
      entry[kind] = {};
      for (const [key, relId] of Object.entries(inherited[kind])) {
        const index = await load(relId, kind);
        if (index !== null) entry[kind][key] = index;
      }
    }
    sections.push(entry);
  }
  if (parts.length === 0) return null;
  const evenAndOdd = boolProp(String(settingsXml ?? ""), "evenAndOddHeaders") === true;
  return { parts, sections, evenAndOdd };
}
