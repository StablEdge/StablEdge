/**
 * 对话内查找的高亮层：CSS Custom Highlight API（`CSS.highlights` + `::highlight()`）。
 *
 * 选它而不是用 `<mark>` 包裹：高亮只是给已有文本登记 Range，DOM 一个节点都不动，
 * 不会和 React 协调冲突（React 重渲换掉文本节点时旧 Range 自然塌缩，下一次重绘再补），
 * Prism 的 token span、链接、KaTeX 结构原样保留。Highlight 名称是全局的，分屏时多个
 * 对话视图各自登记 Range，这里按 owner 合并后统一写入。
 */
import { FIND_CURRENT_PRIORITY, FIND_HIGHLIGHT_CURRENT, FIND_HIGHLIGHT_MATCH } from "./constants";

interface HighlightLike {
  priority?: number;
}

interface HighlightRegistryLike {
  set: (name: string, highlight: HighlightLike) => void;
  delete: (name: string) => void;
}

type HighlightCtor = new (...ranges: Range[]) => HighlightLike;

export interface OwnerFindRanges {
  /** 除当前命中外的所有命中。 */
  matches: Range[];
  current: Range | null;
}

const byOwner = new Map<string, OwnerFindRanges>();

function registry(): { highlights: HighlightRegistryLike; Highlight: HighlightCtor } | null {
  const css = globalThis.CSS as unknown as { highlights?: HighlightRegistryLike } | undefined;
  const Highlight = (globalThis as unknown as { Highlight?: HighlightCtor }).Highlight;
  return css?.highlights && Highlight ? { highlights: css.highlights, Highlight } : null;
}

/** 当前 WebView 是否支持 Highlight API；不支持时由调用方退回整段描边。 */
export function supportsFindHighlights(): boolean {
  return registry() !== null;
}

function writeLayer(
  api: NonNullable<ReturnType<typeof registry>>,
  name: string,
  ranges: Range[],
  priority?: number,
) {
  if (ranges.length === 0) {
    api.highlights.delete(name);
    return;
  }
  const highlight = new api.Highlight(...ranges);
  if (priority !== undefined) highlight.priority = priority;
  api.highlights.set(name, highlight);
}

function repaint() {
  const api = registry();
  if (!api) return;
  const all = Array.from(byOwner.values());
  writeLayer(
    api,
    FIND_HIGHLIGHT_MATCH,
    all.flatMap((entry) => entry.matches),
  );
  writeLayer(
    api,
    FIND_HIGHLIGHT_CURRENT,
    all.flatMap((entry) => (entry.current ? [entry.current] : [])),
    FIND_CURRENT_PRIORITY,
  );
}

export function setOwnerFindRanges(owner: string, ranges: OwnerFindRanges) {
  byOwner.set(owner, ranges);
  repaint();
}

export function clearOwnerFindRanges(owner: string) {
  if (!byOwner.delete(owner)) return;
  repaint();
}
