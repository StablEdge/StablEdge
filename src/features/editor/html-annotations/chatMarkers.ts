/**
 * HTML 注释接入聊天输入框的唯一收口：还原（marker → chip）、序列化（chip → marker）、
 * 已发送气泡渲染用的切分正则、以及发送时把注释截图并进图片附件。
 *
 * 输入框相关的原文件（hydrateEditable / serializeEditable / UserMessageContent /
 * composerContent / 发送路径）各只加一处调用，标记格式与处理逻辑都留在这里。
 */
import {
  HTML_ANNOTATION_MARKER_PREFIX,
  HTML_ANNOTATION_MARKER_SOURCE,
  HTML_ANNOTATION_REF_ATTR,
} from "./constants";
import { createHtmlAnnotationChip, htmlAnnotationTooltip } from "./htmlAnnotationChip";
import {
  parseHtmlAnnotationMarker,
  parseHtmlAnnotationRef,
  serializeHtmlAnnotationMarker,
  serializeHtmlAnnotationRef,
  type HtmlAnnotation,
} from "./htmlAnnotationReference";
import { keptShotPaths, primeShotBytes, shotPathsOf } from "./shotBudget";

/** 已发送气泡切分正文时追加的分支（不带捕获组，由调用方的整体捕获组包住）。 */
export const HTML_ANNOTATION_SPLIT_SOURCE = HTML_ANNOTATION_MARKER_SOURCE;

const MARKER_SPLIT_RE = new RegExp(`(${HTML_ANNOTATION_MARKER_SOURCE})`, "g");
const SCREENSHOT_MIME = "image/jpeg";

/**
 * 还原输入框：把文本片段里的注释标记换成 chip，其余文字交给 `appendText`（保持原有的
 * 技能 / 提及还原逻辑）。解析不了的标记按原样当文字处理。
 */
export function appendWithHtmlAnnotations(
  part: string,
  append: (node: Node) => void,
  appendText: (text: string) => void,
): void {
  if (!part.includes(HTML_ANNOTATION_MARKER_PREFIX)) {
    appendText(part);
    return;
  }
  for (const piece of part.split(MARKER_SPLIT_RE)) {
    if (!piece) continue;
    const annotation = parseHtmlAnnotationMarker(piece);
    if (annotation) append(createHtmlAnnotationChip(annotation));
    else appendText(piece);
  }
}

/** 序列化输入框：注释 chip → 标记；不是注释 chip 返回 null，坏数据返回空串（丢掉这个 chip）。 */
export function htmlAnnotationMarkerOf(elem: HTMLElement): string | null {
  if (!elem.hasAttribute(HTML_ANNOTATION_REF_ATTR)) return null;
  const annotation = parseHtmlAnnotationRef(elem.getAttribute(HTML_ANNOTATION_REF_ATTR) || "");
  return annotation ? serializeHtmlAnnotationMarker(annotation) : "";
}

/** 已发送气泡：这一段是注释标记时返回注释，交给 pill 渲染。 */
export function htmlAnnotationOfPart(part: string): HtmlAnnotation | null {
  return part.startsWith(HTML_ANNOTATION_MARKER_PREFIX) ? parseHtmlAnnotationMarker(part) : null;
}

/** 输入框（或任意容器）里注释 chip 携带的注释，按出现顺序。 */
export function htmlAnnotationsIn(el: ParentNode): HtmlAnnotation[] {
  return Array.from(el.querySelectorAll(`[${HTML_ANNOTATION_REF_ATTR}]`)).flatMap((chip) => {
    const annotation = parseHtmlAnnotationRef(chip.getAttribute(HTML_ANNOTATION_REF_ATTR) || "");
    return annotation ? [annotation] : [];
  });
}

/** 消息原文里的注释（编辑已发送气泡重发时，截图要跟着走）。 */
export function htmlAnnotationsInText(text: string): HtmlAnnotation[] {
  return Array.from(text.matchAll(MARKER_SPLIT_RE)).flatMap((match) => {
    const annotation = parseHtmlAnnotationMarker(match[1]);
    return annotation ? [annotation] : [];
  });
}

export interface ImageAttachmentLike {
  path: string;
  name: string;
  mime_type: string;
}

/**
 * 发送前按字节额度截断输入框里的注释截图：装不下的截图从 chip 的注释里去掉
 *（`screenshot` 置 null），序列化出的标记与图片附件就都不再引用它，不会留下悬空路径。
 * 同步版本，用缓存的字节数（截图时已记下；没有就按单张上限保守计）。必须在
 * `serializeEditable` 之前调用。
 */
export function capHtmlAnnotationShots(el: ParentNode): void {
  const chips = Array.from(el.querySelectorAll(`[${HTML_ANNOTATION_REF_ATTR}]`));
  const entries = chips.flatMap((chip) => {
    const annotation = parseHtmlAnnotationRef(chip.getAttribute(HTML_ANNOTATION_REF_ATTR) || "");
    return annotation ? [{ chip, annotation }] : [];
  });
  const kept = keptShotPaths(entries.map((entry) => entry.annotation));
  for (const { chip, annotation } of entries) {
    if (!annotation.screenshot || kept.has(annotation.screenshot)) continue;
    const capped: HtmlAnnotation = { ...annotation, screenshot: null };
    chip.setAttribute(HTML_ANNOTATION_REF_ATTR, serializeHtmlAnnotationRef(capped));
    if (chip instanceof HTMLElement) chip.title = htmlAnnotationTooltip(capped);
  }
}

/** 异步发送路径用：先读出没缓存的截图字节数，再按实际字节截断。 */
export async function capHtmlAnnotationShotsExact(el: ParentNode): Promise<void> {
  await primeShotBytes(shotPathsOf(htmlAnnotationsIn(el)));
  capHtmlAnnotationShots(el);
}

/**
 * 发送时把注释截图并进图片附件：去重，并按整条消息的字节额度取舍（与
 * `capHtmlAnnotationShots` 同一套装箱规则，先截断 chip 时这里不会再丢）。没有截图时原样返回入参。
 */
export function withHtmlAnnotationImages(
  images: ImageAttachmentLike[],
  annotations: readonly HtmlAnnotation[],
): ImageAttachmentLike[] {
  const seen = new Set(images.map((image) => image.path));
  const kept = keptShotPaths(annotations);
  const shots: ImageAttachmentLike[] = [];
  for (const annotation of annotations) {
    const path = annotation.screenshot;
    if (!path || seen.has(path) || !kept.has(path)) continue;
    seen.add(path);
    shots.push({ path, name: path.split(/[\\/]/).pop() || path, mime_type: SCREENSHOT_MIME });
  }
  return shots.length > 0 ? [...images, ...shots] : images;
}
