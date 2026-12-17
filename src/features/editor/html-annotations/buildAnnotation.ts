/**
 * 选中目标 → 协议里的 `HtmlAnnotation`。
 * `lines` / `approx` 由调用方先用 `sourceLines.ts` 反查好传进来；截图区域见 `shotRegion.ts`。
 */
import {
  HTML_ANNOTATION_COMMENT_MAX_CHARS,
  HTML_ANNOTATION_KIND,
  HTML_ANNOTATION_SCHEMA_VERSION,
  HTML_ANNOTATION_SELECTOR_MAX_CHARS,
  HTML_ANNOTATION_TEXT_MAX_CHARS,
  type HtmlAnnotation,
  type HtmlAnnotationTarget,
} from "../../../generated/htmlAnnotationProtocol";
import { elementStyles } from "./computedStyles";
import type { BoxRect } from "./geometry";
import { clipChars, clipText } from "./htmlAnnotationReference";
import { uniqueSelector } from "./selector";
import { elementHtml, elementText } from "./snapshot";
import { NO_SOURCE_LINES, type SourceLines } from "./sourceLines";

/** 截图区域的计算已移到 `shotRegion.ts`，这里保留旧入口。 */
export { clampShotAxis, viewportRegion } from "./shotRegion";

export interface BuildAnnotationInput {
  id: number;
  file: string;
  element: Element;
  comment: string;
  screenshot: string | null;
  /** 源码行号；缺省为未知。 */
  source?: SourceLines;
  /** 多选的其余元素（按选中顺序）与各自的行号；单选为空，注释里不带 `targets` 键。 */
  targets?: readonly TargetInput[];
}

export interface TargetInput {
  element: Element;
  source?: SourceLines;
}

/** 页面坐标的框取整；宽高不会为负。 */
function pageRect(box: BoxRect): Pick<HtmlAnnotation, "left" | "top" | "width" | "height"> {
  return {
    left: Math.round(box.left),
    top: Math.round(box.top),
    width: Math.max(0, Math.round(box.width)),
    height: Math.max(0, Math.round(box.height)),
  };
}

/** 元素的页面坐标框（视口坐标加滚动）。 */
export function elementPageBox(element: Element): BoxRect {
  const rect = element.getBoundingClientRect();
  const view = element.ownerDocument.defaultView;
  return {
    left: rect.left + (view?.scrollX ?? 0),
    top: rect.top + (view?.scrollY ?? 0),
    width: rect.width,
    height: rect.height,
  };
}

function base(input: { id: number; file: string; comment: string; screenshot: string | null }) {
  return {
    schema_version: HTML_ANNOTATION_SCHEMA_VERSION,
    id: input.id,
    file: input.file,
    comment: clipText(input.comment.trim(), HTML_ANNOTATION_COMMENT_MAX_CHARS),
    screenshot: input.screenshot,
  };
}

/** 多选里的一个后续元素：与顶层字段同一套取法（没有 html）。 */
export function buildTarget({
  element,
  source = NO_SOURCE_LINES,
}: TargetInput): HtmlAnnotationTarget {
  return {
    selector: uniqueSelector(element),
    tag: element.tagName.toLowerCase(),
    text: elementText(element),
    lines: source.lines,
    approx: source.lines !== null && source.approx,
    ...pageRect(elementPageBox(element)),
    styles: elementStyles(element),
  };
}

export function buildHtmlAnnotation(input: BuildAnnotationInput): HtmlAnnotation {
  const { element } = input;
  const source = input.source ?? NO_SOURCE_LINES;
  const targets = input.targets ?? [];
  return {
    ...base(input),
    kind: HTML_ANNOTATION_KIND.ELEMENT,
    selector: uniqueSelector(element),
    tag: element.tagName.toLowerCase(),
    text: elementText(element),
    html: elementHtml(element),
    // 页面坐标（含滚动），Agent 拿来对照截图与布局。
    ...pageRect(elementPageBox(element)),
    lines: source.lines,
    approx: source.lines !== null && source.approx,
    styles: elementStyles(element),
    ...(targets.length > 0 ? { targets: targets.map(buildTarget) } : {}),
  };
}

export interface BuildAreaAnnotationInput {
  id: number;
  file: string;
  /** 用户拖出的框（页面坐标）：注释的主体。 */
  region: BoxRect;
  /** 区域里的元素提示（`pickAreaHint`）；没有合适提示为 null。 */
  hint: Element | null;
  comment: string;
  screenshot: string | null;
  /** 提示元素的源码行号；没有提示时忽略。 */
  source?: SourceLines;
  /** 选中的文字（来自选区浮条）：有就替代提示元素的文字。 */
  text?: string;
}

/** 提示元素的选择器：超过协议上限就留空（区域注释允许没有选择器，截断反而会指错元素）。 */
function hintSelector(hint: Element | null): string {
  const selector = hint ? uniqueSelector(hint) : "";
  return selector.length <= HTML_ANNOTATION_SELECTOR_MAX_CHARS ? selector : "";
}

/**
 * 框选注释：rect 就是用户画的框；提示元素只用来填 selector / tag / text / html、行号与样式，
 * 没有提示时这几项留空（lines 为 null、styles 为 null）。
 */
export function buildAreaAnnotation(input: BuildAreaAnnotationInput): HtmlAnnotation {
  const { hint } = input;
  const source = (hint && input.source) || NO_SOURCE_LINES;
  return {
    ...base(input),
    kind: HTML_ANNOTATION_KIND.AREA,
    selector: hintSelector(hint),
    tag: hint ? hint.tagName.toLowerCase() : "",
    text:
      input.text !== undefined
        ? clipChars(input.text.trim(), HTML_ANNOTATION_TEXT_MAX_CHARS)
        : hint
          ? elementText(hint)
          : "",
    html: hint ? elementHtml(hint) : "",
    ...pageRect(input.region),
    lines: source.lines,
    approx: source.lines !== null && source.approx,
    styles: hint ? elementStyles(hint) : null,
  };
}
