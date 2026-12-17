/**
 * Slide shape tree → 有序渲染项（纯函数，无 React）。
 *
 * 把 model 的 graphics / images / text shapes 统一成一个带布局盒（CSS px）的
 * 有序列表，React 层只消费结果、不再各自 map 与算几何。列表由底到顶：解析出来的模型
 * 每个对象都带文档顺序（`order`），按文件里的叠放顺序排；手工构造的模型不带时退回按类型
 * 分层（图形在底、图片其上、表格和图表再上、文本在顶）。怎么把这个列表画成互相遮挡的
 * 若干层，见 `pptxPaintLayers`。
 *
 * 后续预留 connector / group / table / chart：新增类型只需扩展 PptxRenderItem
 * 与分派分支，React 渲染层无需改动。
 */
import {
  DEFAULT_RUN_SIZE_HPT,
  EMU_PER_POINT,
  FALLBACK_LINE_HEIGHT_RATIO,
  FALLBACK_SHAPE_GAP_RATIO,
  FALLBACK_SHAPE_INSET_RATIO,
  FALLBACK_SHAPE_TOP_RATIO,
  HPT_PER_POINT,
} from "../constants";
import type { PptxGraphicShape } from "../model/pptxGraphicShapes";
import type { PptxImageShape } from "../model/pptxMedia";
import type { PptxSlide, PptxTextShape } from "../model/pptxModel";
import type { PptxTableShape } from "../model/pptxTable";
import type { PptxChartShape } from "../model/pptxChart";

export interface ShapeBox {
  leftPx: number;
  topPx: number;
  widthPx: number;
  heightPx: number;
}

export type PptxRenderItem =
  | { kind: "graphic"; key: string; shape: PptxGraphicShape; box: ShapeBox }
  | { kind: "image"; key: string; image: PptxImageShape; box: ShapeBox }
  | { kind: "table"; key: string; table: PptxTableShape; box: ShapeBox }
  | { kind: "chart"; key: string; chart: PptxChartShape; box: ShapeBox }
  | { kind: "text"; key: string; shape: PptxTextShape; box: ShapeBox };

function geometryBox(
  xEmu: number | null,
  yEmu: number | null,
  cxEmu: number | null,
  cyEmu: number | null,
  scale: number,
): ShapeBox | null {
  if (xEmu === null || yEmu === null || cxEmu === null || cyEmu === null) return null;
  return {
    leftPx: xEmu * scale,
    topPx: yEmu * scale,
    widthPx: cxEmu * scale,
    heightPx: cyEmu * scale,
  };
}

function fallbackFontPx(scale: number): number {
  return (DEFAULT_RUN_SIZE_HPT / HPT_PER_POINT) * scale * EMU_PER_POINT;
}

/**
 * 文本框布局：有几何用真实几何；无几何（占位符未解析出位置）按画布比例竖排堆叠。
 * 按下标对齐返回：同页 shape id 可能重复（见 {@link withUniqueKeys}），不能按 id 建表。
 */
function layoutTextShapes(
  shapes: PptxTextShape[],
  scale: number,
  canvasWidth: number,
  canvasHeight: number,
): ShapeBox[] {
  const boxes: ShapeBox[] = [];
  const insetX = canvasWidth * FALLBACK_SHAPE_INSET_RATIO;
  let fallbackTop = canvasHeight * FALLBACK_SHAPE_TOP_RATIO;
  const fallbackGap = canvasHeight * FALLBACK_SHAPE_GAP_RATIO;

  for (const shape of shapes) {
    const geom = geometryBox(shape.xEmu, shape.yEmu, shape.cxEmu, shape.cyEmu, scale);
    if (geom) {
      boxes.push(geom);
      continue;
    }
    const lineHeight = fallbackFontPx(scale) * FALLBACK_LINE_HEIGHT_RATIO;
    const heightPx = Math.max(lineHeight * shape.paragraphs.length, lineHeight);
    boxes.push({
      leftPx: insetX,
      topPx: fallbackTop,
      widthPx: canvasWidth - insetX * 2,
      heightPx,
    });
    fallbackTop += heightPx + fallbackGap;
  }
  return boxes;
}

