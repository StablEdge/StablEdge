import { Fragment, type CSSProperties, type ReactNode } from "react";

import type { LbCharLayout } from "../linebreak/paragraphLines";

// 注音盒也是落版 DOM 的一部分（实现在 docxRuby.tsx），从这里一并导出给 run 渲染用。
export { withRuby } from "./docxRuby";

/**
 * 自算断行（乙路线）的落版 DOM：只用宽度手段，不改文字、不插字符——
 * - 行间插 <br data-docx-line-break>（readEditableText / 复制时跳过）；
 * - 每字步进差用 letter-spacing 补（同一增量的相邻字合成一个 span）；
 * - 悬挂的行尾标点用负 margin-right 退回行宽（画进页边距），带 data-docx-hang；
 * - 制表符是定宽占位 span（data-docx-tab，宽 = 引擎结算的制表位距离），前导符用底边线画，不插字符；
 * - 文字换行留在文字里（white-space: pre），段末的再补一个引擎换行撑出 WPS 的空行；
 * - 字符缩放（w:w）的字画在横向缩放的 inline-block 里（data-docx-char-scale），文字本身不变。
 */

/** 两个字的 letter-spacing 差小于它就合并到同一个 span（px）。 */
const SAME_EXTRA_PX = 0.001;
const NO_LAYOUT: LbCharLayout = { extra: 0, hang: 0, br: false };

export const DOCX_LINE_BREAK_SELECTOR = "br[data-docx-line-break]";

function spacingStyle(extra: number): CSSProperties | undefined {
  return Math.abs(extra) < SAME_EXTRA_PX ? undefined : { letterSpacing: `${extra}px` };
}

const TAB_CHAR = "\t";

/** 前导符（w:tab/@w:leader）的画法：空 inline-block 的底边落在基线上；hyphen / middleDot 抬到字腰。 */
const LEADER_STYLES: Record<string, CSSProperties> = {
  dot: { borderBottom: "1px dotted currentColor" },
  middleDot: { borderBottom: "1px dotted currentColor", verticalAlign: "0.3em" },
  hyphen: { borderBottom: "1px solid currentColor", verticalAlign: "0.3em" },
  underscore: { borderBottom: "1px solid currentColor" },
  heavy: { borderBottom: "2px solid currentColor" },
};

function tabSpan(key: number, layout: LbCharLayout): ReactNode {
  const leader = layout.leader ? LEADER_STYLES[layout.leader] : undefined;
  return (
    <span
      key={key}
      data-docx-tab=""
      contentEditable={false}
      style={{ display: "inline-block", width: Math.max(0, layout.extra), ...leader }}
    />
  );
}

/** 一段同字体、不带字符缩放的文字（layouts 与其码位一一对应）→ 落版节点。 */
function renderPlainText(text: string, layouts: readonly LbCharLayout[]): ReactNode[] {
  const nodes: ReactNode[] = [];
  let buffer = "";
  let extra = 0;
  const flush = () => {
    if (!buffer) return;
    const style = spacingStyle(extra);
    nodes.push(
      style ? (
        <span key={nodes.length} style={style}>
          {buffer}
        </span>
      ) : (
        buffer
      ),
    );
    buffer = "";
  };
  Array.from(text).forEach((ch, index) => {
    const layout = layouts[index] ?? NO_LAYOUT;
    if (layout.br) {
      flush();
      nodes.push(<br key={nodes.length} data-docx-line-break="" />);
    }
    if (ch === TAB_CHAR) {
      flush();
      nodes.push(tabSpan(nodes.length, layout));
      return;
    }
    if (layout.brAfter) {
      if (buffer && Math.abs(layout.extra - extra) >= SAME_EXTRA_PX) flush();
      if (!buffer) extra = layout.extra;
      buffer += ch;
      flush();
      nodes.push(<br key={nodes.length} data-docx-line-break="" />);
      return;
    }
    if (layout.hang > 0) {
      flush();
      nodes.push(
        <span
          key={nodes.length}
          data-docx-hang=""
          style={{ ...spacingStyle(layout.extra), marginRight: -layout.hang }}
        >
          {ch}
        </span>,
      );
      return;
    }
    if (buffer && Math.abs(layout.extra - extra) >= SAME_EXTRA_PX) flush();
    if (!buffer) extra = layout.extra;
    buffer += ch;
  });
  flush();
  return nodes;
}

