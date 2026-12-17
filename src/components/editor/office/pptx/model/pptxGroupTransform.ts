/**
 * 组合形状（p:grpSp）坐标变换。
 *
 * OOXML 组的子形状坐标位于「子坐标系」(chOff/chExt)，需经组变换映射到父/幻灯片坐标：
 *   parentX = off.x + (childX - chOff.x) * (ext.cx / chExt.cx)
 * 本期仅处理平移 + 各轴缩放（render-only）；组旋转/翻转推后期。
 */
import { directChildByTag, intAttr } from "./pptxOoxmlStyle";

/** 仿射（仅平移+缩放）：v' = a*v + b，x/y 轴独立。 */
export interface GroupTransform {
  ax: number;
  bx: number;
  ay: number;
  by: number;
}

export const IDENTITY_GROUP_TRANSFORM: GroupTransform = { ax: 1, bx: 0, ay: 1, by: 0 };

function axisTransform(xfrm: Element): GroupTransform | null {
  const off = directChildByTag(xfrm, "a:off");
  const ext = directChildByTag(xfrm, "a:ext");
  const chOff = directChildByTag(xfrm, "a:chOff");
  const chExt = directChildByTag(xfrm, "a:chExt");
  const ox = intAttr(off, "x");
  const oy = intAttr(off, "y");
  const ecx = intAttr(ext, "cx");
  const ecy = intAttr(ext, "cy");
  const cox = intAttr(chOff, "x");
  const coy = intAttr(chOff, "y");
  const cecx = intAttr(chExt, "cx");
  const cecy = intAttr(chExt, "cy");
  // 缺任一字段则无法可靠变换，退化为恒等（不破坏子形状原坐标）。
  if (
    ox === null ||
    oy === null ||
    ecx === null ||
    ecy === null ||
    cox === null ||
    coy === null ||
    cecx === null ||
    cecy === null
  ) {
    return null;
  }
  const ax = cecx === 0 ? 1 : ecx / cecx;
  const ay = cecy === 0 ? 1 : ecy / cecy;
  return { ax, bx: ox - cox * ax, ay, by: oy - coy * ay };
}

/** g ∘ a：先应用 a 再应用 g（外层组作用于内层结果）。 */
function compose(g: GroupTransform, a: GroupTransform): GroupTransform {
  return {
    ax: g.ax * a.ax,
    bx: g.ax * a.bx + g.bx,
    ay: g.ay * a.ay,
    by: g.ay * a.by + g.by,
  };
}

function groupTransform(grpSp: Element): GroupTransform | null {
  const grpSpPr = directChildByTag(grpSp, "p:grpSpPr");
  const xfrm = directChildByTag(grpSpPr, "a:xfrm");
  return xfrm ? axisTransform(xfrm) : null;
}

/**
 * 求一个形状元素经其所有祖先 p:grpSp 组合后的累计变换（到幻灯片坐标）。
 * 从内层组到外层组依次合成；无组祖先返回恒等。
 */
export function resolveGroupTransform(shapeEl: Element): GroupTransform {
  let t = IDENTITY_GROUP_TRANSFORM;
  let node: Element | null = shapeEl.parentElement;
  while (node) {
    if (node.localName === "grpSp") {
      const g = groupTransform(node);
      if (g) t = compose(g, t);
    }
    if (node.localName === "spTree") break;
    node = node.parentElement;
  }
  return t;
}

/** 组级效果来源：最近祖先 p:grpSp 的 effectLst 元素 + 该组稳定标识。 */
export interface GroupEffectSource {
  effectList: Element;
  /** 用于在 SVG 层把同组子形状归并到「同一片合并轮廓阴影」。 */
  groupKey: string;
}

/**
 * 求一个形状元素最近的、带 effectLst 的祖先 p:grpSp（如组阴影）。
 * 返回组的 effectLst 与稳定 key；子形状本体不各自投影，由 SVG 层按 key 合并轮廓投一层。
 */
export function resolveGroupEffect(shapeEl: Element): GroupEffectSource | null {
  let node: Element | null = shapeEl.parentElement;
  while (node) {
    if (node.localName === "grpSp") {
      const grpSpPr = directChildByTag(node, "p:grpSpPr");
      const eff = directChildByTag(grpSpPr, "a:effectLst");
      if (eff) {
        const nv = directChildByTag(node, "p:nvGrpSpPr");
        const cNvPr = nv ? directChildByTag(nv, "p:cNvPr") : null;
        return { effectList: eff, groupKey: `grp-${cNvPr?.getAttribute("id") ?? "x"}` };
      }
    }
    if (node.localName === "spTree") break;
    node = node.parentElement;
  }
  return null;
}

/** 把组变换作用到一个 EMU 盒；null 保留为 null（供占位符几何回退）。 */
export function applyGroupTransform(
  t: GroupTransform,
  xEmu: number | null,
  yEmu: number | null,
  cxEmu: number | null,
  cyEmu: number | null,
): { x: number | null; y: number | null; cx: number | null; cy: number | null } {
  return {
    x: xEmu === null ? null : Math.round(t.ax * xEmu + t.bx),
    y: yEmu === null ? null : Math.round(t.ay * yEmu + t.by),
    cx: cxEmu === null ? null : Math.round(t.ax * cxEmu),
    cy: cyEmu === null ? null : Math.round(t.ay * cyEmu),
  };
}
