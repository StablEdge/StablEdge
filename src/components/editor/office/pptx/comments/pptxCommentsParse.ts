/**
 * 从 pptx 包里读批注（经典 + 新版两种格式），口径与 office-worker/pptx-comments-read.mjs 一致：
 *   comment_id：经典 `<authorId>-<idx>`，新版 GUID 原样；回复带 parentId。
 *   坐标：相对幻灯片左上角的 EMU；新版批注锚在对象上时加上对象左上角。
 * 纯解析（无 React）。部件坏了就当没有，不影响幻灯片显示。
 */
import type JSZip from "jszip";

import { partRelationships } from "../model/pptxRels";
import {
  PPTX_COMMENT_FORMAT,
  PPTX_COMMENT_REL,
  PPTX_EMU_PER_LEGACY_POS_UNIT,
  PPTX_LEGACY_THREADING_EXT_URI,
  PPTX_MODERN_ANCHOR_LISTS,
  PPTX_MODERN_RESOLVED_STATUSES,
  PPTX_NON_OBJECT_MONIKERS,
  PPTX_PRESENTATION_PART,
  type PptxCommentFormat,
} from "./pptxCommentConstants";
import type { PptxCommentEntry, PptxComments } from "./pptxCommentTypes";

const LINE_BREAK = "\n";
const PARSE_ERROR_TAG = "parsererror";
const CNVPR_RE = (id: string) => new RegExp(`<p:cNvPr\\b[^>]*\\sid="${id}"`);
const OFF_RE = /<a:off\s[^>]*?x="(-?\d+)"[^>]*?y="(-?\d+)"/;
const DIGITS_RE = /^\d+$/;

interface Author {
  name: string;
  initials: string;
}

function parseXml(xml: string | undefined): Document | null {
  if (!xml) return null;
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  return doc.getElementsByTagName(PARSE_ERROR_TAG).length > 0 ? null : doc;
}

function kids(el: Element | null | undefined, local?: string): Element[] {
  return Array.from(el?.children ?? []).filter((c) => !local || c.localName === local);
}

function kid(el: Element | null | undefined, local: string): Element | null {
  return kids(el, local)[0] ?? null;
}

function num(el: Element | null, name: string): number {
  const value = Number(el?.getAttribute(name));
  return Number.isFinite(value) ? value : 0;
}

/** a:txBody 风格正文：段落以 \n 连接。 */
function bodyText(body: Element | null): string {
  return kids(body, "p")
    .map((p) =>
      kids(p)
        .map((el) => (el.localName === "br" ? LINE_BREAK : (kid(el, "t")?.textContent ?? "")))
        .join(""),
    )
    .join(LINE_BREAK);
}

/** 幻灯片 XML 上 cNvPr@id 对象的左上角（EMU）。 */
export function shapeOffsetEmu(slideXml: string, shapeId: string): { x: number; y: number } | null {
  if (!DIGITS_RE.test(shapeId)) return null;
  const hit = CNVPR_RE(shapeId).exec(slideXml);
  const off = hit ? OFF_RE.exec(slideXml.slice(hit.index)) : null;
  return off ? { x: Number(off[1]), y: Number(off[2]) } : null;
}

async function relatedDoc(zip: JSZip, source: string, type: string): Promise<Document | null> {
  for (const rel of (await partRelationships(zip, source)).values()) {
    if (rel.type === type) return parseXml(await zip.file(rel.target)?.async("string"));
  }
  return null;
}

async function readAuthors(zip: JSZip, type: string, local: string): Promise<Map<string, Author>> {
  const doc = await relatedDoc(zip, PPTX_PRESENTATION_PART, type);
  const out = new Map<string, Author>();
  for (const el of kids(doc?.documentElement, local)) {
    out.set(el.getAttribute("id") ?? "", {
      name: el.getAttribute("name") ?? "",
      initials: el.getAttribute("initials") ?? "",
    });
  }
  return out;
}

const legacyId = (el: Element) => `${el.getAttribute("authorId")}-${el.getAttribute("idx")}`;

function legacyParentId(cm: Element): string | null {
  for (const ext of kids(kid(cm, "extLst"), "ext")) {
    if (ext.getAttribute("uri") !== PPTX_LEGACY_THREADING_EXT_URI) continue;
    const parent = kid(kid(ext, "threadingInfo"), "parentCm");
    if (parent) return legacyId(parent);
  }
  return null;
}

