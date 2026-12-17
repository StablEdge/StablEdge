/**
 * 选中目标（点选 / 多选 / 框选）→ 截图区域与协议里的 `HtmlAnnotation`。
 *
 * - 点选：截元素的盒子；多选：截所有元素外接框的并集（同样夹在 iframe 内，B5）。
 * - 多选：第一个元素写顶层字段，其余写 `targets`，每个都带各自的行号与计算样式。
 * - 框选：截用户画的框；提示元素只用来填 selector 等字段（见 `buildAreaAnnotation`）。
 */
import type { HtmlAnnotation } from "../../../generated/htmlAnnotationProtocol";
import { buildAreaAnnotation, buildHtmlAnnotation } from "./buildAnnotation";
import type { ShotRegion } from "./captureShot";
import { shiftBox } from "./geometry";
import { frameBoxToViewport, frameScroll } from "./shotRegion";
import { locateSourceLines, type SourceContext } from "./sourceLines";
import { anchorOf, selectionBox, type LayerSelection } from "./useAnnotationSelection";

const EMPTY_REGION: ShotRegion = { x: 0, y: 0, width: 0, height: 0 };

/** 选中目标的截图区域（主窗口视口 CSS 像素）。 */
export function shotRegionOf(selection: LayerSelection, iframe: HTMLIFrameElement): ShotRegion {
  if (selection.kind === "area") {
    const scroll = frameScroll(iframe);
    return frameBoxToViewport(shiftBox(selection.region, -scroll.x, -scroll.y), iframe);
  }
  const box = selectionBox(selection, frameScroll(iframe));
  return box ? frameBoxToViewport(box, iframe) : EMPTY_REGION;
}

export interface SelectionAnnotationInput {
  id: number;
  file: string;
  selection: LayerSelection;
  comment: string;
  screenshot: string | null;
  source: SourceContext;
}

/** 组装注释；行号反查失败只让对应的 lines 为空，selector / text 照常发。 */
export async function buildSelectionAnnotation(
  input: SelectionAnnotationInput,
): Promise<HtmlAnnotation> {
  const { selection, id, file, comment, screenshot } = input;
  if (selection.kind === "area") {
    const source = await locateSourceLines(anchorOf(selection), input.source);
    const { region, hint, text } = selection;
    return buildAreaAnnotation({ id, file, region, hint, comment, screenshot, source, text });
  }
  const [element, ...rest] = selection.elements;
  const source = await locateSourceLines(element, input.source);
  const targets = await Promise.all(
    rest.map(async (el) => ({ element: el, source: await locateSourceLines(el, input.source) })),
  );
  return buildHtmlAnnotation({ id, file, element, comment, screenshot, source, targets });
}
