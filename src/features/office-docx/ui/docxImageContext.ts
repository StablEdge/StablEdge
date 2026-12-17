import { createContext, useContext } from "react";

import type { DocxImage, DocxRun } from "../../../generated/commands";
import { DOCX_REVIEW_VIEW, type DocxReviewView } from "../constants";

/** 正文图片部件：关系 id → 图片（inspect images）。run.images / 浮动图片按关系 id 取数据。 */
export const DocxImageContext = createContext<ReadonlyMap<string, DocxImage>>(new Map());

export function docxImageMap(images: DocxImage[]): ReadonlyMap<string, DocxImage> {
  return new Map(images.map((image) => [image.relationshipId, image]));
}

export function useDocxImage(relationshipId: string): DocxImage | null {
  return useContext(DocxImageContext).get(relationshipId) ?? null;
}

const DELETE_KINDS = new Set(["del", "moveFrom"]);
const INSERT_KINDS = new Set(["ins", "moveTo"]);

/** 内嵌图片在该视图下是否存在：最终版不显示被删 run 的图片，原始版不显示插入 run 的图片。 */
export function runImagesVisible(run: DocxRun, view: DocxReviewView): boolean {
  const kinds = [run.revision?.kind, run.parentRevision?.kind];
  if (view === DOCX_REVIEW_VIEW.FINAL) return !kinds.some((k) => k && DELETE_KINDS.has(k));
  if (view === DOCX_REVIEW_VIEW.ORIGINAL) return !kinds.some((k) => k && INSERT_KINDS.has(k));
  return true;
}

/** 该视图下段落有没有可见的内嵌图片（只有图片的段落不是空段）。 */
export function paragraphHasVisibleImages(runs: DocxRun[], view: DocxReviewView): boolean {
  return runs.some((run) => (run.images?.length ?? 0) > 0 && runImagesVisible(run, view));
}

/** 关系 id → data URL；浏览器画不了（EMF / WMF / TIFF、外链、缺部件）时为 null。 */
export function imageDataUrl(image: DocxImage | null): string | null {
  if (!image?.dataBase64) return null;
  // 老 inspect 输出没有 mime / drawable：按 PNG 处理（与改动前一致）。
  if (image.drawable === false) return null;
  return `data:${image.mime ?? "image/png"};base64,${image.dataBase64}`;
}
