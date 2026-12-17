import { attr, borderSizeEighthPt, emptyNodeXml, nodeXml } from "./docx-xml.mjs";

/**
 * 段落边框（w:pBdr）：解析、沿样式链按边合并，inspect 收尾时按相邻段结算成「这一段要画哪几条线」，
 * 写到段落 style.borders（没有边框的段不带这个字段）。渲染层照着画，不用知道合并规则。
 *
 * WPS 实测（样例 y43 六份：宋体 / 仿宋 × 10.5 / 16pt；无行网格与行网格 15.6pt 结果相同）：
 * - 上边框：首行上方多占「space + 线高」；下边框：末行下方同样。左右边框不占高度、不移动文字。
 *   段前 / 段后在边框外面，相邻段距照常取大；排在页首照样画上边框；占的高度不吸附行网格。
 * - 线高（w = sz / 8 磅）见 LINE_HEIGHT，没列出的线型（single / dotted / dashed / thick / inset …）= w；
 *   没写 sz 的单线量到 0.2–0.3 磅，按 sz = 2。
 *   立体线（threeDEmboss / threeDEngrave）分两段：sz < 24 是 w + 1.5，sz ≥ 24 是 w + 3
 *   （y43_pbdr_e：sz 4–22 十档、24–96 六档，两种线型相同；sz 23 没测，归在前一段）。
 * - 相邻两段的上下左右四条边（线型、sz、space、颜色）都相同，边框盒左缘（left − hanging；首行缩进、
 *   对齐方式不影响）和右缩进也相同时并成一组（between 相不相同不影响，空段照样并入）：
 *   上边框只画在组首，下边框只画在组尾。
 * - 组内相邻两段 A、B 之间：A 写了 between 时多占「组上边框的 space + A 的 between 线高」，B 写了 between 时
 *   再多占「组上边框的 space」；between 自己的 space 不用，组没有上边框时按 0。
 * - 一组自然跨页或被段前分页拆开：落在下一页页首的那段重新画上边框（高度照组首算）；
 *   留在页尾的那段不用为下边框留高度。
 * - 写成 nil / none 但带 space = s（> 0）的下边（模板样式里常见）：不画线，线宽不算，但组尾那段的末行下方
 *   多占 2s，组有真的上边框时只多 s；紧跟着的是另一组带边框的段时不多。这样的边也参与并组，组内不多占
 *   （y43_pbdr_c / _d：nil / none × sz 0 / 4 / 48 × space 0 / 1 / 4 / 8，单段、三段一组、上边是真线、后接单线下边框段，
 *   宋体 / 仿宋 × 10.5 / 16pt 四组都对得上，残差 ≤ 0.15pt）。上边写 nil / none 不占。
 * 没测：后一组也只有 nil / none 下边时多不多（按不多）；单元格 / 文本框里的边框（按正文处理）、w:bar、带边框的段落自身跨页时续页画不画上边框（不画）。
 */
const SIDES = ["top", "left", "bottom", "right", "between"];
const STYLE_KEY = {
  top: "borderTop",
  left: "borderLeft",
  bottom: "borderBottom",
  right: "borderRight",
  between: "borderBetween",
};
const BOX_SIDES = ["top", "left", "bottom", "right"];
const DEFAULT_SIZE = 2;
/** 取消边框的线型；下边带 space 时仍占高度（见文件头）。 */
const VOID_STYLES = new Set(["nil", "none"]);
/** 组没有真的上边框时，nil / none 下边多占的是它 space 的几倍。 */
const VOID_BOTTOM_FACTOR_OPEN = 2;

const isVoidEdge = (edge) => Boolean(edge && VOID_STYLES.has(edge.style));

/** 线型 → [a, b]：线高 = a × w + b（磅）。 */
const LINE_HEIGHT = {
  double: [3, 0],
  triple: [5, 0],
  wave: [1, 2.25],
  doubleWave: [1, 4.5],
  thinThickSmallGap: [1, 1.5],
  thickThinSmallGap: [1, 1.5],
  thinThickThinSmallGap: [1, 3],
  thinThickMediumGap: [2, 0],
  thickThinMediumGap: [2, 0],
  thinThickThinMediumGap: [3, 0],
  thinThickLargeGap: [1, 2.25],
  thickThinLargeGap: [1, 2.25],
  thinThickThinLargeGap: [2, 3],
};
const THREE_D_LINES = new Set(["threeDEmboss", "threeDEngrave"]);
/** 立体线从这个 sz 起多占的高度由 1.5 磅变成 3 磅。 */
const THREE_D_WIDE_FROM_SIZE = 24;

function lineHeightPt(style, size) {
  if (THREE_D_LINES.has(style)) return size / 8 + (size >= THREE_D_WIDE_FROM_SIZE ? 3 : 1.5);
  const [a, b] = LINE_HEIGHT[style] ?? [1, 0];
  return (a * size) / 8 + b;
}

/** 段落块 → { top, left, bottom, right, between }（样式链合并后的边，没有的边不带）。 */
const borderInfo = new WeakMap();

