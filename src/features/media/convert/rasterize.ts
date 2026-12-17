/**
 * 把任意可显示的图片来源画到画布上再编码（复制图片、另存 PNG、转为 PNG / JPG 共用）。
 * SVG 按自身声明的尺寸栅格化：`<img>` 量出的 naturalWidth 对只有 viewBox 的 SVG 不可靠。
 */
import {
  RASTER_MAX_EDGE_PX,
  SVG_DATA_URL_PREFIX,
  SVG_FALLBACK_SIZE,
  SVG_UNIT_PX,
} from "./imageConvertConstants";

export interface RasterSize {
  width: number;
  height: number;
}

export interface RasterizeOptions {
  mime: string;
  /** 0–1，只对有损格式有效。 */
  quality?: number;
  /** 先铺的底色（JPG 用白色处理透明）。 */
  background?: string;
}

const CANVAS_2D = "2d";
const DATA_URL_BASE64_MARK = ";base64";
const SVG_ROOT_RE = /<svg\b[^>]*>/i;
const LENGTH_RE = /^\s*(\d*\.?\d+(?:e[+-]?\d+)?)\s*([a-z%]*)\s*$/i;
const VIEWBOX_SPLIT_RE = /[\s,]+/;
const VIEWBOX_PARTS = 4;

function attrOf(tag: string, name: string): string | null {
  const match = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(["'])(.*?)\\1`, "i").exec(tag);
  return match ? match[2] : null;
}

/** SVG 长度 → 像素；缺省、百分比、未知单位返回 null。 */
export function svgLengthPx(value: string | null): number | null {
  const match = value === null ? null : LENGTH_RE.exec(value);
  const unit = match?.[2].toLowerCase() ?? "";
  if (!match || !(unit in SVG_UNIT_PX)) return null;
  const px = Number(match[1]) * SVG_UNIT_PX[unit];
  return Number.isFinite(px) && px > 0 ? px : null;
}

function viewBoxSize(value: string | null): RasterSize | null {
  const parts = value?.trim().split(VIEWBOX_SPLIT_RE).map(Number) ?? [];
  if (parts.length !== VIEWBOX_PARTS) return null;
  const [, , width, height] = parts;
  return width > 0 && height > 0 ? { width, height } : null;
}

/**
 * SVG 文本声明的原始尺寸：width / height 都有用它们；只有一个时按 viewBox 比例补另一个；
 * 都没有用 viewBox 的宽高。什么都没有返回 null。
 */
export function svgIntrinsicSize(svgText: string): RasterSize | null {
  const tag = SVG_ROOT_RE.exec(svgText)?.[0];
  if (!tag) return null;
  const width = svgLengthPx(attrOf(tag, "width"));
  const height = svgLengthPx(attrOf(tag, "height"));
  const box = viewBoxSize(attrOf(tag, "viewBox"));
  if (width && height) return { width, height };
  if (width && box) return { width, height: (width * box.height) / box.width };
  if (height && box) return { width: (height * box.width) / box.height, height };
  return box;
}

/** SVG data URL 的正文；不是 SVG data URL 或解不开时返回 null。 */
export function svgTextOfDataUrl(src: string): string | null {
  if (!src.toLowerCase().startsWith(SVG_DATA_URL_PREFIX)) return null;
  const comma = src.indexOf(",");
  if (comma < 0) return null;
  const meta = src.slice(0, comma).toLowerCase();
  const body = src.slice(comma + 1);
  try {
    // 只读根标签上的 ASCII 属性，base64 解出的二进制串不必再按 UTF-8 解码。
    return meta.endsWith(DATA_URL_BASE64_MARK) ? atob(body) : decodeURIComponent(body);
  } catch {
    return null;
  }
}

/** 取整、至少 1 像素，并把超长边等比缩到上限内。 */
export function clampRasterSize(size: RasterSize): RasterSize {
  const scale = Math.min(1, RASTER_MAX_EDGE_PX / Math.max(size.width, size.height));
  return {
    width: Math.max(1, Math.round(size.width * scale)),
    height: Math.max(1, Math.round(size.height * scale)),
  };
}

/** 画布尺寸：SVG 先看自身声明，其次 `<img>` 量出的尺寸，SVG 再兜底默认尺寸。 */
export function rasterSizeOf(
  src: string,
  natural: { naturalWidth: number; naturalHeight: number },
): RasterSize {
  const svgText = svgTextOfDataUrl(src);
  const declared = svgText === null ? null : svgIntrinsicSize(svgText);
  if (declared) return clampRasterSize(declared);
  if (natural.naturalWidth > 0 && natural.naturalHeight > 0) {
    return clampRasterSize({ width: natural.naturalWidth, height: natural.naturalHeight });
  }
  if (svgText !== null) return { ...SVG_FALLBACK_SIZE };
  throw new Error("image has no size");
}

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("image load failed"));
    image.src = src;
  });
}

/** 来源 → 指定格式的 data URL；浏览器不支持该格式（退回 PNG 等）时抛错。 */
export async function rasterizeImage(src: string, options: RasterizeOptions): Promise<string> {
  const image = await loadImage(src);
  const { width, height } = rasterSizeOf(src, image);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext(CANVAS_2D);
  if (!context) throw new Error("canvas unavailable");
  if (options.background) {
    context.fillStyle = options.background;
    context.fillRect(0, 0, width, height);
  }
  context.drawImage(image, 0, 0, width, height);
  const encoded = canvas.toDataURL(options.mime, options.quality);
  if (!encoded.startsWith(`data:${options.mime}`)) throw new Error("encode failed");
  return encoded;
}
