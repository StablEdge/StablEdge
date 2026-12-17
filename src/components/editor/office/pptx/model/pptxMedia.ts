import type JSZip from "jszip";
import {
  DRAWINGML_ANGLE_UNITS,
  DRAWINGML_PERCENT_UNITS,
} from "../../../../../features/office-editor/shared/drawingml/constants";
import type {
  DrawingTransform,
  EffectList,
  ImageCrop,
} from "../../../../../features/office-editor/shared/drawingml/types";
import {
  firstByTag,
  intAttr,
  parseEffectList,
  parseShadow,
  type PptxShadow,
} from "./pptxOoxmlStyle";
import { applyGroupTransform, resolveGroupTransform } from "./pptxGroupTransform";
import { partRelationships } from "./pptxRels";
import type { PptxTheme } from "./pptxTheme";
import { parseXml, treeOrderOf, type PptxTreeOrdered } from "./pptxXmlTree";

const IMAGE_REL = "/image";

export interface PptxImageShape extends PptxTreeOrdered {
  imageId: string;
  name: string;
  xEmu: number | null;
  yEmu: number | null;
  cxEmu: number | null;
  cyEmu: number | null;
  dataUrl: string;
  shadow: PptxShadow | null;
  effects: EffectList | null;
  srcRect: ImageCrop | null;
  transform: DrawingTransform;
}

function mimeOf(part: string): string {
  const lower = part.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  return "application/octet-stream";
}

function pctAttr(el: Element | null, attr: string): number {
  return (intAttr(el, attr) ?? 0) / DRAWINGML_PERCENT_UNITS;
}

function parseSrcRect(pic: Element): ImageCrop | null {
  const srcRect = firstByTag(pic, "a:srcRect");
  if (!srcRect) return null;
  return {
    leftPct: pctAttr(srcRect, "l"),
    topPct: pctAttr(srcRect, "t"),
    rightPct: pctAttr(srcRect, "r"),
    bottomPct: pctAttr(srcRect, "b"),
  };
}

function parseTransform(spPr: Element | null): DrawingTransform {
  const xfrm = spPr ? firstByTag(spPr, "a:xfrm") : null;
  return {
    rotationDeg: (intAttr(xfrm, "rot") ?? 0) / DRAWINGML_ANGLE_UNITS,
    flipH: xfrm?.getAttribute("flipH") === "1",
    flipV: xfrm?.getAttribute("flipV") === "1",
  };
}

async function slideRelationships(zip: JSZip, slidePart: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const [id, rel] of await partRelationships(zip, slidePart)) {
    if (rel.type.endsWith(IMAGE_REL)) out.set(id, rel.target);
  }
  return out;
}

/** 解析当前 slide 的图片对象（p:pic + blip r:embed → ppt/media/*）。 */
export async function parsePptxImages(
  zip: JSZip,
  slideXml: string,
  slidePart: string,
  theme: PptxTheme,
): Promise<PptxImageShape[]> {
  const rels = await slideRelationships(zip, slidePart);
  const doc = parseXml(slideXml);
  const pics = doc.getElementsByTagName("p:pic");
  const out: PptxImageShape[] = [];
  for (let i = 0; i < pics.length; i += 1) {
    const pic = pics.item(i);
    if (!pic) continue;
    const blip = firstByTag(pic, "a:blip");
    const rid = blip?.getAttribute("r:embed") ?? blip?.getAttribute("embed");
    const part = rid ? rels.get(rid) : undefined;
    const base64 = part ? await zip.file(part)?.async("base64") : undefined;
    if (!part || !base64) continue;
    const cNvPr = firstByTag(pic, "p:cNvPr");
    const spPr = firstByTag(pic, "p:spPr");
    const off = spPr ? firstByTag(spPr, "a:off") : null;
    const ext = spPr ? firstByTag(spPr, "a:ext") : null;
    const effectList = spPr ? firstByTag(spPr, "a:effectLst") : null;
    const box = applyGroupTransform(
      resolveGroupTransform(pic),
      intAttr(off, "x"),
      intAttr(off, "y"),
      intAttr(ext, "cx"),
      intAttr(ext, "cy"),
    );
    out.push({
      imageId: cNvPr?.getAttribute("id") ?? `pic${i}`,
      name: cNvPr?.getAttribute("name") ?? "",
      xEmu: box.x,
      yEmu: box.y,
      cxEmu: box.cx,
      cyEmu: box.cy,
      dataUrl: `data:${mimeOf(part)};base64,${base64}`,
      shadow: parseShadow(effectList, theme),
      effects: parseEffectList(effectList, theme),
      srcRect: parseSrcRect(pic),
      transform: parseTransform(spPr),
      order: treeOrderOf(pic),
    });
  }
  return out;
}
