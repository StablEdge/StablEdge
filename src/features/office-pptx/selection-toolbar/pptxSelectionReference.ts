/**
 * PPT 的对话引用：Ctrl+C、右键菜单（复制 / 引用到对话）和选区工具栏都从这里生成，
 * 粘进输入框或直接插进去都是同一个 office 引用 chip，Agent 凭页号和形状 id 找回原处。
 *
 * - 对象：只引用选中的对象（定位带 shapeIds）；一个都没选时引用整页。
 * - 文字：引用所在文本框（定位带它的 shapeId），正文只放选中的那段文字。
 */
import type { TFunction } from "i18next";
import { buildOfficeReference } from "../../../components/Chat/chatInput";
import { slideLabel } from "../../../components/editor/office/pptx/constants";
import { objectRefOf } from "../../../components/editor/office/pptx/editing/pptxMarquee";
import {
  objectsReferenceText,
  slideReferenceText,
} from "../../../components/editor/office/pptx/editing/pptxSlideReference";
import type { PptxSlide } from "../../../components/editor/office/pptx/model/pptxModel";
import type { PptxRenderItem } from "../../../components/editor/office/pptx/render/pptxShapeTreeRenderer";
import type { OfficeReference } from "../../../entities/chat";
import { PPTX_TEXT_REFERENCE_LABEL_KEY } from "./constants";
import type { PptxTextAnchor } from "./pptxSelectionAnchor";

/** 文件和文案：引用里的路径按工作区相对 / 绝对的规则写。 */
export interface PptxReferenceSource {
  path: string;
  workspaceRoot: string | null;
  t: TFunction;
}

export interface PptxBuiltReference {
  ref: OfficeReference;
  /** 写进剪贴板 text/plain 的文字（粘到别的程序里时用）。 */
  plain: string;
}

/** 选中对象的引用；`referenced` 为空时引用整页。 */
export function pptxSlideReference(
  { path, workspaceRoot, t }: PptxReferenceSource,
  slide: PptxSlide,
  referenced: readonly PptxRenderItem[],
): PptxBuiltReference {
  const page = slide.index + 1;
  const count = referenced.length;
  const text = count > 0 ? objectsReferenceText([...referenced]) : slideReferenceText(slide);
  const objectsLabel = count > 0 ? t("office.pptx.referenceObjects", { index: page, count }) : null;
  const shapeIds = referenced.map((item) => objectRefOf(item).shapeId);
  const ref = buildOfficeReference({
    absPath: path,
    kind: "pptx",
    workspaceRoot,
    text,
    locator: { kind: "pptx", slideIndex: slide.index, ...(count > 0 ? { shapeIds } : {}) },
    ...(objectsLabel ? { label: objectsLabel } : {}),
  });
  return { ref, plain: text || (objectsLabel ?? slideLabel(page)) };
}

/** 选中文字的引用：定位到所在文本框，正文是选中的文字。 */
export function pptxTextReference(
  { path, workspaceRoot, t }: PptxReferenceSource,
  anchor: PptxTextAnchor,
): PptxBuiltReference {
  const ref = buildOfficeReference({
    absPath: path,
    kind: "pptx",
    workspaceRoot,
    text: anchor.text,
    locator: { kind: "pptx", slideIndex: anchor.slideIndex, shapeIds: [anchor.shapeId] },
    label: t(PPTX_TEXT_REFERENCE_LABEL_KEY, { index: anchor.slideIndex + 1 }),
  });
  return { ref, plain: anchor.text };
}
