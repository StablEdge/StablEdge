/**
 * 形状里 CSS 画不了的预设（三角、四向箭头、矩形标注、直线和连接线）→ SVG 路径，供 XlsxObjectViews 用。
 * 矩形、圆角矩形、椭圆仍用 CSS 边框画（shapeBoxStyle）；这里认不出的预设返回 null，调用方照旧按矩形画。
 * 闭合预设复用 office-editor 的 pathForPresetGeometry（默认调整值），左 / 上 / 下箭头由右箭头翻转、旋转得到。
 * 坐标是表格逻辑像素（框 0,0,w,h），缩放由对象层统一做。
 */
import type { XlsxShapeLine } from "../../../generated/commands";
import { pathForPresetGeometry } from "../../office-editor/shared/drawingml/geometry";

export type XlsxShapePath = { d: string; open: boolean; transform?: string };

/** 文件没给线色时连接线用的主题色（闭合形状没给线就不描边）。 */
export const XLSX_SHAPE_FALLBACK_LINE_CLASS = "stroke-fg-secondary";

const preset = (name: string, w: number, h: number) =>
  pathForPresetGeometry({ preset: name, adjustments: {} }, w, h);

export function svgShapePath(name: string, w: number, h: number): XlsxShapePath | null {
  switch (name) {
    case "triangle":
    case "rightArrow":
    case "wedgeRectCallout":
      return { d: preset(name, w, h), open: false };
    case "leftArrow":
      return {
        d: preset("rightArrow", w, h),
        open: false,
        transform: `translate(${w} 0) scale(-1 1)`,
      };
    case "downArrow":
      return {
        d: preset("rightArrow", h, w),
        open: false,
        transform: `translate(${w} 0) rotate(90)`,
      };
    case "upArrow":
      return {
        d: preset("rightArrow", h, w),
        open: false,
        transform: `translate(0 ${h}) rotate(-90)`,
      };
    case "line":
    case "straightConnector1":
      return { d: `M0 0L${w} ${h}`, open: true };
    case "bentConnector2":
      return { d: `M0 0H${w}V${h}`, open: true };
    case "bentConnector3":
      return { d: `M0 0H${w / 2}V${h}H${w}`, open: true };
    case "curvedConnector3":
      return { d: `M0 0C${w / 2} 0 ${w / 2} ${h} ${w} ${h}`, open: true };
    default:
      return null;
  }
}

/** OOXML prstDash → SVG stroke-dasharray（按线宽倍数）。 */
export function dashArray(dash: string | null, width: number): string | undefined {
  if (!dash || dash === "solid") return undefined;
  if (dash === "dot" || dash === "sysDot") return `${width} ${width * 2}`;
  if (dash.startsWith("lgDash")) return `${width * 8} ${width * 3}`;
  return `${width * 4} ${width * 2}`; // dash / sysDash / dashDot… 都按短划线
}

export type XlsxSvgStroke = {
  stroke?: string;
  className?: string;
  strokeWidth?: number;
  strokeDasharray?: string;
};

/** 线条属性：文件的色、宽、虚线；没给线时连接线用主题色细线，闭合形状不描边。 */
export function svgStroke(line: XlsxShapeLine | null, open: boolean): XlsxSvgStroke {
  if (!line) {
    return open
      ? { className: XLSX_SHAPE_FALLBACK_LINE_CLASS, strokeWidth: 1 }
      : { stroke: "none" };
  }
  const width = Math.max(line.widthPx, 0.5);
  return {
    ...(line.color ? { stroke: line.color } : { className: XLSX_SHAPE_FALLBACK_LINE_CLASS }),
    strokeWidth: width,
    strokeDasharray: dashArray(line.dash, width),
  };
}
