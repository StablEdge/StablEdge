/**
 * 文档章节大纲：从正文 Markdown 解析，而不是用 `op=outline`。
 * 原因：outline 节点没有标题级别字段（`depth` 口径未写明、`source_anchor` 结构缺失，差异清单 X3），
 * 无法可靠地排除 `######` 段落标题，也无法定位到渲染后的标题。
 */
import { inlineToPlain, parseInline } from "./editor/inlineMarkdown";
import { parseMarkdownBlocks } from "./editor/markdownBlocks";
import { OUTLINE_MAX_LEVEL } from "./constants";

export interface OutlineEntry {
  title: string;
  level: number;
  /** 自上而下的祖先标题（含自身），用来对齐搜索命中的 `heading_path`。 */
  path: string[];
  /** 在正文所有标题（1～6 级）中的序号，对应阅读视图里第几个标题元素。 */
  headingIndex: number;
}

export function extractOutline(markdown: string): OutlineEntry[] {
  const entries: OutlineEntry[] = [];
  const stack: { level: number; title: string }[] = [];
  let headingIndex = 0;
  for (const block of parseMarkdownBlocks(markdown).blocks) {
    if (block.kind !== "heading") continue;
    const title = inlineToPlain(parseInline(block.text)).trim();
    while (stack.length > 0 && (stack.at(-1)?.level ?? 0) >= block.level) stack.pop();
    stack.push({ level: block.level, title });
    if (block.level <= OUTLINE_MAX_LEVEL) {
      entries.push({ title, level: block.level, path: stack.map((s) => s.title), headingIndex });
    }
    headingIndex += 1;
  }
  return entries;
}

function endsWith(path: readonly string[], suffix: readonly string[]): boolean {
  if (suffix.length > path.length) return false;
  return suffix.every((title, i) => path[path.length - suffix.length + i] === title);
}

/**
 * 搜索命中的 `heading_path` → 大纲条目。后端路径是否包含文档名未写明，所以按「大纲路径是命中路径
 * 的后缀」或反之来对齐；都对不上时退回第一个同名标题。
 */
export function findOutlineEntry(
  outline: readonly OutlineEntry[],
  headingPath: readonly string[],
): OutlineEntry | null {
  const target = headingPath.at(-1);
  if (!target) return null;
  const candidates = outline.filter((entry) => entry.title === target);
  return (
    candidates.find((entry) => endsWith(headingPath, entry.path)) ??
    candidates.find((entry) => endsWith(entry.path, headingPath)) ??
    candidates[0] ??
    null
  );
}
