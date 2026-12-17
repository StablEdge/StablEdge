/**
 * PPTX → 可编辑模型（run 级，纯解析，无 React）。
 *
 * 用浏览器原生 `DOMParser` 解析 OOXML：幻灯片尺寸 + 每张幻灯片的文本框
 * （几何 / 填充 / 垂直锚定 / 段落对齐与项目符号 / run 级字体·字号·粗斜下·颜色）。
 * 颜色与字体经 theme（clrScheme / fontScheme）解析，避免主题引用导致渲染失真。
 *
 * 纪律：只读结构、产出结构化模型；写回见后续 serialize 切片。
 */
import JSZip from "jszip";
import type {
  ColorRGBA,
  DrawingTransform,
  EffectList,
  GradientFill,
  LineStyle,
  PresetGeometry,
} from "../../../../../features/office-editor/shared/drawingml/types";
import {
  DEFAULT_SLIDE_HEIGHT_EMU,
  DEFAULT_SLIDE_WIDTH_EMU,
  PPTX_ANCHOR,
  type PptxAnchor,
} from "../constants";
import { colorFromContainer, parseTheme, type PptxTheme } from "./pptxTheme";
import {
  parseGraphicShapes,
  parsePresetGeometry,
  parseTransform,
  type PptxGraphicShape,
} from "./pptxGraphicShapes";
import { parsePptxImages, type PptxImageShape } from "./pptxMedia";
import {
  applyGroupTransform,
  resolveGroupEffect,
  resolveGroupTransform,
} from "./pptxGroupTransform";
import { treeOrderOf, type PptxTreeOrdered } from "./pptxXmlTree";
import { buildPlaceholderResolver, type PlaceholderResolver } from "./pptxLayout";
import {
  colorStyleFromContainer,
  directChildByTag,
  firstByTag,
  intAttr,
  parseEffectList,
  parseGradientFill,
  parseBodyAutofit,
  parseBodyWrap,
  parseLineStyle,
  parseShadow,
  parseTextInsets,
  parseThemeEffectStyles,
  resolveEffectRef,
  type PptxBodyAutofit,
  type PptxShadow,
  type PptxTextInsets,
  type PptxTextWrap,
} from "./pptxOoxmlStyle";
import { resolveStyleFill } from "./pptxThemeFill";
import { parseParagraph, type InheritFor, type PptxParagraph } from "./pptxParagraph";
import { parseTables, type PptxTableShape } from "./pptxTable.ts";
import { parseCharts, type PptxChartShape } from "./pptxChart";
import { dataUrlToArrayBuffer, parseSlideSize, sortSlideNames } from "./pptxZip";
import { parsePptxComments } from "../comments/pptxCommentsParse";
import { EMPTY_PPTX_COMMENTS, type PptxComments } from "../comments/pptxCommentTypes";

export type { PptxParagraph, PptxRun, PptxRunStyle } from "./pptxParagraph";
export { parseParagraph } from "./pptxParagraph";
export type { PptxTableCell, PptxTableShape } from "./pptxTable.ts";
export type { PptxChartShape, PptxChartSeries, PptxChartPoint } from "./pptxChart";

const PRESENTATION_PART = "ppt/presentation.xml";
const THEME_PART = "ppt/theme/theme1.xml";

export interface PptxTextShape extends PptxTreeOrdered {
  shapeId: string;
  name: string;
  xEmu: number | null;
  yEmu: number | null;
  cxEmu: number | null;
  cyEmu: number | null;
  anchor: PptxAnchor;
  fillHex: string | null;
  fillColor: ColorRGBA | null;
  gradient: GradientFill | null;
  line: LineStyle | null;
  geometry: PresetGeometry | null;
  transform: DrawingTransform;
  shadow: PptxShadow | null;
  effects: EffectList | null;
  /** 所属组合（带组阴影）的稳定标识；用于 SVG 层合并轮廓投影。无则 null。 */
  groupKey: string | null;
  /** 组级效果（组阴影）；本体不各自投影，交由合并轮廓渲染。 */
  groupEffects: EffectList | null;
  textInsets: PptxTextInsets;
  /** a:bodyPr/@wrap：square=自动换行，none=不换行。 */
  wrap: PptxTextWrap;
  /** a:bodyPr/a:normAutofit 缩放；无则为 null。 */
  autofit: PptxBodyAutofit | null;
  paragraphs: PptxParagraph[];
}

