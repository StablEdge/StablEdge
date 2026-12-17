import {
  XLSX_WHEEL_DELTA_MODE_LINE,
  XLSX_WHEEL_DELTA_MODE_PAGE,
  XLSX_WHEEL_LINE_PX,
  XLSX_WHEEL_PAGE_PX,
  XLSX_ZOOM_DEFAULT,
  XLSX_ZOOM_EPSILON,
  XLSX_ZOOM_MAX,
  XLSX_ZOOM_MIN,
  XLSX_ZOOM_PRECISION,
  XLSX_ZOOM_SLIDER_MID,
  XLSX_ZOOM_SLIDER_SNAP,
  XLSX_ZOOM_STEPS,
  XLSX_ZOOM_WHEEL_PX_PER_STEP,
} from "./constants";

/**
 * 缩放的纯函数：档位、滚轮累计、以指针为中心的滚动位置、状态栏缩放条换算。
 * 缩放只在视口层乘系数（像素 = 逻辑尺寸 × zoom × DPR），数据层不变，见设计附录 A.0。
 */

export type XlsxZoomDirection = 1 | -1;

/** 把任意输入夹到 10%～400%，保留到百分之一；非有限数回到 100%。 */
export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return XLSX_ZOOM_DEFAULT;
  const clamped = Math.min(XLSX_ZOOM_MAX, Math.max(XLSX_ZOOM_MIN, zoom));
  return Math.round(clamped * XLSX_ZOOM_PRECISION) / XLSX_ZOOM_PRECISION;
}

/** 下一档（dir = 1 放大，-1 缩小）。当前值不在档位上时，走到该方向上最近的档位。到头了原样返回。 */
export function stepZoom(current: number, dir: XlsxZoomDirection): number {
  const zoom = clampZoom(current);
  if (dir > 0) {
    const next = XLSX_ZOOM_STEPS.find((step) => step > zoom + XLSX_ZOOM_EPSILON);
    return next ?? XLSX_ZOOM_MAX;
  }
  const lower = XLSX_ZOOM_STEPS.filter((step) => step < zoom - XLSX_ZOOM_EPSILON);
  return lower.at(-1) ?? XLSX_ZOOM_MIN;
}

/** 走若干档（steps 正数放大、负数缩小）。 */
export function stepZoomBy(current: number, steps: number): number {
  let zoom = clampZoom(current);
  const dir: XlsxZoomDirection = steps > 0 ? 1 : -1;
  for (let i = 0; i < Math.abs(Math.trunc(steps)); i += 1) {
    const next = stepZoom(zoom, dir);
    if (next === zoom) break;
    zoom = next;
  }
  return zoom;
}

export function wheelDeltaPx(deltaY: number, deltaMode: number): number {
  if (deltaMode === XLSX_WHEEL_DELTA_MODE_LINE) return deltaY * XLSX_WHEEL_LINE_PX;
  if (deltaMode === XLSX_WHEEL_DELTA_MODE_PAGE) return deltaY * XLSX_WHEEL_PAGE_PX;
  return deltaY;
}

/**
 * Ctrl+滚轮累计：每满 XLSX_ZOOM_WHEEL_PX_PER_STEP 像素走一档。deltaY < 0（向上滚）= 放大。
 * 返回要走的档数（正数放大）和剩下没用完的累计量，调用方存着下次再传进来；换方向时清掉旧的累计。
 */
export function accumulateWheel(
  pending: number,
  deltaY: number,
  deltaMode: number,
): { steps: number; pending: number } {
  const delta = -wheelDeltaPx(deltaY, deltaMode);
  const base = pending !== 0 && Math.sign(pending) !== Math.sign(delta) ? 0 : pending;
  const total = base + delta;
  // + 0 把 Math.trunc 得到的 -0 归一成 0
  const steps = Math.trunc(total / XLSX_ZOOM_WHEEL_PX_PER_STEP) + 0;
  return { steps, pending: total - steps * XLSX_ZOOM_WHEEL_PX_PER_STEP };
}

