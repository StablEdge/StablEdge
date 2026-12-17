/**
 * 右键落点 → 菜单目标与右键之后的选区（纯数据，不碰 DOM）。
 *
 * 规则（用户 11-19 定版）：右键没选中的对象先只选中它；右键已选中的对象保留整个多选；
 * 右键空白处清空选区；右键正在打字的文字不动选区，弹文字菜单。
 */
import type { EditTarget } from "../../../../../shared/ui/editMenu";
import { objectRefs, topObjectAt, type CanvasPoint } from "../editing/pptxMarquee";
import {
  isObjectSelected,
  NO_SELECTION,
  objectsSelection,
  selectedObjects,
  type PptxSelection,
} from "../editing/pptxSelection";
import type { PptxRenderItem } from "../render/pptxShapeTreeRenderer";
import { PPTX_MENU_TARGET } from "./pptxContextMenuConstants";

export type PptxMenuTarget =
  | {
      kind: typeof PPTX_MENU_TARGET.OBJECTS;
      slideIndex: number;
      /** 菜单作用于几个对象（右键之后的选区大小）。 */
      count: number;
      /** 右键点中的那个对象：新批注贴在它旁边。 */
      shapeId: string;
    }
  | {
      kind: typeof PPTX_MENU_TARGET.TEXT;
      slideIndex: number;
      /** 文字所在的文本框（表格里的文字为表格）；找不到为 null。 */
      shapeId: string | null;
      edit: EditTarget;
    }
  | { kind: typeof PPTX_MENU_TARGET.BLANK; slideIndex: number }
  | { kind: typeof PPTX_MENU_TARGET.THUMB; slideIndex: number };

/** 打开中的菜单：视口坐标 + 目标。 */
export interface PptxMenuState {
  x: number;
  y: number;
  target: PptxMenuTarget;
}

export interface CanvasMenuInput {
  slideIndex: number;
  /** 当前页的渲染项（由底到顶）。 */
  items: PptxRenderItem[];
  selection: PptxSelection;
  /** 右键落点（画布坐标）。 */
  point: CanvasPoint;
  /** 右键落在正在打字的文字上时为它的编辑目标，否则为 null。 */
  editingText: EditTarget | null;
}

export interface CanvasMenuResolution {
  target: PptxMenuTarget;
  /** 右键之后应有的选区；和传入的相同时调用方不必更新。 */
  selection: PptxSelection;
}

export function resolveCanvasMenu({
  slideIndex,
  items,
  selection,
  point,
  editingText,
}: CanvasMenuInput): CanvasMenuResolution {
  const hit = topObjectAt(items, point);
  if (editingText) {
    return {
      target: {
        kind: PPTX_MENU_TARGET.TEXT,
        slideIndex,
        shapeId: hit?.shapeId ?? null,
        edit: editingText,
      },
      selection,
    };
  }
  if (!hit) {
    return { target: { kind: PPTX_MENU_TARGET.BLANK, slideIndex }, selection: NO_SELECTION };
  }
  const next = isObjectSelected(selection, hit) ? selection : objectsSelection(slideIndex, [hit]);
  return {
    target: {
      kind: PPTX_MENU_TARGET.OBJECTS,
      slideIndex,
      count: selectedObjects(next, objectRefs(items)).length,
      shapeId: hit.shapeId,
    },
    selection: next,
  };
}
