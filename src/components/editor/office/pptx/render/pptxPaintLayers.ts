/**
 * 把由底到顶的渲染项分成若干「绘制层」（纯函数，无 React）。
 *
 * 一页幻灯片用两种东西画：图形、图片、带底色文本框的底进 SVG；表格、图表、文本框里的字
 * 是 HTML。每一层先画本层的 SVG、再画本层的 HTML，层与层按顺序叠。所有对象都能放进一层时
 * 只有一层；只有「后面的对象要盖住前面对象的 HTML 内容」时才往上加一层，例如文字上面压了
 * 一张图片。互不重叠的对象谁先谁后看不出区别，留在同一层，避免无谓地拆出很多 SVG。
 *
 * 重叠按布局盒算，旋转过的对象取旋转后的外接矩形；阴影等伸出布局盒的效果不计。
 */
import type { PptxTextShape } from "../model/pptxModel";
import { hasTreeOrder, type PptxRenderItem, type ShapeBox } from "./pptxShapeTreeRenderer";

/** 文本框有没有要画进 SVG 的底（填充、边线或效果）。 */
export function textShapeHasBackground(shape: PptxTextShape): boolean {
  return (
    shape.fillColor !== null ||
    shape.fillHex !== null ||
    shape.gradient !== null ||
    shape.line?.color != null ||
    shape.effects !== null ||
    shape.groupEffects !== null
  );
}

/** 这一项有没有画进 SVG 的部分。 */
function paintsSvg(item: PptxRenderItem): boolean {
  if (item.kind === "graphic" || item.kind === "image") return true;
  return item.kind === "text" && textShapeHasBackground(item.shape);
}

/**
 * 这一项的 HTML 部分在同一层里的先后：同层内先画全部表格、再画全部图表、最后画文本框，
 * 数字小的先画。没有 HTML 部分的返回 null。
 */
function htmlRank(item: PptxRenderItem): number | null {
  if (item.kind === "table") return 0;
  if (item.kind === "chart") return 1;
  if (item.kind === "text") return 2;
  return null;
}

/** 这一项的旋转角度（度，顺时针）；表格和图表不旋转。 */
export function rotationDegOf(item: PptxRenderItem): number {
  if (item.kind === "image") return item.image.transform.rotationDeg;
  if (item.kind === "graphic" || item.kind === "text") return item.shape.transform.rotationDeg;
  return 0;
}

/** 这一项在画布上占的范围：没旋转就是布局盒，旋转过取旋转后的外接矩形。 */
export function paintBounds(item: PptxRenderItem): ShapeBox {
  const { box } = item;
  const deg = rotationDegOf(item);
  if (deg % 180 === 0) return box;
  const rad = (deg * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  const widthPx = box.widthPx * cos + box.heightPx * sin;
  const heightPx = box.widthPx * sin + box.heightPx * cos;
  return {
    leftPx: box.leftPx + (box.widthPx - widthPx) / 2,
    topPx: box.topPx + (box.heightPx - heightPx) / 2,
    widthPx,
    heightPx,
  };
}

function overlaps(a: ShapeBox, b: ShapeBox): boolean {
  return (
    a.leftPx < b.leftPx + b.widthPx &&
    b.leftPx < a.leftPx + a.widthPx &&
    a.topPx < b.topPx + b.heightPx &&
    b.topPx < a.topPx + a.heightPx
  );
}

/**
 * 分层。`items` 须由底到顶（`buildSlideRenderItems` 的结果）。返回的每一层仍由底到顶，
 * 所有层接起来就是原列表里的全部项。
 *
 * 对每一项，看排在它前面、和它重叠的项：
 * - 它有 SVG 部分、前面那项有 HTML 部分：它得比那一项高一层，才能盖住那些字。
 * - 它只有 HTML、但同层里会比前面那项先画（例如表格压在文本框上面）：同样高一层。
 * - 其他情况和前面那项同层即可：同一层的 SVG 内、同一类 HTML 内都按列表顺序画。
 *
 * 不带文档顺序的列表（手工构造的模型）是按类型分层排的，本来就是「SVG 全在下、文字全在上」，
 * 整个放进一层。
 */
export function buildPaintLayers(items: PptxRenderItem[]): PptxRenderItem[][] {
  if (items.length === 0 || !hasTreeOrder(items)) return [items];
  const bounds = items.map(paintBounds);
  const layerOf: number[] = [];
  items.forEach((item, i) => {
    const svg = paintsSvg(item);
    const rank = htmlRank(item);
    let layer = 0;
    for (let j = 0; j < i; j += 1) {
      if (!overlaps(bounds[i], bounds[j])) continue;
      const belowRank = htmlRank(items[j]);
      const mustRise = belowRank !== null && (svg || (rank !== null && rank < belowRank));
      layer = Math.max(layer, layerOf[j] + (mustRise ? 1 : 0));
    }
    layerOf.push(layer);
  });
  const layers: PptxRenderItem[][] = [];
  items.forEach((item, i) => {
    (layers[layerOf[i]] ??= []).push(item);
  });
  return layers;
}
