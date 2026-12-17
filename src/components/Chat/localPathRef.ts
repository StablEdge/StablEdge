/**
 * 从 agent 回复里的行内代码 / Markdown 链接 href 中识别本机路径。
 *
 * 只做字符串层面的判定与解析；路径是否真实存在由 `pathKind` 异步确认，
 * 不存在的一律按原样渲染，所以这里宁可放宽，也不要漏掉带空格 / 中文的绝对路径。
 */
import { isHomeRelativePath } from "../../platform/homeDir";
import {
  isAbsolutePath,
  resolveWorkspacePath,
  stripWindowsVerbatimPrefix,
} from "../../stores/workspacePath";

export interface LocalPathRef {
  /** 已按工作区解析的绝对路径；`~/…` / `~\…` 保持原样，使用前需 `expandHomePath`。 */
  path: string;
  /** 1-based 行号（来自 `:12` / `:12:5` / `#L12` 后缀）。 */
  line: number | null;
}

const MAX_PATH_LENGTH = 1024;
const WINDOWS_ABSOLUTE_PATH = /^[a-z]:[\\/]/i;
const UNSAFE_OR_UNKNOWN_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
/** 通配符、换行等不可能出现在真实路径里的字符。 */
const NEVER_IN_PATH = /[\r\n\t<>"|?*]/;
/** 相对路径再收紧：代码片段里常见的符号出现就不当路径。 */
const NOT_IN_RELATIVE_PATH = /[\s(){}[\];=,'`$@!&^%#]/;
const HAS_SEPARATOR = /[\\/]/;
const HAS_EXTENSION = /\.[a-z0-9]{1,10}$/i;
const LINE_SUFFIX = /^(.+?)(?::(\d+)(?::\d+)?|#L(\d+)(?:-L?\d+)?)$/;

export function fileUrlToLocalPath(source: string): string | null {
  try {
    const url = new URL(source);
    if (url.protocol !== "file:") return null;
    const decoded = decodeURIComponent(url.pathname);
    if (url.hostname) return `\\\\${url.hostname}${decoded.replace(/\//g, "\\")}`;
    if (/^\/[a-z]:\//i.test(decoded)) return decoded.slice(1).replace(/\//g, "\\");
    return decoded || null;
  } catch {
    return null;
  }
}

function splitLineSuffix(text: string): { path: string; line: number | null } {
  const m = LINE_SUFFIX.exec(text);
  // `D:` 本身不是行号后缀：切完只剩盘符说明冒号属于路径。
  if (!m || /^[a-z]$/i.test(m[1])) return { path: text, line: null };
  const line = Number(m[2] ?? m[3]);
  return { path: m[1], line: line > 0 ? line : null };
}

function isLikelyRelativePath(text: string): boolean {
  if (NOT_IN_RELATIVE_PATH.test(text) || text.startsWith("-")) return false;
  return HAS_SEPARATOR.test(text) || HAS_EXTENSION.test(text);
}

function unquote(text: string): string {
  const m = /^(["'])(.*)\1$/.exec(text);
  return m ? m[2] : text;
}

function parsePathText(rawText: string, explicitLink: boolean): LocalPathRef | null {
  // `\\?\D:\…` / `\\?\UNC\…` 里的 `?` 会被 NEVER_IN_PATH 拦掉，先去前缀再判定。
  const text = stripWindowsVerbatimPrefix(rawText);
  if (text.length < 2 || text.length > MAX_PATH_LENGTH || NEVER_IN_PATH.test(text)) return null;
  const { path, line } = splitLineSuffix(text);
  if (/^file:/i.test(path)) {
    const local = fileUrlToLocalPath(path);
    return local ? { path: resolveWorkspacePath(local), line } : null;
  }
  // 主目录路径保持原样，由 `MarkdownPathLink` 异步展开，不能当相对路径拼到工作区下。
  if (isHomeRelativePath(path)) return { path, line };
  if (isAbsolutePath(path)) {
    if (path.length < 3 || path.startsWith("//")) return null;
    return { path: resolveWorkspacePath(path), line };
  }
  if (UNSAFE_OR_UNKNOWN_SCHEME.test(path)) return null;
  if (!explicitLink && !isLikelyRelativePath(path)) return null;
  return { path: resolveWorkspacePath(path), line };
}

/** 行内代码文本：`D:\a\b.md`、`src/app.ts:12`、`README.md`。 */
export function parseInlinePathRef(raw: string): LocalPathRef | null {
  return parsePathText(unquote(raw.trim()), false);
}

/**
 * Markdown 链接 href：marked 会 `encodeURI`，所以 `D:\测试` 到这里是 `D:%5C%E6…`，
 * 先解码再判定。锚点、协议相对 URL 与 http 等外部链接一律返回 null。
 */
export function parseHrefPathRef(rawHref: string): LocalPathRef | null {
  const href = rawHref.trim();
  if (!href || href.startsWith("#") || href.startsWith("//")) return null;
  if (/^file:/i.test(href)) return parsePathText(href, true);
  let decoded: string;
  try {
    decoded = decodeURIComponent(href);
  } catch {
    decoded = href;
  }
  if (!WINDOWS_ABSOLUTE_PATH.test(decoded) && UNSAFE_OR_UNKNOWN_SCHEME.test(decoded)) return null;
  return parsePathText(decoded, true);
}
