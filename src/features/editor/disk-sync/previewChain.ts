/**
 * 浏览器标签预览的递归引用链：从页面出发，沿引用找出它用到的 html / css / js。
 *
 * - html：`<script src>`、内联 `<script>` 里的 import、会被加载的 `<link href>`
 *   （stylesheet / modulepreload / preload）、`<iframe src>`；`<a href>` 是跳转不是引用。
 * - js：静态 `import … from`、`export … from`、`import "…"`、字面量 `import()`、
 *   `new URL("…", import.meta.url)`；只追 `./`、`../` 开头的相对路径。
 * - css：`@import`。
 *
 * 只收 html / css / js（贴图、模型不追也不监控，是产品定的范围），排除 node_modules 与
 * .git，外链 URL 不追；深度与文件数有上限。用正则而不是解析器：只需要拿到引用路径，
 * 漏掉少数写法最多是少刷新一次，不影响页面本身。
 *
 * 引用只收预览根以内的（{@link previewRootFor}）：预览协议对根外文件本来就是 403，
 * `../../..` 越界的引用不进链，也就不会去读 / stat 根外的文件。
 */
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { parentDir, resolveLocalRef } from "../../../components/editor/previews/htmlInline";
import { diskPathKey } from "./diskPathKey";
import { currentWorkspaceRoot } from "../../../stores/workspacePath";
import {
  HTML_DEPENDENCY_SCAN_MAX_BYTES,
  PREVIEW_CHAIN_CSS_EXTENSIONS,
  PREVIEW_CHAIN_CSS_IMPORT_RE,
  PREVIEW_CHAIN_EXCLUDED_SEGMENTS,
  PREVIEW_CHAIN_HREF_ATTR_RE,
  PREVIEW_CHAIN_HTML_EXTENSIONS,
  PREVIEW_CHAIN_IFRAME_TAG_RE,
  PREVIEW_CHAIN_JS_BARE_IMPORT_RE,
  PREVIEW_CHAIN_JS_DYNAMIC_IMPORT_RE,
  PREVIEW_CHAIN_JS_EXTENSIONS,
  PREVIEW_CHAIN_JS_FROM_RE,
  PREVIEW_CHAIN_JS_META_URL_RE,
  PREVIEW_CHAIN_JS_RELATIVE_RE,
  PREVIEW_CHAIN_LINK_RELS,
  PREVIEW_CHAIN_LINK_TAG_RE,
  PREVIEW_CHAIN_MAX_DEPTH,
  PREVIEW_CHAIN_MAX_FILES,
  PREVIEW_CHAIN_REL_ATTR_RE,
  PREVIEW_CHAIN_SCRIPT_RE,
  PREVIEW_CHAIN_SRC_ATTR_RE,
} from "./constants";

export type ChainFileKind = "html" | "css" | "js";

/** 读一个文件的文本；读不到 / 过大返回 null（该文件仍在链上，只是不再往下追）。 */
export type ChainTextReader = (path: string) => Promise<string | null>;

export interface PreviewChainLimits {
  maxDepth: number;
  maxFiles: number;
}

export const DEFAULT_PREVIEW_CHAIN_LIMITS: PreviewChainLimits = {
  maxDepth: PREVIEW_CHAIN_MAX_DEPTH,
  maxFiles: PREVIEW_CHAIN_MAX_FILES,
};

export interface PreviewChain {
  /** 链上的文件（不含页面本身），按发现顺序。 */
  files: string[];
  /** 是否因深度或文件数上限没追完。 */
  truncated: boolean;
}

const PATH_SEGMENT_SPLIT_RE = /[\\/]/;
const EXTENSION_RE = /\.([^.\\/]+)$/;

/** 按扩展名判断文件属于 html / css / js；其余（贴图、模型…）返回 null。 */
export function chainFileKind(path: string): ChainFileKind | null {
  const ext = EXTENSION_RE.exec(path)?.[1]?.toLowerCase() ?? "";
  if (PREVIEW_CHAIN_HTML_EXTENSIONS.includes(ext)) return "html";
  if (PREVIEW_CHAIN_CSS_EXTENSIONS.includes(ext)) return "css";
  if (PREVIEW_CHAIN_JS_EXTENSIONS.includes(ext)) return "js";
  return null;
}

/** 路径落在 node_modules / .git 里。 */
export function isExcludedChainPath(path: string): boolean {
  return path
    .split(PATH_SEGMENT_SPLIT_RE)
    .some((segment) => PREVIEW_CHAIN_EXCLUDED_SEGMENTS.includes(segment.toLowerCase()));
}

function attrValue(tag: string, re: RegExp): string | null {
  const match = re.exec(tag);
  return match ? (match[1] ?? match[2] ?? match[3] ?? "") : null;
}

function linkIsLoaded(tag: string): boolean {
  const rel = attrValue(tag, PREVIEW_CHAIN_REL_ATTR_RE);
  if (!rel) return false;
  return rel
    .toLowerCase()
    .split(/\s+/)
    .some((token) => PREVIEW_CHAIN_LINK_RELS.includes(token));
}

function captures(text: string, re: RegExp): string[] {
  return [...text.matchAll(re)].map((match) => match[1] ?? "");
}

