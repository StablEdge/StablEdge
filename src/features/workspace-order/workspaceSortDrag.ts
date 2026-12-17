/**
 * 侧栏项目拖动排序的指针状态机（与对话拖拽同套路：纯指针事件 + 幽灵标签）。
 *
 * 状态：pressed（按下未过阈值，仍可当点击）→ dragging（画插入线）→ 结束。
 * - 松手：落点有变化才回调 `onDrop(新完整顺序)`；进入过拖拽就吞掉随后那次 click，
 *   免得松手位置的项目标题被当成点击展开。
 * - Esc / pointercancel：取消，不写入。
 * - 对话拖拽在途时不进入、也不画插入线（互斥见 `sidebarDragSession`）。
 * - 项目内分组的整组换位也走这套状态机：传自己的 `attrs` / `kind` 即可。
 */
import {
  DRAG_THRESHOLD_PX,
  GHOST_CURSOR_OFFSET_PX,
  createGhost,
} from "../../platform/localFileDrag";
import {
  SIDEBAR_DRAG_KIND,
  type SidebarDragKind,
  SORT_CANCEL_KEY,
  SORT_CLICK_SUPPRESS_MS,
  WORKSPACE_SORT_HANDLE_ATTR,
  WORKSPACE_SORT_ITEM_ATTR,
  WORKSPACE_SORT_LINE_CLASS,
  WORKSPACE_SORT_LINE_HALF_THICKNESS_PX,
  WORKSPACE_SORT_LINE_TEST_ID,
  WORKSPACE_SORT_SOURCE_ATTR,
} from "./constants";
import { claimSidebarDrag, isOtherSidebarDragActive } from "./sidebarDragSession";
import {
  insertionLineY,
  planSortDrop,
  type SortDropPlan,
  type SortItem,
  type VerticalSpan,
} from "./sortDropModel";

export interface WorkspaceSortDragOptions {
  sourceUuid: string;
  /** 幽灵标签文字（项目名）。 */
  label: string;
  /** 排序范围容器：只在它内部的项目抽屉之间排序，插入线与它同宽。 */
  list: HTMLElement;
  /** 当前侧栏项目顺序（每次移动现取，期间被别的窗口改了顺序也能跟上）。 */
  getItems: () => SortItem[];
  onDrop: (uuids: string[]) => void;
  /** 排序项（整块）与手柄的标记属性；不传是项目抽屉那套。 */
  attrs?: SortAttrs;
  /** 互斥登记用的拖拽类型；不传是项目排序。 */
  kind?: SidebarDragKind;
}

export interface SortAttrs {
  item: string;
  handle: string;
}

const WORKSPACE_SORT_ATTRS: SortAttrs = {
  item: WORKSPACE_SORT_ITEM_ATTR,
  handle: WORKSPACE_SORT_HANDLE_ATTR,
};

interface MeasuredItems {
  midlines: number[];
  spans: VerticalSpan[];
}

/** 按属性值索引容器内的元素（不拼选择器，免得 uuid 里的特殊字符要转义）。 */
function indexByAttr(root: HTMLElement, attr: string): Map<string, HTMLElement> {
  const map = new Map<string, HTMLElement>();
  for (const el of root.querySelectorAll<HTMLElement>(`[${attr}]`)) {
    const value = el.getAttribute(attr);
    if (value !== null && !map.has(value)) map.set(value, el);
  }
  return map;
}

/** 量出每个项目标题行的中线与整块抽屉的上下沿；有项目找不到元素时返回 `null`。 */
function measure(list: HTMLElement, items: SortItem[], attrs: SortAttrs): MeasuredItems | null {
  const blocks = indexByAttr(list, attrs.item);
  const handles = indexByAttr(list, attrs.handle);
  const midlines: number[] = [];
  const spans: VerticalSpan[] = [];
  for (const item of items) {
    const block = blocks.get(item.uuid);
    const handle = handles.get(item.uuid);
    if (!block || !handle) return null;
    const head = handle.getBoundingClientRect();
    const rect = block.getBoundingClientRect();
    midlines.push((head.top + head.bottom) / 2);
    spans.push({ top: rect.top, bottom: rect.bottom });
  }
  return { midlines, spans };
}

