/**
 * 一个对话视图的命中绘制器：在滚动容器里找出所有命中 Range 并交给 Highlight 层。
 *
 * 增量更新：MutationObserver 只把发生变化的 segment 根标脏（流式时就是在写的那一段），
 * 下一帧只重扫这些根，其它根沿用缓存的 Range。当前命中按（段 id, 段内序号）记，不按
 * Range 对象记——React 重渲 / 折叠展开换掉文本节点后，重扫时按序号重新解析出来。
 */
import { FIND_REPAINT_OBSERVER_OPTIONS, FIND_SEGMENT_ATTR } from "./constants";
import { findRangesInRoot, outermostSegmentRoots } from "./domTextRanges";
import { clearOwnerFindRanges, setOwnerFindRanges } from "./findHighlights";

interface CurrentHit {
  segmentId: string;
  ordinal: number;
}

function outermostRootOf(node: Node, container: HTMLElement): HTMLElement | null {
  let element: Element | null = node instanceof Element ? node : node.parentElement;
  let root: HTMLElement | null = null;
  while (element && element !== container) {
    const found: HTMLElement | null = element.closest<HTMLElement>(`[${FIND_SEGMENT_ATTR}]`);
    if (!found || !container.contains(found) || found === container) break;
    root = found;
    element = found.parentElement;
  }
  return root;
}

export class FindPainter {
  private readonly cache = new Map<HTMLElement, Range[]>();
  private roots: HTMLElement[] = [];
  private rootsDirty = true;
  private current: CurrentHit | null = null;
  private frame = 0;
  private readonly observer: MutationObserver;

  constructor(
    private readonly owner: string,
    private readonly container: HTMLElement,
    private needle: string,
  ) {
    this.observer = new MutationObserver((records) => this.onMutations(records));
    this.observer.observe(container, FIND_REPAINT_OBSERVER_OPTIONS);
    this.paint();
  }

  setNeedle(needle: string) {
    if (needle === this.needle) return;
    this.needle = needle;
    this.cache.clear();
    this.rootsDirty = true;
    this.paint();
  }

  setCurrent(segmentId: string | null, ordinal = 0) {
    this.current = segmentId ? { segmentId, ordinal } : null;
    this.paint();
  }

  /** 某段在 DOM 里的全部命中（按出现顺序，跨该段的多个渲染根）。 */
  rangesFor(segmentId: string): Range[] {
    this.refresh();
    return this.roots
      .filter((root) => root.getAttribute(FIND_SEGMENT_ATTR) === segmentId)
      .flatMap((root) => this.cache.get(root) ?? []);
  }

  currentRange(): Range | null {
    if (!this.current) return null;
    const ranges = this.rangesFor(this.current.segmentId);
    if (ranges.length === 0) return null;
    return ranges[Math.min(this.current.ordinal, ranges.length - 1)];
  }

  /** 立即按 DOM 现状重画（定位前调用，保证拿到的是最新 Range）。 */
  flush() {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.paint();
  }

  dispose() {
    this.observer.disconnect();
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.cache.clear();
    clearOwnerFindRanges(this.owner);
  }

  private onMutations(records: MutationRecord[]) {
    for (const record of records) {
      const root = outermostRootOf(record.target, this.container);
      if (root && this.cache.has(root)) this.cache.delete(root);
      else this.rootsDirty = true;
    }
    if (!this.frame) {
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        this.paint();
      });
    }
  }

  private refresh() {
    if (this.rootsDirty) {
      this.roots = outermostSegmentRoots(this.container);
      const alive = new Set(this.roots);
      for (const root of Array.from(this.cache.keys())) {
        if (!alive.has(root)) this.cache.delete(root);
      }
      this.rootsDirty = false;
    }
    for (const root of this.roots) {
      const cached = this.cache.get(root);
      // React 换掉文本节点后旧 Range 会塌缩到父节点上，按需重扫。
      if (cached && !cached.some((range) => range.collapsed)) continue;
      this.cache.set(root, findRangesInRoot(root, this.needle));
    }
  }

  private paint() {
    this.refresh();
    const current = this.currentRange();
    const matches: Range[] = [];
    for (const root of this.roots) {
      for (const range of this.cache.get(root) ?? []) if (range !== current) matches.push(range);
    }
    setOwnerFindRanges(this.owner, { matches, current });
  }
}
