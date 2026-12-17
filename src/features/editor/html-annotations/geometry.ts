/** 覆盖层上的几何：元素位置与评论框摆放。覆盖层与 iframe 同位同尺寸，坐标即 iframe 视口坐标。 */
import {
  COMMENT_BOX_GAP_PX,
  COMMENT_BOX_HEIGHT_PX,
  COMMENT_BOX_WIDTH_PX,
  HOST_CROP_PADDING_CSS_PX,
  SHOT_STATUS_HEIGHT_PX,
  SHOT_STATUS_MARGIN_PX,
  SHOT_STATUS_WIDTH_PX,
} from "./constants";

export interface BoxRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export function boxOf(el: Element): BoxRect {
  const rect = el.getBoundingClientRect();
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

/** 平移一个框：页面坐标 ↔ iframe 视口坐标（减 / 加滚动量）都用它。 */
export function shiftBox(box: BoxRect, dx: number, dy: number): BoxRect {
  return { ...box, left: box.left + dx, top: box.top + dy };
}

/** 评论框优先放在元素下方，放不下就放上方，左右夹在覆盖层内。 */
export function commentBoxPosition(
  anchor: BoxRect,
  bounds: { width: number; height: number },
): { left: number; top: number } {
  const below = anchor.top + anchor.height + COMMENT_BOX_GAP_PX;
  const above = anchor.top - COMMENT_BOX_GAP_PX - COMMENT_BOX_HEIGHT_PX;
  const top =
    below + COMMENT_BOX_HEIGHT_PX <= bounds.height || above < 0 ? Math.max(0, below) : above;
  const maxLeft = Math.max(0, bounds.width - COMMENT_BOX_WIDTH_PX - COMMENT_BOX_GAP_PX);
  const left = Math.min(Math.max(COMMENT_BOX_GAP_PX, anchor.left), maxLeft);
  return { left, top: Math.min(top, Math.max(0, bounds.height - COMMENT_BOX_HEIGHT_PX)) };
}

function intersects(a: BoxRect, b: BoxRect): boolean {
  return (
    a.left < b.left + b.width &&
    b.left < a.left + a.width &&
    a.top < b.top + b.height &&
    b.top < a.top + a.height
  );
}

/**
 * 「截图中」小标签的位置：按左上、右上、左下、右下依次找一个不与截图区域（元素加宿主
 * 外扩）相交的角，标签就不会被拍进截图。四个角都相交（元素占满预览）或放不下时返回 null。
 */
export function shotStatusPosition(
  target: BoxRect | null,
  bounds: { width: number; height: number },
): { left: number; top: number } | null {
  const right = bounds.width - SHOT_STATUS_MARGIN_PX - SHOT_STATUS_WIDTH_PX;
  const bottom = bounds.height - SHOT_STATUS_MARGIN_PX - SHOT_STATUS_HEIGHT_PX;
  if (right < SHOT_STATUS_MARGIN_PX || bottom < SHOT_STATUS_MARGIN_PX) return null;
  const shot = target && {
    left: target.left - HOST_CROP_PADDING_CSS_PX,
    top: target.top - HOST_CROP_PADDING_CSS_PX,
    width: target.width + HOST_CROP_PADDING_CSS_PX * 2,
    height: target.height + HOST_CROP_PADDING_CSS_PX * 2,
  };
  const corners = [
    { left: SHOT_STATUS_MARGIN_PX, top: SHOT_STATUS_MARGIN_PX },
    { left: right, top: SHOT_STATUS_MARGIN_PX },
    { left: SHOT_STATUS_MARGIN_PX, top: bottom },
    { left: right, top: bottom },
  ];
  return (
    corners.find(
      (corner) =>
        !shot ||
        !intersects(shot, {
          ...corner,
          width: SHOT_STATUS_WIDTH_PX,
          height: SHOT_STATUS_HEIGHT_PX,
        }),
    ) ?? null
  );
}
