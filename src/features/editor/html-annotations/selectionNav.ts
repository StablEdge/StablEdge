/**
 * 多选与父 / 子切换的纯函数。都不修改入参，返回新值；不碰 DOM 以外的状态。
 *
 * 多选（Shift / Ctrl / ⌘ + 点击）规则：
 * - 已在选择里的元素再点一次 → 移出。
 * - 新元素与已选元素互为祖先 / 后代 → **新元素替换掉所有与它相关的已选元素**，
 *   并占据其中第一个的位置（编号顺序尽量稳定）。同一块内容不会同时以父、子两种粒度出现。
 * - 替换后的数量超过上限 → 返回原数组并标记 `overflow`（替换会让数量变少或不变，
 *   所以只有纯新增会溢出）。
 *
 * 父 / 子切换（↑ / ↓）规则：
 * - ↑：取最近的有盒子祖先（跳过 `display: contents`、零尺寸等无盒元素），把当前元素压入历史；
 *   祖先是 `body` / `html` 时停在原地（它们不是注释目标）。
 * - ↓：历史栈顶仍是当前元素的有盒后代 → 弹出并回到它；否则清空过期历史，取文档顺序里
 *   第一个有盒子的「有效子元素」（无盒子元素不算一层，直接看它的子元素）。没有就停在原地。
 */
import { HTML_ANNOTATION_MAX_TARGETS_UI } from "./constants";
import { isBoxless, isRootElement } from "./snapshot";

export interface ToggleResult {
  list: readonly Element[];
  /** 加入后会超过上限：`list` 原样返回。 */
  overflow: boolean;
}

/** ↑ 走过的子元素栈（栈顶是最近一次离开的子元素）。 */
export type NavHistory = readonly Element[];

export interface NavResult {
  el: Element;
  history: NavHistory;
}

function related(a: Element, b: Element): boolean {
  return a.contains(b) || b.contains(a);
}

export function toggleInSelection(
  list: readonly Element[],
  el: Element,
  max: number = HTML_ANNOTATION_MAX_TARGETS_UI,
): ToggleResult {
  if (list.includes(el)) return { list: list.filter((item) => item !== el), overflow: false };
  const firstRelated = list.findIndex((item) => related(item, el));
  if (firstRelated < 0) {
    if (list.length + 1 > max) return { list, overflow: true };
    return { list: [...list, el], overflow: false };
  }
  const next: Element[] = [];
  list.forEach((item, index) => {
    if (index === firstRelated) next.push(el);
    else if (!related(item, el)) next.push(item);
  });
  return { list: next, overflow: false };
}

/** 最近的有盒子祖先（不含自身）；到根元素为止，没有返回 null。 */
function boxedParent(el: Element): Element | null {
  let node = el.parentElement;
  while (node && !isRootElement(node) && isBoxless(node)) node = node.parentElement;
  return node && !isRootElement(node) ? node : null;
}

/** 文档顺序里第一个有盒子的有效子元素：无盒子元素不算一层，深入它的子元素继续找。 */
function firstBoxedChild(el: Element): Element | null {
  for (const child of Array.from(el.children)) {
    if (!isBoxless(child)) return child;
    const nested = firstBoxedChild(child);
    if (nested) return nested;
  }
  return null;
}

export function navigateParent(el: Element, history: NavHistory): NavResult {
  const parent = boxedParent(el);
  return parent ? { el: parent, history: [...history, el] } : { el, history };
}

export function navigateChild(el: Element, history: NavHistory): NavResult {
  const last = history[history.length - 1];
  if (last && boxedParent(last) === el) return { el: last, history: history.slice(0, -1) };
  return { el: firstBoxedChild(el) ?? el, history: [] };
}
