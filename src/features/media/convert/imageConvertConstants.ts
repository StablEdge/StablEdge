/** 图片「转为 PNG / JPG」与栅格化的常量。 */

export const IMAGE_CONVERT_FORMAT = { PNG: "png", JPG: "jpg" } as const;
export type ImageConvertFormat = (typeof IMAGE_CONVERT_FORMAT)[keyof typeof IMAGE_CONVERT_FORMAT];

/** 菜单里的顺序。 */
export const IMAGE_CONVERT_FORMATS: readonly ImageConvertFormat[] = [
  IMAGE_CONVERT_FORMAT.PNG,
  IMAGE_CONVERT_FORMAT.JPG,
];

/** 每种目标格式：编码用的 MIME、视为「已是该格式」的扩展名、编码质量、底色。 */
export const IMAGE_CONVERT_SPEC: Record<
  ImageConvertFormat,
  { mime: string; extensions: readonly string[]; quality?: number; background?: string }
> = {
  [IMAGE_CONVERT_FORMAT.PNG]: { mime: "image/png", extensions: ["png"] },
  // JPG 没有透明通道：先铺白底再画，透明处变白而不是黑。
  [IMAGE_CONVERT_FORMAT.JPG]: {
    mime: "image/jpeg",
    extensions: ["jpg", "jpeg"],
    quality: 0.92,
    background: "#ffffff",
  },
};

/** SVG data URL 的前缀（按原尺寸栅格化时从中读出 width / height / viewBox）。 */
export const SVG_DATA_URL_PREFIX = "data:image/svg+xml";
/** SVG 既没写尺寸也没有 viewBox、浏览器又量不出时的兜底：CSS 替换元素的默认尺寸。 */
export const SVG_FALLBACK_SIZE = { width: 300, height: 150 } as const;
/** SVG 长度单位换算成 CSS 像素（96 dpi）；不在表里的单位（%、em…）视为没写尺寸。 */
export const SVG_UNIT_PX: Readonly<Record<string, number>> = {
  "": 1,
  px: 1,
  in: 96,
  cm: 96 / 2.54,
  mm: 96 / 25.4,
  pt: 96 / 72,
  pc: 16,
};
/** 画布单边上限：超出时等比缩小，免得超大 SVG 申请不到画布。 */
export const RASTER_MAX_EDGE_PX = 16384;
