/**
 * 显式 PPTX 选区模型（纯数据 + 选择器）。
 *
 * 选区粒度优先级 run > paragraph > shape：工具栏样式应用据此决定改动范围，
 * 避免“选中一处却改掉整个文本框所有段落”。none 表示无选区（工具栏禁用）。
 *
 * objects 是对象级多选（拖框、Shift / Ctrl 加选、Ctrl+A），成员可以是文本框、图片、图形、
 * 表格、图表。只选中一个文本框时仍写成 shape，同一种状态只有一种写法。
 */

export type PptxObjectType = "graphic" | "image" | "table" | "chart" | "text";

/** 幻灯片上一个可整体选中的对象。 */
export interface PptxObjectRef {
  /** 渲染项 key：同页唯一（重复的形状 id 已加序号），选中态按它比较。 */
  key: string;
  type: PptxObjectType;
  /** 形状 id（图片为图片 id）：样式应用靠它找文本框。 */
  shapeId: string;
}

export type PptxSelection =
  | { kind: "shape"; slideIndex: number; shapeId: string }
  | { kind: "paragraph"; slideIndex: number; shapeId: string; paragraphId: string }
  | { kind: "run"; slideIndex: number; shapeId: string; paragraphId: string; runId: string }
  | { kind: "objects"; slideIndex: number; objects: PptxObjectRef[] }
  | { kind: "none" };

export const NO_SELECTION: PptxSelection = { kind: "none" };

/** 选区所属段落 id（shape/objects/none 时为 null）。 */
export function selectionParagraphId(selection: PptxSelection): string | null {
  return selection.kind === "paragraph" || selection.kind === "run" ? selection.paragraphId : null;
}

/**
 * 选区的「主对象」形状 id：给只需要一个落点的功能用（例如批注锚点），调用方不必了解选区结构。
 * 文字级选区取所在文本框（表格里的文字取表格）；对象多选取第一个，顺序是画面由底到顶，
 * 加选的排在后面；没有选区为 null。
 */
export function primarySelectedShapeId(selection: PptxSelection): string | null {
  if (selection.kind === "none") return null;
  if (selection.kind === "objects") return selection.objects[0]?.shapeId ?? null;
  return selection.shapeId;
}

/** 该段落是否处于选中态（用于高亮）。 */
export function isParagraphSelected(selection: PptxSelection, paragraphId: string): boolean {
  return selectionParagraphId(selection) === paragraphId;
}

/**
 * 该对象是否处于选中态（用于高亮）。文字级选区（段落 / run）算在它所属的对象上：
 * 文本框，或表格（单元格里的段落记在表格的形状 id 上）。
 */
export function isObjectSelected(selection: PptxSelection, object: PptxObjectRef): boolean {
  if (selection.kind === "none") return false;
  if (selection.kind === "objects") return selection.objects.some((o) => o.key === object.key);
  if (object.shapeId !== selection.shapeId) return false;
  return object.type === "text" || (object.type === "table" && selection.kind !== "shape");
}

/** 当前选区落在本页哪些对象上（`all` 为本页全部对象，结果保持它的顺序）。 */
export function selectedObjects(selection: PptxSelection, all: PptxObjectRef[]): PptxObjectRef[] {
  return all.filter((object) => isObjectSelected(selection, object));
}

/** 由对象列表得到选区：空 → none；只有一个文本框 → shape；其余 → objects。 */
export function objectsSelection(slideIndex: number, objects: PptxObjectRef[]): PptxSelection {
  if (objects.length === 0) return NO_SELECTION;
  const [only] = objects;
  if (objects.length === 1 && only.type === "text") {
    return { kind: "shape", slideIndex, shapeId: only.shapeId };
  }
  return { kind: "objects", slideIndex, objects };
}

/** 加选 / 减选一个对象（Shift / Ctrl + 单击）：已选中就去掉，没选中就加上。 */
export function toggleObject(
  selection: PptxSelection,
  slideIndex: number,
  object: PptxObjectRef,
  all: PptxObjectRef[],
): PptxSelection {
  const current = selectedObjects(selection, all);
  const next = current.some((o) => o.key === object.key)
    ? current.filter((o) => o.key !== object.key)
    : [...current, object];
  return objectsSelection(slideIndex, next);
}
