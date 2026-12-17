/**
 * 完成时的导出：按物理像素新建选区大小的画布，从冻结帧 1:1 裁出选区，再用预览同一套
 * 绘制函数把标注重画上去，编成 PNG。不经任何缩放。
 */
import type { Annotation } from "./annotationModel";
import { EXPORT_MIME } from "./constants";
import type { Rect } from "./geometry";
import type { MosaicColorCache } from "./mosaic";
import { renderAnnotations } from "./renderAnnotations";

export class SelectionExportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SelectionExportError";
  }
}

/** 选区 + 标注 → PNG Blob。 */
export async function composeSelectionPng(
  frame: ImageData,
  selection: Rect,
  items: readonly Annotation[],
  cache: MosaicColorCache,
): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = selection.width;
  canvas.height = selection.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new SelectionExportError("2d context unavailable");
  // 带脏区的 putImageData：只搬选区那一块，原样像素，不受画布平滑设置影响。
  ctx.putImageData(
    frame,
    -selection.x,
    -selection.y,
    selection.x,
    selection.y,
    selection.width,
    selection.height,
  );
  renderAnnotations(ctx, items, {
    source: frame,
    cache,
    origin: { x: selection.x, y: selection.y },
    clip: selection,
  });
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new SelectionExportError("png encode failed"));
    }, EXPORT_MIME);
  });
}

export async function blobToBytes(blob: Blob): Promise<Uint8Array> {
  return new Uint8Array(await blob.arrayBuffer());
}
