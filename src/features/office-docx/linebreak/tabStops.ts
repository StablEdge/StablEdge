import type { DocxTabStop } from "../../../generated/commands";
import { LB_DEFAULT_TAB_STOP_TWIPS, LB_EPS_PX } from "./constants";
import { isNewline, isTab } from "./chars";
import type { LbItem } from "./lineItems";

/**
 * 制表位（y15_tabs：宋体 / 仿宋 × 10.5 / 16pt，WPS PDF 逐字 x 实测）：
 * - 位置从栏（正文栏 / 单元格内容区）左沿量起，与段落缩进无关（indent630：左缩进 31.5pt 时仍停在 63pt）；
 * - 取严格大于当前 x 的最近一个停靠点（default：x 恰好 42pt 时去 63pt）；
 * - 缺省停靠点是 defaultTabStop 的整数倍，只在最后一个自定义制表位之后才有（left3000：x=21pt 直接去 150pt；
 *   left1000-past：越过自定义 50pt 后去下一个缺省 84pt）；
 * - 悬挂缩进的首行在左缩进处有隐含停靠点（hanging840：「1.」后正文从 42pt 起）；
 * - left：后文从停靠点起；right：后文（到下一个 tab / 行尾）右沿对齐停靠点；center：后文居中于停靠点；
 * - 前导符从 tab 前文字末尾画到后文起点（right8306-dot / right6000-hyphen）。
 * decimal / bar 没有样例，整段退回浏览器断行。
 */

export type LbTabKind = "left" | "center" | "right";

export interface LbTabStopPx {
  kind: LbTabKind;
  pos: number;
  leader: string | null;
}

export interface LbTabSetup {
  /** 自定义制表位（栏坐标 px，升序）。 */
  stops: LbTabStopPx[];
  /** 缺省制表位间隔（px）。 */
  defaultPx: number;
  /** 悬挂缩进首行的隐含停靠点（栏坐标 px）；没有悬挂缩进时 null。 */
  hangingPx: number | null;
  /** 首行 / 其余行的行首在栏坐标里的位置（px）。 */
  lineStarts: readonly [number, number];
  /** 首行 / 其余行的行宽（px）：停靠点不能越过行尾。 */
  lineWidths: readonly [number, number];
}

export interface LbTabResult {
  width: number;
  leader: string | null;
}

const KIND_ALIASES: Record<string, LbTabKind> = {
  left: "left",
  start: "left",
  right: "right",
  end: "right",
  center: "center",
};

const LEADERS = new Set(["dot", "hyphen", "underscore", "heavy", "middleDot"]);

/** w:tabs → 栏坐标停靠点；有不支持的种类（decimal / bar / num）时返回 null。 */
export function tabStopsPx(tabs: readonly DocxTabStop[], twipsToPx: number): LbTabStopPx[] | null {
  const stops: LbTabStopPx[] = [];
  for (const tab of tabs) {
    const kind = KIND_ALIASES[tab.kind];
    if (!kind) return null;
    const leader = tab.leader && LEADERS.has(tab.leader) ? tab.leader : null;
    stops.push({ kind, pos: tab.posTwips * twipsToPx, leader });
  }
  return stops.sort((a, b) => a.pos - b.pos);
}

export interface LbTabSetupInput {
  tabs: readonly DocxTabStop[] | null | undefined;
  defaultTabStopTwips: number | null | undefined;
  twipsToPx: number;
  /** 段落缩进（px，相对栏左沿）与编号前缀宽。 */
  indent: { left: number; first: number };
  prefix: number;
  lineWidths: readonly [number, number];
}

/** 段落的制表位设置；有不支持的制表位种类时返回 null（整段退回）。 */
export function tabSetupOf(input: LbTabSetupInput): LbTabSetup | null {
  const stops = tabStopsPx(input.tabs ?? [], input.twipsToPx);
  if (!stops) return null;
  const defaultTwips = input.defaultTabStopTwips ?? LB_DEFAULT_TAB_STOP_TWIPS;
  const { left, first } = input.indent;
  return {
    stops,
    defaultPx: defaultTwips * input.twipsToPx,
    hangingPx: first < 0 ? left : null,
    lineStarts: [left + first + input.prefix, left],
    lineWidths: input.lineWidths,
  };
}

/** tab 后到下一个 tab / 文字换行 / 段末的文字宽（右对齐 / 居中停靠点用）。 */
export function tabFollowWidth(items: readonly LbItem[], index: number): number {
  let total = 0;
  for (let k = index + 1; k < items.length; k += 1) {
    const ch = items[k]!.ch;
    if (isTab(ch) || isNewline(ch)) break;
    total += items[k]!.width;
  }
  return total;
}

/** 当前位置之后的停靠点（左对齐的缺省 / 隐含停靠点用 kind left）。 */
function nextStop(setup: LbTabSetup, line: number, x: number): LbTabStopPx | null {
  const after = x + LB_EPS_PX;
  let best: LbTabStopPx | null = null;
  for (const stop of setup.stops) {
    if (stop.pos > after) {
      best = stop;
      break;
    }
  }
  if (line === 0 && setup.hangingPx !== null && setup.hangingPx > after) {
    if (!best || setup.hangingPx < best.pos)
      best = { kind: "left", pos: setup.hangingPx, leader: null };
  }
  if (best) return best;
  const last = setup.stops.length > 0 ? setup.stops[setup.stops.length - 1]!.pos : 0;
  if (setup.defaultPx <= 0) return null;
  // 严格大于 max(x, 最后一个自定义停靠点) 的最小整数倍。
  const from = Math.max(x, last) + LB_EPS_PX;
  return {
    kind: "left",
    pos: (Math.floor(from / setup.defaultPx) + 1) * setup.defaultPx,
    leader: null,
  };
}

/**
 * 行内 x（相对行首，px）处的 tab 的宽度；follow = tab 后到下一个 tab / 换行 / 段末的文字宽。
 * 停靠点越过行尾时返回 null（未实测，整段退回）。
 */
export function resolveTab(
  setup: LbTabSetup,
  line: number,
  xInLine: number,
  follow: number,
): LbTabResult | null {
  const index = line === 0 ? 0 : 1;
  const start = setup.lineStarts[index];
  const x = start + xInLine;
  const stop = nextStop(setup, line, x);
  if (!stop || stop.pos > start + setup.lineWidths[index] + LB_EPS_PX) return null;
  let target = stop.pos;
  if (stop.kind === "right") target -= follow;
  else if (stop.kind === "center") target -= follow / 2;
  return { width: Math.max(0, target - x), leader: stop.leader };
}
