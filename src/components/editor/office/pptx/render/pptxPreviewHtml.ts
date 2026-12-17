/**
 * PptxModel + slide → 自包含 preview HTML 片段（纯函数，无 React 运行时）。
 *
 * 复用 buildSlideRenderItems / renderParagraph 的布局与样式计算（DRY：核心规则
 * 只在一处），这里只负责把渲染项序列化为绝对定位的 HTML。仅本地数据（图片为
 * 已内联的 base64 data URL），不引入远程资源；可用于缩略图与未来原生截图。
 */
import type { CSSProperties } from "react";
import {
  buildSvgShapeDocument,
  type SvgShapeInput,
} from "../../../../../features/office-editor/shared/drawingml/svgShapeModel";
import { svgDocumentMarkup } from "../../../../../features/office-editor/shared/drawingml/svgMarkup";
import { DEFAULT_TEXT_HEX, PPTX_ANCHOR, type PptxAnchor } from "../constants";
import type { PptxModel } from "../model/pptxModel";
import { buildSlideRenderItems, type PptxRenderItem, type ShapeBox } from "./pptxShapeTreeRenderer";
import { buildPaintLayers } from "./pptxPaintLayers";
import { renderParagraph, type RenderedParagraph } from "./pptxTextRenderer";
import { cellBoxStyle, layoutTableCells } from "./pptxTableLayout";
import { buildChartLayout, chartNaturalSize, type ChartDrawOp } from "./pptxChartLayout";
import { backgroundSvgInput } from "./pptxBackground";
import { escapeAttr, escapeHtml, styleToCss } from "./pptxPreviewCss";

export interface SlidePreview {
  html: string;
  widthPx: number;
  heightPx: number;
}

const CSS_JUSTIFY: Record<PptxAnchor, "flex-start" | "center" | "flex-end"> = {
  [PPTX_ANCHOR.TOP]: "flex-start",
  [PPTX_ANCHOR.CENTER]: "center",
  [PPTX_ANCHOR.BOTTOM]: "flex-end",
};

function boxStyle(box: ShapeBox): CSSProperties {
  return {
    position: "absolute",
    left: box.leftPx,
    top: box.topPx,
    width: box.widthPx,
    height: box.heightPx,
  };
}

function runsHtml(rendered: RenderedParagraph): string {
  return rendered.runs
    .map(
      (run) => `<span style="${escapeAttr(styleToCss(run.style))}">${escapeHtml(run.text)}</span>`,
    )
    .join("");
}

function paragraphHtml(rendered: RenderedParagraph): string {
  const text = `<div style="${escapeAttr(styleToCss(rendered.textStyle))}">${runsHtml(rendered)}</div>`;
  if (!rendered.bullet) return text;
  const bulletStyle = styleToCss({
    color: rendered.bullet.color,
    fontSize: rendered.bullet.fontSizePx,
  });
  const wrapper = rendered.bulletWrapperStyle ? styleToCss(rendered.bulletWrapperStyle) : "";
  return `<div style="${escapeAttr(wrapper)}"><span style="${escapeAttr(bulletStyle)}">${escapeHtml(
    rendered.bullet.char,
  )}</span>${text}</div>`;
}

function svgInputs(items: PptxRenderItem[]): SvgShapeInput[] {
  const out: SvgShapeInput[] = [];
  for (const item of items) {
    if (item.kind === "graphic") {
      out.push({
        kind: "graphic",
        key: item.key,
        box: item.box,
        fillColor: item.shape.fillColor,
        fillHex: item.shape.fillHex,
        gradient: item.shape.gradient,
        line: item.shape.line,
        effects: item.shape.effects,
        geometry: item.shape.geometry,
        transform: item.shape.transform,
      });
    }
    if (item.kind === "image") {
      out.push({
        kind: "image",
        key: item.key,
        box: item.box,
        dataUrl: item.image.dataUrl,
        name: item.image.name,
        effects: item.image.effects,
        srcRect: item.image.srcRect,
        transform: item.image.transform,
      });
    }
    if (item.kind === "text") {
      const shape = item.shape;
      const hasVisibleBackground =
        shape.fillColor !== null ||
        shape.fillHex !== null ||
        shape.gradient !== null ||
        shape.line?.color != null ||
        shape.effects !== null;
      if (!hasVisibleBackground) continue;
      out.push({
        kind: "graphic",
        key: `${item.key}-bg`,
        box: item.box,
        fillColor: shape.fillColor,
        fillHex: shape.fillHex,
        gradient: shape.gradient,
        line: shape.line,
        effects: shape.effects,
        geometry: shape.geometry,
        transform: shape.transform,
      });
    }
  }
  return out;
}

