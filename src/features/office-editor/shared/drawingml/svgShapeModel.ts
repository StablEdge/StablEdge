import { DRAWINGML_SVG_ID_PREFIX } from "./constants";
import { pathForPresetGeometry } from "./geometry";
import { filterUrl, svgFilterDef } from "./svgFilter";
import { gradientFillUrl, svgGradientDef } from "./svgGradient";
import type {
  ColorRGBA,
  DrawingBox,
  DrawingTransform,
  EffectList,
  GradientFill,
  ImageCrop,
  LineStyle,
  PresetGeometry,
} from "./types";

export interface SvgNodeModel {
  tag: "g" | "path" | "image";
  attrs: Record<string, string | number>;
  children?: SvgNodeModel[];
}

export interface SvgShapeDocument {
  widthPx: number;
  heightPx: number;
  defs: string[];
  nodes: SvgNodeModel[];
}

export type SvgShapeInput =
  | {
      kind: "graphic";
      key: string;
      box: DrawingBox;
      fillColor: ColorRGBA | null;
      fillHex: string | null;
      gradient: GradientFill | null;
      line: LineStyle | null;
      effects: EffectList | null;
      geometry: PresetGeometry | null;
      transform: DrawingTransform;
      /** 所属组合（带组阴影）标识；同 key 的成员合并轮廓投一层阴影。 */
      groupKey?: string | null;
      /** 组级效果（组阴影），仅需在组内任一成员上携带。 */
      groupEffects?: EffectList | null;
    }
  | {
      kind: "image";
      key: string;
      box: DrawingBox;
      dataUrl: string;
      name: string;
      effects: EffectList | null;
      srcRect: ImageCrop | null;
      transform: DrawingTransform;
    };

function safeId(key: string, suffix: string, scope?: string): string {
  const safeScope = scope ? `${scope.replace(/[^a-zA-Z0-9_-]/g, "-")}-` : "";
  return `${DRAWINGML_SVG_ID_PREFIX}-${safeScope}${key.replace(/[^a-zA-Z0-9_-]/g, "-")}-${suffix}`;
}

function applyPaintAttrs(
  attrs: Record<string, string | number>,
  name: "fill" | "stroke",
  color: ColorRGBA | null,
  fallback: string | null,
) {
  if (color) {
    attrs[name] = color.hex;
    if (color.alpha < 1) attrs[`${name}-opacity`] = color.alpha;
    return;
  }
  attrs[name] = fallback ?? "none";
}

function dashArray(dash: string | null, widthPx: number): string | undefined {
  switch (dash) {
    case "dash":
    case "sysDash":
      return `${widthPx * 4} ${widthPx * 2}`;
    case "dot":
    case "sysDot":
      return `${widthPx} ${widthPx * 2}`;
    case "lgDash":
      return `${widthPx * 8} ${widthPx * 3}`;
    default:
      return undefined;
  }
}

function groupTransform(box: DrawingBox, transform: DrawingTransform): string {
  const scaleX = transform.flipH ? -1 : 1;
  const scaleY = transform.flipV ? -1 : 1;
  return `translate(${box.leftPx + box.widthPx / 2} ${box.topPx + box.heightPx / 2}) rotate(${
    transform.rotationDeg
  }) scale(${scaleX} ${scaleY}) translate(${-box.widthPx / 2} ${-box.heightPx / 2})`;
}

function graphicNode(
  input: Extract<SvgShapeInput, { kind: "graphic" }>,
  scale: number,
  idScope?: string,
) {
  const defs: string[] = [];
  const gradient = svgGradientDef(safeId(input.key, "gradient", idScope), input.gradient);
  const filter = svgFilterDef(safeId(input.key, "filter", idScope), input.effects, scale);
  if (gradient) defs.push(gradient.markup);
  if (filter) defs.push(filter.markup);
  const strokeWidth = input.line?.widthEmu ? input.line.widthEmu * scale : 0;
  const pathAttrs: Record<string, string | number> = {
    d: pathForPresetGeometry(input.geometry, input.box.widthPx, input.box.heightPx),
    "stroke-width": strokeWidth,
  };
  if (gradient) pathAttrs.fill = gradientFillUrl(gradient.id);
  else applyPaintAttrs(pathAttrs, "fill", input.fillColor, input.fillHex);
  applyPaintAttrs(pathAttrs, "stroke", input.line?.color ?? null, null);
  const dash = dashArray(input.line?.dash ?? null, strokeWidth);
  if (dash) pathAttrs["stroke-dasharray"] = dash;
  if (input.line?.cap) pathAttrs["stroke-linecap"] = input.line.cap;
  if (filter) pathAttrs.filter = filterUrl(filter.id);
  return {
    defs,
    node: {
      tag: "g" as const,
      attrs: { transform: groupTransform(input.box, input.transform) },
      children: [{ tag: "path" as const, attrs: pathAttrs }],
    },
  };
}