export type XlsxZoomAnchorInput = {
  oldZoom: number;
  newZoom: number;
  scrollLeft: number;
  scrollTop: number;
  /** 指针相对可滚动区左上角的 CSS 像素（已减去表头和冻结区） */
  pointerX: number;
  pointerY: number;
};

/** 以指针为中心缩放：指针下的那个逻辑点缩放前后停在同一屏幕位置。结果不小于 0，上限由调用方按内容尺寸再夹。 */
export function anchoredScroll(input: XlsxZoomAnchorInput): {
  scrollLeft: number;
  scrollTop: number;
} {
  const ratio = input.newZoom / input.oldZoom;
  return {
    scrollLeft: Math.max(0, (input.scrollLeft + input.pointerX) * ratio - input.pointerX),
    scrollTop: Math.max(0, (input.scrollTop + input.pointerY) * ratio - input.pointerY),
  };
}

/**
 * anchoredScroll 的逻辑像素版：网格 api 的 scrollPosition / scrollTo 用 zoom = 1 时的坐标（A.8「11-19 16:2x」），
 * 指针仍是屏幕上的 CSS 像素。指针下的逻辑点 = 滚动 + 指针 / 旧比例，缩放后要让它仍在指针下。
 */
export function anchoredLogicalScroll(input: XlsxZoomAnchorInput): {
  scrollLeft: number;
  scrollTop: number;
} {
  const screen = anchoredScroll({
    ...input,
    scrollLeft: input.scrollLeft * input.oldZoom,
    scrollTop: input.scrollTop * input.oldZoom,
  });
  return {
    scrollLeft: screen.scrollLeft / input.newZoom,
    scrollTop: screen.scrollTop / input.newZoom,
  };
}

/** 比例 → 缩放条位置（0～1）：10%～100% 占左半段，100%～400% 占右半段。 */
export function zoomToSlider(zoom: number): number {
  const z = clampZoom(zoom);
  if (z <= XLSX_ZOOM_DEFAULT) {
    return ((z - XLSX_ZOOM_MIN) / (XLSX_ZOOM_DEFAULT - XLSX_ZOOM_MIN)) * XLSX_ZOOM_SLIDER_MID;
  }
  return (
    XLSX_ZOOM_SLIDER_MID +
    ((z - XLSX_ZOOM_DEFAULT) / (XLSX_ZOOM_MAX - XLSX_ZOOM_DEFAULT)) * (1 - XLSX_ZOOM_SLIDER_MID)
  );
}

/** 缩放条位置（0～1）→ 比例；靠近中点时吸附到 100%。 */
export function sliderToZoom(position: number): number {
  const p = Math.min(1, Math.max(0, Number.isFinite(position) ? position : XLSX_ZOOM_SLIDER_MID));
  if (Math.abs(p - XLSX_ZOOM_SLIDER_MID) <= XLSX_ZOOM_SLIDER_SNAP) return XLSX_ZOOM_DEFAULT;
  if (p < XLSX_ZOOM_SLIDER_MID) {
    return clampZoom(
      XLSX_ZOOM_MIN + (p / XLSX_ZOOM_SLIDER_MID) * (XLSX_ZOOM_DEFAULT - XLSX_ZOOM_MIN),
    );
  }
  const t = (p - XLSX_ZOOM_SLIDER_MID) / (1 - XLSX_ZOOM_SLIDER_MID);
  return clampZoom(XLSX_ZOOM_DEFAULT + t * (XLSX_ZOOM_MAX - XLSX_ZOOM_DEFAULT));
}

/** 显示用的整数百分比（150）。文案里的「%」由 i18n 拼。 */
export function zoomPercent(zoom: number): number {
  return Math.round(clampZoom(zoom) * XLSX_ZOOM_PRECISION);
}