/**
 * 字符缩放（w:w）的一组字的盒子：横向 transform 缩放。transform 不改排版占位，盒子排版宽度是缩放前的宽度，
 * 用 margin-right 把它与缩放后实际宽度（advance，px）的差找补回来，后面的字就接在缩放后的位置上。
 * inline-block 不继承祖先的文字装饰线，显式 inherit 才画得出下划线 / 删除线（见 DocxRunSpan 的分段 span）；
 * 它自己是块容器，会把段落的首行缩进（text-indent，可继承）再缩进一次，要清掉。
 */
function scaledBoxStyle(scale: number, advance: number): CSSProperties {
  return {
    display: "inline-block",
    whiteSpace: "pre",
    textIndent: 0,
    transform: `scaleX(${scale})`,
    transformOrigin: "0 50%",
    marginRight: advance - advance / scale,
    textDecoration: "inherit",
  };
}

/**
 * 一段同字体文字（layouts 与其码位一一对应）→ 落版节点。
 * 带字符缩放的字按「同一倍数、同一行」分组，各画在一个横向缩放的盒子里（盒子不能跨行，引擎换行放在盒子外）；
 * 盒子里仍是普通落版，extra / hang 已由 paragraphLines 换算成缩放前的量。制表符和文字换行不带缩放，不进盒子。
 */
export function renderLaidOutText(text: string, layouts: readonly LbCharLayout[]): ReactNode[] {
  if (!layouts.some((layout) => layout.scale !== undefined)) return renderPlainText(text, layouts);
  const chars = Array.from(text);
  const nodes: ReactNode[] = [];
  let start = 0;
  while (start < chars.length) {
    const scale = layouts[start]?.scale;
    let end = start + 1;
    while (
      end < chars.length &&
      layouts[end]?.scale === scale &&
      !(scale !== undefined && layouts[end]?.br)
    ) {
      end += 1;
    }
    const part = chars.slice(start, end).join("");
    const partLayouts = layouts.slice(start, end);
    if (scale === undefined) {
      nodes.push(<Fragment key={`p${start}`}>{renderPlainText(part, partLayouts)}</Fragment>);
    } else {
      const first = partLayouts[0] ?? NO_LAYOUT;
      if (first.br) nodes.push(<br key={`b${start}`} data-docx-line-break="" />);
      const inner = renderPlainText(part, [{ ...first, br: false }, ...partLayouts.slice(1)]);
      // 悬挂的行尾标点不占行宽（盒子里已用负 margin 退回），不计入盒子的实际宽度。
      const advance = partLayouts.reduce(
        (sum, layout) => sum + (layout.hang > 0 ? 0 : (layout.advance ?? 0)),
        0,
      );
      nodes.push(
        <span key={`s${start}`} data-docx-char-scale="" style={scaledBoxStyle(scale, advance)}>
          {inner}
        </span>,
      );
    }
    start = end;
  }
  return nodes;
}

/**
 * 复制时取纯文字：引擎换行只是排版断点，不是文字里的换行。临时把它们设成 display:none
 * （innerText / Selection.toString 都不计不显示的 br），取完立即恢复。
 */
export function withEngineLineBreaksHidden<T>(root: HTMLElement, read: () => T): T {
  const breaks = Array.from(root.querySelectorAll<HTMLElement>(DOCX_LINE_BREAK_SELECTOR));
  const previous = breaks.map((br) => br.style.display);
  breaks.forEach((br) => (br.style.display = "none"));
  try {
    return read();
  } finally {
    breaks.forEach((br, index) => (br.style.display = previous[index] ?? ""));
  }
}
