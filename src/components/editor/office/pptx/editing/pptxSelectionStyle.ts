/**
 * 选区 ↔ 样式（纯函数）：把工具栏的样式补丁按选区粒度应用到模型，以及取选区的有效样式给工具栏回显。
 * 对象级多选时，补丁应用到其中每一个文本框；图片、图形、表格、图表不受影响。
 */
import type { PptxModel, PptxTextShape } from "../model/pptxModel";
import {
  paragraphEffectiveStyle,
  runEffectiveStyle,
  shapeEffectiveStyle,
  type PptxShapeStyle,
} from "../model/pptxModelSelectors";
import type { PptxSelection } from "./pptxSelection";

type StylePatch = Partial<PptxShapeStyle>;

function mapShape(
  model: PptxModel,
  slideIndex: number,
  shapeId: string,
  fn: (shape: PptxTextShape) => PptxTextShape,
): PptxModel {
  return {
    ...model,
    slides: model.slides.map((slide) =>
      slide.index !== slideIndex
        ? slide
        : {
            ...slide,
            shapes: slide.shapes.map((shape) => (shape.shapeId !== shapeId ? shape : fn(shape))),
          },
    ),
  };
}

function applyShapeStyle(
  model: PptxModel,
  slideIndex: number,
  shapeId: string,
  patch: StylePatch,
): PptxModel {
  const { align, ...runPatch } = patch;
  return mapShape(model, slideIndex, shapeId, (shape) => ({
    ...shape,
    paragraphs: shape.paragraphs.map((p) => ({
      ...p,
      align: align ?? p.align,
      runs: p.runs.map((r) => ({ ...r, style: { ...r.style, ...runPatch } })),
    })),
  }));
}

function applyParagraphStyle(
  model: PptxModel,
  slideIndex: number,
  shapeId: string,
  paragraphId: string,
  patch: StylePatch,
): PptxModel {
  const { align, ...runPatch } = patch;
  return mapShape(model, slideIndex, shapeId, (shape) => ({
    ...shape,
    paragraphs: shape.paragraphs.map((p) =>
      p.id !== paragraphId
        ? p
        : {
            ...p,
            align: align ?? p.align,
            runs: p.runs.map((r) => ({ ...r, style: { ...r.style, ...runPatch } })),
          },
    ),
  }));
}

function applyRunStyle(
  model: PptxModel,
  slideIndex: number,
  shapeId: string,
  paragraphId: string,
  runId: string,
  patch: StylePatch,
): PptxModel {
  const { align, ...runPatch } = patch;
  return mapShape(model, slideIndex, shapeId, (shape) => ({
    ...shape,
    paragraphs: shape.paragraphs.map((p) =>
      p.id !== paragraphId
        ? p
        : {
            ...p,
            align: align ?? p.align,
            runs: p.runs.map((r) =>
              r.id !== runId ? r : { ...r, style: { ...r.style, ...runPatch } },
            ),
          },
    ),
  }));
}

/** 按选区粒度（run > paragraph > shape；多选时逐个文本框）把样式补丁应用到模型。 */
export function applySelectionStyle(
  model: PptxModel,
  selection: PptxSelection,
  patch: StylePatch,
): PptxModel {
  switch (selection.kind) {
    case "run":
      return applyRunStyle(
        model,
        selection.slideIndex,
        selection.shapeId,
        selection.paragraphId,
        selection.runId,
        patch,
      );
    case "paragraph":
      return applyParagraphStyle(
        model,
        selection.slideIndex,
        selection.shapeId,
        selection.paragraphId,
        patch,
      );
    case "shape":
      return applyShapeStyle(model, selection.slideIndex, selection.shapeId, patch);
    case "objects": {
      const { slideIndex, objects } = selection;
      return objects.reduce(
        (next, object) =>
          object.type === "text" ? applyShapeStyle(next, slideIndex, object.shapeId, patch) : next,
        model,
      );
    }
    default:
      return model;
  }
}

/**
 * 当前选区对应的有效样式（驱动工具栏回显）。多选时取其中第一个文本框的；
 * 选中的对象里没有文本框（只有图片、图形、表格、图表）时为 null，工具栏禁用。
 */
export function selectionEffectiveStyle(
  model: PptxModel,
  selection: PptxSelection,
): PptxShapeStyle | null {
  if (selection.kind === "none") return null;
  const shapes = model.slides[selection.slideIndex]?.shapes ?? [];
  if (selection.kind === "objects") {
    for (const object of selection.objects) {
      const found = object.type === "text" && shapes.find((s) => s.shapeId === object.shapeId);
      if (found) return shapeEffectiveStyle(found);
    }
    return null;
  }
  const shape = shapes.find((s) => s.shapeId === selection.shapeId);
  if (!shape) return null;
  if (selection.kind === "shape") return shapeEffectiveStyle(shape);
  const paragraph = shape.paragraphs.find((p) => p.id === selection.paragraphId);
  if (!paragraph) return shapeEffectiveStyle(shape);
  if (selection.kind === "paragraph") return paragraphEffectiveStyle(paragraph);
  const run = paragraph.runs.find((r) => r.id === selection.runId);
  return run ? runEffectiveStyle(paragraph.align, run) : paragraphEffectiveStyle(paragraph);
}
