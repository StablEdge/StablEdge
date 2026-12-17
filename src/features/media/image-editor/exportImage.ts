import { EXPORT_FILE_EXTENSION, EXPORT_MIME_TYPE } from "./annotatorConstants";
import { drawShapes } from "./renderShapes";
import type { Shape, Size } from "./shapes";

/** 导出失败的原因码；外层按码映射到 i18n 文案。 */
export const EXPORT_ERROR_NO_CONTEXT = "ANNOTATOR_EXPORT_NO_CONTEXT";
export const EXPORT_ERROR_ENCODE_FAILED = "ANNOTATOR_EXPORT_ENCODE_FAILED";
export const EXPORT_ERROR_IMAGE_LOAD_FAILED = "ANNOTATOR_EXPORT_IMAGE_LOAD_FAILED";

export class AnnotatorExportError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.code = code;
    this.name = "AnnotatorExportError";
  }
}

/** 可替换的画布工厂，便于单测时注入 mock canvas。 */
export type CanvasFactory = () => HTMLCanvasElement;

const defaultCanvasFactory: CanvasFactory = () => document.createElement("canvas");

export interface ExportAnnotatedImageOptions {
  image: CanvasImageSource;
  naturalSize: Size;
  shapes: readonly Shape[];
  createCanvas?: CanvasFactory;
}

/** 离屏 canvas 按原图尺寸叠加底图与标注，编码成 PNG。 */
export function exportAnnotatedImage({
  image,
  naturalSize,
  shapes,
  createCanvas = defaultCanvasFactory,
}: ExportAnnotatedImageOptions): Promise<Blob> {
  const canvas = createCanvas();
  canvas.width = naturalSize.width;
  canvas.height = naturalSize.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return Promise.reject(new AnnotatorExportError(EXPORT_ERROR_NO_CONTEXT));
  ctx.drawImage(image, 0, 0, naturalSize.width, naturalSize.height);
  drawShapes(ctx, shapes);
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new AnnotatorExportError(EXPORT_ERROR_ENCODE_FAILED));
    }, EXPORT_MIME_TYPE);
  });
}

/** 加载图片元素（data URL / blob URL）。 */
export function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new AnnotatorExportError(EXPORT_ERROR_IMAGE_LOAD_FAILED));
    img.src = src;
  });
}

const FILE_EXTENSION_RE = /\.[^./\\]+$/;

/**
 * 另存为 / 附件的默认文件名：`原名<suffix>.png`。suffix 由调用方从 i18n
 * `chat:imageEditor.fileNameSuffix` 取（zh-CN 为「-标注」）。
 */
export function annotatedFileName(originalName: string, suffix: string): string {
  const base = originalName.replace(FILE_EXTENSION_RE, "") || originalName;
  return `${base}${suffix}${EXPORT_FILE_EXTENSION}`;
}
