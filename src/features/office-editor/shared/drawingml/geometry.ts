import {
  DRAWINGML_ARROW_HEAD_RATIO,
  DRAWINGML_ARROW_BODY_INSET_RATIO,
  DRAWINGML_CALLOUT_BODY_HEIGHT_RATIO,
  DRAWINGML_CALLOUT_NOTCH_LEFT_RATIO,
  DRAWINGML_CALLOUT_NOTCH_RIGHT_RATIO,
  DRAWINGML_CALLOUT_TIP_RATIO,
  DRAWINGML_ROUND_RECT_DEFAULT_ADJ,
  DRAWINGML_ROUND_RECT_MAX_RATIO,
  DRAWINGML_SHAPE_ADJ_UNITS,
} from "./constants";
import type { PresetGeometry } from "./types";

function rectPath(width: number, height: number): string {
  return `M0 0H${width}V${height}H0Z`;
}

/** 圆角矩形半径取 OOXML adj 调整值（短边的 adj/100000），缺省按 PowerPoint 16.667%。 */
function roundRectRadius(geometry: PresetGeometry | null, width: number, height: number): number {
  const adj = geometry?.adjustments.adj ?? DRAWINGML_ROUND_RECT_DEFAULT_ADJ;
  const ratio = Math.max(
    0,
    Math.min(DRAWINGML_ROUND_RECT_MAX_RATIO, adj / DRAWINGML_SHAPE_ADJ_UNITS),
  );
  return Math.min(width, height) * ratio;
}

function roundRectPath(geometry: PresetGeometry | null, width: number, height: number): string {
  const r = roundRectRadius(geometry, width, height);
  if (r <= 0) return rectPath(width, height);
  return `M${r} 0H${width - r}Q${width} 0 ${width} ${r}V${height - r}Q${width} ${height} ${
    width - r
  } ${height}H${r}Q0 ${height} 0 ${height - r}V${r}Q0 0 ${r} 0Z`;
}

function ellipsePath(width: number, height: number): string {
  const rx = width / 2;
  const ry = height / 2;
  return `M${rx} 0A${rx} ${ry} 0 1 1 ${rx} ${height}A${rx} ${ry} 0 1 1 ${rx} 0Z`;
}

function trianglePath(width: number, height: number): string {
  return `M${width / 2} 0L${width} ${height}H0Z`;
}

function rightArrowPath(width: number, height: number): string {
  const headStart = width * (1 - DRAWINGML_ARROW_HEAD_RATIO);
  const mid = height / 2;
  const inset = height * DRAWINGML_ARROW_BODY_INSET_RATIO;
  return `M0 ${inset}H${headStart}V0L${width} ${mid}L${headStart} ${height}V${height - inset}H0Z`;
}

function wedgeRectCalloutPath(width: number, height: number): string {
  const tipX = width * DRAWINGML_CALLOUT_TIP_RATIO;
  const tipY = height;
  const bodyY = height * DRAWINGML_CALLOUT_BODY_HEIGHT_RATIO;
  const notchLeft = width * DRAWINGML_CALLOUT_NOTCH_LEFT_RATIO;
  const notchRight = width * DRAWINGML_CALLOUT_NOTCH_RIGHT_RATIO;
  return `M0 0H${width}V${bodyY}H${notchRight}L${tipX} ${tipY}L${notchLeft} ${bodyY}H0Z`;
}

export function pathForPresetGeometry(
  geometry: PresetGeometry | null,
  width: number,
  height: number,
): string {
  switch (geometry?.preset) {
    case "roundRect":
      return roundRectPath(geometry, width, height);
    case "ellipse":
      return ellipsePath(width, height);
    case "triangle":
      return trianglePath(width, height);
    case "rightArrow":
      return rightArrowPath(width, height);
    case "wedgeRectCallout":
      return wedgeRectCalloutPath(width, height);
    default:
      return rectPath(width, height);
  }
}