function legacyEntries(doc: Document, authors: Map<string, Author>): PptxCommentEntry[] {
  return kids(doc.documentElement, "cm").map((cm) => {
    const author = authors.get(cm.getAttribute("authorId") ?? "");
    const pos = kid(cm, "pos");
    return {
      id: legacyId(cm),
      parentId: legacyParentId(cm),
      format: PPTX_COMMENT_FORMAT.LEGACY,
      author: author?.name ?? "",
      initials: author?.initials ?? "",
      date: cm.getAttribute("dt") || null,
      text: kid(cm, "text")?.textContent ?? "",
      resolved: false,
      xEmu: Math.round(num(pos, "x") * PPTX_EMU_PER_LEGACY_POS_UNIT),
      yEmu: Math.round(num(pos, "y") * PPTX_EMU_PER_LEGACY_POS_UNIT),
      anchorShapeId: null,
    };
  });
}

function modernAnchor(cm: Element): string | null {
  for (const list of kids(cm)) {
    if (!PPTX_MODERN_ANCHOR_LISTS.includes(list.localName)) continue;
    const objects = kids(list).filter(
      (m) => !PPTX_NON_OBJECT_MONIKERS.includes(m.localName) && m.getAttribute("id"),
    );
    return objects.at(-1)?.getAttribute("id") ?? null;
  }
  return null;
}

function modernEntries(
  doc: Document,
  authors: Map<string, Author>,
  slideXml: string,
): PptxCommentEntry[] {
  const out: PptxCommentEntry[] = [];
  for (const cm of kids(doc.documentElement, "cm")) {
    const anchorShapeId = modernAnchor(cm);
    const origin = (anchorShapeId && shapeOffsetEmu(slideXml, anchorShapeId)) || { x: 0, y: 0 };
    const pos = kid(cm, "pos");
    const resolved = PPTX_MODERN_RESOLVED_STATUSES.includes(cm.getAttribute("status") ?? "");
    const entry = (el: Element, parentId: string | null): PptxCommentEntry => {
      const author = authors.get(el.getAttribute("authorId") ?? "");
      return {
        id: el.getAttribute("id") ?? "",
        parentId,
        format: PPTX_COMMENT_FORMAT.MODERN,
        author: author?.name ?? "",
        initials: author?.initials ?? "",
        date: el.getAttribute("created") || null,
        text: bodyText(kid(el, "txBody")),
        resolved,
        xEmu: origin.x + num(pos, "x"),
        yEmu: origin.y + num(pos, "y"),
        anchorShapeId,
      };
    };
    const root = entry(cm, null);
    out.push(root);
    for (const reply of kids(kid(cm, "replyLst"), "reply")) out.push(entry(reply, root.id));
  }
  return out;
}

function formatOf(hasLegacy: boolean, hasModern: boolean): PptxCommentFormat {
  if (hasLegacy && hasModern) return PPTX_COMMENT_FORMAT.MIXED;
  if (hasModern) return PPTX_COMMENT_FORMAT.MODERN;
  return hasLegacy ? PPTX_COMMENT_FORMAT.LEGACY : PPTX_COMMENT_FORMAT.NONE;
}

/** slideParts 与 PptxModel.slides 同序；返回每页的批注列表与全文格式。 */
export async function parsePptxComments(zip: JSZip, slideParts: string[]): Promise<PptxComments> {
  const legacyAuthors = await readAuthors(zip, PPTX_COMMENT_REL.LEGACY_AUTHORS, "cmAuthor");
  const modernAuthors = await readAuthors(zip, PPTX_COMMENT_REL.MODERN_AUTHORS, "author");
  let hasLegacy = false;
  let hasModern = false;
  const slides: PptxCommentEntry[][] = [];
  for (const part of slideParts) {
    const entries: PptxCommentEntry[] = [];
    const legacy = await relatedDoc(zip, part, PPTX_COMMENT_REL.LEGACY_COMMENTS);
    if (legacy) entries.push(...legacyEntries(legacy, legacyAuthors));
    const modern = await relatedDoc(zip, part, PPTX_COMMENT_REL.MODERN_COMMENTS);
    if (modern) {
      const slideXml = (await zip.file(part)?.async("string")) ?? "";
      entries.push(...modernEntries(modern, modernAuthors, slideXml));
    }
    hasLegacy ||= legacy !== null;
    hasModern ||= modern !== null;
    slides.push(entries);
  }
  return { format: formatOf(hasLegacy, hasModern), slides };
}