/** 吞掉拖拽松手后紧跟的一次 click（捕获阶段，下一轮任务前撤掉）。 */
function suppressNextClick(): void {
  // 吞到 click（监听随 once 撤掉）时一并撤掉到期计时器，不留悬空计时器到页面 / 测试环境拆掉之后。
  let timer: ReturnType<typeof setTimeout> | null = null;
  const swallow = (ev: MouseEvent) => {
    ev.preventDefault();
    ev.stopPropagation();
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  window.addEventListener("click", swallow, { capture: true, once: true });
  timer = setTimeout(() => {
    timer = null;
    window.removeEventListener("click", swallow, { capture: true });
  }, SORT_CLICK_SUPPRESS_MS);
}

/** 在项目标题行按下时调用；对话拖拽在途时直接忽略。 */
export function startWorkspaceSortDrag(
  startX: number,
  startY: number,
  options: WorkspaceSortDragOptions,
): void {
  const { sourceUuid, list, attrs = WORKSPACE_SORT_ATTRS } = options;
  const kind = options.kind ?? SIDEBAR_DRAG_KIND.workspaceSort;
  if (isOtherSidebarDragActive(kind)) return;
  let dragging = false;
  let release: (() => void) | null = null;
  let ghost: HTMLDivElement | null = null;
  let line: HTMLDivElement | null = null;
  let plan: SortDropPlan | null = null;
  const sourceBlock = indexByAttr(list, attrs.item).get(sourceUuid) ?? null;

  const placeLine = (y: number | null) => {
    if (!line) return;
    if (y === null) {
      line.hidden = true;
      return;
    }
    const box = list.getBoundingClientRect();
    line.hidden = false;
    line.style.left = `${box.left}px`;
    line.style.width = `${box.width}px`;
    line.style.top = `${y - WORKSPACE_SORT_LINE_HALF_THICKNESS_PX}px`;
  };

  const update = (y: number) => {
    const items = options.getItems();
    const measured = isOtherSidebarDragActive(kind) ? null : measure(list, items, attrs);
    plan = measured ? planSortDrop(items, sourceUuid, measured.midlines, y) : null;
    placeLine(plan && measured ? insertionLineY(measured.spans, plan.gap) : null);
  };

  const begin = () => {
    dragging = true;
    release = claimSidebarDrag(kind);
    ghost = createGhost(options.label);
    line = document.createElement("div");
    line.className = WORKSPACE_SORT_LINE_CLASS;
    line.dataset.testid = WORKSPACE_SORT_LINE_TEST_ID;
    document.body.appendChild(line);
    sourceBlock?.setAttribute(WORKSPACE_SORT_SOURCE_ATTR, "true");
    document.body.style.userSelect = "none";
    window.getSelection?.()?.removeAllRanges();
  };

  const finish = () => {
    window.removeEventListener("pointermove", onMove, true);
    window.removeEventListener("pointerup", onUp, true);
    window.removeEventListener("pointercancel", onCancel, true);
    window.removeEventListener("keydown", onKey, true);
    document.body.style.userSelect = "";
    ghost?.remove();
    line?.remove();
    sourceBlock?.removeAttribute(WORKSPACE_SORT_SOURCE_ATTR);
    release?.();
  };

  function onMove(ev: PointerEvent) {
    if (!dragging) {
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < DRAG_THRESHOLD_PX) return;
      begin();
    }
    if (ghost) {
      ghost.style.left = `${ev.clientX + GHOST_CURSOR_OFFSET_PX}px`;
      ghost.style.top = `${ev.clientY + GHOST_CURSOR_OFFSET_PX}px`;
    }
    update(ev.clientY);
  }

  function onUp(ev: PointerEvent) {
    finish();
    if (!dragging) return;
    suppressNextClick();
    update(ev.clientY);
    const next = plan?.uuids;
    if (next) options.onDrop(next);
  }

  function onCancel() {
    finish();
    if (dragging) suppressNextClick();
  }

  function onKey(ev: KeyboardEvent) {
    if (ev.key !== SORT_CANCEL_KEY) return;
    ev.preventDefault();
    ev.stopPropagation();
    finish();
    // 取消后手还按着：等它松开时同样吞掉那次 click，免得落在标题上又展开 / 收起。
    if (dragging) {
      window.addEventListener("pointerup", suppressNextClick, { capture: true, once: true });
    }
  }

  window.addEventListener("pointermove", onMove, true);
  window.addEventListener("pointerup", onUp, true);
  window.addEventListener("pointercancel", onCancel, true);
  window.addEventListener("keydown", onKey, true);
}
