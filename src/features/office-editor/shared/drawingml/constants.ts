/** DrawingML 共享换算与 SVG 渲染默认值（跨 DOCX / XLSX / PPTX）。 */

/** OOXML 角度单位：1 度 = 60000。 */
export const DRAWINGML_ANGLE_UNITS = 60000;
/** OOXML 百分比单位：100000 = 100%。 */
export const DRAWINGML_PERCENT_UNITS = 100000;
/** OOXML 渐变 stop 位置单位：100000 = 100%。 */
export const DRAWINGML_GRADIENT_STOP_UNITS = 100000;
/** OOXML 线宽换算：EMU → SVG px 时由调用方乘以当前 scale。 */
export const DRAWINGML_DEFAULT_LINE_WIDTH_EMU = 12700;
/** prstGeom 调整值（a:gd fmla="val N"）单位：100000 = 100%。 */
export const DRAWINGML_SHAPE_ADJ_UNITS = 100000;
/** 圆角矩形缺省 adj（无 a:gd 时按 PowerPoint 默认 16.667%）。 */
export const DRAWINGML_ROUND_RECT_DEFAULT_ADJ = 16667;
/** 圆角占短边比例上限（avLst 理论最大 50%）。 */
export const DRAWINGML_ROUND_RECT_MAX_RATIO = 0.5;
/** 右箭头头部占宽比例。 */
export const DRAWINGML_ARROW_HEAD_RATIO = 0.32;
/** 右箭头上下内缩占高比例。 */
export const DRAWINGML_ARROW_BODY_INSET_RATIO = 0.24;
/** 矩形 callout 尖角占宽比例。 */
export const DRAWINGML_CALLOUT_TIP_RATIO = 0.18;
/** 矩形 callout 尖角左右连接点比例。 */
export const DRAWINGML_CALLOUT_NOTCH_LEFT_RATIO = 0.36;
export const DRAWINGML_CALLOUT_NOTCH_RIGHT_RATIO = 0.5;
/** 矩形 callout 底边主体高度比例。 */
export const DRAWINGML_CALLOUT_BODY_HEIGHT_RATIO = 0.82;
/** 生成 SVG defs id 的稳定前缀。 */
export const DRAWINGML_SVG_ID_PREFIX = "se-dml";
/**
 * OOXML 阴影/模糊半径(blurRad)→SVG feGaussianBlur 标准差(stdDeviation) 换算系数。
 * blurRad 为 CSS/PowerPoint 语义的"模糊半径"，对应高斯标准差约为其一半（与 CSS
 * box-shadow 模糊半径 = 2σ 的规范一致），否则阴影会过度扩散、与 PowerPoint 不一致。
 */
export const DRAWINGML_BLUR_TO_STDDEV = 0.5;
