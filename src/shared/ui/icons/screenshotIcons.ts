/**
 * 截图标注工具条的两枚自绘图标（lucide 里没有合适的），按 lucide 的 24×24 网格画，
 * 经 registered/ 登记后和其他图标一样可被主题按名字或图标位替换。
 *
 * 两枚都由 4 块深浅不同的小方块组成：深浅用当前文字色的不同透明度，跟随主题与选中色。
 * - MosaicBrush（涂抹马赛克）：4 块从左下到右上斜着排成一笔，由浅到深。
 * - MosaicBox（框选马赛克）：4 块田字排列，外面套一圈虚线框。
 */
import { createLucideIcon, type IconNode } from "lucide-react";

/** 四块方块由浅到深的透明度。 */
const SHADES = ["0.3", "0.55", "0.8", "1"] as const;
const BRUSH_BLOCK = "6";
const BOX_BLOCK = "6";

function block(key: string, x: number, y: number, size: string, shade: string): IconNode[number] {
  return [
    "rect",
    {
      key,
      x: String(x),
      y: String(y),
      width: size,
      height: size,
      rx: "1",
      fill: "currentColor",
      stroke: "none",
      opacity: shade,
    },
  ];
}

const MOSAIC_BRUSH_NODE: IconNode = [
  block("b0", 1.5, 16.5, BRUSH_BLOCK, SHADES[0]),
  block("b1", 6.5, 11.5, BRUSH_BLOCK, SHADES[1]),
  block("b2", 11.5, 6.5, BRUSH_BLOCK, SHADES[2]),
  block("b3", 16.5, 1.5, BRUSH_BLOCK, SHADES[3]),
];

const MOSAIC_BOX_NODE: IconNode = [
  [
    "rect",
    {
      key: "frame",
      x: "2.5",
      y: "2.5",
      width: "19",
      height: "19",
      rx: "2",
      strokeDasharray: "3 2.6",
    },
  ],
  block("b0", 6, 6, BOX_BLOCK, SHADES[0]),
  block("b1", 12, 6, BOX_BLOCK, SHADES[1]),
  block("b2", 6, 12, BOX_BLOCK, SHADES[2]),
  block("b3", 12, 12, BOX_BLOCK, SHADES[3]),
];

export const MosaicBrushIcon = createLucideIcon("MosaicBrush", MOSAIC_BRUSH_NODE);
export const MosaicBoxIcon = createLucideIcon("MosaicBox", MOSAIC_BOX_NODE);