function jsSpecifiers(text: string): string[] {
  return [
    ...captures(text, PREVIEW_CHAIN_JS_FROM_RE),
    ...captures(text, PREVIEW_CHAIN_JS_BARE_IMPORT_RE),
    ...captures(text, PREVIEW_CHAIN_JS_DYNAMIC_IMPORT_RE),
    ...captures(text, PREVIEW_CHAIN_JS_META_URL_RE),
  ].filter((spec) => PREVIEW_CHAIN_JS_RELATIVE_RE.test(spec));
}

function htmlSpecifiers(html: string): string[] {
  const out: string[] = [];
  for (const match of html.matchAll(PREVIEW_CHAIN_SCRIPT_RE)) {
    const src = attrValue(match[1] ?? "", PREVIEW_CHAIN_SRC_ATTR_RE);
    if (src !== null) out.push(src);
    else out.push(...jsSpecifiers(match[2] ?? ""));
  }
  for (const match of html.matchAll(PREVIEW_CHAIN_LINK_TAG_RE)) {
    const href = linkIsLoaded(match[0]) ? attrValue(match[0], PREVIEW_CHAIN_HREF_ATTR_RE) : null;
    if (href !== null) out.push(href);
  }
  for (const match of html.matchAll(PREVIEW_CHAIN_IFRAME_TAG_RE)) {
    const src = attrValue(match[0], PREVIEW_CHAIN_SRC_ATTR_RE);
    if (src !== null) out.push(src);
  }
  return out;
}

/** `path` 是否在 `root` 之内（含等于）：先按 {@link diskPathKey} 规范化（分隔符、盘符大小写）。 */
export function isWithinPreviewRoot(path: string, root: string): boolean {
  const key = diskPathKey(path);
  const rootKey = diskPathKey(root);
  return key === rootKey || key.startsWith(`${rootKey}/`);
}

/**
 * 页面的预览根：与宿主预览协议 `choose_root` 一致——页面在当前工作区内就取工作区根，
 * 否则（或没有工作区）取页面所在目录。前端拿不到宿主登记的根，工作区根是它最常见的取值。
 */
export function previewRootFor(pagePath: string): string {
  const workspace = currentWorkspaceRoot();
  if (workspace && isWithinPreviewRoot(pagePath, workspace)) return workspace;
  return parentDir(pagePath);
}

/**
 * 一个文件里直接引用的 html / css / js（绝对路径，已过滤外链、排除目录与其它类型）。
 * 只保留 `root` 以内的引用。`root` 应传页面的预览根（{@link collectPreviewChain} 就是这样调的）；
 * 不传时退回当前工作区根，没有工作区时不过滤（单独解析一个子目录里的 js 时，它自己的目录
 * 不是页面的根，不能拿来当边界）。
 */
export function parseChainRefs(
  text: string,
  filePath: string,
  root: string | null = currentWorkspaceRoot(),
): string[] {
  const kind = chainFileKind(filePath);
  if (!kind) return [];
  const specs =
    kind === "html"
      ? htmlSpecifiers(text)
      : kind === "css"
        ? captures(text, PREVIEW_CHAIN_CSS_IMPORT_RE)
        : jsSpecifiers(text);
  const baseDir = parentDir(filePath);
  const out: string[] = [];
  for (const spec of specs) {
    const local = resolveLocalRef(baseDir, spec);
    if (!local || !chainFileKind(local) || isExcludedChainPath(local)) continue;
    if (root === null || isWithinPreviewRoot(local, root)) out.push(local);
  }
  return out;
}

/** 默认读法：只读开头若干字节，超过上限视为读不到（不往下追）。 */
export const readChainText: ChainTextReader = async (path) => {
  try {
    const head = await invokeCmd(CMD.FS_READ_TEXT_HEAD, {
      path,
      maxBytes: HTML_DEPENDENCY_SCAN_MAX_BYTES,
    });
    return head.truncated ? null : head.text;
  } catch {
    return null;
  }
};

/** 从页面出发按层收集引用链（广度优先，循环引用靠已访问集合截断）。 */
export async function collectPreviewChain(
  pagePath: string,
  read: ChainTextReader = readChainText,
  limits: PreviewChainLimits = DEFAULT_PREVIEW_CHAIN_LIMITS,
): Promise<PreviewChain> {
  const root = previewRootFor(pagePath);
  const seen = new Set([diskPathKey(pagePath)]);
  const files: string[] = [];
  let truncated = false;
  let frontier = [pagePath];
  for (let depth = 0; frontier.length > 0; depth += 1) {
    if (depth >= limits.maxDepth) {
      truncated = true;
      break;
    }
    const texts = await Promise.all(frontier.map(read));
    const next: string[] = [];
    frontier.forEach((path, index) => {
      const text = texts[index];
      if (text === null || text === undefined) return;
      for (const ref of parseChainRefs(text, path, root)) {
        const key = diskPathKey(ref);
        if (seen.has(key)) continue;
        if (files.length >= limits.maxFiles) {
          truncated = true;
          return;
        }
        seen.add(key);
        files.push(ref);
        next.push(ref);
      }
    });
    frontier = next;
  }
  return { files, truncated };
}
