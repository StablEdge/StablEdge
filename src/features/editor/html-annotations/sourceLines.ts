/**
 * 注释保存时的源码行号：对预览元素调 `sourceLocate`，结果写成协议里的 `lines` / `approx`。
 *
 * 行号只是锦上添花：任何失败（源文本拿不到、parse5 加载失败、反查不到）都返回
 * `lines: null`，不阻塞保存；selector 与文本片段照常发，Agent 用它们兜底定位。
 * 有未保存修改（dirty）时，预览按缓冲区渲染、磁盘文件可能不同，行号一律标 `approx`。
 */
import { logger } from "../../../platform/log";
import { SOURCE_LOCATE_HINT_TEXT_CHARS } from "./constants";
import { elementPath, locateSourceRange, type SourceLocateHint } from "./sourceLocate";

const WHITESPACE_RUN = /\s+/g;
const LINE_BREAK = /\r?\n/;

export interface SourceLines {
  lines: string | null;
  approx: boolean;
}

export const NO_SOURCE_LINES: SourceLines = { lines: null, approx: false };

/** 生成预览所用的源文本与它是否含未保存修改。 */
export interface SourceContext {
  /** 当前预览实际渲染用的源文本；拿不到（还没渲染、换了文件）返回 null。 */
  getSource?: () => string | null;
  dirty?: boolean;
}

function hintOf(el: Element): SourceLocateHint {
  return {
    tag: el.tagName.toLowerCase(),
    id: el.id || undefined,
    classes: Array.from(el.classList),
    // 用 textContent（与 parse5 收集的文本同源），不带截断后缀，才能做子串匹配。
    textSnippet: (el.textContent ?? "")
      .replace(WHITESPACE_RUN, " ")
      .trim()
      .slice(0, SOURCE_LOCATE_HINT_TEXT_CHARS),
  };
}

/** `12-14`；起止同一行时只写 `12`。 */
export function formatLines(startLine: number, endLine: number): string {
  return startLine === endLine ? String(startLine) : `${startLine}-${endLine}`;
}

/** 元素在源文本里的行范围（从 1 开始，含首尾）与这几行原文。 */
export interface SourceLineRange {
  startLine: number;
  endLine: number;
  approx: boolean;
  text: string;
}

/** 同 `locateSourceLines`，但给数字行号与原文（选区浮条落代码引用用）；任何失败返回 null。 */
export async function locateSourceLineRange(
  element: Element | null,
  context: SourceContext,
): Promise<SourceLineRange | null> {
  if (!element) return null;
  try {
    const source = context.getSource?.() ?? null;
    if (source === null) return null;
    const range = await locateSourceRange(source, elementPath(element), hintOf(element));
    if (!range) return null;
    return {
      startLine: range.startLine,
      endLine: range.endLine,
      approx: range.approx || Boolean(context.dirty),
      text: source
        .split(LINE_BREAK)
        .slice(range.startLine - 1, range.endLine)
        .join("\n"),
    };
  } catch (err) {
    logger.warn("[html-annotation] source locate failed", String(err));
    return null;
  }
}

export async function locateSourceLines(
  element: Element | null,
  context: SourceContext,
): Promise<SourceLines> {
  const range = await locateSourceLineRange(element, context);
  if (!range) return NO_SOURCE_LINES;
  return { lines: formatLines(range.startLine, range.endLine), approx: range.approx };
}