/** 幻灯片级背景填充（p:cSld/p:bg/p:bgPr）：solid 或 gradient，二者皆可为空。 */
export interface PptxSlideBackground {
  color: ColorRGBA | null;
  gradient: GradientFill | null;
}

export interface PptxSlide {
  index: number;
  partName: string;
  graphics: PptxGraphicShape[];
  shapes: PptxTextShape[];
  images: PptxImageShape[];
  tables: PptxTableShape[];
  charts: PptxChartShape[];
  /** 幻灯片背景填充；无 p:bgPr（或仅 bgRef 主题引用）时为 null。 */
  background: PptxSlideBackground | null;
}

export interface PptxModel {
  slideWidthEmu: number;
  slideHeightEmu: number;
  slides: PptxSlide[];
  theme: PptxTheme;
  /** 批注（只读，立即写入后按磁盘重新解析）；不参与 ChangeSet。手工构造的模型可以不带。 */
  comments?: PptxComments;
}

function parseXml(xml: string): Document {
  return new DOMParser().parseFromString(xml, "application/xml");
}

function normalizeAnchor(raw: string | null): PptxAnchor {
  return raw === PPTX_ANCHOR.CENTER || raw === PPTX_ANCHOR.BOTTOM ? raw : PPTX_ANCHOR.TOP;
}

function parseShape(
  sp: Element,
  ordinal: number,
  theme: PptxTheme,
  resolver: PlaceholderResolver,
): PptxTextShape | null {
  const txBody = firstByTag(sp, "p:txBody");
  if (!txBody) return null;

  const cNvPr = firstByTag(sp, "p:cNvPr");
  const shapeId = cNvPr?.getAttribute("id") ?? `sp${ordinal}`;

  const ph = firstByTag(sp, "p:ph");
  const phType = ph?.getAttribute("type") ?? null;
  const phIdx = ph?.getAttribute("idx") ?? null;
  const inheritFor: InheritFor = (level) => (ph ? resolver.styleFor(phType, phIdx, level) : null);

  const spPr = firstByTag(sp, "p:spPr");
  const style = firstByTag(sp, "p:style");
  const off = spPr ? firstByTag(spPr, "a:off") : null;
  const ext = spPr ? firstByTag(spPr, "a:ext") : null;
  const fillContainer = directChildByTag(spPr, "a:solidFill");
  const gradientContainer = directChildByTag(spPr, "a:gradFill");
  // 无内联 solid/grad/noFill 时，回退到 p:style/a:fillRef 引用的主题填充（含渐变）。
  const hasInlineFill =
    !!fillContainer || !!gradientContainer || !!directChildByTag(spPr, "a:noFill");
  const styleFill = hasInlineFill
    ? { color: null, gradient: null }
    : resolveStyleFill(style, theme);
  const inlineFillColor = colorStyleFromContainer(fillContainer, theme);
  const inlineGradient = parseGradientFill(gradientContainer, theme);
  const line = spPr ? firstByTag(spPr, "a:ln") : null;
  const effectList = spPr ? firstByTag(spPr, "a:effectLst") : null;
  // 显式 a:effectLst（哪怕为空）即直接格式，覆盖 p:style/a:effectRef 的主题效果；
  // 仅当形状完全没有 effectLst 时才回落到 effectRef，避免空 effectLst 被误判而到处上阴影。
  // 组阴影不并入本体 effects，单独走 groupEffects，由 SVG 层合并轮廓投一层（消除重叠接缝）。
  const effects = effectList ? parseEffectList(effectList, theme) : resolveEffectRef(style, theme);
  const groupEffect = resolveGroupEffect(sp);
  const groupEffects = groupEffect ? parseEffectList(groupEffect.effectList, theme) : null;
  const bodyPr = firstByTag(txBody, "a:bodyPr");

  const ownX = intAttr(off, "x");
  const geom = ownX === null && ph ? resolver.geometryFor(phType, phIdx) : null;
  // 组内文本框：把自身 off/ext 经祖先组变换映射到幻灯片坐标（占位符几何回退不受影响）。
  const box = applyGroupTransform(
    resolveGroupTransform(sp),
    ownX,
    intAttr(off, "y"),
    intAttr(ext, "cx"),
    intAttr(ext, "cy"),
  );

  const paragraphs: PptxParagraph[] = [];
  const pNodes = txBody.getElementsByTagName("a:p");
  for (let i = 0; i < pNodes.length; i += 1) {
    const p = pNodes.item(i);
    if (p) paragraphs.push(parseParagraph(p, `${shapeId}-p${i}`, theme, style, inheritFor));
  }
  if (paragraphs.length === 0) return null;

  return {
    shapeId,
    name: cNvPr?.getAttribute("name") ?? "",
    xEmu: box.x ?? geom?.x ?? null,
    yEmu: box.y ?? geom?.y ?? null,
    cxEmu: box.cx ?? geom?.cx ?? null,
    cyEmu: box.cy ?? geom?.cy ?? null,
    anchor: normalizeAnchor(bodyPr?.getAttribute("anchor") ?? null),
    fillHex: colorFromContainer(fillContainer, theme) ?? styleFill.color?.hex ?? null,
    fillColor: inlineFillColor ?? styleFill.color,
    gradient: inlineGradient ?? styleFill.gradient,
    line: parseLineStyle(line, theme),
    geometry: parsePresetGeometry(spPr),
    transform: parseTransform(spPr),
    shadow: parseShadow(effectList, theme),
    effects,
    groupKey: groupEffects ? groupEffect!.groupKey : null,
    groupEffects,
    textInsets: parseTextInsets(bodyPr),
    wrap: parseBodyWrap(bodyPr),
    autofit: parseBodyAutofit(bodyPr),
    paragraphs,
  };
}