/**
 * AI 用脚本复制形状 / 整页时常原样保留 `p:cNvPr/@id`，同页出现重复 id（PowerPoint / WPS
 * 默默容忍）。渲染项 key 既是 React key，又是 SVG 渐变 / 滤镜 / 裁剪 defs 的 id 来源：撞 key
 * 会让重渲染时旧节点残留、形状引用到别人的 defs，预览里凭空多出或错位元素。重复者按出现顺序加序号。
 */
function withUniqueKeys(items: PptxRenderItem[]): PptxRenderItem[] {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const count = seen.get(item.key) ?? 0;
    seen.set(item.key, count + 1);
    return count === 0 ? item : { ...item, key: `${item.key}-dup${count}` };
  });
}

/** 渲染项对应对象的文档顺序；手工构造的模型可能没有。 */
export function renderItemOrder(item: PptxRenderItem): number | undefined {
  switch (item.kind) {
    case "image":
      return item.image.order;
    case "table":
      return item.table.order;
    case "chart":
      return item.chart.order;
    default:
      return item.shape.order;
  }
}

/** 是否每一项都带文档顺序（即列表能按文件里的叠放顺序排）。 */
export function hasTreeOrder(items: PptxRenderItem[]): boolean {
  return items.every((item) => renderItemOrder(item) !== undefined);
}

/** 按文档顺序由底到顶排；有一项不带顺序就原样返回（保持按类型分层）。 */
function inTreeOrder(items: PptxRenderItem[]): PptxRenderItem[] {
  if (!hasTreeOrder(items)) return items;
  return [...items].sort((a, b) => (renderItemOrder(a) ?? 0) - (renderItemOrder(b) ?? 0));
}

/**
 * 产出一张幻灯片的有序渲染项（由底到顶）；丢弃没有可用布局盒的对象（无几何的图形/图片）。
 */
export function buildSlideRenderItems(
  slide: PptxSlide,
  scale: number,
  canvasWidth: number,
  canvasHeight: number,
): PptxRenderItem[] {
  const items: PptxRenderItem[] = [];

  for (const shape of slide.graphics) {
    const box = geometryBox(shape.xEmu, shape.yEmu, shape.cxEmu, shape.cyEmu, scale);
    if (box) items.push({ kind: "graphic", key: `g-${shape.shapeId}`, shape, box });
  }

  for (const image of slide.images) {
    const box = geometryBox(image.xEmu, image.yEmu, image.cxEmu, image.cyEmu, scale);
    if (box) items.push({ kind: "image", key: `i-${image.imageId}`, image, box });
  }

  // 下面的先后是「没有文档顺序时」的分层：表格夹在图片之上、文本框之下。
  for (const table of slide.tables) {
    const box = geometryBox(table.xEmu, table.yEmu, table.cxEmu, table.cyEmu, scale);
    if (box) items.push({ kind: "table", key: `tbl-${table.shapeId}`, table, box });
  }

  // 图表与表格同层（图片之上、文本之下），自带标签/图例作为整体绘制。
  for (const chart of slide.charts) {
    const box = geometryBox(chart.xEmu, chart.yEmu, chart.cxEmu, chart.cyEmu, scale);
    if (box) items.push({ kind: "chart", key: `cht-${chart.shapeId}`, chart, box });
  }

  const textBoxes = layoutTextShapes(slide.shapes, scale, canvasWidth, canvasHeight);
  slide.shapes.forEach((shape, index) => {
    items.push({ kind: "text", key: `t-${shape.shapeId}`, shape, box: textBoxes[index] });
  });

  // 先取唯一 key 再排序：重复 id 的序号按类型内的出现顺序编，排序不影响 key。
  return inTreeOrder(withUniqueKeys(items));
}
