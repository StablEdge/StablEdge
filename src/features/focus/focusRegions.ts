/**
 * 画面屏蔽的纯函数：裁切框与蒙版都按整幅画面的比例（0–1）记，窗口缩放后仍对得上。
 * 宿主取帧后先涂蒙版再裁切，变化检测和发给 agent 的截图都只看处理后的画面。
 */
import type { FocusRegions, RelativeRect } from "../../generated/commands";

export type { FocusRegions, RelativeRect };

/** 与宿主 `region::MAX_MASKS` 一致。 */
export const MAX_FOCUS_MASKS = 16;
/** 拖出来的框宽或高不到画面的这个比例当误点。 */
export const MIN_REGION_SIZE = 0.01;

export const EMPTY_FOCUS_REGIONS: FocusRegions = { crop: null, masks: [] };

export interface RelativePoint {
  x: number;
  y: number;
}

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

/** 拖拽的起点与终点 → 矩形；太小返回 `null`。 */
export function rectFromPoints(a: RelativePoint, b: RelativePoint): RelativeRect | null {
  const left = clamp01(Math.min(a.x, b.x));
  const top = clamp01(Math.min(a.y, b.y));
  const width = clamp01(Math.max(a.x, b.x)) - left;
  const height = clamp01(Math.max(a.y, b.y)) - top;
  if (width < MIN_REGION_SIZE || height < MIN_REGION_SIZE) return null;
  return { x: left, y: top, width, height };
}

/** 指针位置 → 元素内的比例坐标。 */
export function relativePoint(
  clientX: number,
  clientY: number,
  bounds: Pick<DOMRect, "left" | "top" | "width" | "height">,
): RelativePoint {
  return {
    x: bounds.width > 0 ? clamp01((clientX - bounds.left) / bounds.width) : 0,
    y: bounds.height > 0 ? clamp01((clientY - bounds.top) / bounds.height) : 0,
  };
}

export function hasRegions(regions: FocusRegions | null | undefined): boolean {
  return Boolean(regions && (regions.crop || (regions.masks?.length ?? 0) > 0));
}

/** 空设置收成 `null`，存储与命令参数里不留空壳。 */
export function normalizeRegions(regions: FocusRegions | null | undefined): FocusRegions | null {
  if (!regions || !hasRegions(regions)) return null;
  return {
    crop: regions.crop ?? null,
    masks: (regions.masks ?? []).slice(0, MAX_FOCUS_MASKS),
  };
}

/** 矩形 → CSS 百分比定位。 */
export function rectStyle(rect: RelativeRect): {
  left: string;
  top: string;
  width: string;
  height: string;
} {
  return {
    left: `${rect.x * 100}%`,
    top: `${rect.y * 100}%`,
    width: `${rect.width * 100}%`,
    height: `${rect.height * 100}%`,
  };
}
