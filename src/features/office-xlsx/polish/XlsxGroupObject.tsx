/**
 * 组合形状展开绘制（A.8「11-19 16:1x」⑤）：批 1 的 XlsxObjectLayer 在 kind === "group" 时挂本组件，
 * 叶子（图片、形状、图表、占位）仍由批 1 的 renderLeaf 画，这里只负责逐层套组合的旋转 / 翻转 <g>，
 * 不会有两套叶子画法。组合只整组选中和编辑（定版 Q4），子对象不接收指针事件。
 */
import { Fragment, type ReactNode } from "react";

import type { XlsxSheetObject } from "../../../generated/commands";
import { expandObject, groupSvgTransform, type XlsxExpandedObject } from "./groupTransform";
import type { XlsxPxRect } from "./objectAnchor";

export type XlsxGroupLeafRenderer = (
  child: XlsxSheetObject,
  childRect: XlsxPxRect,
  svgTransform: string,
) => ReactNode;

export type XlsxGroupObjectProps = {
  object: XlsxSheetObject;
  /** 组合外框，已按缩放换算好的 px 矩形（对象层坐标）。 */
  rect: XlsxPxRect;
  renderLeaf: XlsxGroupLeafRenderer;
};

function renderNode(node: XlsxExpandedObject, renderLeaf: XlsxGroupLeafRenderer): ReactNode {
  const transform = groupSvgTransform(node.rect, node.object);
  if (node.object.kind !== "group") {
    return (
      <Fragment key={node.object.id}>{renderLeaf(node.object, node.rect, transform)}</Fragment>
    );
  }
  return (
    <g key={node.object.id} transform={transform || undefined} data-xlsx-group={node.object.id}>
      {node.children.map((child) => renderNode(child, renderLeaf))}
    </g>
  );
}

export function XlsxGroupObject({ object, rect, renderLeaf }: XlsxGroupObjectProps) {
  const root = expandObject(object, rect);
  return <g pointerEvents="none">{renderNode(root, renderLeaf)}</g>;
}
