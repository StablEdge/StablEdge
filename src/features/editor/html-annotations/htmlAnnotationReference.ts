/**
 * HTML 预览注释的消息标记：`<html-annotation:{json}>`，字段即 `protocol/html-annotation-v1` 的
 * `HtmlAnnotation`。JSON 里的 `<` / `>` 以 `\u003c` / `\u003e` 转义，页面摘录里的尖括号不会截断标记。
 *
 * `text` / `html` 是预览页面的内容，属于不可信数据：前端只截断、不解释，sidecar 展开时放进 CDATA。
 */
import {
  HTML_ANNOTATION_COMMENT_MAX_CHARS,
  HTML_ANNOTATION_HTML_MAX_CHARS,
  HTML_ANNOTATION_KIND,
  HTML_ANNOTATION_MAX_TARGETS,
  HTML_ANNOTATION_SCHEMA_VERSION,
  HTML_ANNOTATION_SELECTOR_MAX_CHARS,
  HTML_ANNOTATION_TEXT_MAX_CHARS,
  type HtmlAnnotation,
  type HtmlAnnotationKind,
  type HtmlAnnotationTarget,
} from "../../../generated/htmlAnnotationProtocol";
import {
  HTML_ANNOTATION_MARKER_PREFIX,
  HTML_ANNOTATION_MARKER_SUFFIX,
  TRUNCATION_SUFFIX,
} from "./constants";
import { stylesFromUnknown } from "./computedStyles";

export type { HtmlAnnotation };

const KINDS: readonly string[] = Object.values(HTML_ANNOTATION_KIND);

export function clipText(text: string, limit: number): string {
  return text.length <= limit ? text : text.slice(0, limit) + TRUNCATION_SUFFIX;
}

/**
 * 按字符（码点）截到 `limit` 以内，连省略号一起不超过上限，不切断代理对。
 * 选中文字可能远超协议上限且含 emoji，三端按字符校验，放进注释前用它截。
 */
export function clipChars(text: string, limit: number): string {
  const chars = Array.from(text);
  if (chars.length <= limit) return text;
  return (
    chars.slice(0, Math.max(0, limit - Array.from(TRUNCATION_SUFFIX).length)).join("") +
    TRUNCATION_SUFFIX
  );
}

function escapeMarkerJson(json: string): string {
  return json.replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
}

function isInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

function nullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function str(value: unknown, limit: number): string {
  return clipText(typeof value === "string" ? value : "", limit);
}

/** 多选的一项；不是对象或坐标不是整数时返回 null（这一项丢掉）。 */
function targetFromUnknown(data: unknown): HtmlAnnotationTarget | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const r = data as Record<string, unknown>;
  if (![r.left, r.top, r.width, r.height].every(isInt)) return null;
  return {
    selector: str(r.selector, HTML_ANNOTATION_SELECTOR_MAX_CHARS),
    tag: str(r.tag, HTML_ANNOTATION_SELECTOR_MAX_CHARS),
    text: str(r.text, HTML_ANNOTATION_TEXT_MAX_CHARS),
    lines: nullableString(r.lines),
    approx: r.approx === true,
    left: r.left as number,
    top: r.top as number,
    width: r.width as number,
    height: r.height as number,
    styles: stylesFromUnknown(r.styles),
  };
}

/** `targets`：不是数组按空列表，坏项跳过，最多协议上限项。 */
function targetsFromUnknown(data: unknown): HtmlAnnotationTarget[] {
  if (!Array.isArray(data)) return [];
  return data
    .map(targetFromUnknown)
    .filter((target): target is HtmlAnnotationTarget => target !== null)
    .slice(0, HTML_ANNOTATION_MAX_TARGETS);
}

/** 外部数据（chip 属性、消息原文）→ 注释；字段不对返回 null。 */
export function htmlAnnotationFromUnknown(data: unknown): HtmlAnnotation | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const r = data as Record<string, unknown>;
  if (r.schema_version !== HTML_ANNOTATION_SCHEMA_VERSION) return null;
  if (!isInt(r.id) || r.id < 1 || typeof r.file !== "string" || !r.file) return null;
  if (typeof r.comment !== "string" || !r.comment.trim()) return null;
  if (typeof r.kind !== "string" || !KINDS.includes(r.kind)) return null;
  const numbers = [r.left, r.top, r.width, r.height];
  if (!numbers.every(isInt)) return null;
  return {
    schema_version: HTML_ANNOTATION_SCHEMA_VERSION,
    id: r.id,
    file: r.file,
    kind: r.kind as HtmlAnnotationKind,
    selector: str(r.selector, HTML_ANNOTATION_SELECTOR_MAX_CHARS),
    tag: str(r.tag, HTML_ANNOTATION_SELECTOR_MAX_CHARS),
    text: str(r.text, HTML_ANNOTATION_TEXT_MAX_CHARS),
    html: str(r.html, HTML_ANNOTATION_HTML_MAX_CHARS),
    left: r.left as number,
    top: r.top as number,
    width: r.width as number,
    height: r.height as number,
    comment: clipText(r.comment, HTML_ANNOTATION_COMMENT_MAX_CHARS),
    screenshot: nullableString(r.screenshot),
    lines: nullableString(r.lines),
    approx: r.approx === true,
    // 可选字段只在原数据里有时才带上：旧标记还原后与原来逐字节一致。
    ...(r.styles !== undefined ? { styles: stylesFromUnknown(r.styles) } : {}),
    ...(r.targets !== undefined ? { targets: targetsFromUnknown(r.targets) } : {}),
  };
}

/** chip 属性里存的 JSON（与标记同一套字段，已转义尖括号）。 */
export function serializeHtmlAnnotationRef(annotation: HtmlAnnotation): string {
  return escapeMarkerJson(JSON.stringify(annotation));
}

export function parseHtmlAnnotationRef(raw: string): HtmlAnnotation | null {
  try {
    return htmlAnnotationFromUnknown(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function serializeHtmlAnnotationMarker(annotation: HtmlAnnotation): string {
  return `${HTML_ANNOTATION_MARKER_PREFIX}${serializeHtmlAnnotationRef(annotation)}${HTML_ANNOTATION_MARKER_SUFFIX}`;
}

export function parseHtmlAnnotationMarker(marker: string): HtmlAnnotation | null {
  if (
    !marker.startsWith(HTML_ANNOTATION_MARKER_PREFIX) ||
    !marker.endsWith(HTML_ANNOTATION_MARKER_SUFFIX)
  ) {
    return null;
  }
  return parseHtmlAnnotationRef(
    marker.slice(HTML_ANNOTATION_MARKER_PREFIX.length, -HTML_ANNOTATION_MARKER_SUFFIX.length),
  );
}

export function htmlAnnotationFileName(annotation: HtmlAnnotation): string {
  return annotation.file.split(/[\\/]/).pop() || annotation.file;
}