/**
 * 解析幻灯片级背景填充：p:cSld/p:bg/p:bgPr 的 solidFill / gradFill。
 * 仅含 p:bgRef（主题 bgFillStyleLst 引用）时返回 null（暂不解析主题背景，留待后续）。
 */
export function parseSlideBackground(doc: Document, theme: PptxTheme): PptxSlideBackground | null {
  const bg = doc.getElementsByTagName("p:bg").item(0);
  if (!bg) return null;
  const bgPr = directChildByTag(bg, "p:bgPr");
  if (!bgPr) return null;
  const color = colorStyleFromContainer(directChildByTag(bgPr, "a:solidFill"), theme);
  const gradient = parseGradientFill(directChildByTag(bgPr, "a:gradFill"), theme);
  if (!color && !gradient) return null;
  return { color, gradient };
}

function parseSlide(
  xml: string,
  index: number,
  partName: string,
  theme: PptxTheme,
  resolver: PlaceholderResolver,
  graphics: PptxGraphicShape[],
  images: PptxImageShape[],
  charts: PptxChartShape[],
): PptxSlide {
  const doc = parseXml(xml);
  const spNodes = doc.getElementsByTagName("p:sp");
  const shapes: PptxTextShape[] = [];
  for (let i = 0; i < spNodes.length; i += 1) {
    const sp = spNodes.item(i);
    if (!sp) continue;
    const shape = parseShape(sp, i, theme, resolver);
    if (shape) shapes.push({ ...shape, order: treeOrderOf(sp) });
  }
  return {
    index,
    partName,
    graphics,
    shapes,
    images,
    tables: parseTables(doc, theme),
    charts,
    background: parseSlideBackground(doc, theme),
  };
}

export async function parsePptxFromDataUrl(dataUrl: string): Promise<PptxModel> {
  const zip = await JSZip.loadAsync(dataUrlToArrayBuffer(dataUrl));
  const themeXml = await zip.file(THEME_PART)?.async("string");
  const theme = parseTheme(themeXml);
  theme.effectStyles = themeXml ? parseThemeEffectStyles(themeXml, theme) : [];

  const presentationXml = await zip.file(PRESENTATION_PART)?.async("string");
  const { width, height } = presentationXml
    ? parseSlideSize(presentationXml)
    : { width: DEFAULT_SLIDE_WIDTH_EMU, height: DEFAULT_SLIDE_HEIGHT_EMU };

  const slideNames = sortSlideNames(Object.keys(zip.files));
  const slides: PptxSlide[] = [];
  for (let i = 0; i < slideNames.length; i += 1) {
    const part = slideNames[i];
    const xml = await zip.file(part)?.async("string");
    if (!xml) continue;
    const resolver = await buildPlaceholderResolver(zip, part, theme);
    const images = await parsePptxImages(zip, xml, part, theme);
    const charts = await parseCharts(zip, xml, part, theme);
    slides.push(
      parseSlide(xml, i, part, theme, resolver, parseGraphicShapes(xml, theme), images, charts),
    );
  }

  const comments = await parsePptxComments(
    zip,
    slides.map((slide) => slide.partName),
  ).catch(() => EMPTY_PPTX_COMMENTS);
  return { slideWidthEmu: width, slideHeightEmu: height, slides, theme, comments };
}
