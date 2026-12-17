/**
 * 框选的区域提示。框选以「区域」为主体，这里只算一个可选的元素提示：
 *
 * 1. 收集所有**完全**落在框内（不是相交）且有盒子的元素，取它们的最小公共祖先（LCA）；
 *    LCA 自己没有盒子（如 `display: contents`）时向上取最近的有盒子祖先。
 * 2. 没有元素完全落在框内，或页面元素数超过扫描上限时，走「框中心兜底」：从框中心命中的
 *    元素起向上，取第一个有盒子且能把整个框包住的元素。
 * 3. 结果是 `html` / `body`，或面积大于「框面积 × 倍数阈值」时不给提示（返回 null）。
 *    阈值对两条路径一视同仁：兜底拿到的包含块太大同样没有提示价值。
 *
 * 坐标系与 `geometry.ts` 一致：`frame` 与 `getBoundingClientRect()` 一样是 iframe 视口坐标
 * （覆盖层与 iframe 同位同尺寸），`elementFromPoint` 也吃视口坐标，三者无需换算。
 */
import {
  AREA_HINT_CONTAIN_EPSILON_PX,
  AREA_HINT_MAX_AREA_RATIO,
  AREA_HINT_MAX_SCAN_ELEMENTS,
} from "./constants";
import { boxOf, type BoxRect } from "./geometry";
import { isBoxless, isRootElement } from "./snapshot";

const HALF = 2;
const ALL_ELEMENTS = "*";

export interface AreaHintOptions {
  /** 提示元素面积上限 = 框面积 × 该倍数。 */
  maxAreaRatio?: number;
  /** 最多扫描的元素数；超过就只走框中心兜底。 */
  maxScanElements?: number;
}

function areaOf(box: BoxRect): number {
  return box.width * box.height;
}

/** `inner` 是否完全落在 `outer` 内（含边界，容忍亚像素误差）。 */
export function boxContains(outer: BoxRect, inner: BoxRect): boolean {
  const eps = AREA_HINT_CONTAIN_EPSILON_PX;
  return (
    inner.left >= outer.left - eps &&
    inner.top >= outer.top - eps &&
    inner.left + inner.width <= outer.left + outer.width + eps &&
    inner.top + inner.height <= outer.top + outer.height + eps
  );
}

/** 从 `el` 起向上取第一个有盒子的元素（含自身）；碰到根元素停下返回 null。 */
function nearestBoxed(el: Element | null): Element | null {
  let node = el;
  while (node && !isRootElement(node) && isBoxless(node)) node = node.parentElement;
  return node && !isRootElement(node) ? node : null;
}

/** 一组元素的最小公共祖先（含自身）；列表为空返回 null。 */
export function lowestCommonAncestor(elements: readonly Element[]): Element | null {
  const [first, ...rest] = elements;
  if (!first) return null;
  let lca: Element | null = first;
  for (const el of rest) {
    while (lca && !lca.contains(el)) lca = lca.parentElement;
    if (!lca) return null;
  }
  return lca;
}

/** 完全落在框内、有盒子、且不是根元素的元素（文档顺序）。 */
function elementsInside(candidates: ArrayLike<Element>, frame: BoxRect): Element[] {
  const inside: Element[] = [];
  for (let i = 0; i < candidates.length; i += 1) {
    const el = candidates[i];
    if (isRootElement(el) || isBoxless(el)) continue;
    if (boxContains(frame, boxOf(el))) inside.push(el);
  }
  return inside;
}

/** 框中心兜底：中心命中的元素向上，第一个有盒子且包住整个框的元素。 */
function centerFallback(doc: Document, frame: BoxRect): Element | null {
  if (typeof doc.elementFromPoint !== "function") return null;
  const hit = doc.elementFromPoint(
    frame.left + frame.width / HALF,
    frame.top + frame.height / HALF,
  );
  let node = nearestBoxed(hit);
  while (node && !boxContains(boxOf(node), frame)) node = nearestBoxed(node.parentElement);
  return node;
}

/** 根元素或面积过大的候选不作为提示。 */
function acceptHint(el: Element | null, frame: BoxRect, maxAreaRatio: number): Element | null {
  if (!el || isRootElement(el)) return null;
  return areaOf(boxOf(el)) > areaOf(frame) * maxAreaRatio ? null : el;
}

/**
 * 框选区域 → 元素提示（只是提示，框选结果仍以区域为准）。没有合适提示返回 null。
 * `frame` 为 iframe 视口坐标，宽高为零的框没有提示。
 */
export function pickAreaHint(
  doc: Document,
  frame: BoxRect,
  opts: AreaHintOptions = {},
): Element | null {
  const maxAreaRatio = opts.maxAreaRatio ?? AREA_HINT_MAX_AREA_RATIO;
  const maxScan = opts.maxScanElements ?? AREA_HINT_MAX_SCAN_ELEMENTS;
  if (frame.width <= 0 || frame.height <= 0 || !doc.body) return null;
  const all = doc.body.getElementsByTagName(ALL_ELEMENTS);
  const inside = all.length > maxScan ? [] : elementsInside(all, frame);
  const candidate =
    inside.length > 0 ? nearestBoxed(lowestCommonAncestor(inside)) : centerFallback(doc, frame);
  return acceptHint(candidate, frame, maxAreaRatio);
}
