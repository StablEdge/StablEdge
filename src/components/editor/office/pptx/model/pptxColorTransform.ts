/**
 * DrawingML 颜色变换（纯函数）。
 *
 * OOXML 颜色节点可携带一组修饰：`<a:tint/>` `<a:shade/>` `<a:satMod/>`
 * `<a:lumMod/>` `<a:lumOff/>` `<a:alpha/>`（值为 1000 分之百分比）。主题
 * fillStyleLst 的 phClr 占位色就是靠这些修饰从一个基色派生出整条渐变。
 *
 * 近似实现（与 PowerPoint/WPS 视觉对齐，非比特级）：
 *  - tint：向白靠拢 c' = c*v + (1-v)
 *  - shade：向黑靠拢 c' = c*v
 *  - satMod / lumMod / lumOff：在 HSL 空间缩放/偏移饱和度、亮度
 *  - alpha：直接作为不透明度
 */
import { DRAWINGML_PERCENT_UNITS } from "../../../../../features/office-editor/shared/drawingml/constants";
import type { ColorRGBA } from "../../../../../features/office-editor/shared/drawingml/types";

const COLOR_MOD_OPS = ["tint", "shade", "satMod", "lumMod", "lumOff", "alpha"] as const;
type ColorModOp = (typeof COLOR_MOD_OPS)[number];

export interface ColorMod {
  op: ColorModOp;
  /** 比例值（已除以 100000）。 */
  v: number;
}

function clamp01(x: number): number {
  return Math.max(0, Math.min(1, x));
}

/** 解析一个颜色节点（srgbClr/schemeClr…）下的修饰子元素，保持文档顺序。 */
export function parseColorMods(colorNode: Element): ColorMod[] {
  const mods: ColorMod[] = [];
  for (let i = 0; i < colorNode.children.length; i += 1) {
    const child = colorNode.children[i];
    const op = child.localName as ColorModOp;
    if (!COLOR_MOD_OPS.includes(op)) continue;
    const raw = Number(child.getAttribute("val"));
    if (!Number.isFinite(raw)) continue;
    mods.push({ op, v: raw / DRAWINGML_PERCENT_UNITS });
  }
  return mods;
}

function hexToRgb01(hex: string): [number, number, number] {
  const v = hex.replace(/^#/, "");
  return [
    parseInt(v.slice(0, 2), 16) / 255,
    parseInt(v.slice(2, 4), 16) / 255,
    parseInt(v.slice(4, 6), 16) / 255,
  ];
}

function channelHex(c: number): string {
  return Math.round(clamp01(c) * 255)
    .toString(16)
    .padStart(2, "0");
}

function rgb01ToHex(r: number, g: number, b: number): string {
  return `#${channelHex(r)}${channelHex(g)}${channelHex(b)}`;
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h / 6, s, l];
}

function hueToRgb(p: number, q: number, t: number): number {
  let tt = t;
  if (tt < 0) tt += 1;
  if (tt > 1) tt -= 1;
  if (tt < 1 / 6) return p + (q - p) * 6 * tt;
  if (tt < 1 / 2) return q;
  if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
  return p;
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [hueToRgb(p, q, h + 1 / 3), hueToRgb(p, q, h), hueToRgb(p, q, h - 1 / 3)];
}

/** 把一组修饰按文档顺序应用到基色（#rrggbb），返回 ColorRGBA。 */
export function applyColorMods(hex: string, mods: ColorMod[]): ColorRGBA {
  let [r, g, b] = hexToRgb01(hex);
  let alpha = 1;
  for (const mod of mods) {
    switch (mod.op) {
      case "shade":
        r *= mod.v;
        g *= mod.v;
        b *= mod.v;
        break;
      case "tint":
        r = r * mod.v + (1 - mod.v);
        g = g * mod.v + (1 - mod.v);
        b = b * mod.v + (1 - mod.v);
        break;
      case "satMod": {
        const [h, s, l] = rgbToHsl(r, g, b);
        [r, g, b] = hslToRgb(h, clamp01(s * mod.v), l);
        break;
      }
      case "lumMod": {
        const [h, s, l] = rgbToHsl(r, g, b);
        [r, g, b] = hslToRgb(h, s, clamp01(l * mod.v));
        break;
      }
      case "lumOff": {
        const [h, s, l] = rgbToHsl(r, g, b);
        [r, g, b] = hslToRgb(h, s, clamp01(l + mod.v));
        break;
      }
      case "alpha":
        alpha = clamp01(mod.v);
        break;
    }
  }
  return { hex: rgb01ToHex(r, g, b), alpha };
}