function imageNode(
  input: Extract<SvgShapeInput, { kind: "image" }>,
  scale: number,
  idScope?: string,
) {
  const defs: string[] = [];
  const filter = svgFilterDef(safeId(input.key, "filter", idScope), input.effects, scale);
  const clipId = safeId(input.key, "clip", idScope);
  if (filter) defs.push(filter.markup);
  defs.push(
    `<clipPath id="${clipId}"><rect x="0" y="0" width="${input.box.widthPx}" height="${input.box.heightPx}" /></clipPath>`,
  );
  const crop = input.srcRect;
  const visibleW = Math.max(0.01, 1 - (crop?.leftPct ?? 0) - (crop?.rightPct ?? 0));
  const visibleH = Math.max(0.01, 1 - (crop?.topPct ?? 0) - (crop?.bottomPct ?? 0));
  const width = input.box.widthPx / visibleW;
  const height = input.box.heightPx / visibleH;
  const attrs: Record<string, string | number> = {
    href: input.dataUrl,
    x: -(crop?.leftPct ?? 0) * width,
    y: -(crop?.topPct ?? 0) * height,
    width,
    height,
    preserveAspectRatio: "none",
  };
  if (filter) attrs.filter = filterUrl(filter.id);
  return {
    defs,
    node: {
      tag: "g" as const,
      attrs: {
        transform: groupTransform(input.box, input.transform),
        "clip-path": `url(#${clipId})`,
      },
      children: [{ tag: "image" as const, attrs }],
    },
  };
}

type GraphicInput = Extract<SvgShapeInput, { kind: "graphic" }>;

/**
 * 整组合并轮廓投一层阴影：把同组成员的几何轮廓塞进一个 <g>，对其施加
 * shadowOnly 滤镜 → 只产出「联合轮廓」的阴影，垫在成员本体之下。
 * 这样重叠成员之间不再出现各自投影的接缝（对齐 PowerPoint/WPS 组合阴影）。
 */
function groupShadowNode(
  groupKey: string,
  members: GraphicInput[],
  effects: EffectList,
  scale: number,
  idScope?: string,
): { defs: string[]; node: SvgNodeModel } | null {
  const filter = svgFilterDef(safeId(groupKey, "grpshadow", idScope), effects, scale, true);
  if (!filter) return null;
  const children: SvgNodeModel[] = members.map((m) => ({
    tag: "path",
    attrs: {
      d: pathForPresetGeometry(m.geometry, m.box.widthPx, m.box.heightPx),
      transform: groupTransform(m.box, m.transform),
      fill: "#000",
    },
  }));
  return {
    defs: [filter.markup],
    node: { tag: "g", attrs: { filter: filterUrl(filter.id) }, children },
  };
}

export function buildSvgShapeDocument(
  inputs: SvgShapeInput[],
  widthPx: number,
  heightPx: number,
  scale: number,
  idScope?: string,
): SvgShapeDocument {
  const defs: string[] = [];
  const nodes: SvgNodeModel[] = [];
  // 收集各组成员（用于合并轮廓）；组成员在文档序中相邻，故阴影插在该组首个成员之前即可压在其下。
  const groupMembers = new Map<string, GraphicInput[]>();
  for (const input of inputs) {
    if (input.kind === "graphic" && input.groupKey && input.groupEffects) {
      const arr = groupMembers.get(input.groupKey) ?? [];
      arr.push(input);
      groupMembers.set(input.groupKey, arr);
    }
  }
  const emittedGroupShadow = new Set<string>();
  for (const input of inputs) {
    if (
      input.kind === "graphic" &&
      input.groupKey &&
      input.groupEffects &&
      !emittedGroupShadow.has(input.groupKey)
    ) {
      emittedGroupShadow.add(input.groupKey);
      const shadow = groupShadowNode(
        input.groupKey,
        groupMembers.get(input.groupKey) ?? [input],
        input.groupEffects,
        scale,
        idScope,
      );
      if (shadow) {
        defs.push(...shadow.defs);
        nodes.push(shadow.node);
      }
    }
    const result =
      input.kind === "graphic"
        ? graphicNode(input, scale, idScope)
        : imageNode(input, scale, idScope);
    defs.push(...result.defs);
    nodes.push(result.node);
  }
  return { widthPx, heightPx, defs, nodes };
}
