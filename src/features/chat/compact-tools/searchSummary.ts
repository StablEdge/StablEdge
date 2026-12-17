/**
 * 「搜索文件」紧凑行的摘要（纯函数）：搜索词 · 范围 · glob · 仅文件名，以及从输出里解析的命中数。
 *
 * 搜索词优先取 `text_file(action="search")` 的 `query`，兼容旧 `grep` 工具的 `pattern`。
 * 范围显示为相对工作区的路径；超出工作区的只留最后几级，完整路径交给悬停提示。
 */
import {
  TOOL_INPUT_FIELD_PATH,
  TOOL_INPUT_FIELD_PATTERN,
} from "../../../components/Chat/constants";
import {
  DISPLAY_PATH_SEPARATOR,
  FILE_EXTENSION_PATTERN,
  SEARCH_COUNT_TRUNCATED_SUFFIX,
  SEARCH_DETAIL_SEPARATOR,
  SEARCH_HIT_LINE_PATTERN,
  SEARCH_INPUT_FIELD_GLOB,
  SEARCH_INPUT_FIELD_MODE,
  SEARCH_INPUT_FIELD_QUERY,
  SEARCH_MODE_FILES,
  SEARCH_OUTPUT_GROUP_SEPARATOR,
  SEARCH_OUTPUT_NO_MATCHES,
  SEARCH_OUTPUT_NOTICE_PREFIX,
  SEARCH_OUTPUT_TRUNCATED_MARKERS,
  SEARCH_SCOPE_TAIL_SEGMENTS,
  WORKSPACE_ROOT_ALIASES,
} from "./constants";

/** 工具入参取字段的函数（由调用方注入，兼容流式未闭合的 JSON）。 */
export type InputField = (input: string, key: string) => string;

export type SearchSummary = {
  query: string;
  /** 入参里的原始范围路径；不限范围（缺省 / `.`）时为空串。 */
  scopePath: string;
  /** 行内显示的范围：相对工作区路径，或超出工作区时的最后几级。 */
  scopeLabel: string;
  glob: string;
  filesOnly: boolean;
  /** 范围看起来是单个文件（末级带扩展名、且不是只搜文件名）。 */
  targetIsFile: boolean;
};

const trimSeparators = (path: string) => path.replace(/[\\/]+$/, "");
const splitSegments = (path: string) => path.split(/[\\/]+/).filter(Boolean);
const isAbsolute = (path: string) => /^([a-zA-Z]:[\\/]|\\\\|\/)/.test(path);
/** 比较用的路径键：统一分隔符，Windows 盘符路径不分大小写。 */
export const pathKey = (path: string) => {
  const unified = trimSeparators(path).replace(/\\/g, DISPLAY_PATH_SEPARATOR);
  return /^[a-zA-Z]:/.test(unified) ? unified.toLowerCase() : unified;
};

/**
 * 范围路径的显示形式：工作区内转相对路径；工作区外（或不知道工作区根）只留最后
 * `SEARCH_SCOPE_TAIL_SEGMENTS` 级；本身就是相对路径的原样（只统一分隔符）。
 */
export function displayScopePath(path: string, workspaceRoot?: string | null): string {
  const raw = trimSeparators(path.trim());
  if (WORKSPACE_ROOT_ALIASES.has(raw)) return "";
  const segments = splitSegments(raw);
  if (!isAbsolute(raw)) return segments.join(DISPLAY_PATH_SEPARATOR);
  if (workspaceRoot) {
    const rootKey = pathKey(workspaceRoot);
    const key = pathKey(raw);
    if (key === rootKey) return "";
    if (key.startsWith(`${rootKey}${DISPLAY_PATH_SEPARATOR}`)) {
      return segments.slice(splitSegments(workspaceRoot).length).join(DISPLAY_PATH_SEPARATOR);
    }
  }
  return segments.slice(-SEARCH_SCOPE_TAIL_SEGMENTS).join(DISPLAY_PATH_SEPARATOR);
}

export function buildSearchSummary(
  input: string,
  field: InputField,
  workspaceRoot?: string | null,
): SearchSummary {
  // `pattern` 是旧 grep 工具的字段名，历史记录里还有。
  const query = field(input, SEARCH_INPUT_FIELD_QUERY) || field(input, TOOL_INPUT_FIELD_PATTERN);
  const rawPath = field(input, TOOL_INPUT_FIELD_PATH);
  const scopeLabel = displayScopePath(rawPath, workspaceRoot);
  const scopePath = scopeLabel ? rawPath : "";
  const filesOnly = field(input, SEARCH_INPUT_FIELD_MODE) === SEARCH_MODE_FILES;
  const lastSegment = splitSegments(scopePath).pop() ?? "";
  return {
    query,
    scopePath,
    scopeLabel,
    glob: field(input, SEARCH_INPUT_FIELD_GLOB),
    filesOnly,
    targetIsFile: Boolean(lastSegment) && !filesOnly && FILE_EXTENSION_PATTERN.test(lastSegment),
  };
}

/**
 * 行内 detail：搜索词 · 范围 · glob · 仅文件名（缺的段跳过）。
 * 给了 `fullScope` 时范围换成它（悬停提示用完整路径）。
 */
export function searchDetailText(
  summary: SearchSummary,
  filesOnlyLabel: string,
  fullScope?: string,
): string {
  return [
    summary.query,
    fullScope || summary.scopeLabel,
    summary.glob,
    summary.filesOnly ? filesOnlyLabel : "",
  ]
    .filter(Boolean)
    .join(SEARCH_DETAIL_SEPARATOR);
}

export type SearchHits = {
  /** content 模式的命中行数；files 模式为 null。 */
  matches: number | null;
  files: number;
  truncated: boolean;
};

/**
 * 从宿主 search 路由的输出解析命中数（content：`<路径>:<行号>:<正文>`；files：每行一个路径）。
 * 无结果、解析不到命中行时返回 null，调用方就不显示计数。
 */
export function parseSearchHits(output: string | undefined, filesOnly: boolean): SearchHits | null {
  const text = output?.trim();
  // 无结果时宿主在 NO_MATCHES 之后还会附跳过目录等提示行，所以只比首行。
  if (!text || text.split("\n", 1)[0].trim() === SEARCH_OUTPUT_NO_MATCHES) return null;
  let truncated = false;
  let matches = 0;
  const files = new Set<string>();
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed === SEARCH_OUTPUT_GROUP_SEPARATOR) continue;
    if (SEARCH_OUTPUT_TRUNCATED_MARKERS.some((marker) => trimmed.startsWith(marker))) {
      truncated = true;
      continue;
    }
    if (trimmed.startsWith(SEARCH_OUTPUT_NOTICE_PREFIX)) continue;
    if (filesOnly) {
      files.add(trimmed);
      continue;
    }
    const hit = trimmed.match(SEARCH_HIT_LINE_PATTERN);
    if (!hit) continue;
    matches += 1;
    files.add(hit[1]);
  }
  if (files.size === 0) return null;
  return { matches: filesOnly ? null : matches, files: files.size, truncated };
}

/** 计数显示：截断时是下限，带「+」。 */
export function hitCountText(count: number, truncated: boolean): string {
  return truncated ? `${count}${SEARCH_COUNT_TRUNCATED_SUFFIX}` : String(count);
}
