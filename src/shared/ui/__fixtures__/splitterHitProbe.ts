import { SPLITTER_DATA_ATTR, SPLITTER_PLACEMENT } from "../splitterMetrics";

/** `splitterHitStartCss` 的产物：`calc(<分界线> + <偏移>rem)`。 */
const HIT_START_PATTERN = /^calc\((.+) \+ (-?[\d.]+)rem\)$/;

export interface SplitterHitStart {
  /** 分界线位置（CSS 长度，原样）。 */
  boundary: string;
  /** 热区起点相对分界线的偏移（rem）；负数就是伸进了前一块。 */
  offsetRem: number;
}

/** 读出贴分界线热区的起点；不是 `AFTER` 摆法或标记缺失时抛错，让断言直接失败。 */
export function readSplitterHitStart(el: Element | null): SplitterHitStart {
  if (!el) throw new Error("splitter hit area not found");
  if (el.getAttribute(SPLITTER_DATA_ATTR.PLACEMENT) !== SPLITTER_PLACEMENT.AFTER) {
    throw new Error("splitter hit area is not placed after the boundary");
  }
  const match = HIT_START_PATTERN.exec(el.getAttribute(SPLITTER_DATA_ATTR.HIT_START) ?? "");
  if (!match) throw new Error("splitter hit start is not derived from splitterHitStartCss");
  return { boundary: match[1], offsetRem: Number(match[2]) };
}
