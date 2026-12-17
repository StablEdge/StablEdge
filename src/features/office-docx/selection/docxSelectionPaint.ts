/**
 * 跨段选区的高亮层：CSS Custom Highlight（同对话查找，见 conversation-find/findHighlights）。
 * 只登记 Range，不动 DOM；React 换掉文本节点后旧 Range 塌缩，由 useDocxCrossSelection 在下一帧重画。
 * Highlight 名是全局的：分屏打开多份文档时按 owner 合并后统一写入。
 */
import "./docxSelection.css";
import { DOCX_SELECTION_INACTIVE_HIGHLIGHT } from "./docxSelectionConstants";
import { DOCX_SELECTION_HIGHLIGHT, DOCX_SELECTION_PRIORITY } from "./docxSelectionTypes";

interface HighlightLike {
  priority?: number;
}

interface HighlightRegistryLike {
  set: (name: string, highlight: HighlightLike) => void;
  delete: (name: string) => void;
}

type HighlightCtor = new (...ranges: Range[]) => HighlightLike;

interface OwnerPaint {
  ranges: Range[];
  active: boolean;
}

const byOwner = new Map<string, OwnerPaint>();

function registry(): { highlights: HighlightRegistryLike; Highlight: HighlightCtor } | null {
  const css = globalThis.CSS as unknown as { highlights?: HighlightRegistryLike } | undefined;
  const Highlight = (globalThis as unknown as { Highlight?: HighlightCtor }).Highlight;
  return css?.highlights && Highlight ? { highlights: css.highlights, Highlight } : null;
}

function writeLayer(api: NonNullable<ReturnType<typeof registry>>, name: string, ranges: Range[]) {
  if (ranges.length === 0) {
    api.highlights.delete(name);
    return;
  }
  const highlight = new api.Highlight(...ranges);
  highlight.priority = DOCX_SELECTION_PRIORITY;
  api.highlights.set(name, highlight);
}

function repaint() {
  const api = registry();
  if (!api) return;
  const all = Array.from(byOwner.values());
  writeLayer(
    api,
    DOCX_SELECTION_HIGHLIGHT,
    all.filter((entry) => entry.active).flatMap((entry) => entry.ranges),
  );
  writeLayer(
    api,
    DOCX_SELECTION_INACTIVE_HIGHLIGHT,
    all.filter((entry) => !entry.active).flatMap((entry) => entry.ranges),
  );
}

export function paintDocxSelection(owner: string, ranges: Range[], active: boolean): void {
  if (ranges.length === 0) {
    clearDocxSelectionPaint(owner);
    return;
  }
  byOwner.set(owner, { ranges, active });
  repaint();
}

export function clearDocxSelectionPaint(owner: string): void {
  if (!byOwner.delete(owner)) return;
  repaint();
}
