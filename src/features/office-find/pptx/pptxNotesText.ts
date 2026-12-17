/**
 * 读 PPTX 每页的备注文字（只读）：幻灯片 part → 关系表里的 notesSlide → 正文占位符的段落。
 *
 * 编辑器的模型不解析备注，也不能改备注，所以直接从文件字节里读：打开、保存、外部改动后
 * 文件字节变了再读一次。页眉页脚、页码、幻灯片缩略图占位符不算备注正文。
 */
import JSZip from "jszip";
import {
  partRelationships,
  type PptxRelationship,
} from "../../../components/editor/office/pptx/model/pptxRels";
import { dataUrlToArrayBuffer } from "../../../components/editor/office/pptx/model/pptxZip";
import type { PptxNotesByPart } from "./pptxFindMatches";

const NOTES_REL_SUFFIX = "/notesSlide";
const NS_P = "http://schemas.openxmlformats.org/presentationml/2006/main";
const NS_A = "http://schemas.openxmlformats.org/drawingml/2006/main";
/** 备注正文占位符；没有 type 的 ph 在备注页上也按正文处理。 */
const BODY_PLACEHOLDER_TYPES = new Set(["body", ""]);

function notesTargetOf(rels: Map<string, PptxRelationship>): string | null {
  for (const rel of rels.values()) {
    if (rel.type.endsWith(NOTES_REL_SUFFIX)) return rel.target;
  }
  return null;
}

function placeholderType(sp: Element): string | null {
  const ph = sp.getElementsByTagNameNS(NS_P, "ph").item(0);
  return ph ? (ph.getAttribute("type") ?? "") : null;
}

function paragraphText(p: Element): string {
  let text = "";
  for (const node of Array.from(p.getElementsByTagNameNS(NS_A, "*"))) {
    if (node.localName === "t") text += node.textContent ?? "";
    else if (node.localName === "br") text += "\n";
  }
  return text;
}

/** 一页备注 XML → 正文段落；空段去掉。 */
export function parseNotesParagraphs(xml: string): string[] {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  const out: string[] = [];
  for (const sp of Array.from(doc.getElementsByTagNameNS(NS_P, "sp"))) {
    const type = placeholderType(sp);
    if (type === null || !BODY_PLACEHOLDER_TYPES.has(type)) continue;
    for (const p of Array.from(sp.getElementsByTagNameNS(NS_A, "p"))) {
      const text = paragraphText(p);
      if (text.trim()) out.push(text);
    }
  }
  return out;
}

/** 按幻灯片 part 名读备注；读不到（没有备注、文件坏了）的页没有条目。 */
export async function readPptxNotes(
  dataUrl: string,
  slideParts: readonly string[],
): Promise<PptxNotesByPart> {
  const zip = await JSZip.loadAsync(dataUrlToArrayBuffer(dataUrl));
  const out = new Map<string, string[]>();
  for (const part of slideParts) {
    const target = notesTargetOf(await partRelationships(zip, part));
    const xml = target ? await zip.file(target)?.async("string") : undefined;
    if (!xml) continue;
    const paragraphs = parseNotesParagraphs(xml);
    if (paragraphs.length > 0) out.set(part, paragraphs);
  }
  return out;
}
