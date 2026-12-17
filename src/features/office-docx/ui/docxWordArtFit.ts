/**
 * 艺术字（VML v:textpath，fitshape）纵向怎么铺进形状框。WPS 实测（docx-hf-wm）：
 * - 普通：框顶对着基线上方「0.78 × 整串字的墨迹最高点 + 0.205」em，框底对着基线下方 0.275 em，
 *   字号由这两头定。汉字（墨迹高）字号约为框高的 0.9，拉丁大写约 1.0，只有小写的约 1.15；
 *   框高 100pt 时墨迹上沿与基线的残差在 3pt 以内。
 * - trim（形状自己的 textpath 写 trim="t"，或 style 开 v-text-kern）：墨迹上下正好贴满框。
 * 框的宽高比不影响这两条。
 */
const TOP_PER_INK = 0.78;
const TOP_EXTRA_EM = 0.205;
const BOTTOM_EM = 0.275;
/** 量不到墨迹（没有 canvas）时按拉丁大写的高度。 */
const FALLBACK_INK: WordArtInk = { top: 0.7, bottom: 0 };

/** 整串字的墨迹在基线上下伸出多少（em，向上 / 向下为正）。 */
export interface WordArtInk {
  top: number;
  bottom: number;
}

export interface WordArtVertical {
  /** 字号（px）。 */
  emPx: number;
  /** 基线离框顶的距离（px）。 */
  baselinePx: number;
}

function usable(ink: WordArtInk | null): WordArtInk {
  if (!ink || !Number.isFinite(ink.top) || !Number.isFinite(ink.bottom)) return FALLBACK_INK;
  return ink;
}

/** 框高 heightPx、墨迹 ink、是否 trim → 字号与基线。 */
export function wordArtVertical(
  heightPx: number,
  ink: WordArtInk | null,
  trim = false,
): WordArtVertical {
  const { top, bottom } = usable(ink);
  if (trim && top + bottom > 0.05) {
    const emPx = heightPx / (top + bottom);
    return { emPx, baselinePx: emPx * top };
  }
  const ascent = TOP_PER_INK * Math.max(top, 0) + TOP_EXTRA_EM;
  const emPx = heightPx / (ascent + BOTTOM_EM);
  return { emPx, baselinePx: emPx * ascent };
}

let measureContext: CanvasRenderingContext2D | null | undefined;

/** 用 canvas 量整串字的墨迹上下沿（em）；量不到（测试环境、没有 canvas）为 null。 */
export function measureInk(
  text: string,
  fontFamily: string | undefined,
  bold: boolean,
  italic: boolean,
): WordArtInk | null {
  if (measureContext === undefined) {
    try {
      measureContext =
        typeof document === "undefined" || typeof HTMLCanvasElement === "undefined"
          ? null
          : document.createElement("canvas").getContext("2d");
    } catch {
      measureContext = null;
    }
  }
  if (!measureContext) return null;
  measureContext.font = `${italic ? "italic " : ""}${bold ? "bold " : ""}100px ${fontFamily ?? "sans-serif"}`;
  const m = measureContext.measureText(text);
  const top = m.actualBoundingBoxAscent / 100;
  const bottom = m.actualBoundingBoxDescent / 100;
  return Number.isFinite(top) && Number.isFinite(bottom) ? { top, bottom } : null;
}