function tableHtml(
  item: Extract<PptxRenderItem, { kind: "table" }>,
  scale: number,
  defaultColor: string,
): string {
  const frame = styleToCss(boxStyle(item.box));
  const cells = layoutTableCells(item.table)
    .map((layout) => {
      const cellStyle = styleToCss(cellBoxStyle(layout, scale));
      const paragraphs = layout.cell.paragraphs
        .map((p, index) =>
          paragraphHtml(renderParagraph(p, { scale, defaultColor, isFirst: index === 0 })),
        )
        .join("");
      return `<div style="${escapeAttr(cellStyle)}">${paragraphs}</div>`;
    })
    .join("");
  return `<div style="${escapeAttr(frame)}">${cells}</div>`;
}

function chartOpSvg(op: ChartDrawOp): string {
  switch (op.kind) {
    case "path":
      return `<path d="${escapeAttr(op.d)}" fill="${escapeAttr(op.fill)}"/>`;
    case "circle":
      return `<circle cx="${op.cx}" cy="${op.cy}" r="${op.r}" fill="${escapeAttr(op.fill)}"/>`;
    case "rect":
      return `<rect x="${op.x}" y="${op.y}" width="${op.w}" height="${op.h}" fill="${escapeAttr(
        op.fill,
      )}"/>`;
    case "line":
      return `<line x1="${op.x1}" y1="${op.y1}" x2="${op.x2}" y2="${op.y2}" stroke="${escapeAttr(
        op.stroke,
      )}" stroke-width="1"/>`;
    case "text":
      return `<text x="${op.x}" y="${op.y}" font-size="${op.size}" fill="${escapeAttr(
        op.fill,
      )}" text-anchor="${op.anchor}">${escapeHtml(op.text)}</text>`;
    default:
      return "";
  }
}

function chartHtml(item: Extract<PptxRenderItem, { kind: "chart" }>, scale: number): string {
  const frame = styleToCss(boxStyle(item.box));
  const { natW, natH } = chartNaturalSize(item.box.widthPx, item.box.heightPx, scale);
  const { ops } = buildChartLayout(item.chart, natW, natH);
  const svg = `<svg width="${item.box.widthPx}" height="${item.box.heightPx}" viewBox="0 0 ${natW} ${natH}" xmlns="http://www.w3.org/2000/svg">${ops
    .map(chartOpSvg)
    .join("")}</svg>`;
  return `<div style="${escapeAttr(frame)}">${svg}</div>`;
}

function itemHtml(item: PptxRenderItem, scale: number, defaultColor: string): string {
  if (item.kind === "table") return tableHtml(item, scale, defaultColor);
  if (item.kind === "chart") return chartHtml(item, scale);
  if (item.kind !== "text") return "";
  const style = styleToCss({
    ...boxStyle(item.box),
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
    paddingLeft: item.shape.textInsets.leftEmu * scale,
    paddingRight: item.shape.textInsets.rightEmu * scale,
    paddingTop: item.shape.textInsets.topEmu * scale,
    paddingBottom: item.shape.textInsets.bottomEmu * scale,
    justifyContent: CSS_JUSTIFY[item.shape.anchor],
    backgroundColor: "transparent",
  });
  const autofit = item.shape.autofit;
  const paragraphs = item.shape.paragraphs
    .map((p, index) =>
      paragraphHtml(
        renderParagraph(p, {
          scale,
          defaultColor,
          isFirst: index === 0,
          fontScale: autofit?.fontScale ?? 1,
          lineSpaceReduction: autofit?.lineSpaceReduction ?? 0,
          wrap: item.shape.wrap,
        }),
      ),
    )
    .join("");
  return `<div style="${escapeAttr(style)}">${paragraphs}</div>`;
}

/** 渲染指定幻灯片为自包含 preview HTML（基准宽度 widthPx，高度按真实比例推导）。 */
export function renderSlidePreviewHtml(
  model: PptxModel,
  slideIndex: number,
  widthPx: number,
  idScope?: string,
): SlidePreview | null {
  const slide = model.slides[slideIndex];
  if (!slide) return null;
  const scale = widthPx / model.slideWidthEmu;
  const heightPx = model.slideHeightEmu * scale;
  const defaultColor = model.theme.colors.dk1 ?? DEFAULT_TEXT_HEX;
  const items = buildSlideRenderItems(slide, scale, widthPx, heightPx);
  const bgInput = backgroundSvgInput(slide.background, widthPx, heightPx);
  // 每个绘制层先一段 SVG、再接本层的 HTML；都是绝对定位，后写的盖住先写的。背景只进最底层。
  const html = buildPaintLayers(items)
    .map((layer, layerIndex) => {
      const inputs = svgInputs(layer);
      const svg = svgDocumentMarkup(
        buildSvgShapeDocument(
          layerIndex === 0 && bgInput ? [bgInput, ...inputs] : inputs,
          widthPx,
          heightPx,
          scale,
          // 各层的 defs id 不能撞：最底层沿用原来的作用域，往上的层带层号。
          layerIndex === 0 ? idScope : `${idScope ?? "slide"}-layer${layerIndex}`,
        ),
      );
      return `${svg}${layer.map((item) => itemHtml(item, scale, defaultColor)).join("")}`;
    })
    .join("");
  return { html, widthPx, heightPx };
}