/**
 * pPr 里写的段落边框，按边摊平成样式层的键（borderTop …），好让样式链逐边覆盖：
 * 没写 = 不带这个键（继承），nil / none = null（取消）。colorOf(edgeXml) 给出边框色（十六进制或 ""）。
 */
export function parseParagraphBorderProps(pPrXml, colorOf) {
  const out = {};
  if (!pPrXml.includes("<w:pBdr")) return out;
  const bordersXml = nodeXml(pPrXml, "pBdr");
  for (const side of SIDES) {
    const edgeXml = emptyNodeXml(bordersXml, side);
    if (!edgeXml) continue;
    const style = attr(edgeXml, "val") || "single";
    if (VOID_STYLES.has(style)) {
      const spacePt = Number(attr(edgeXml, "space")) || 0;
      out[STYLE_KEY[side]] =
        side === "bottom" && spacePt > 0
          ? { style, color: null, sizeEighthPt: Number(attr(edgeXml, "sz")) || 0, spacePt, widthPt: 0 }
          : null;
      continue;
    }
    const size = borderSizeEighthPt(edgeXml, DEFAULT_SIZE);
    out[STYLE_KEY[side]] = {
      style,
      color: colorOf(edgeXml) || null,
      sizeEighthPt: size,
      spacePt: Number(attr(edgeXml, "space")) || 0,
      widthPt: lineHeightPt(style, size),
    };
  }
  return out;
}

/** parseParagraph 登记。layers：样式链各层的 parseParagraphStyle 结果（后层覆盖前层）。 */
export function noteParagraphBorders(block, layers) {
  let edges = null;
  for (const side of SIDES) {
    const key = STYLE_KEY[side];
    let edge;
    for (const layer of layers) {
      if (layer?.[key] !== undefined) edge = layer[key];
    }
    if (edge) (edges ??= {})[side] = edge;
  }
  if (edges) borderInfo.set(block, edges);
}

const sameEdge = (a, b) =>
  (!a && !b) ||
  Boolean(
    a &&
      b &&
      a.style === b.style &&
      a.sizeEighthPt === b.sizeEighthPt &&
      a.spacePt === b.spacePt &&
      a.color === b.color,
  );

/** 边框盒的左右位置：左缘 = left − hanging（字符单位的缩进没法在这里换算，按原值逐项比）。 */
function boxKey(style) {
  const chars = style.leftIndentChars || style.hangingIndentChars;
  const left = chars
    ? `c${style.leftIndentChars || 0}/${style.hangingIndentChars || 0}/${style.leftIndentTwips ?? 0}`
    : String((style.leftIndentTwips ?? 0) - (style.hangingIndentTwips ?? 0));
  return `${left}|${style.rightIndentChars || 0}/${style.rightIndentTwips ?? 0}`;
}

function sameBox(a, b) {
  if (!a || !b) return false;
  return BOX_SIDES.every((side) => sameEdge(a.edges[side], b.edges[side])) && a.box === b.box;
}

/** nil / none 下边在组尾多占的高度（磅）：next 是后一块的边框信息（没有边框时 null）。 */
function voidBottomPadPt(bottom, top, next) {
  if (next) return 0;
  return top ? bottom.spacePt : bottom.spacePt * VOID_BOTTOM_FACTOR_OPEN;
}

/** 一个容器（正文、单元格、文本框）里按文档顺序的块：表格、没有边框的段落都会把组断开。 */
function settleContainer(list) {
  const infos = list.map((block) => {
    const edges = block?.kind === "paragraph" ? borderInfo.get(block) : null;
    return edges ? { edges, box: boxKey(block.style) } : null;
  });
  infos.forEach((info, index) => {
    if (!info) return;
    const { top, left, bottom, right, between } = info.edges;
    const out = {};
    if (left) out.left = left;
    if (right) out.right = right;
    if (!sameBox(infos[index - 1], info)) {
      if (top) out.top = top;
    } else if (top) {
      if (between && top.spacePt > 0) out.padTopPt = top.spacePt;
      out.pageTop = top;
    }
    if (!sameBox(info, infos[index + 1])) {
      if (isVoidEdge(bottom)) {
        const pad = voidBottomPadPt(bottom, top, infos[index + 1]);
        if (pad > 0) out.bottom = { ...bottom, spacePt: pad };
      } else if (bottom) {
        out.bottom = bottom;
      }
    } else if (between) {
      out.bottom = { ...between, spacePt: top?.spacePt ?? 0 };
    }
    if (Object.keys(out).length > 0) list[index].style.borders = out;
  });
}

/** inspect 收尾：blocks 是正文顶层块，原地给带边框的段落写 style.borders（含单元格、文本框里的段落）。 */
export function resolveParagraphBorders(blocks) {
  settleContainer(blocks);
  for (const block of blocks) {
    if (block?.kind === "paragraph") {
      for (const anchor of block.anchors ?? []) resolveParagraphBorders(anchor.blocks ?? []);
    } else if (block?.kind === "table") {
      for (const row of block.rows) {
        for (const cell of row.cells) resolveParagraphBorders(cell.blocks ?? cell.paragraphs ?? []);
      }
    }
  }
}
