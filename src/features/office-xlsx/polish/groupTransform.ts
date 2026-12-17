/**
 * 组合形状展开（设计附录 A.5、§ 形状一行「组合形状按变换展开」）：把 group 的子对象从组合自己的子坐标系
 * （`group.chOff` / `group.chExt`，EMU）映射到组合外框（工作表像素矩形）里，嵌套组合逐层展开。
 *
 * 子对象几何的约定（批 1 读对象时产出）：子对象的 `anchor` 一律是 `absolute`，`pos` / `ext` 是父组合子坐标系里的
 * EMU（即 `a:xfrm` 的 `off` / `ext` 原值）。组合只能整组移动、缩放（用户定版 Q4），所以这里只算显示位置，不产出 op。
 * 旋转和翻转不烘进矩形：每个节点带自己的 rotationDeg / flipH / flipV，由对象层用 groupSvgTransform 包一层 <g>。
 */

import type { XlsxSheetObject } from "../../../generated/commands";
import { emuToPx, type XlsxPxRect } from "./objectAnchor";

/** 展开后的一个节点：rect 是工作表像素（100% 缩放），children 只在 group 上有。 */
export type XlsxExpandedObject = {
  object: XlsxSheetObject;
  rect: XlsxPxRect;
  children: XlsxExpandedObject[];
};

const FULL_TURN_DEG = 360;
const HALF = 2;
/** 翻转用 scale(-1, 1) / scale(1, -1)。 */
const FLIP_SCALE = -1;
const NO_FLIP_SCALE = 1;

/** 子坐标系的一条轴：chExt 为 0（文件不规范）时按 1:1，避免除零。 */
function axisScale(outerPx: number, childExtEmu: number): number {
  return childExtEmu > 0 ? outerPx / emuToPx(childExtEmu) : 1;
}

/** 子对象在父组合子坐标系里的 EMU 几何 → 工作表像素矩形。 */
export function childRect(
  child: Pick<XlsxSheetObject, "anchor">,
  group: NonNullable<XlsxSheetObject["group"]>,
  outer: XlsxPxRect,
): XlsxPxRect {
  const sx = axisScale(outer.w, group.chExt.cx);
  const sy = axisScale(outer.h, group.chExt.cy);
  const pos = child.anchor.pos ?? { x: group.chOff.x, y: group.chOff.y };
  const ext = child.anchor.ext ?? { cx: 0, cy: 0 };
  return {
    x: outer.x + emuToPx(pos.x - group.chOff.x) * sx,
    y: outer.y + emuToPx(pos.y - group.chOff.y) * sy,
    w: emuToPx(ext.cx) * sx,
    h: emuToPx(ext.cy) * sy,
  };
}

/**
 * 展开一个顶层对象。rect 是它自己的工作表像素矩形（anchorToRect 的结果）。隐藏的子对象不展开；
 * 没有 group 子坐标系的组合（文件不规范）把子对象当作直接以外框为坐标系、按 1:1 放。
 */
export function expandObject(object: XlsxSheetObject, rect: XlsxPxRect): XlsxExpandedObject {
  if (object.kind !== "group" || !object.children?.length) return { object, rect, children: [] };
  const group = object.group ?? {
    chOff: { x: 0, y: 0 },
    chExt: { cx: 0, cy: 0 },
  };
  const children = object.children
    .filter((child) => !child.hidden)
    .sort((a, b) => a.z - b.z)
    .map((child) => expandObject(child, childRect(child, group, rect)));
  return { object, rect, children };
}

/** 按 z 从下到上拍平成叶子列表（读屏、命中测试用）；组合本身不出现在结果里。 */
export function flattenLeaves(node: XlsxExpandedObject): XlsxExpandedObject[] {
  if (node.object.kind !== "group") return [node];
  return node.children.flatMap(flattenLeaves);
}

/** SVG transform：绕矩形中心旋转，再按中心翻转；没有旋转和翻转时返回空串。 */
export function groupSvgTransform(
  rect: XlsxPxRect,
  { rotationDeg, flipH, flipV }: Pick<XlsxSheetObject, "rotationDeg" | "flipH" | "flipV">,
): string {
  const deg = rotationDeg % FULL_TURN_DEG;
  if (!deg && !flipH && !flipV) return "";
  const cx = rect.x + rect.w / HALF;
  const cy = rect.y + rect.h / HALF;
  const parts = [`translate(${cx} ${cy})`];
  if (deg) parts.push(`rotate(${deg})`);
  if (flipH || flipV) {
    parts.push(
      `scale(${flipH ? FLIP_SCALE : NO_FLIP_SCALE} ${flipV ? FLIP_SCALE : NO_FLIP_SCALE})`,
    );
  }
  parts.push(`translate(${-cx} ${-cy})`);
  return parts.join(" ");
}
